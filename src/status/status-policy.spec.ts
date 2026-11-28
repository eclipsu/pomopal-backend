import {
  downtimeGap,
  effectiveState,
  nextStreak,
  overallState,
} from './status-policy';

describe('status policy', () => {
  it('ignores a single slow probe', () => {
    expect(effectiveState('database', 'degraded', 1)).toBe('operational');
    expect(effectiveState('database', 'degraded', 2)).toBe('degraded');
  });

  it('shows one failure as degraded, a streak as down', () => {
    expect(effectiveState('database', 'down', 1)).toBe('degraded');
    expect(effectiveState('database', 'down', 2)).toBe('down');
  });

  it('never lets a non-core component show an outage', () => {
    for (const id of ['email', 'storage', 'queues']) {
      expect(effectiveState(id, 'down', 5)).toBe('degraded');
    }
    expect(effectiveState('redis', 'down', 5)).toBe('down');
  });

  it('shows problems as starting during warm-up', () => {
    expect(effectiveState('redis', 'down', 3, { warmingUp: true })).toBe(
      'starting',
    );
    expect(effectiveState('redis', 'operational', 0, { warmingUp: true })).toBe(
      'operational',
    );
  });

  it('resets the streak on a healthy probe', () => {
    expect(nextStreak('down', 2)).toBe(3);
    expect(nextStreak('operational', 7)).toBe(0);
  });

  it('rolls components up into one overall state', () => {
    expect(overallState(['operational', 'degraded', 'down'])).toBe('down');
    expect(overallState(['operational', 'starting'])).toBe('starting');
    expect(overallState(['down'], { maintenance: true })).toBe('maintenance');
    expect(overallState(['operational'])).toBe('operational');
  });

  it('detects minutes when nothing was probing', () => {
    const t = 1_000_000_000;
    expect(downtimeGap(null, t)).toBeNull();
    expect(downtimeGap(t - 90_000, t)).toBeNull(); // normal restart
    expect(downtimeGap(t - 10 * 60_000, t)).toEqual({
      from: t - 9 * 60_000,
      to: t,
      minutes: 9,
    });
  });
});
