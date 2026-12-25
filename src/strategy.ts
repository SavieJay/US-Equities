// Pure decision logic: marks in, target weights out. No clock, network or disk access, so every rule is testable.
//
// The score is MPPM at gamma = 10, whose variance penalty is about (gamma / 2) * sigma^2 a year. That makes a
// 1% down day far more expensive than a 1% up day is valuable, so the book is unlevered, sized to a daily volatility
// budget, flat overnight, and cut for the day by a stop or by giving back part of a good day.

export interface Mark {
  t: number; // epoch ms
  p: number;
}

export interface Params {
  /** Weight held in every symbol all session, only to read its mark price back from the venue. */
  probeWeight: number;
  /** Minutes of marks to collect before the first directional position. */
  warmupMin: number;
  /** Window of the short trend score. */
  lookbackMin: number;
  maxNames: number;
  maxNameWeight: number;
  maxGross: number;
  /** Daily volatility the directional book is scaled to. */
  targetDailyVol: number;
  /** Pairwise correlation assumed between held names (all US equity beta). */
  assumedCorrelation: number;
  entryScore: number;
  exitScore: number;
  /** Minutes between looks for new names; exits are still checked on every tick. */
  reselectMin: number;
  /** Score added to names already held, so near ties do not rotate the book and pay the spread twice. */
  incumbentBonus: number;
  dayStop: number;
  lockArm: number;
  /** Share of the day's best return that may be given back once the lock is armed. */
  lockGiveback: number;
  flattenMinBeforeClose: number;
}

export const DEFAULT_PARAMS: Params = {
  probeWeight: 0.004,
  warmupMin: 30,
  lookbackMin: 45,
  maxNames: 4,
  maxNameWeight: 0.24, // the venue refuses an opening order over 25% of equity
  maxGross: 0.9,
  targetDailyVol: 0.009,
  assumedCorrelation: 0.7,
  entryScore: 1.0,
  exitScore: 0.1,
  reselectMin: 20,
  incumbentBonus: 0.75,
  dayStop: -0.01,
  lockArm: 0.01,
  lockGiveback: 0.35,
  flattenMinBeforeClose: 10,
};

/** Funds that rise when the index falls. Held long, they are the book's only bearish exposure. */
export const INVERSE_SYMBOLS: ReadonlySet<string> = new Set(['SH', 'PSQ']);

export interface DayState {
  date: string;
  startEquity: number;
  peakReturn: number;
  /** Set once the stop or the profit lock fires; the book then stays flat until the next session. */
  halted: string | null;
  /** Symbols held directionally, so entry and exit can use different thresholds. */
  held: string[];
  /** When new names were last considered, epoch ms. */
  selectedAt: number;
}

export interface SymbolStats {
  symbol: string;
  score: number;
  dailyVol: number;
}

export interface Decision {
  weights: Map<string, number>;
  day: DayState;
  reason: string;
  stats: SymbolStats[];
}

const SESSION_MIN = 390;
const MIN_DAILY_VOL = 0.004;
const MINUTE_MS = 60_000;

export function newDay(date: string, startEquity: number): DayState {
  return { date, startEquity, peakReturn: 0, halted: null, held: [], selectedAt: 0 };
}

/** Trend score of one symbol: its drift measured in standard deviations, or null without enough marks. */
export function symbolStats(symbol: string, marks: readonly Mark[], params: Params): SymbolStats | null {
  if (marks.length < 10) return null;
  const first = marks[0];
  const last = marks[marks.length - 1];
  const spanMin = (last.t - first.t) / MINUTE_MS;
  if (spanMin < params.warmupMin) return null;

  let squared = 0;
  for (let i = 1; i < marks.length; i += 1) squared += Math.log(marks[i].p / marks[i - 1].p) ** 2;
  const minuteVol = Math.max(Math.sqrt(squared / spanMin), MIN_DAILY_VOL / Math.sqrt(SESSION_MIN));

  const from = last.t - params.lookbackMin * MINUTE_MS;
  const recent = marks.find((m) => m.t >= from) ?? first;
  const recentMin = Math.max(1, (last.t - recent.t) / MINUTE_MS);

  const sessionScore = Math.log(last.p / first.p) / (minuteVol * Math.sqrt(spanMin));
  const recentScore = Math.log(last.p / recent.p) / (minuteVol * Math.sqrt(recentMin));
  return {
    symbol,
    score: 0.6 * sessionScore + 0.4 * recentScore,
    dailyVol: minuteVol * Math.sqrt(SESSION_MIN),
  };
}

