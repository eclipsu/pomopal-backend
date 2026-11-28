/**
 * How raw probe results turn into what the status page shows.
 *
 * A single probe is noisy (a CPU stall on a small box, a slow SMTP
 * handshake, a dependency still connecting after boot), so:
 *   - one bad probe is never an outage: a failure shows as "degraded" at
 *     most, and a slow response isn't shown at all;
 *   - only a streak of bad probes (STREAK_TO_CONFIRM in a row) counts;
 *   - non-core components (email, storage, queues) can't take the app down,
 *     so they show "degraded" at worst;
 *   - right after boot, problems show as "starting" and open no incidents;
 *   - during a deploy (maintenance flag), nothing is recorded.
 */

export type ProbeState = 'operational' | 'degraded' | 'down';
export type ShownState = ProbeState | 'starting';
export type OverallState = ShownState | 'maintenance';

/** Consecutive bad probes before a problem is shown/recorded. */
export const STREAK_TO_CONFIRM = 2;
/** Boot grace period: Redis/SMTP/queues may still be connecting. */
export const WARMUP_MS = 2 * 60_000;

export const CORE_COMPONENTS = new Set(['api', 'database', 'redis']);

export function isCore(id: string): boolean {
  return CORE_COMPONENTS.has(id);
}

/** Bad-probe streak after this probe (0 once it's healthy again). */
export function nextStreak(raw: ProbeState, prevStreak: number): number {
  return raw === 'operational' ? 0 : prevStreak + 1;
}

/** What a component shows, given its raw probe and its streak including it. */
export function effectiveState(
  id: string,
  raw: ProbeState,
  streak: number,
  opts: { warmingUp?: boolean } = {},
): ShownState {
  if (raw === 'operational') return 'operational';

  let state: ProbeState;
  if (streak >= STREAK_TO_CONFIRM) state = raw;
  else state = raw === 'down' ? 'degraded' : 'operational';

  if (state === 'down' && !isCore(id)) state = 'degraded';
  if (opts.warmingUp && state !== 'operational') return 'starting';
  return state;
}

export function overallState(
  states: ShownState[],
  opts: { maintenance?: boolean } = {},
): OverallState {
  if (opts.maintenance) return 'maintenance';
  if (states.includes('down')) return 'down';
  if (states.includes('degraded')) return 'degraded';
  if (states.includes('starting')) return 'starting';
  return 'operational';
}

/**
 * Minutes nobody probed between the last recorded sample and now, i.e. the
 * API itself was down. Allows one missed minute of jitter. Returns the
 * missing window, or null when there is no real gap.
 */
export function downtimeGap(
  lastSampleAt: number | null,
  now: number,
): { from: number; to: number; minutes: number } | null {
  if (lastSampleAt == null) return null;
  const minutes = Math.floor((now - lastSampleAt) / 60_000) - 1;
  if (minutes < 2) return null;
  return { from: lastSampleAt + 60_000, to: now, minutes };
}
