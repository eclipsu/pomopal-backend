/**
 * Spam-proof email engagement state machine (pure — no DB).
 *
 *   active ──2 unanswered retention emails──▶ suppressed ──day 30 email──▶ gone
 *     ▲                                            │                        │
 *     └──────────── any activity (app open, login, pomodoro) ───────────────┘
 *
 * "Answered" = user was active within RESPONSE_WINDOW of the email.
 * Suppressed users only get win-back emails on WINBACK_DAYS after suppression.
 */

export type EngagementState = 'active' | 'suppressed' | 'gone';

export type EngagementSnapshot = {
  state: EngagementState;
  unansweredCount: number;
  /** Last retention email still waiting on a response. */
  pendingEmailAt: Date | null;
  suppressedAt: Date | null;
  /** How many win-back emails have gone out this suppression. */
  winbackStep: number;
  /** Every tracked email in the last 7 days (caps + spacing). */
  recentEmailAt: Date[];
};

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export const RESPONSE_WINDOW_MS = 4 * HOUR;
export const UNANSWERED_TO_SUPPRESS = 2;
export const WINBACK_DAYS = [3, 6, 9, 15, 30] as const;
/** No activity for this long before we ever tracked them → already gone. */
export const GONE_AFTER_DAYS = 30;

/** Normal retention emails: at most one per ~day, four per week. */
export const MIN_GAP_MS = 20 * HOUR;
export const WEEKLY_CAP = 4;
/** Urgent (streak dies tonight) may follow a normal email after this gap. */
export const URGENT_MIN_GAP_MS = RESPONSE_WINDOW_MS;

export function freshSnapshot(): EngagementSnapshot {
  return {
    state: 'active',
    unansweredCount: 0,
    pendingEmailAt: null,
    suppressedAt: null,
    winbackStep: 0,
    recentEmailAt: [],
  };
}

/** First time we see a user: long-inactive people start out gone. */
export function initialSnapshot(
  lastActivityAt: Date | null,
  now: Date,
): EngagementSnapshot {
  const snap = freshSnapshot();
  if (
    lastActivityAt &&
    now.getTime() - lastActivityAt.getTime() > GONE_AFTER_DAYS * DAY
  ) {
    return { ...snap, state: 'gone', suppressedAt: now };
  }
  return snap;
}

function lastEmailAt(s: EngagementSnapshot): Date | null {
  if (!s.recentEmailAt.length) return null;
  return new Date(Math.max(...s.recentEmailAt.map((d) => d.getTime())));
}

function pruneRecent(dates: Date[], now: Date): Date[] {
  return dates.filter((d) => now.getTime() - d.getTime() < 7 * DAY);
}

/**
 * Fold in the latest activity and elapsed time. Call on every activity
 * (so in-window responses are caught immediately) and before every send
 * (so expired windows count as unanswered).
 */
export function reconcile(
  s: EngagementSnapshot,
  activityAt: Date | null,
  now: Date,
): EngagementSnapshot {
  // Coming back from suppressed/gone resets everything.
  if (
    s.state !== 'active' &&
    activityAt &&
    (!s.suppressedAt || activityAt > s.suppressedAt)
  ) {
    return { ...freshSnapshot(), recentEmailAt: s.recentEmailAt };
  }

  if (s.state !== 'active' || !s.pendingEmailAt) return s;

  const sentAt = s.pendingEmailAt.getTime();
  const deadline = sentAt + RESPONSE_WINDOW_MS;
  const t = activityAt?.getTime();

  if (t != null && t >= sentAt && t <= deadline) {
    return { ...s, unansweredCount: 0, pendingEmailAt: null };
  }

  if (now.getTime() > deadline) {
    const unansweredCount = s.unansweredCount + 1;
    if (unansweredCount >= UNANSWERED_TO_SUPPRESS) {
      return {
        ...s,
        state: 'suppressed',
        unansweredCount,
        pendingEmailAt: null,
        suppressedAt: now,
        winbackStep: 0,
      };
    }
    return { ...s, unansweredCount, pendingEmailAt: null };
  }

  return s;
}

export type GateResult =
  | { ok: true }
  | { ok: false; reason: 'suppressed' | 'gone' | 'too_soon' | 'weekly_cap' };

export function canSendRetention(
  s: EngagementSnapshot,
  now: Date,
  urgent = false,
): GateResult {
  if (s.state === 'gone') return { ok: false, reason: 'gone' };
  if (s.state === 'suppressed') return { ok: false, reason: 'suppressed' };

  const last = lastEmailAt(s);
  const gap = urgent ? URGENT_MIN_GAP_MS : MIN_GAP_MS;
  if (last && now.getTime() - last.getTime() < gap) {
    return { ok: false, reason: 'too_soon' };
  }
  if (!urgent && pruneRecent(s.recentEmailAt, now).length >= WEEKLY_CAP) {
    return { ok: false, reason: 'weekly_cap' };
  }
  return { ok: true };
}

export function afterRetentionEmail(
  s: EngagementSnapshot,
  now: Date,
): EngagementSnapshot {
  return {
    ...s,
    pendingEmailAt: now,
    recentEmailAt: [...pruneRecent(s.recentEmailAt, now), now],
  };
}

/** Win-back day (3, 6, …) due now, or null. */
export function winbackDue(s: EngagementSnapshot, now: Date): number | null {
  if (s.state !== 'suppressed' || !s.suppressedAt) return null;
  const day = WINBACK_DAYS[s.winbackStep];
  if (day === undefined) return null;
  // Catch-up after downtime still spaces win-backs out.
  const last = lastEmailAt(s);
  if (last && now.getTime() - last.getTime() < MIN_GAP_MS) return null;
  const elapsedDays = (now.getTime() - s.suppressedAt.getTime()) / DAY;
  return elapsedDays >= day ? day : null;
}

export function afterWinbackEmail(
  s: EngagementSnapshot,
  now: Date,
): EngagementSnapshot {
  const winbackStep = s.winbackStep + 1;
  return {
    ...s,
    winbackStep,
    state: winbackStep >= WINBACK_DAYS.length ? 'gone' : s.state,
    recentEmailAt: [...pruneRecent(s.recentEmailAt, now), now],
  };
}
