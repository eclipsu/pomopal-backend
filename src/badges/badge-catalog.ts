/**
 * Every badge Pomopal can show, in display order. Names and art live in the
 * frontend; the server only decides who has what.
 */
export const BADGE_KEYS = [
  'maintainer',
  'max',
  'geeked',
  'bug_hunter',
  'day_one',
] as const;
export type BadgeKey = (typeof BADGE_KEYS)[number];

/** Badges an admin can hand out or take away. */
export const GRANTABLE_BADGES = ['bug_hunter', 'max'] as const;
export type GrantableBadge = (typeof GRANTABLE_BADGES)[number];

/** Day One: account created before this instant. */
export const DAY_ONE_CUTOFF = new Date('2026-01-01T00:00:00Z');

/** Geeked: at least this many focus minutes on a single day. */
export const GEEKED_MINUTES = 8 * 60;

export interface BadgeDto {
  key: BadgeKey;
  /** Weeks at #1 for max, 8-hour days for geeked. Omitted when 1. */
  count?: number;
}

export interface BadgeFacts {
  role?: string | null;
  createdAt?: Date | string | null;
  /** Rows from user_badges for this user. */
  stored: { badge: string; count: number }[];
  /** Number of days with GEEKED_MINUTES or more. */
  geekedDays: number;
}

/** Pure: turn what we know about a user into an ordered badge list. */
export function badgesFor(facts: BadgeFacts): BadgeDto[] {
  const have = new Map<BadgeKey, number>();

  if (facts.role === 'admin') have.set('maintainer', 1);

  for (const row of facts.stored) {
    if ((BADGE_KEYS as readonly string[]).includes(row.badge)) {
      have.set(row.badge as BadgeKey, Math.max(1, row.count || 1));
    }
  }

  if (facts.geekedDays > 0) have.set('geeked', facts.geekedDays);

  const created = facts.createdAt ? new Date(facts.createdAt) : null;
  if (created && !Number.isNaN(created.getTime()) && created < DAY_ONE_CUTOFF) {
    have.set('day_one', 1);
  }

  return BADGE_KEYS.filter((k) => have.has(k)).map((key) => {
    const count = have.get(key)!;
    return count > 1 ? { key, count } : { key };
  });
}

/** Monday (UTC, YYYY-MM-DD) of the week before the one containing `now`. */
export function previousWeekStart(now: Date = new Date()): string {
  const d = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const sinceMonday = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - sinceMonday - 7);
  return d.toISOString().slice(0, 10);
}
