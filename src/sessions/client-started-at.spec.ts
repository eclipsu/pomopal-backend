import { clientStartedAt } from './client-started-at';

describe('clientStartedAt', () => {
  const now = Date.now();

  it('defaults to now when missing or invalid', () => {
    expect(
      Math.abs(clientStartedAt(undefined, 25).getTime() - now),
    ).toBeLessThan(1000);
    expect(Math.abs(clientStartedAt('nope', 25).getTime() - now)).toBeLessThan(
      1000,
    );
  });

  it('keeps a recent client time', () => {
    const t = new Date(now - 3_000).toISOString();
    expect(clientStartedAt(t, 25).toISOString()).toBe(t);
  });

  it('clamps future times to now', () => {
    const t = new Date(now + 60_000).toISOString();
    expect(clientStartedAt(t, 25).getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('clamps very old times', () => {
    const t = new Date(now - 7 * 86400_000).toISOString();
    const earliest = Date.now() - (25 * 60_000 + 24 * 3600_000);
    expect(clientStartedAt(t, 25).getTime()).toBeGreaterThanOrEqual(
      earliest - 1000,
    );
  });
});
