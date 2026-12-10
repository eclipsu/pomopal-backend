/**
 * Streak protection rules (pure — no DB).
 *
 *   grace   — STREAK_GRACE_DAYS of calendar gap always allowed (miss 1 day free).
 *   freezes — earned 1 per FREEZE_EARN_EVERY active days (max MAX_FREEZES);
 *             each freeze covers one extra missed day, spent automatically.
 *   pauses  — admin date ranges (e.g. outages) that never count as missed.
 *   repair  — once per REPAIR_COOLDOWN_DAYS, within REPAIR_WINDOW_DAYS of a break.
 */
import { daysBetweenYmd } from '../common/time';
import { STREAK_GRACE_DAYS } from './streak.constants';

export const MAX_FREEZES = 2;
export const FREEZE_EARN_EVERY = 5;
export const REPAIR_WINDOW_DAYS = 3;
export const REPAIR_COOLDOWN_DAYS = 30;

export type StreakPauseRange = { start_date: string; end_date: string };

export function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function isPausedDay(day: string, pauses: StreakPauseRange[]): boolean {
  return pauses.some((p) => day >= p.start_date && day <= p.end_date);
}

/** Calendar gap from lastActive to `to`, not counting paused days in (lastActive, to]. */
export function effectiveGap(
  lastActive: string,
  to: string,
  pauses: StreakPauseRange[],
): number {
  const gap = daysBetweenYmd(lastActive, to);
  if (gap <= 0 || !pauses.length) return gap;
  let paused = 0;
  for (let i = 1; i <= gap; i++) {
    if (isPausedDay(addDaysYmd(lastActive, i), pauses)) paused += 1;
  }
  return gap - paused;
}

/** Days the streak survives without activity: grace plus held freezes. */
export function allowance(freezes: number): number {
  return STREAK_GRACE_DAYS + Math.max(0, freezes);
}

/** Freezes that would be spent if the user focused with this effective gap. */
export function freezesNeeded(gap: number): number {
  return Math.max(0, gap - STREAK_GRACE_DAYS);
}

/**
 * Unpaused missed days the freezes covered, given lastActive and the day of
 * the next activity. Missed days are (lastActive, activeDay); grace covers the
 * first (STREAK_GRACE_DAYS - 1), freezes cover the rest.
 */
export function frozenDays(
  lastActive: string,
  activeDay: string,
  spent: number,
  pauses: StreakPauseRange[],
): string[] {
  if (spent <= 0) return [];
  const missed: string[] = [];
  const gap = daysBetweenYmd(lastActive, activeDay);
  for (let i = 1; i < gap; i++) {
    const day = addDaysYmd(lastActive, i);
    if (!isPausedDay(day, pauses)) missed.push(day);
  }
  return missed.slice(-spent);
}

export type ActivityState = {
  current_streak: number;
  longest_streak: number;
  freezes: number;
  freeze_progress: number;
  last_active_date: string | null;
};

export type ActivityResult = ActivityState & {
  freezesSpent: number;
  frozen: string[];
  /** Streak count lost by this activity resetting the streak (0 if none). */
  lost: number;
};

/** Apply one new active day to the streak. */
export function applyActivity(
  state: ActivityState,
  day: string,
  pauses: StreakPauseRange[],
): ActivityResult {
  const next: ActivityResult = {
    ...state,
    freezesSpent: 0,
    frozen: [],
    lost: 0,
  };

  if (state.last_active_date && state.last_active_date >= day) return next;

  if (!state.last_active_date || state.current_streak <= 0) {
    next.current_streak = 1;
  } else {
    const gap = effectiveGap(state.last_active_date, day, pauses);
    const need = freezesNeeded(gap);
    if (need === 0) {
      next.current_streak += 1;
    } else if (need <= state.freezes) {
      next.freezes -= need;
      next.freezesSpent = need;
      next.frozen = frozenDays(state.last_active_date, day, need, pauses);
      next.current_streak += 1;
    } else {
      // Only recent breaks stay repairable after the user restarts.
      const overdue = gap - allowance(state.freezes);
      if (overdue <= REPAIR_WINDOW_DAYS) next.lost = state.current_streak;
      next.current_streak = 1;
    }
  }

  next.freeze_progress += 1;
  if (next.freeze_progress >= FREEZE_EARN_EVERY) {
    next.freeze_progress = 0;
    next.freezes = Math.min(MAX_FREEZES, next.freezes + 1);
  }
  next.longest_streak = Math.max(next.longest_streak, next.current_streak);
  next.last_active_date = day;
  return next;
}

export type StreakStatus = 'none' | 'active' | 'at_risk' | 'broken';

export type StatusResult = {
  status: StreakStatus;
  gap: number;
  /** Days left before the streak breaks (0 = must focus today). */
  days_remaining: number;
  /** Freezes that will be spent if the user focuses today. */
  freezes_pending: number;
};

export function streakStatus(
  current: number,
  lastActive: string | null,
  freezes: number,
  today: string,
  pauses: StreakPauseRange[],
): StatusResult {
  if (!lastActive || current <= 0) {
    return { status: 'none', gap: 0, days_remaining: 0, freezes_pending: 0 };
  }
  const gap = effectiveGap(lastActive, today, pauses);
  const limit = allowance(freezes);
  if (gap <= 0) {
    return {
      status: 'active',
      gap: 0,
      days_remaining: limit,
      freezes_pending: 0,
    };
  }
  if (gap <= limit) {
    return {
      status: 'at_risk',
      gap,
      days_remaining: limit - gap,
      freezes_pending: freezesNeeded(gap),
    };
  }
  return { status: 'broken', gap, days_remaining: 0, freezes_pending: 0 };
}

export type RepairState = {
  current_streak: number;
  last_active_date: string | null;
  freezes: number;
  lost_streak: number;
  lost_on: string | null;
  last_repair_on: string | null;
};

export type RepairCheck =
  | { repairable: true; mode: 'broken' | 'lost'; streak: number }
  | { repairable: false; reason: string; available_on?: string };

/**
 * Two ways to repair:
 *   broken — streak lapsed but the user hasn't focused since (count still stored).
 *   lost   — user focused after the break and restarted; lost_streak holds the old count.
 */
export function checkRepair(
  s: RepairState,
  today: string,
  pauses: StreakPauseRange[],
): RepairCheck {
  if (s.last_repair_on) {
    const since = daysBetweenYmd(s.last_repair_on, today);
    if (since < REPAIR_COOLDOWN_DAYS) {
      return {
        repairable: false,
        reason: 'You already used your repair this month',
        available_on: addDaysYmd(s.last_repair_on, REPAIR_COOLDOWN_DAYS),
      };
    }
  }

  if (s.lost_streak > 0 && s.lost_on) {
    if (daysBetweenYmd(s.lost_on, today) <= REPAIR_WINDOW_DAYS) {
      return {
        repairable: true,
        mode: 'lost',
        streak: s.lost_streak + s.current_streak,
      };
    }
  }

  const st = streakStatus(
    s.current_streak,
    s.last_active_date,
    s.freezes,
    today,
    pauses,
  );
  if (st.status === 'broken') {
    const overdue = st.gap - allowance(s.freezes);
    if (overdue <= REPAIR_WINDOW_DAYS) {
      return { repairable: true, mode: 'broken', streak: s.current_streak };
    }
    return { repairable: false, reason: 'Streak broke too long ago to repair' };
  }

  return { repairable: false, reason: 'Nothing to repair' };
}