/** Volatility of a long book under one common pairwise correlation. */
export function bookVol(legs: readonly { weight: number; vol: number }[], correlation: number): number {
  let own = 0;
  let sum = 0;
  for (const { weight, vol } of legs) {
    own += (weight * vol) ** 2;
    sum += weight * vol;
  }
  return Math.sqrt((1 - correlation) * own + correlation * sum ** 2);
}

function pickNames(stats: readonly SymbolStats[], held: readonly string[], reselect: boolean, params: Params): SymbolStats[] {
  const rank = (s: SymbolStats): number => s.score + (held.includes(s.symbol) ? params.incumbentBonus : 0);
  const eligible = stats
    .filter((s) => (held.includes(s.symbol) ? s.score >= params.exitScore : reselect && s.score >= params.entryScore))
    .sort((a, b) => rank(b) - rank(a) || a.symbol.localeCompare(b.symbol));
  if (eligible.length === 0) return [];
  // Never hold the index and its inverse together: that pays costs for no exposure. The stronger side wins.
  const bearish = INVERSE_SYMBOLS.has(eligible[0].symbol);
  return eligible.filter((s) => INVERSE_SYMBOLS.has(s.symbol) === bearish).slice(0, params.maxNames);
}

function sizeNames(names: readonly SymbolStats[], params: Params): Map<string, number> {
  const weights = new Map<string, number>();
  if (names.length === 0) return weights;
  const inverseVol = names.map((n) => 1 / n.dailyVol);
  const total = inverseVol.reduce((a, b) => a + b, 0);
  const legs = names.map((n, i) => ({
    symbol: n.symbol,
    vol: n.dailyVol,
    weight: Math.min(params.maxNameWeight, (params.maxGross * inverseVol[i]) / total),
  }));
  const vol = bookVol(legs, params.assumedCorrelation);
  const scale = vol > params.targetDailyVol ? params.targetDailyVol / vol : 1;
  for (const leg of legs) weights.set(leg.symbol, leg.weight * scale);
  return weights;
}

export function decide(input: {
  nowMs: number;
  closeMs: number;
  equity: number;
  symbols: readonly string[];
  marks: ReadonlyMap<string, readonly Mark[]>;
  day: DayState;
  params?: Params;
}): Decision {
  const params = input.params ?? DEFAULT_PARAMS;
  const dayReturn = input.equity / input.day.startEquity - 1;
  const day: DayState = { ...input.day, peakReturn: Math.max(input.day.peakReturn, dayReturn) };
  const flat = (reason: string): Decision => ({
    weights: new Map(input.symbols.map((s) => [s, 0])),
    day: { ...day, held: [] },
    reason,
    stats: [],
  });

  if (day.halted) return flat(`halted: ${day.halted}`);
  if (dayReturn <= params.dayStop) {
    day.halted = `day stop at ${(dayReturn * 100).toFixed(2)}%`;
    return flat(day.halted);
  }
  if (day.peakReturn >= params.lockArm && dayReturn <= day.peakReturn * (1 - params.lockGiveback)) {
    day.halted = `profit lock at ${(dayReturn * 100).toFixed(2)}% after a ${(day.peakReturn * 100).toFixed(2)}% peak`;
    return flat(day.halted);
  }
  if (input.nowMs >= input.closeMs - params.flattenMinBeforeClose * MINUTE_MS) return flat('closing out before the bell');

  const stats: SymbolStats[] = [];
  for (const symbol of input.symbols) {
    const s = symbolStats(symbol, input.marks.get(symbol) ?? [], params);
    if (s) stats.push(s);
  }
  const reselect = input.nowMs - day.selectedAt >= params.reselectMin * MINUTE_MS;
  const names = pickNames(stats, day.held, reselect, params);
  const sized = sizeNames(names, params);
  const weights = new Map(input.symbols.map((s) => [s, Math.max(params.probeWeight, sized.get(s) ?? 0)]));
  return {
    weights,
    day: { ...day, held: names.map((n) => n.symbol), selectedAt: reselect ? input.nowMs : day.selectedAt },
    reason: names.length > 0 ? `trend in ${names.map((n) => n.symbol).join(', ')}` : 'probes only: no trend strong enough',
    stats,
  };
}
