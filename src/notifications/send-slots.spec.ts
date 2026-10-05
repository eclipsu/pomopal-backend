import {
  isSlotOpen,
  nudgeWindow,
  SCAN_EVERY_MINUTES,
  SEND_WINDOWS,
  slotMinute,
} from './send-slots';

describe('send slots', () => {
  const w = SEND_WINDOWS.comeback;

  it('stays inside the window', () => {
    for (let i = 0; i < 200; i++) {
      const m = slotMinute(`user-${i}:comeback:2026-10-05`, w);
      expect(m).toBeGreaterThanOrEqual(w.start);
      expect(m).toBeLessThan(w.end);
    }
  });

  it('is stable for a user/day but varies across days and users', () => {
    const a = slotMinute('u1:comeback:2026-10-05', w);
    expect(slotMinute('u1:comeback:2026-10-05', w)).toBe(a);

    const days = new Set(
      Array.from({ length: 14 }, (_, d) =>
        slotMinute(`u1:comeback:2026-10-${String(d + 1).padStart(2, '0')}`, w),
      ),
    );
    expect(days.size).toBeGreaterThan(10);

    const users = new Set(
      Array.from({ length: 50 }, (_, i) =>
        slotMinute(`u${i}:comeback:2026-10-05`, w),
      ),
    );
    expect(users.size).toBeGreaterThan(40);
  });

  it('opens on exactly the ticks within the catch-up period', () => {
    let opened = 0;
    for (let m = 0; m < 24 * 60; m += SCAN_EVERY_MINUTES) {
      if (isSlotOpen(m, 'u1', 'comeback', '2026-10-05', w)) opened += 1;
    }
    expect(opened).toBe(3);
  });

  it('anchors the nudge around the usual focus hour', () => {
    expect(nudgeWindow(17)).toEqual({ start: 16 * 60 + 15, end: 17 * 60 + 15 });
    expect(nudgeWindow(0).start).toBe(0);
    expect(nudgeWindow(23).end).toBeLessThanOrEqual(24 * 60);
  });
});
