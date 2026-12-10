/**
 * Restore streaks that broke because Pomopal was down, then notify those users
 * (in-app always, email if they allow product announcements).
 *
 * A streak is restored when it was still alive when the outage began
 * (last_active_date within STREAK_GRACE_DAYS of --outage-start) and is broken
 * today. Restoring works like the admin revive: last_active_date = yesterday
 * in the user's timezone, so the streak is alive and needs a session today.
 *
 * --outage-start is optional: by default it is detected as the first day of
 * the most recent run (2+ days, last 60 days) with zero sessions logged.
 *
 * Dry run by default. Pass --live to write and send.
 *
 * Usage:
 *   npm run script:restore-outage-streaks
 *   npm run script:restore-outage-streaks -- --live
 *   npm run script:restore-outage-streaks -- --outage-start 2026-10-09
 *   npm run script:restore-outage-streaks -- --outage-start 2026-10-09 --live
 *   npm run script:restore-outage-streaks -- --outage-start 2026-10-09 --live --no-email
 */
import { readFileSync, existsSync } from 'fs';
import { resolve } from 'path';
import { DataSource, In } from 'typeorm';
import { randomUUID } from 'crypto';
import dbConfigFactory from '../src/config/dbConfig';
import { Streak } from '../src/entities/streak.entity';
import { Notification } from '../src/entities/notification.entity';
import { NotificationPreferences } from '../src/entities/notification-preferences.entity';
import {
  AnnouncementSmtpConfig,
  sendAnnouncementEmail,
} from '../src/mail/announcement-email';
import { IMAGES } from '../src/notifications/notifications.service';
import { greetingName } from '../src/common/greeting-name';
import {
  normalizeTimezone,
  todayInTz,
  yesterdayInTz,
  streakDateToYmd,
  daysBetweenYmd,
} from '../src/common/time';
import { STREAK_GRACE_DAYS } from '../src/streaks/streak.constants';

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
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadEnvFile();

const EMAIL_DELAY_MS = 100;
const TITLE = 'We restored your streak';
const bodyFor = (name: string, streak: number) =>
  `Hi ${name || 'there'}, Pomopal was down for a few days, and that was on us, not you. ` +
  `We restored your ${streak}-day streak. Do one focus session today to keep it going. ` +
  `Sorry for the trouble, and thanks for sticking with Pomopal!`;

function parseArgs(argv: string[]) {
  const i = argv.indexOf('--outage-start');
  const outageStart = i === -1 ? undefined : argv[i + 1];
  if (outageStart !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(outageStart)) {
    console.error(
      'Usage: npm run script:restore-outage-streaks -- [--outage-start YYYY-MM-DD] [--live] [--no-email]',
    );
    process.exit(1);
  }
  return {
    outageStart,
    live: argv.includes('--live'),
    sendEmail: !argv.includes('--no-email'),
  };
}

function getSmtpConfig(): AnnouncementSmtpConfig | null {
  const host = process.env.SMTP_HOST;
  const from = process.env.SMTP_FROM;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  if (!host || !from || !user || !pass) return null;

  return {
    host,
    port: Number(process.env.SMTP_PORT ?? 587),
    secure: process.env.SMTP_SECURE === 'true',
    user,
    pass,
    from,
    fromName: process.env.SMTP_FROM_NAME ?? 'Pomopal',
  };
}

