export const STATUS_DURATIONS = ['1h', '12h', '24h', 'forever'] as const;
export type StatusDuration = (typeof STATUS_DURATIONS)[number];

const DURATION_MS: Record<Exclude<StatusDuration, 'forever'>, number> = {
  '1h': 60 * 60 * 1000,
  '12h': 12 * 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
};

export interface ProfileStatus {
  text: string;
  emoji: string | null;
  /** ISO timestamp, or null when the status never expires. */
  expires_at: string | null;
}

export function statusExpiry(
  duration: StatusDuration,
  now: Date = new Date(),
): Date | null {
  if (duration === 'forever') return null;
  return new Date(now.getTime() + DURATION_MS[duration]);
}

/** The user's status if one is set and not yet expired, else null. */
export function activeStatus(
  user: {
    status_text?: string | null;
    status_emoji?: string | null;
    status_expires_at?: Date | string | null;
  },
  now: Date = new Date(),
): ProfileStatus | null {
  const text = user.status_text?.trim();
  if (!text) return null;
  const expires = user.status_expires_at
    ? new Date(user.status_expires_at)
    : null;
  if (expires && expires.getTime() <= now.getTime()) return null;
  return {
    text,
    emoji: user.status_emoji?.trim() || null,
    expires_at: expires ? expires.toISOString() : null,
  };
}
