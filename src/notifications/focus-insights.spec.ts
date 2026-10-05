import {
  computeFocusInsights,
  formatHourWindow,
  FocusSessionSample,
} from './focus-insights';
import { isTemplateEligible } from './template-eligibility';
import { NotificationTemplate } from '../entities/notification-template.entity';

/** UTC session on 2026-09-<day> at <hour>:00. */
function session(
  day: number,
  hour: number,
  planned: number,
  completed: boolean,
  actual: number | null = completed ? planned : null,
): FocusSessionSample {
  return {
    startedAt: new Date(Date.UTC(2026, 8, day, hour)),
    plannedMinutes: planned,
    actualMinutes: actual,
    completed,
  };
}

describe('formatHourWindow', () => {
  it('formats same-meridiem and crossing windows', () => {
    expect(formatHourWindow(9)).toBe('9–11am');
    expect(formatHourWindow(11)).toBe('11am–1pm');
    expect(formatHourWindow(14)).toBe('2–4pm');
    expect(formatHourWindow(22)).toBe('10pm–12am');
    expect(formatHourWindow(0)).toBe('12–2am');
  });
});

describe('computeFocusInsights', () => {
  it('returns null with too little data', () => {
    const few = [1, 2, 3].map((d) => session(d, 9, 25, true));
    expect(computeFocusInsights(few, 'UTC')).toBeNull();
  });

  it('ignores false starts and 1-minute test timers', () => {
    const noise = [
      ...Array.from({ length: 10 }, (_, i) => session(i + 1, 9, 25, false, 2)),
      ...Array.from({ length: 10 }, (_, i) => session(i + 1, 10, 1, true)),
    ];
    expect(computeFocusInsights(noise, 'UTC')).toBeNull();
  });

  it('finds the window where sessions get finished', () => {
    const data = [
      // Mornings: finished.
      ...Array.from({ length: 6 }, (_, i) => session(i + 1, 9, 25, true)),
      ...Array.from({ length: 4 }, (_, i) => session(i + 1, 10, 25, true)),
      // Nights: abandoned mid-way.
      ...Array.from({ length: 5 }, (_, i) => session(i + 1, 22, 25, false, 12)),
    ];
    const result = computeFocusInsights(data, 'UTC')!;
    expect(result.bestWindow).toBe('9–11am');
    expect(result.bestWindowRate).toBe(100);
    expect(result.otherWindowRate).toBe(0);
  });

  it('does not claim a window when completion is flat across the day', () => {
    const data = [9, 13, 17, 21].flatMap((hour) => [
      session(1, hour, 25, true),
      session(2, hour, 25, false, 15),
      session(3, hour, 25, false, 15),
    ]);
    const result = computeFocusInsights(data, 'UTC')!;
    expect(result.windowIsClear).toBe(false);
  });

  it('respects the user timezone', () => {
    const data = Array.from({ length: 10 }, (_, i) =>
      session(i + 1, 14, 25, true),
    ); // 14:00 UTC = 10:00 New York (EDT)
    const result = computeFocusInsights(data, 'America/New_York')!;
    expect(result.bestWindowStartHour).toBeGreaterThanOrEqual(9);
    expect(result.bestWindowStartHour).toBeLessThanOrEqual(10);
  });

  it('recommends shorter sessions near where focus breaks', () => {
    const data = [
      ...Array.from({ length: 3 }, (_, i) => session(i + 1, 9, 50, true)),
      ...Array.from({ length: 7 }, (_, i) =>
        session(i + 10, 9, 50, false, 33 + i),
      ),
    ];
    const result = computeFocusInsights(data, 'UTC')!;
    expect(result.currentLength).toBe(50);
    expect(result.lengthAdvice).toBe('shorter');
    expect(result.quitMinute).toBe(36);
    expect(result.recommendedLength).toBe(35);
    expect(result.lengthDelta).toBe(15);
  });

  it('stretches by 5 minutes when nearly everything is finished', () => {
    const data = Array.from({ length: 10 }, (_, i) =>
      session(i + 1, 9, 25, true),
    );
    const result = computeFocusInsights(data, 'UTC')!;
    expect(result.lengthAdvice).toBe('longer');
    expect(result.recommendedLength).toBe(30);
  });

  it('prefers a longer length the user has already proven', () => {
    const data = [
      ...Array.from({ length: 10 }, (_, i) => session(i + 10, 9, 25, true)),
      ...Array.from({ length: 4 }, (_, i) => session(i + 1, 9, 35, true)),
    ];
    const result = computeFocusInsights(data, 'UTC')!;
    expect(result.recommendedLength).toBe(35);
  });

  it('keeps the length when completion is middling', () => {
    const data = [
      ...Array.from({ length: 7 }, (_, i) => session(i + 1, 9, 25, true)),
      ...Array.from({ length: 3 }, (_, i) => session(i + 10, 9, 25, false, 15)),
    ];
    const result = computeFocusInsights(data, 'UTC')!;
    expect(result.lengthAdvice).toBe('keep');
    expect(result.recommendedLength).toBe(25);
    expect(result.lengthDelta).toBe(0);
  });

  it('does not stretch past an hour', () => {
    const data = Array.from({ length: 10 }, (_, i) =>
      session(i + 1, 9, 60, true),
    );
    expect(computeFocusInsights(data, 'UTC')!.lengthAdvice).toBe('keep');
  });
});

describe('requiresLengthAdvice eligibility', () => {
  const template = (rules: Record<string, unknown>) =>
    ({ eligibility_rules: rules }) as NotificationTemplate;

  it('matches only the requested advice', () => {
    const t = template({ requiresLengthAdvice: 'shorter' });
    expect(isTemplateEligible(t, { lengthAdvice: 'shorter' })).toBe(true);
    expect(isTemplateEligible(t, { lengthAdvice: 'longer' })).toBe(false);
    expect(isTemplateEligible(template({}), { lengthAdvice: 'keep' })).toBe(
      true,
    );
  });
});
