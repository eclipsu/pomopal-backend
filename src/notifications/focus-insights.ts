import { format, toZonedTime } from 'date-fns-tz';
import { normalizeTimezone } from '../common/time';

/**
 * Weekly "focus insights": when a user actually finishes pomodoros, and
 * whether their timer length fits their attention span.
 *
 * Pure functions — the schedule runner loads sessions, this decides.
 */

export const INSIGHTS_LOOKBACK_DAYS = 28;
/** Below this many meaningful sessions the report is noise. */
export const MIN_INSIGHT_SESSIONS = 8;
const MIN_WINDOW_SESSIONS = 3;
/** A window must hold this share of sessions so one lucky hour can't win. */
const MIN_WINDOW_SHARE = 0.15;
const MIN_LENGTH_SESSIONS = 4;
const WINDOW_HOURS = 2;
/** Quits before this are false starts (reset, wrong mode), not attention span. */
const FALSE_START_MINUTES = 5;
/** 1-minute "test" timers and similar are ignored. */
const MIN_PLANNED_MINUTES = 10;
const MIN_RECOMMENDED = 15;
/** Never nudge someone past an hour by the +5 stretch rule. */
const MAX_STRETCH_TO = 60;
const SHORTEN_BELOW_RATE = 0.6;
const LENGTHEN_ABOVE_RATE = 0.85;
const ALT_LENGTH_MIN_RATE = 0.75;
/** Best window must beat the rest by this many points to be worth claiming. */
const CLEAR_WINDOW_MARGIN = 10;

export type FocusSessionSample = {
  startedAt: Date;
  plannedMinutes: number;
  actualMinutes: number | null;
  completed: boolean;
};

export type LengthAdvice = 'longer' | 'shorter' | 'keep';

export type FocusInsights = {
  /** e.g. "9–11am" */
  bestWindow: string;
  bestWindowStartHour: number;
  /** % of sessions finished inside the best window. */
  bestWindowRate: number;
  /** % finished outside it (null when every session is inside). */
  otherWindowRate: number | null;
  bestWindowSessions: number;
  /** False when completion is flat across the day — don't claim a window. */
  windowIsClear: boolean;
  currentLength: number;
  recommendedLength: number;
  /** Absolute minutes between current and recommended. */
  lengthDelta: number;
  lengthAdvice: LengthAdvice;
  /** % of meaningful sessions completed. */
  completionRate: number;
  sessionsAnalyzed: number;
  /** Median minute an unfinished session at the current length was stopped. */
  quitMinute: number | null;
};

type Bucket = { n: number; done: number; focusMinutes: number };

function hourInTz(date: Date, tz: string): number {
  const zone = normalizeTimezone(tz);
  return Number(format(toZonedTime(date, zone), 'H', { timeZone: zone }));
}

