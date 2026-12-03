/**
 * Send the "Your Wrapped is ready" email to ONE address, to see it in a real inbox.
 * Never touches the database and never emails anyone but --to.
 *
 *   npm run script:preview-wrapped-email -- --to you@example.com [--name Rajeev] [--year 2026]
 *   npm run script:preview-wrapped-email -- --html out.html     # write the HTML instead of sending
 */
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { sendAnnouncementEmail } from '../src/mail/announcement-email';
import { buildStreakUpdateEmailHtml } from '../src/mail/streak-update-email';
import { fetchUrlAsInlineImage } from '../src/mail/email-inline-image';
import { renderWrappedEmail, WRAPPED_EMAIL } from '../src/mail/wrapped-email';

const LOCAL_HERO = resolve(__dirname, 'assets/wrapped-email-hero.jpg');

function loadEnvFile(): void {
  const envPath = resolve(__dirname, '../.env');
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    if (!(key in process.env)) process.env[key] = value;
  }
}

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function main(): Promise<void> {
  loadEnvFile();
  const to = flag('--to');
  const htmlOut = flag('--html');
  const name = flag('--name') ?? 'there';
  const year = Number(flag('--year') ?? new Date().getFullYear());
  if (!to && !htmlOut) {
    console.error(
      'Pass --to <one email address> (or --html <file> to just render).',
    );
    process.exit(1);
  }
  if (to && (to.includes(',') || to.includes(';') || !to.includes('@'))) {
    console.error('--to takes exactly one email address.');
    process.exit(1);
  }

  const email = renderWrappedEmail({ name, year });

  if (htmlOut) {
    const heroB64 = readFileSync(LOCAL_HERO).toString('base64');
    writeFileSync(
      htmlOut,
      buildStreakUpdateEmailHtml({
        title: email.title,
        body: email.body,
        imageUrl: `data:image/jpeg;base64,${heroB64}`,
        imageAlt: email.imageAlt,
        imageWidth: email.imageWidth,
        ctaLabel: email.cta.label,
        ctaUrl: email.cta.url,
        weekDays: [],
        footer: email.footer,
        preheader: email.preheader,
      }),
    );
    console.log(`Wrote ${htmlOut}`);
  }

  if (to) {
    const { SMTP_HOST, SMTP_FROM, SMTP_USER, SMTP_PASS } = process.env;
    if (!SMTP_HOST || !SMTP_FROM || !SMTP_USER || !SMTP_PASS) {
      console.error(
        'SMTP_HOST, SMTP_FROM, SMTP_USER and SMTP_PASS must be set in .env',
      );
      process.exit(1);
    }
    await sendAnnouncementEmail(
      {
        host: SMTP_HOST,
        port: Number(process.env.SMTP_PORT ?? 587),
        secure: process.env.SMTP_SECURE === 'true',
        user: SMTP_USER,
        pass: SMTP_PASS,
        from: SMTP_FROM,
        fromName: process.env.SMTP_FROM_NAME ?? 'Pomopal',
      },
      {
        to,
        title: email.title,
        body: email.body,
        inlineImage: (await fetchUrlAsInlineImage(WRAPPED_EMAIL.heroUrl)) ?? {
          cid: 'pomopal-notification-image',
          content: readFileSync(LOCAL_HERO),
          contentType: 'image/jpeg',
          filename: 'pomopal-wrapped.jpg',
        },
        imageAlt: email.imageAlt,
        imageWidth: email.imageWidth,
        cta: email.cta,
        footer: email.footer,
        preheader: email.preheader,
      },
    );
    console.log(`Sent "${email.title}" to ${to}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
