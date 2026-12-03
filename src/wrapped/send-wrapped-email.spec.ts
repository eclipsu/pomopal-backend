import { firstNameOf, maskEmail, RECIPIENTS_SQL } from './send-wrapped-email';

describe('send-wrapped-email helpers', () => {
  it('greets by first name, with a fallback', () => {
    expect(firstNameOf('Rajeev Shrestha')).toBe('Rajeev');
    expect(firstNameOf('  ')).toBe('there');
    expect(firstNameOf(null)).toBe('there');
  });

  it('masks addresses in logs', () => {
    expect(maskEmail('rajeev@gmail.com')).toBe('ra***@gmail.com');
  });

  it('only targets people with a Wrapped who can be emailed and have not been', () => {
    expect(RECIPIENTS_SQL).toMatch(/JOIN user_wrapped w/);
    expect(RECIPIENTS_SQL).toMatch(/product_announcements/);
    expect(RECIPIENTS_SQL).toMatch(/NOT IN \('suppressed', 'gone'\)/);
    expect(RECIPIENTS_SQL).toMatch(/l\.user_id IS NULL/);
  });
});
