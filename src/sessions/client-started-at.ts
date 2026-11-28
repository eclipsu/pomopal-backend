/**
 * Trust the client's start time only within reason: never in the future, and
 * never earlier than the planned length plus a day of offline slack.
 */
export function clientStartedAt(
  raw: string | undefined,
  plannedMinutes: number,
): Date {
  const now = Date.now();
  if (!raw) return new Date(now);
  const t = Date.parse(raw);
  if (!Number.isFinite(t)) return new Date(now);
  const earliest = now - (plannedMinutes * 60_000 + 24 * 3600_000);
  return new Date(Math.min(now, Math.max(earliest, t)));
}
