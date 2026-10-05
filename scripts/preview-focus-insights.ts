/**
 * Read-only: print what each user's focus_insights report would say.
 * Usage: npx ts-node scripts/preview-focus-insights.ts
 */
import 'dotenv/config';
import { Client } from 'pg';
import {
  computeFocusInsights,
  INSIGHTS_LOOKBACK_DAYS,
} from '../src/notifications/focus-insights';
import { normalizeTimezone } from '../src/common/time';

async function main() {
  const client = new Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 5432,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: (process.env.DB_HOST || '').includes('neon.tech')
      ? { rejectUnauthorized: false }
      : undefined,
  });
  await client.connect();
  try {
    const { rows } = await client.query<{
      user_id: string;
      username: string | null;
      time_zone: string | null;
      started_at: Date;
      planned: number;
      actual: number | null;
      completed: boolean;
    }>(
      `SELECT u.id user_id, u.username, u.time_zone, s.started_at,
              s.planned_duration_minutes planned,
              s.actual_duration_minutes actual, s.completed
         FROM sessions s JOIN users u ON u.id = s."userId"
        WHERE s.type = 'pomodoro' AND s.started_at IS NOT NULL
          AND s.started_at >= now() - ($1 || ' days')::interval`,
      [INSIGHTS_LOOKBACK_DAYS],
    );

    const byUser = new Map<string, typeof rows>();
    for (const r of rows) {
      byUser.set(r.user_id, [...(byUser.get(r.user_id) ?? []), r]);
    }
    for (const list of byUser.values()) {
      const { username, time_zone } = list[0];
      const insights = computeFocusInsights(
        list.map((r) => ({
          startedAt: r.started_at,
          plannedMinutes: r.planned,
          actualMinutes: r.actual,
          completed: r.completed,
        })),
        normalizeTimezone(time_zone),
      );
      console.log(username ?? '(no username)', insights ?? 'not enough data');
    }
  } finally {
    await client.end();
  }
}

void main();
