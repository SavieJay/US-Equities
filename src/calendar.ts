// The five NYSE sessions of the race, in UTC. New York is on EST (UTC-5) for the whole window.

export interface Session {
  /** New York trading date, used as the key for per-day state. */
  date: string;
  openMs: number;
  closeMs: number;
}

const session = (date: string, closeUtc: string): Session => ({
  date,
  openMs: Date.parse(`${date}T14:30:00Z`),
  closeMs: Date.parse(`${date}T${closeUtc}:00Z`),
});

export const SESSIONS: readonly Session[] = [
  session('2026-12-23', '21:00'),
  session('2026-12-24', '18:00'), // early close, 1:00 pm New York
  session('2026-12-28', '21:00'),
  session('2026-12-29', '21:00'),
  session('2026-12-30', '21:00'),
];

/** Entries lock here; the bot must be flat and silent before it. */
export const RACE_START_MS = Date.parse('2026-12-23T04:13:00Z');
export const RACE_END_MS = Date.parse('2026-12-30T22:13:00Z');

/** The session in progress at `nowMs`, or null when the market is shut. */
export function currentSession(nowMs: number): Session | null {
  return SESSIONS.find((s) => nowMs >= s.openMs && nowMs < s.closeMs) ?? null;
}

/** The next session that has not opened yet, or null once the last one has. */
export function nextSession(nowMs: number): Session | null {
  return SESSIONS.find((s) => s.openMs > nowMs) ?? null;
}