function pct(done: number, n: number): number {
  return n > 0 ? Math.round((done / n) * 100) : 0;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function roundTo5(n: number): number {
  return Math.round(n / 5) * 5;
}

function hourLabel(hour: number): { num: number; suffix: 'am' | 'pm' } {
  const h = ((hour % 24) + 24) % 24;
  return { num: h % 12 === 0 ? 12 : h % 12, suffix: h < 12 ? 'am' : 'pm' };
}

/** 9 → "9–11am", 11 → "11am–1pm", 22 → "10pm–12am". */
export function formatHourWindow(start: number, hours = WINDOW_HOURS): string {
  const a = hourLabel(start);
  const b = hourLabel(start + hours);
  return a.suffix === b.suffix
    ? `${a.num}–${b.num}${b.suffix}`
    : `${a.num}${a.suffix}–${b.num}${b.suffix}`;
}

export function isMeaningfulSession(s: FocusSessionSample): boolean {
  if (s.plannedMinutes < MIN_PLANNED_MINUTES) return false;
  if (s.completed) return true;
  return (s.actualMinutes ?? 0) >= FALSE_START_MINUTES;
}

function focusMinutes(s: FocusSessionSample): number {
  return s.completed ? s.plannedMinutes : (s.actualMinutes ?? 0);
}

function bestWindow(
  sessions: FocusSessionSample[],
  tz: string,
): { start: number; inside: Bucket; outside: Bucket } | null {
  const byHour: Bucket[] = Array.from({ length: 24 }, () => ({
    n: 0,
    done: 0,
    focusMinutes: 0,
  }));
  for (const s of sessions) {
    const b = byHour[hourInTz(s.startedAt, tz)];
    b.n += 1;
    b.done += s.completed ? 1 : 0;
    b.focusMinutes += focusMinutes(s);
  }

  const minN = Math.max(
    MIN_WINDOW_SESSIONS,
    Math.ceil(sessions.length * MIN_WINDOW_SHARE),
  );
  let best: { start: number; score: number; inside: Bucket } | null = null;
  for (let start = 0; start < 24; start++) {
    const inside: Bucket = { n: 0, done: 0, focusMinutes: 0 };
    for (let k = 0; k < WINDOW_HOURS; k++) {
      const b = byHour[(start + k) % 24];
      inside.n += b.n;
      inside.done += b.done;
      inside.focusMinutes += b.focusMinutes;
    }
    if (inside.n < minN) continue;
    // "Ideal" = where you finish, not where you merely start. Smoothed so
    // 3/3 doesn't beat 18/20; focus minutes break ties.
    const score = (inside.done + 1) / (inside.n + 2);
    if (
      !best ||
      score > best.score ||
      (score === best.score && inside.focusMinutes > best.inside.focusMinutes)
    ) {
      best = { start, score, inside };
    }
  }
  if (!best) return null;

  const total = byHour.reduce(
    (acc, b) => ({
      n: acc.n + b.n,
      done: acc.done + b.done,
      focusMinutes: acc.focusMinutes + b.focusMinutes,
    }),
    { n: 0, done: 0, focusMinutes: 0 },
  );
  return {
    start: best.start,
    inside: best.inside,
    outside: {
      n: total.n - best.inside.n,
      done: total.done - best.inside.done,
      focusMinutes: total.focusMinutes - best.inside.focusMinutes,
    },
  };
}

/** Most-used planned length among recent sessions (ties → most recent). */
function currentLengthOf(sessions: FocusSessionSample[]): number {
  const recent = [...sessions]
    .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
    .slice(0, 10);
  const counts = new Map<number, number>();
  for (const s of recent) {
    counts.set(s.plannedMinutes, (counts.get(s.plannedMinutes) ?? 0) + 1);
  }
  let pick = recent[0].plannedMinutes;
  for (const s of recent) {
    if ((counts.get(s.plannedMinutes) ?? 0) > (counts.get(pick) ?? 0)) {
      pick = s.plannedMinutes;
    }
  }
  return pick;
}

function recommendLength(sessions: FocusSessionSample[]): {
  current: number;
  recommended: number;
  advice: LengthAdvice;
  quitMinute: number | null;
} {
  const current = currentLengthOf(sessions);
  const byLength = new Map<number, Bucket>();
  for (const s of sessions) {
    const b = byLength.get(s.plannedMinutes) ?? {
      n: 0,
      done: 0,
      focusMinutes: 0,
    };
    b.n += 1;
    b.done += s.completed ? 1 : 0;
    byLength.set(s.plannedMinutes, b);
  }

  const atCurrent = byLength.get(current)!;
  const quitMinute = median(
    sessions
      .filter((s) => s.plannedMinutes === current && !s.completed)
      .map((s) => s.actualMinutes ?? 0),
  );
  const keep = {
    current,
    recommended: current,
    advice: 'keep' as const,
    quitMinute,
  };
  if (atCurrent.n < MIN_LENGTH_SESSIONS) return keep;

  const rate = atCurrent.done / atCurrent.n;

  if (rate < SHORTEN_BELOW_RATE && quitMinute != null) {
    // Land just under where focus usually breaks.
    const target = Math.min(
      current - 5,
      Math.max(MIN_RECOMMENDED, roundTo5(quitMinute)),
    );
    if (target >= MIN_RECOMMENDED && target < current) {
      return { current, recommended: target, advice: 'shorter', quitMinute };
    }
    return keep;
  }

  if (rate >= LENGTHEN_ABOVE_RATE) {
    // Prefer a longer length they've already proven they can finish.
    let proven: number | null = null;
    for (const [len, b] of byLength) {
      if (
        len > current &&
        len <= current + 15 &&
        b.n >= MIN_WINDOW_SESSIONS &&
        b.done / b.n >= ALT_LENGTH_MIN_RATE &&
        (proven == null || len > proven)
      ) {
        proven = len;
      }
    }
    if (proven != null) {
      return { current, recommended: proven, advice: 'longer', quitMinute };
    }
    if (current + 5 <= MAX_STRETCH_TO) {
      return {
        current,
        recommended: current + 5,
        advice: 'longer',
        quitMinute,
      };
    }
  }

  return keep;
}

export function computeFocusInsights(
  samples: FocusSessionSample[],
  tz: string,
): FocusInsights | null {
  const sessions = samples.filter(isMeaningfulSession);
  if (sessions.length < MIN_INSIGHT_SESSIONS) return null;

  const window = bestWindow(sessions, tz);
  if (!window) return null;

  const length = recommendLength(sessions);
  const done = sessions.filter((s) => s.completed).length;
  const bestWindowRate = pct(window.inside.done, window.inside.n);
  const otherWindowRate =
    window.outside.n > 0 ? pct(window.outside.done, window.outside.n) : null;

  return {
    bestWindow: formatHourWindow(window.start),
    bestWindowStartHour: window.start,
    bestWindowRate,
    otherWindowRate,
    bestWindowSessions: window.inside.n,
    windowIsClear:
      otherWindowRate == null ||
      bestWindowRate - otherWindowRate >= CLEAR_WINDOW_MARGIN,
    currentLength: length.current,
    recommendedLength: length.recommended,
    lengthDelta: Math.abs(length.recommended - length.current),
    lengthAdvice: length.advice,
    completionRate: pct(done, sessions.length),
    sessionsAnalyzed: sessions.length,
    quitMinute: length.quitMinute,
  };
}
