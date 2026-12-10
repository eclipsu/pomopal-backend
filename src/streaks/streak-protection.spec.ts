import {
  ActivityState,
  applyActivity,
  checkRepair,
  effectiveGap,
  FREEZE_EARN_EVERY,
  MAX_FREEZES,
  streakStatus,
} from './streak-protection';

const base: ActivityState = {
  current_streak: 10,
  longest_streak: 10,
  freezes: 0,
  freeze_progress: 0,
  last_active_date: '2026-10-01',
};

describe('effectiveGap', () => {
  it('skips paused days', () => {
    const pauses = [{ start_date: '2026-10-03', end_date: '2026-10-06' }];
    expect(effectiveGap('2026-10-01', '2026-10-08', [])).toBe(7);
    expect(effectiveGap('2026-10-01', '2026-10-08', pauses)).toBe(3);
  });
});

describe('applyActivity', () => {
  it('continues within grace without spending freezes', () => {
    const r = applyActivity({ ...base, freezes: 1 }, '2026-10-03', []);
    expect(r.current_streak).toBe(11);
    expect(r.freezes).toBe(1);
  });

  it('spends freezes for days beyond grace and records frozen days', () => {
    const r = applyActivity({ ...base, freezes: 2 }, '2026-10-05', []);
    expect(r.current_streak).toBe(11);
    expect(r.freezesSpent).toBe(2);
    expect(r.freezes).toBe(0);
    expect(r.frozen).toEqual(['2026-10-03', '2026-10-04']);
  });

  it('resets and records a recent loss when freezes are not enough', () => {
    const r = applyActivity({ ...base, freezes: 1 }, '2026-10-06', []);
    expect(r.current_streak).toBe(1);
    expect(r.lost).toBe(10);
    expect(r.freezes).toBe(1);
  });

  it('does not record an old loss as repairable', () => {
    const r = applyActivity(base, '2026-12-01', []);
    expect(r.current_streak).toBe(1);
    expect(r.lost).toBe(0);
  });

  it('treats an outage pause as if no days were missed', () => {
    const pauses = [{ start_date: '2026-10-02', end_date: '2026-10-09' }];
    const r = applyActivity(base, '2026-10-10', pauses);
    expect(r.current_streak).toBe(11);
    expect(r.freezesSpent).toBe(0);
  });

  it('earns a freeze every FREEZE_EARN_EVERY active days, capped', () => {
    let s: ActivityState = { ...base, freeze_progress: 0 };
    for (let i = 0; i < FREEZE_EARN_EVERY * (MAX_FREEZES + 2); i++) {
      s = applyActivity(s, `2026-11-${String(i + 1).padStart(2, '0')}`, []);
    }
    expect(s.freezes).toBe(MAX_FREEZES);
  });

  it('ignores repeat activity on the same day', () => {
    const r = applyActivity(base, '2026-10-01', []);
    expect(r.current_streak).toBe(10);
    expect(r.freeze_progress).toBe(0);
  });
});

describe('streakStatus', () => {
  it('extends the at-risk window by held freezes', () => {
    expect(streakStatus(10, '2026-10-01', 0, '2026-10-04', []).status).toBe(
      'broken',
    );
    const s = streakStatus(10, '2026-10-01', 2, '2026-10-04', []);
    expect(s.status).toBe('at_risk');
    expect(s.days_remaining).toBe(1);
    expect(s.freezes_pending).toBe(1);
  });
});

describe('checkRepair', () => {
  const repair = {
    current_streak: 10,
    last_active_date: '2026-10-01',
    freezes: 0,
    lost_streak: 0,
    lost_on: null,
    last_repair_on: null,
  };

  it('repairs a recently broken streak', () => {
    expect(checkRepair(repair, '2026-10-05', [])).toEqual({
      repairable: true,
      mode: 'broken',
      streak: 10,
    });
  });

  it('refuses a streak broken long ago', () => {
    expect(checkRepair(repair, '2026-10-20', []).repairable).toBe(false);
  });

  it('repairs a lost streak after the user restarted', () => {
    const r = checkRepair(
      {
        ...repair,
        current_streak: 2,
        last_active_date: '2026-10-07',
        lost_streak: 10,
        lost_on: '2026-10-06',
      },
      '2026-10-07',
      [],
    );
    expect(r).toEqual({ repairable: true, mode: 'lost', streak: 12 });
  });

  it('enforces the monthly cooldown', () => {
    const r = checkRepair(
      { ...repair, last_repair_on: '2026-09-20' },
      '2026-10-05',
      [],
    );
    expect(r).toMatchObject({ repairable: false, available_on: '2026-10-20' });
  });
});
