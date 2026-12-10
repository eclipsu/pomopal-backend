import { NotificationType } from '../entities/notification.entity';

export type PrefKey =
  | 'streak_updates'
  | 'streak_nudges'
  | 'pause_nudges'
  | 'inactive_reminders'
  | 'product_announcements'
  | 'goal_updates'
  | 'league_updates';

export type NotificationPolicy = {
  pref: PrefKey;
  /** When false, create in-app only (never enqueue email). */
  email: boolean;
};

/** Central gate for prefs + email eligibility. */
export const NOTIFICATION_POLICY: Record<NotificationType, NotificationPolicy> =
  {
    announcement: { pref: 'product_announcements', email: true },
    streak_update: { pref: 'streak_updates', email: true },
    streak_at_risk: { pref: 'streak_nudges', email: true },
    streak_milestone: { pref: 'streak_updates', email: true },
    daily_nudge: { pref: 'streak_nudges', email: true },
    comeback: { pref: 'inactive_reminders', email: true },
    focus_complete: { pref: 'goal_updates', email: false },
    focus_paused: { pref: 'pause_nudges', email: false },
    daily_goal: { pref: 'goal_updates', email: false },
    focus_milestone: { pref: 'goal_updates', email: true },
    weekly_rank: { pref: 'league_updates', email: true },
    rank_passed: { pref: 'league_updates', email: false },
    global_top: { pref: 'league_updates', email: true },
    focus_insights: { pref: 'goal_updates', email: true },
    winback: { pref: 'inactive_reminders', email: true },
  };

/**
 * Scheduled emails sent while the user is away. These count toward the
 * engagement caps and the "did they come back within 4h" tracking.
 * Activity-triggered emails (milestones, top 5) aren't tracked — the user
 * was just active.
 */
export const TRACKED_RETENTION_TYPES = new Set<NotificationType>([
  'streak_update',
  'streak_at_risk',
  'daily_nudge',
  'comeback',
  'weekly_rank',
  'focus_insights',
]);

export function policyFor(type: NotificationType): NotificationPolicy {
  return NOTIFICATION_POLICY[type];
}
