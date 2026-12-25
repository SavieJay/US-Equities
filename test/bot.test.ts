import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { base32, bindNonce } from '../src/bind.ts';
import { initialSeq, loadState, planOrders, saveState } from '../src/bot.ts';
import { currentSession, nextSession, SESSIONS } from '../src/calendar.ts';
import { bookVol, decide, DEFAULT_PARAMS, newDay } from '../src/strategy.ts';
import type { Mark } from '../src/strategy.ts';

const OPEN = SESSIONS[2].openMs;
const CLOSE = SESSIONS[2].closeMs;

/** One mark a minute drifting by `drift` a minute, with a small alternating wobble so volatility is not zero. */
const path = (minutes: number, drift: number, start = 100): Mark[] =>
  Array.from({ length: minutes + 1 }, (_, i) => ({ t: OPEN + i * 60_000, p: start * Math.exp(drift * i + (i % 2) * 0.0003) }));

const run = (over: Partial<Parameters<typeof decide>[0]>) =>
  decide({
    nowMs: OPEN + 60 * 60_000,
    closeMs: CLOSE,
    equity: 100_000,
    symbols: ['SPY', 'QQQ', 'SH'],
    marks: new Map(),
    day: newDay('2026-12-28', 100_000),
    ...over,
  });

test('the calendar knows the early close and the holiday', () => {
  assert.equal(currentSession(Date.parse('2026-12-24T18:30:00Z')), null);
  assert.equal(currentSession(Date.parse('2026-12-25T15:00:00Z')), null);
  assert.equal(nextSession(Date.parse('2026-12-25T15:00:00Z'))?.date, '2026-12-28');
  assert.equal(nextSession(Date.parse('2026-12-30T15:00:00Z')), null);
});

test('without marks the book holds probes only', () => {
  const { weights } = run({});
  assert.deepEqual([...weights.values()], [0.004, 0.004, 0.004]);
});

test('a steady trend is bought, inside the gross and volatility limits', () => {
  const { weights, day } = run({ marks: new Map([['SPY', path(60, 0.0002)], ['QQQ', path(60, 0.0002)], ['SH', path(60, -0.0002)]]) });
  assert.deepEqual(day.held.toSorted(), ['QQQ', 'SPY']);
  assert.equal(weights.get('SH'), DEFAULT_PARAMS.probeWeight);
  const gross = [...weights.values()].reduce((a, b) => a + b, 0);
  assert.ok(gross <= DEFAULT_PARAMS.maxGross + 0.01, `gross ${gross}`);
});

test('the index and its inverse are never held together', () => {
  const { day } = run({ marks: new Map([['SPY', path(60, 0.0001)], ['SH', path(60, 0.0004)]]) });
  assert.ok(!(day.held.includes('SPY') && day.held.includes('SH')));
});

test('new names wait for the next look, exits do not', () => {
  const marks = new Map([['SPY', path(60, 0.0002)], ['QQQ', path(60, -0.0002)]]);
  const day = { ...newDay('2026-12-28', 100_000), held: ['QQQ'], selectedAt: OPEN + 55 * 60_000 };
  assert.deepEqual(run({ marks, day }).day.held, []);
  assert.deepEqual(run({ marks, day: { ...day, selectedAt: OPEN + 30 * 60_000 } }).day.held, ['SPY']);
});

test('volatile names are scaled to the volatility budget', () => {
  const wild = path(60, 0.0006).map((m, i) => ({ t: m.t, p: m.p * (1 + (i % 2) * 0.004) }));
  const { weights, stats } = run({ symbols: ['QQQ'], marks: new Map([['QQQ', wild]]) });
  const vol = bookVol([{ weight: weights.get('QQQ') ?? 0, vol: stats[0].dailyVol }], DEFAULT_PARAMS.assumedCorrelation);
  assert.ok(vol <= DEFAULT_PARAMS.targetDailyVol + 1e-9, `vol ${vol}`);
});

test('the day stop flattens and stays flat after a recovery', () => {
  const stopped = run({ equity: 98_900 });
  assert.match(stopped.reason, /day stop/);
  assert.ok([...stopped.weights.values()].every((w) => w === 0));
  assert.match(run({ equity: 100_500, day: stopped.day }).reason, /halted/);
});

test('the profit lock fires on the giveback, not on the peak', () => {
  const peak = run({ equity: 102_000 });
  assert.equal(peak.day.halted, null);
  assert.match(run({ equity: 101_200, day: peak.day }).reason, /profit lock/);
});

test('everything is sold before the bell', () => {
  const { weights } = run({ nowMs: CLOSE - 5 * 60_000, marks: new Map([['SPY', path(380, 0.0002)]]) });
  assert.ok([...weights.values()].every((w) => w === 0));
});

test('orders sell first, close out exact quantities and skip small drifts', () => {
  const positions = new Map([
    ['SPY', { symbol: 'SPY', qty: '12.345678', markPrice: 500, markedAt: OPEN }],
    ['QQQ', { symbol: 'QQQ', qty: '40', markPrice: 500, markedAt: OPEN }],
  ]);
  const orders = planOrders(new Map([['IWM', 0.2], ['SPY', 0], ['QQQ', 0.21]]), positions, 100_000);
  assert.deepEqual(orders.map((o) => [o.side, o.symbol, o.qty ?? o.notional]), [
    ['sell', 'SPY', '12.345678'],
    ['buy', 'IWM', '20000.00'],
  ]);
});

test('order numbers never go back, with or without the state file', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'bot-')), 'state.json');
  const fresh = loadState(file, OPEN);
  assert.equal(fresh.seq, initialSeq(OPEN));
  saveState(file, { ...fresh, seq: fresh.seq + 7 });
  assert.equal(loadState(file, OPEN).seq, fresh.seq + 7);
});

test('the bind nonce is RFC 4648 base32 in the shape the scorer asks for', () => {
  assert.equal(base32(Buffer.from('foobar')), 'mzxw6ytboi');
  assert.match(bindNonce('predicted-stocks-week-01', 'account', 'agt_x'), /^mf1:[a-z2-7]{40}$/);
});
