import {
  afterRetentionEmail,
  afterWinbackEmail,
  canSendRetention,
  EngagementSnapshot,
  freshSnapshot,
  initialSnapshot,
  reconcile,
  WINBACK_DAYS,
  winbackDue,
} from './engagement-policy';

const T0 = new Date('2026-10-01T17:00:00Z');
const at = (hours: number) => new Date(T0.getTime() + hours * 3_600_000);
const day = (d: number) => at(d * 24);

function sendAndExpire(
  s: EngagementSnapshot,
  sentAt: Date,
  activityAt: Date | null,
): EngagementSnapshot {
  const sent = afterRetentionEmail(s, sentAt);
  return reconcile(
    sent,
    activityAt,
    new Date(sentAt.getTime() + 5 * 3_600_000),
  );
}

describe('reconcile', () => {
  it('counts activity inside the 4h window as a response', () => {
    const s = afterRetentionEmail(freshSnapshot(), at(0));
    const next = reconcile(s, at(3.5), at(3.5));
    expect(next.unansweredCount).toBe(0);
    expect(next.pendingEmailAt).toBeNull();
  });

  it('keeps waiting while the window is open', () => {
    const s = afterRetentionEmail(freshSnapshot(), at(0));
    expect(reconcile(s, null, at(2))).toBe(s);
  });

  it('counts activity after the window as unanswered', () => {
    const next = sendAndExpire(freshSnapshot(), at(0), at(4.5));
    expect(next.unansweredCount).toBe(1);
    expect(next.state).toBe('active');
  });

  it('suppresses after 2 unanswered emails in a row', () => {
    let s = sendAndExpire(freshSnapshot(), at(0), null);
    s = sendAndExpire(s, day(1), null);
    expect(s.state).toBe('suppressed');
    expect(s.suppressedAt).toEqual(at(29));
    expect(s.winbackStep).toBe(0);
  });

  it('a response resets the unanswered streak', () => {
    let s = sendAndExpire(freshSnapshot(), at(0), null);
    s = sendAndExpire(s, day(1), at(25));
    s = sendAndExpire(s, day(2), null);
    expect(s.state).toBe('active');
    expect(s.unansweredCount).toBe(1);
  });

  it('any activity brings suppressed or gone users back', () => {
    let s = sendAndExpire(freshSnapshot(), at(0), null);
    s = sendAndExpire(s, day(1), null);
    const back = reconcile(s, day(5), day(5));
    expect(back.state).toBe('active');
    expect(back.unansweredCount).toBe(0);

    const gone = { ...s, state: 'gone' as const };
    expect(reconcile(gone, day(60), day(60)).state).toBe('active');
  });

  it('old activity does not un-suppress', () => {
    let s = sendAndExpire(freshSnapshot(), at(0), null);
    s = sendAndExpire(s, day(1), null);
    expect(reconcile(s, at(-48), day(3)).state).toBe('suppressed');
  });
});

describe('initialSnapshot', () => {
  it('treats users inactive for 30+ days as gone', () => {
    expect(initialSnapshot(day(-31), T0).state).toBe('gone');
    expect(initialSnapshot(day(-10), T0).state).toBe('active');
    expect(initialSnapshot(null, T0).state).toBe('active');
  });
});

describe('canSendRetention', () => {
  it('blocks suppressed and gone users', () => {
    expect(
      canSendRetention({ ...freshSnapshot(), state: 'suppressed' }, T0),
    ).toEqual({ ok: false, reason: 'suppressed' });
    expect(canSendRetention({ ...freshSnapshot(), state: 'gone' }, T0)).toEqual(
      { ok: false, reason: 'gone' },
    );
  });

  it('spaces normal emails 20h apart', () => {
    const s = afterRetentionEmail(freshSnapshot(), at(0));
    expect(canSendRetention(s, at(19))).toEqual({
      ok: false,
      reason: 'too_soon',
    });
    expect(canSendRetention(s, at(21)).ok).toBe(true);
  });

  it('lets an urgent email follow after 4h', () => {
    const s = afterRetentionEmail(freshSnapshot(), at(0));
    expect(canSendRetention(s, at(3), true).ok).toBe(false);
    expect(canSendRetention(s, at(4.5), true).ok).toBe(true);
  });

  it('caps at 4 normal emails per rolling week', () => {
    let s = freshSnapshot();
    for (let d = 0; d < 4; d++) s = afterRetentionEmail(s, day(d));
    expect(canSendRetention(s, day(5))).toEqual({
      ok: false,
      reason: 'weekly_cap',
    });
    expect(canSendRetention(s, day(5), true).ok).toBe(true);
    expect(canSendRetention(s, day(7.5)).ok).toBe(true);
  });
});

describe('win-back ladder', () => {
  function suppressedAt(when: Date): EngagementSnapshot {
    return { ...freshSnapshot(), state: 'suppressed', suppressedAt: when };
  }

  it('walks day 3 → 6 → 9 → 15 → 30, then gone', () => {
    let s = suppressedAt(T0);
    const sentDays: number[] = [];
    for (let d = 0; d <= 40; d++) {
      const now = day(d);
      const due = winbackDue(s, now);
      if (due != null) {
        sentDays.push(due);
        s = afterWinbackEmail(s, now);
      }
    }
    expect(sentDays).toEqual([...WINBACK_DAYS]);
    expect(s.state).toBe('gone');
    expect(winbackDue(s, day(60))).toBeNull();
  });

  it('nothing before day 3', () => {
    expect(winbackDue(suppressedAt(T0), day(2.9))).toBeNull();
    expect(winbackDue(suppressedAt(T0), day(3))).toBe(3);
  });

  it('after downtime, overdue steps still go out at most once per ~day', () => {
    let s = suppressedAt(T0);
    s = afterWinbackEmail(s, day(20)); // day 3 sent late
    expect(winbackDue(s, day(20.5))).toBeNull();
    expect(winbackDue(s, day(21))).toBe(6);
  });

  it('only suppressed users get win-backs', () => {
    expect(winbackDue(freshSnapshot(), day(10))).toBeNull();
  });
});
