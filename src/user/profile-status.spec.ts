import { activeStatus, statusExpiry } from './profile-status';

describe('profile status', () => {
  const now = new Date('2026-12-01T12:00:00Z');

  it('computes expiry per duration', () => {
    expect(statusExpiry('1h', now)?.toISOString()).toBe('2026-12-01T13:00:00.000Z');
    expect(statusExpiry('12h', now)?.toISOString()).toBe('2026-12-02T00:00:00.000Z');
    expect(statusExpiry('24h', now)?.toISOString()).toBe('2026-12-02T12:00:00.000Z');
    expect(statusExpiry('forever', now)).toBeNull();
  });

  it('returns null when unset or expired', () => {
    expect(activeStatus({}, now)).toBeNull();
    expect(activeStatus({ status_text: '   ' }, now)).toBeNull();
    expect(
      activeStatus(
        { status_text: 'Studying', status_expires_at: new Date('2026-12-01T11:59:59Z') },
        now,
      ),
    ).toBeNull();
  });

  it('returns active and forever statuses', () => {
    expect(
      activeStatus(
        { status_text: 'Locked in', status_emoji: '🔒', status_expires_at: new Date('2026-12-01T13:00:00Z') },
        now,
      ),
    ).toEqual({ text: 'Locked in', emoji: '🔒', expires_at: '2026-12-01T13:00:00.000Z' });
    expect(activeStatus({ status_text: 'Studying', status_expires_at: null }, now)).toEqual({
      text: 'Studying',
      emoji: null,
      expires_at: null,
    });
  });
});
