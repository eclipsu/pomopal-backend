import { createHash } from 'crypto';

/**
 * Human-feeling send times. Instead of "everyone at 10:00", each user gets a
 * pseudo-random minute inside a window, re-rolled every day. Deterministic per
 * (user, check, day) so every scan tick agrees on the slot without storing it.
 */

/** Local minutes since midnight, [start, end). */
export type SendWindow = { start: number; end: number };

/** Scan cadence; the cron runs this often. */
export const SCAN_EVERY_MINUTES = 10;
/** A slot stays open this long so a missed tick or restart doesn't drop it. */
export const SLOT_CATCH_UP_MINUTES = 30;

const hm = (h: number, m = 0) => h * 60 + m;

export const SEND_WINDOWS = {
  streak_at_risk: { start: hm(18, 30), end: hm(21) },
  streak_last_call: { start: hm(20, 30), end: hm(22, 30) },
  comeback: { start: hm(11), end: hm(19) },
  streak_update: { start: hm(9), end: hm(12) },
  weekly_rank: { start: hm(8, 30), end: hm(11, 30) },
  focus_insights: { start: hm(10), end: hm(13) },
  winback: { start: hm(10), end: hm(20) },
} as const satisfies Record<string, SendWindow>;

/** Nudge lands in the 45 minutes before → 15 after their usual focus hour. */
export function nudgeWindow(preferredHour: number): SendWindow {
  const center = hm(preferredHour);
  return {
    start: Math.max(0, center - 45),
    end: Math.min(hm(24) - SLOT_CATCH_UP_MINUTES, center + 15),
  };
}

export function slotMinute(key: string, window: SendWindow): number {
  const span = Math.max(1, window.end - window.start);
  const n = parseInt(
    createHash('sha256').update(key).digest('hex').slice(0, 8),
    16,
  );
  return window.start + (n % span);
}

export function isSlotOpen(
  nowMinute: number,
  userId: string,
  check: string,
  today: string,
  window: SendWindow,
): boolean {
  const slot = slotMinute(`${userId}:${check}:${today}`, window);
  return nowMinute >= slot && nowMinute < slot + SLOT_CATCH_UP_MINUTES;
}
