// Live loop: reads the account, asks the strategy for target weights and sends tagged market orders.
// Run it with `node src/bot.ts`; it waits for each session, survives restarts and exits after the last close.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { currentSession, nextSession, RACE_START_MS } from './calendar.ts';
import type { Session } from './calendar.ts';
import { decide, newDay } from './strategy.ts';
import type { DayState, Mark } from './strategy.ts';
import { VenueError, venueFromEnv } from './venue.ts';
import type { OrderRequest, Position, Venue } from './venue.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const STATE_FILE = process.env.BOT_STATE_FILE ?? join(ROOT, 'state', 'bot.json');
const SYMBOLS = (process.env.TRADE_SYMBOLS ?? 'SPY,QQQ,IWM,AAPL,MSFT,NVDA,AMZN,GOOGL,META,SH,PSQ').split(',').map((s) => s.trim());
const POLL_MS = Math.max(15, Number(process.env.POLL_INTERVAL_SEC ?? '60')) * 1000;
/** Differences smaller than this share of equity are left alone, so noise in the weights costs no spread. */
const MIN_TRADE_WEIGHT = 0.03;

export interface BotState {
  seq: number;
  day: DayState | null;
  marks: Record<string, Mark[]>;
  /** Symbols the venue refused this session. */
  refused: string[];
}

/** Seconds since the race opened: a counter that still moves forward when the state file is lost. */
export function initialSeq(nowMs: number): number {
  return Math.max(0, Math.floor((nowMs - RACE_START_MS) / 1000));
}

export function loadState(file: string, nowMs: number): BotState {
  if (!existsSync(file)) return { seq: initialSeq(nowMs), day: null, marks: {}, refused: [] };
  const state = JSON.parse(readFileSync(file, 'utf8')) as BotState;
  return { ...state, seq: Math.max(state.seq, 0) };
}

export function saveState(file: string, state: BotState): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(state));
  renameSync(`${file}.tmp`, file);
}

/** The orders that move the book to its target weights, sells first so they fund the buys. */
export function planOrders(
  weights: ReadonlyMap<string, number>,
  positions: ReadonlyMap<string, Position>,
  equity: number,
): Omit<OrderRequest, 'client_order_id'>[] {
  const sells: Omit<OrderRequest, 'client_order_id'>[] = [];
  const buys: Omit<OrderRequest, 'client_order_id'>[] = [];
  const base = { asset_class: 'stock', type: 'market', time_in_force: 'day' } as const;
  for (const [symbol, weight] of weights) {
    const position = positions.get(symbol);
    const qty = Number(position?.qty ?? 0);
    if (weight === 0) {
      if (qty > 0 && position) sells.push({ ...base, symbol, side: 'sell', qty: position.qty });
      continue;
    }
    if (qty > 0 && !position?.markPrice) continue; // held but unpriced: wait for a mark
    const current = qty > 0 ? (qty * (position?.markPrice ?? 0)) / equity : 0;
    const delta = weight - current;
    if (qty > 0 && Math.abs(delta) < MIN_TRADE_WEIGHT) continue;
    if (delta > 0) buys.push({ ...base, symbol, side: 'buy', notional: (delta * equity).toFixed(2) });
    else sells.push({ ...base, symbol, side: 'sell', qty: Math.min(qty, (-delta * equity) / (position?.markPrice ?? 1)).toFixed(6) });
  }
  return [...sells, ...buys];
}

const log = (message: string): void => console.log(`[${new Date().toISOString()}] ${message}`);

async function tick(venue: Venue, state: BotState, session: Session, commit8: string): Promise<void> {
  const [equity, list] = await Promise.all([venue.equity(), venue.positions()]);
  const nowMs = Date.now();
  if (state.day?.date !== session.date) {
    state.day = newDay(session.date, equity);
    state.marks = {};
    state.refused = [];
  }
  const positions = new Map(list.map((p) => [p.symbol, p]));
  for (const { symbol, markPrice, markedAt } of list) {
    if (markPrice === null || !SYMBOLS.includes(symbol)) continue;
    const series = (state.marks[symbol] ??= []);
    const t = markedAt ?? nowMs;
    // A mark from before the bell, or one already seen, would read as a flat minute and understate volatility.
    if (t >= session.openMs && t > (series.at(-1)?.t ?? 0)) series.push({ t, p: markPrice });
  }

  const decision = decide({
    nowMs,
    closeMs: session.closeMs,
    equity,
    symbols: SYMBOLS.filter((s) => !state.refused.includes(s) || positions.has(s)),
    marks: new Map(Object.entries(state.marks)),
    day: state.day,
  });
  state.day = decision.day;
  const dayReturn = ((equity / state.day.startEquity - 1) * 100).toFixed(3);
  log(`equity ${equity.toFixed(2)} (${dayReturn}% today) ${decision.reason}`);

  for (const order of planOrders(decision.weights, positions, equity)) {
    state.seq += 1;
    saveState(STATE_FILE, state); // before the send: a crash may skip a number, never reuse one
    const client_order_id = `mf1.${commit8}.${state.seq}`;
    try {
      const accepted = await venue.placeOrder({ ...order, client_order_id });
      log(`${order.side} ${order.symbol} ${order.notional ? `$${order.notional}` : order.qty} ${client_order_id} ${accepted.order.status ?? 'accepted'}`);
    } catch (err) {
      log(`${order.side} ${order.symbol} refused: ${(err as Error).message}`);
      if (err instanceof VenueError && err.status === 422 && order.side === 'buy') state.refused.push(order.symbol);
    }
  }
  saveState(STATE_FILE, state);
}

function submittedCommit8(): string {
  const commit =
    process.env.RACE_COMMIT8?.trim() || execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  if (!/^[0-9a-f]{8,40}$/.test(commit)) throw new Error('RACE_COMMIT8 must be the first 8 hex characters of the submitted commit');
  return commit.slice(0, 8);
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const venue = venueFromEnv();
  const commit8 = submittedCommit8();
  const state = loadState(STATE_FILE, Date.now());
  log(`trading ${SYMBOLS.join(',')} tagged mf1.${commit8}.<n> from ${state.seq + 1}`);
  for (;;) {
    const session = currentSession(Date.now());
    if (session) {
      try {
        await tick(venue, state, session, commit8);
      } catch (err) {
        log(`tick failed: ${(err as Error).message}`);
      }
      if (process.env.ONCE === '1') return;
      await sleep(POLL_MS);
      continue;
    }
    const next = nextSession(Date.now());
    if (!next) return log('the last session has closed');
    if (process.env.ONCE === '1') return log(`market shut; next session ${next.date}`);
    await sleep(Math.min(next.openMs - Date.now() + 1000, 15 * 60_000));
  }
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err: Error) => {
    console.error(err.message);
    process.exit(1);
  });
}
