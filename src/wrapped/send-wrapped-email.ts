/**
 * Email "Your Wrapped is ready" to everyone who has one.
 * Compiled into dist/, so it runs inside the deployed app container with the app's
 * own DB + SMTP settings — nothing to install on the server:
 *
 *   docker compose exec app node dist/wrapped/send-wrapped-email.js            # dry run: who would get it
 *   docker compose exec app node dist/wrapped/send-wrapped-email.js --send     # send for real
 *
 * Options: --year 2026 (default: this year) · --only you@x.com (one person, for a last check)
 *
 * Skips: people without a Wrapped for that year, people who turned off product
 * announcements, and people the engagement system has suppressed or marked gone.
 * Every send is recorded in wrapped_email_log, so re-running never emails anyone twice.
 */
import 'reflect-metadata';
import { DataSource } from 'typeorm';
import dbConfigFactory from '../config/dbConfig';
import { sendAnnouncementEmail } from '../mail/announcement-email';
import { fetchUrlAsInlineImage } from '../mail/email-inline-image';
import { renderWrappedEmail, WRAPPED_EMAIL } from '../mail/wrapped-email';
import { SUPPORTED_WRAPPED_VERSIONS } from './wrapped.service';

const SEND_DELAY_MS = 600; // Resend allows ~2 requests/second

export interface WrappedRecipient {
  user_id: string;
  email: string;
  name: string | null;
}

/** "Rajeev Shrestha" -> "Rajeev"; falls back to "there". */
export function firstNameOf(name: string | null | undefined): string {
  const first = (name ?? '').trim().split(/\s+/)[0];
  return first || 'there';
}

/** "rajeev@gmail.com" -> "ra***@gmail.com" for logs. */
export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  return `${local.slice(0, 2)}***@${domain ?? ''}`;
}

export const RECIPIENTS_SQL = `
  SELECT u.id::text AS user_id, u.email, u.name
  FROM users u
  JOIN user_wrapped w
    ON w.user_id = u.id AND w.year = $1 AND w.pipeline_version = ANY($2::int[])
  LEFT JOIN notification_preferences p ON p.user_id = u.id
  LEFT JOIN email_engagement e ON e.user_id = u.id
  LEFT JOIN wrapped_email_log l ON l.user_id = u.id AND l.year = $1
  WHERE u.email IS NOT NULL AND u.email <> ''
    AND COALESCE(p.product_announcements, true)
    AND COALESCE(e.state, 'active') NOT IN ('suppressed', 'gone')
    AND l.user_id IS NULL
  ORDER BY u.created_at
`;

const LOG_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS wrapped_email_log (
    user_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    year     smallint NOT NULL,
    sent_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, year)
  )
`;

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const send = args.includes('--send');
  const year = Number(flag(args, '--year') ?? new Date().getFullYear());
  const only = flag(args, '--only')?.toLowerCase();

  const ds = new DataSource({ ...dbConfigFactory(), entities: [] });
  await ds.initialize();
  try {
    await ds.query(LOG_TABLE_SQL);
    const withWrapped = await ds.query<{ n: number }[]>(
      'SELECT count(*)::int AS n FROM user_wrapped WHERE year = $1',
      [year],
    );
    let recipients = await ds.query<WrappedRecipient[]>(RECIPIENTS_SQL, [
      year,
      SUPPORTED_WRAPPED_VERSIONS,
    ]);
    if (only)
      recipients = recipients.filter((r) => r.email.toLowerCase() === only);

    console.log(
      `Wrapped ${year} email — ${send ? 'SENDING' : 'DRY RUN (add --send to send)'}`,
    );
    console.log(`  have a Wrapped:      ${withWrapped[0]?.n ?? 0}`);
    console.log(
      `  will be emailed:     ${recipients.length}${only ? ` (only ${maskEmail(only)})` : ''}`,
    );
    console.log(
      `  (skipped: opted out of announcements, suppressed/gone, or already emailed)`,
    );
    for (const r of recipients.slice(0, 5))
      console.log(`    e.g. ${maskEmail(r.email)}`);
    if (!send || recipients.length === 0) return;

    const { SMTP_HOST, SMTP_FROM, SMTP_USER, SMTP_PASS } = process.env;
    if (!SMTP_HOST || !SMTP_FROM || !SMTP_USER || !SMTP_PASS) {
      throw new Error(
        'SMTP_HOST, SMTP_FROM, SMTP_USER and SMTP_PASS must be set',
      );
    }
    const smtp = {
      host: SMTP_HOST,
      port: Number(process.env.SMTP_PORT ?? 587),
      secure: process.env.SMTP_SECURE === 'true',
      user: SMTP_USER,
      pass: SMTP_PASS,
      from: SMTP_FROM,
      fromName: process.env.SMTP_FROM_NAME ?? 'Pomopal',
    };
    // Fetch the hero once and attach it inline to every email.
    const hero = await fetchUrlAsInlineImage(WRAPPED_EMAIL.heroUrl);
    if (!hero)
      throw new Error(
        `couldn't load the hero image from ${WRAPPED_EMAIL.heroUrl}`,
      );

    let sent = 0;
    let failed = 0;
    for (const r of recipients) {
      const email = renderWrappedEmail({ name: firstNameOf(r.name), year });
      try {
        await sendAnnouncementEmail(smtp, {
          to: r.email,
          title: email.title,
          body: email.body,
          inlineImage: hero,
          imageAlt: email.imageAlt,
          imageWidth: email.imageWidth,
          cta: email.cta,
          footer: email.footer,
          preheader: email.preheader,
        });
        await ds.query(
          'INSERT INTO wrapped_email_log (user_id, year) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [r.user_id, year],
        );
        sent++;
        console.log(
          `  sent ${sent}/${recipients.length}  ${maskEmail(r.email)}`,
        );
      } catch (err) {
        failed++;
        console.error(
          `  FAILED ${maskEmail(r.email)}: ${(err as Error).message}`,
        );
      }
      await sleep(SEND_DELAY_MS);
    }
    console.log(
      `Done: ${sent} sent, ${failed} failed. Re-run --send to retry failures only.`,
    );
  } finally {
    await ds.destroy();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
