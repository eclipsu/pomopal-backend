import { renderTemplate } from '../notifications/template-render';

/**
 * "Your Wrapped is ready" email. One source of truth for the copy, used by the
 * single-address preview (scripts/preview-wrapped-email.ts) and any later fan-out.
 * Body syntax: blank-line paragraphs, "- " bullets, **bold** (see email-body.ts).
 */
export const WRAPPED_EMAIL = {
  subject: 'Your {{year}} is wrapped 🍅',
  preheader:
    'Your hours, your best day, your break style and your focus personality — all in one story.',
  body: [
    'Hey {{name}},',
    'You showed up this year. Every pomodoro, every late night, every "okay, just one more" — we crunched all of it.',
    'Your **{{year}} Wrapped** is ready:',
    [
      '- **How many hours** you actually focused',
      '- **Your best day**, and your hardest-working week',
      '- **Your focus clock**: early bird or night owl?',
      '- **Your break style** (yes, we saw those 5-minute breaks)',
      '- **Your focus personality**',
    ].join('\n'),
    'Tap through it, then save your favourite slide and share it.',
  ].join('\n\n'),
  cta: { label: 'SEE YOUR WRAPPED', url: 'https://pomopal.lol/wrapped' },
  footer: 'Takes about a minute. Best on your phone.',
  imageWidth: 520,
  /** Served by the frontend (pomopal/public/email/wrapped-hero.jpg); attached inline at send time. */
  heroUrl: 'https://pomopal.lol/email/wrapped-hero.jpg',
  imageAlt:
    'Slides from Pomopal Wrapped: hours, break style, focus clock, best day, personality',
};

export function renderWrappedEmail(vars: { name: string; year: number }) {
  const ctx = { name: vars.name, year: String(vars.year) };
  return {
    title: renderTemplate(WRAPPED_EMAIL.subject, ctx),
    body: renderTemplate(WRAPPED_EMAIL.body, ctx),
    preheader: WRAPPED_EMAIL.preheader,
    footer: WRAPPED_EMAIL.footer,
    cta: WRAPPED_EMAIL.cta,
    imageAlt: WRAPPED_EMAIL.imageAlt,
    imageWidth: WRAPPED_EMAIL.imageWidth,
  };
}
