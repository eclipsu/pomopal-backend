import { badgesFor, previousWeekStart } from './badge-catalog';

const base = { stored: [], geekedDays: 0 };

describe('badgesFor', () => {
  it('gives nothing to a new user', () => {
    expect(badgesFor({ ...base, createdAt: '2026-06-01T00:00:00Z' })).toEqual(
      [],
    );
  });

  it('computes Day One from the join date', () => {
    expect(badgesFor({ ...base, createdAt: '2025-12-31T23:59:59Z' })).toEqual([
      { key: 'day_one' },
    ]);
    expect(badgesFor({ ...base, createdAt: '2026-01-01T00:00:00Z' })).toEqual(
      [],
    );
  });

  it('orders badges and carries counts', () => {
    expect(
      badgesFor({
        role: 'admin',
        createdAt: '2024-03-01',
        stored: [
          { badge: 'bug_hunter', count: 1 },
          { badge: 'max', count: 3 },
          { badge: 'retired_badge', count: 1 },
        ],
        geekedDays: 2,
      }),
    ).toEqual([
      { key: 'maintainer' },
      { key: 'max', count: 3 },
      { key: 'geeked', count: 2 },
      { key: 'bug_hunter' },
      { key: 'day_one' },
    ]);
  });
});

describe('previousWeekStart', () => {
  it('returns last Monday-week for any day this week', () => {
    // Wed 2026-12-09 → week of Mon 2026-11-30
    expect(previousWeekStart(new Date('2026-12-09T12:00:00Z'))).toBe(
      '2026-11-30',
    );
    // Mon 2026-12-07 00:15 → still last week
    expect(previousWeekStart(new Date('2026-12-07T00:15:00Z'))).toBe(
      '2026-11-30',
    );
    // Sun 2026-12-13 → week of Mon 2026-11-30
    expect(previousWeekStart(new Date('2026-12-13T23:00:00Z'))).toBe(
      '2026-11-30',
    );
  });
});