/** First day of the latest 2+ day run with no sessions, as [start, end]. */
async function detectOutage(
  dataSource: DataSource,
): Promise<[string, string] | null> {
  const rows: { d: string }[] = await dataSource.query(
    `SELECT gs::date::text AS d
       FROM generate_series(now()::date - 60, now()::date - 1, '1 day') gs
      WHERE NOT EXISTS (
        SELECT 1 FROM sessions
         WHERE created_at >= gs AND created_at < gs + interval '1 day'
      )
      ORDER BY 1 DESC`,
  );
  if (!rows.length) return null;
  let end = rows[0].d;
  let start = end;
  for (const { d } of rows.slice(1)) {
    if (daysBetweenYmd(d, start) !== 1) {
      if (daysBetweenYmd(start, end) >= 1) break;
      end = d; // single quiet day, keep looking further back
    }
    start = d;
  }
  return daysBetweenYmd(start, end) >= 1 ? [start, end] : null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const { live, sendEmail } = args;

  const smtp = sendEmail ? getSmtpConfig() : null;
  if (live && sendEmail && !smtp) {
    console.error(
      'Email enabled but SMTP is not configured. Set SMTP_HOST, SMTP_FROM, SMTP_USER, and SMTP_PASS in .env, or pass --no-email.',
    );
    process.exit(1);
  }

  const options = dbConfigFactory();
  const dataSource = new DataSource({
    ...options,
    entities: [resolve(__dirname, '../src/**/*.entity{.ts,.js}')],
  });
  await dataSource.initialize();

  try {
    let detected = args.outageStart;
    if (!detected) {
      const outage = await detectOutage(dataSource);
      if (!outage) {
        console.error(
          'Could not detect an outage (no 2+ day gap in sessions). Pass --outage-start YYYY-MM-DD.',
        );
        process.exit(1);
      }
      detected = outage[0];
      console.log(`Detected outage: ${outage[0]} to ${outage[1]} (no sessions)`);
    }
    const outageStart = detected;

    const streakRepo = dataSource.getRepository(Streak);
    const streaks = await streakRepo
      .createQueryBuilder('s')
      .innerJoinAndSelect('s.user', 'u')
      .where('s.current_streak > 0')
      .andWhere('s.last_active_date IS NOT NULL')
      .getMany();

    // Alive at outage start, broken now.
    const toRestore = streaks.filter((s) => {
      const tz = normalizeTimezone(s.user.time_zone);
      const lastActive = streakDateToYmd(s.last_active_date, tz);
      if (!lastActive) return false;
      const gapAtOutage = daysBetweenYmd(lastActive, outageStart);
      const gapNow = daysBetweenYmd(lastActive, todayInTz(tz));
      return gapAtOutage <= STREAK_GRACE_DAYS && gapNow > STREAK_GRACE_DAYS;
    });

    const prefs = toRestore.length
      ? await dataSource.getRepository(NotificationPreferences).find({
          where: { user_id: In(toRestore.map((s) => s.user.id)) },
        })
      : [];
    const prefsMap = new Map(prefs.map((p) => [p.user_id, p]));
    const canEmail = (userId: string) =>
      prefsMap.get(userId)?.product_announcements ?? true;

    const emailCount = toRestore.filter((s) => canEmail(s.user.id)).length;
    console.log(`${live ? 'LIVE' : 'DRY RUN'} — outage start ${outageStart}`);
    console.log(`Streaks > 0 scanned: ${streaks.length}`);
    console.log(`To restore: ${toRestore.length}`);
    console.log(
      `Would email: ${sendEmail ? emailCount : 0} (opted out: ${toRestore.length - emailCount})`,
    );
    for (const s of toRestore) {
      console.log(
        `  ${s.user.email}  streak=${s.current_streak}  last_active=${streakDateToYmd(s.last_active_date, normalizeTimezone(s.user.time_zone))}  email=${sendEmail && canEmail(s.user.id) ? 'yes' : 'no'}`,
      );
    }

    if (!live) {
      console.log('Dry run complete. Pass --live to restore and notify.');
      return;
    }

    const runId = randomUUID().slice(0, 8);
    const notifRepo = dataSource.getRepository(Notification);
    let restored = 0;
    let emailed = 0;
    let emailFailed = 0;

    for (const s of toRestore) {
      const tz = normalizeTimezone(s.user.time_zone);
      await streakRepo.update(s.id, { last_active_date: yesterdayInTz(tz) });
      restored += 1;

      const body = bodyFor(greetingName(s.user), s.current_streak);
      await notifRepo.insert(
        notifRepo.create({
          user_id: s.user.id,
          type: 'announcement',
          title: TITLE,
          body,
          read_at: null,
          dedupe_key: `outage_restore:${runId}:${s.user.id}`,
        }),
      );

      if (sendEmail && smtp && canEmail(s.user.id)) {
        try {
          await sendAnnouncementEmail(smtp, {
            to: s.user.email,
            title: TITLE,
            body,
            imageUrl: IMAGES.super,
            cta: { label: 'Open Pomopal', url: 'https://pomopal.lol' },
          });
          emailed += 1;
        } catch (err) {
          emailFailed += 1;
          console.error(`Failed to email ${s.user.email}:`, err);
        }
        await sleep(EMAIL_DELAY_MS);
      }
    }

    console.log(
      `Run ${runId}: restored ${restored}, emailed ${emailed}, email failed ${emailFailed}`,
    );
  } finally {
    await dataSource.destroy();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
