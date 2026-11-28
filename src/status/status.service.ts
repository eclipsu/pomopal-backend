import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectDataSource } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import type Redis from 'ioredis';
import { DataSource } from 'typeorm';
import * as os from 'os';
import { MailService } from '../mail/mail.service';
import { StorageService } from '../storage/storage.service';
import {
  QUEUE_EMAIL,
  QUEUE_EVENTS,
  QUEUE_SCHEDULE,
} from '../queue/queue.constants';

export type ComponentState = 'operational' | 'degraded' | 'down';

export interface ComponentCheck {
  id: string;
  name: string;
  description: string;
  status: ComponentState;
  latency_ms: number | null;
  message: string | null;
  details?: Record<string, unknown>;
}

export interface Sample {
  t: number;
  c: Record<string, { s: ComponentState; ms: number | null }>;
}

export interface Incident {
  id: string;
  component: string;
  component_name: string;
  status: ComponentState;
  message: string | null;
  started_at: string;
  resolved_at: string | null;
}

const KEY = {
  samples: 'status:samples',
  day: (d: string) => `status:day:${d}`,
  incidents: 'status:incidents',
  open: 'status:open',
  lock: (minute: number) => `status:lock:${minute}`,
};

const SAMPLE_LIMIT = 180; // 3h at one probe a minute
const HISTORY_DAYS = 90;
const INCIDENT_LIMIT = 50;
const PROBE_TIMEOUT_MS = 4000;

const COMPONENTS: Array<{ id: string; name: string; description: string }> = [
  { id: 'api', name: 'API', description: 'Nest server handling app requests' },
  {
    id: 'database',
    name: 'Database',
    description: 'Postgres: sessions, users, streaks',
  },
  {
    id: 'redis',
    name: 'Cache & presence',
    description: 'Redis: presence, leaderboards, queues',
  },
  {
    id: 'queues',
    name: 'Notification queues',
    description: 'BullMQ workers for nudges and email',
  },
  {
    id: 'email',
    name: 'Email delivery',
    description: 'SMTP transport for notification email',
  },
  {
    id: 'storage',
    name: 'Media storage',
    description: 'S3: sounds, fonts, images',
  },
];

function withTimeout<T>(p: Promise<T>, ms = PROBE_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(
      () => reject(new Error(`Timed out after ${ms}ms`)),
      ms,
    );
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

function dayKey(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}

function eventLoopLag(): Promise<number> {
  const start = process.hrtime.bigint();
  return new Promise((resolve) =>
    setImmediate(() => resolve(Number(process.hrtime.bigint() - start) / 1e6)),
  );
}

@Injectable()
export class StatusService {
  private readonly logger = new Logger(StatusService.name);
  private mailCache: { at: number; check: ComponentCheck } | null = null;
  private readonly bootedAt = Date.now();

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    @Inject('REDIS_CLIENT') private readonly redis: Redis,
    private readonly mail: MailService,
    private readonly storage: StorageService,
    @InjectQueue(QUEUE_SCHEDULE) private readonly scheduleQueue: Queue,
    @InjectQueue(QUEUE_EVENTS) private readonly eventsQueue: Queue,
    @InjectQueue(QUEUE_EMAIL) private readonly emailQueue: Queue,
  ) {}

  /* ------------------------------ probes ------------------------------ */

  private meta(id: string) {
    return COMPONENTS.find((c) => c.id === id)!;
  }

  private async timed(
    id: string,
    fn: () => Promise<Partial<ComponentCheck> | void>,
    degradedAboveMs: number,
  ): Promise<ComponentCheck> {
    const started = Date.now();
    try {
      const extra = (await withTimeout(fn())) || {};
      const latency = Date.now() - started;
      return {
        ...this.meta(id),
        status: latency > degradedAboveMs ? 'degraded' : 'operational',
        latency_ms: latency,
        message:
          latency > degradedAboveMs ? `Slow response (${latency}ms)` : null,
        ...extra,
      };
    } catch (err) {
      return {
        ...this.meta(id),
        status: 'down',
        latency_ms: Date.now() - started,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async checkApi(): Promise<ComponentCheck> {
    const lag = await eventLoopLag();
    const mem = process.memoryUsage();
    const status: ComponentState = lag > 200 ? 'degraded' : 'operational';
    return {
      ...this.meta('api'),
      status,
      latency_ms: Math.round(lag * 10) / 10,
      message:
        status === 'degraded' ? `Event loop lag ${Math.round(lag)}ms` : null,
      details: {
        uptime_s: Math.round(process.uptime()),
        rss_mb: Math.round(mem.rss / 1048576),
        heap_used_mb: Math.round(mem.heapUsed / 1048576),
        heap_total_mb: Math.round(mem.heapTotal / 1048576),
        load_avg: os.loadavg().map((n) => Math.round(n * 100) / 100),
        cpus: os.cpus().length,
        free_mem_mb: Math.round(os.freemem() / 1048576),
        total_mem_mb: Math.round(os.totalmem() / 1048576),
        node: process.version,
      },
    };
  }

  private checkDatabase() {
    return this.timed(
      'database',
      async () => {
        await this.db.query('SELECT 1');
        const [row] = await this.db.query<
          Array<{ connections: number; size_bytes: string }>
        >(
          `SELECT
             (SELECT count(*)::int FROM pg_stat_activity WHERE datname = current_database()) AS connections,
             pg_database_size(current_database())::bigint AS size_bytes`,
        );
        return {
          details: {
            connections: row?.connections ?? null,
            size_mb: row ? Math.round(Number(row.size_bytes) / 1048576) : null,
          },
        };
      },
      250,
    );
  }

  private checkRedis() {
    return this.timed(
      'redis',
      async () => {
        const pong = await this.redis.ping();
        if (pong !== 'PONG') throw new Error('Unexpected PING reply');
        const info = await this.redis.info('memory');
        const used = /used_memory:(\d+)/.exec(info)?.[1];
        const max = /maxmemory:(\d+)/.exec(info)?.[1];
        return {
          details: {
            used_mb: used ? Math.round(Number(used) / 1048576) : null,
            max_mb:
              max && Number(max) > 0 ? Math.round(Number(max) / 1048576) : null,
          },
        };
      },
      150,
    );
  }

  private async checkQueues(): Promise<ComponentCheck> {
    const base = await this.timed(
      'queues',
      async () => {
        const queues = [this.scheduleQueue, this.eventsQueue, this.emailQueue];
        const rows = await Promise.all(
          queues.map(async (q) => {
            const [counts, workers] = await Promise.all([
              q.getJobCounts(
                'waiting',
                'active',
                'delayed',
                'failed',
                'completed',
              ),
              q.getWorkersCount().catch(() => null),
            ]);
            return { name: q.name, workers, ...counts };
          }),
        );
        return { details: { queues: rows } };
      },
      500,
    );
    if (base.status === 'down') return base;

    const rows = (base.details?.queues ?? []) as Array<{
      name: string;
      workers: number | null;
      waiting: number;
      failed: number;
    }>;
    const workersExpected =
      process.env.NOTIFICATION_WORKERS_ENABLED !== 'false';
    const problems: string[] = [];
    for (const r of rows) {
      if (workersExpected && r.workers === 0)
        problems.push(`${r.name}: no workers`);
      if (r.waiting > 500) problems.push(`${r.name}: ${r.waiting} waiting`);
    }
    if (problems.length) {
      return { ...base, status: 'degraded', message: problems.join(' · ') };
    }
    return base;
  }

  private async checkEmail(): Promise<ComponentCheck> {
    // SMTP handshakes are slow and rate-limited by providers: verify at most every 10 min.
    if (this.mailCache && Date.now() - this.mailCache.at < 10 * 60_000) {
      return this.mailCache.check;
    }
    const check = await this.timed(
      'email',
      async () => {
        await this.mail.verify();
      },
      3000,
    );
    if (check.status === 'down' && !this.mail.isConfigured()) {
      check.message = `Missing env: ${this.mail.missingConfigKeys().join(', ')}`;
    }
    this.mailCache = { at: Date.now(), check };
    return check;
  }

  private checkStorage() {
    return this.timed('storage', () => this.storage.ping(), 1500);
  }

  async runChecks(): Promise<ComponentCheck[]> {
    return Promise.all([
      this.checkApi(),
      this.checkDatabase(),
      this.checkRedis(),
      this.checkQueues(),
      this.checkEmail(),
      this.checkStorage(),
    ]);
  }

  /* ----------------------------- recording ---------------------------- */

  @Cron(CronExpression.EVERY_MINUTE)
  async record(): Promise<void> {
    if (process.env.STATUS_PROBES_ENABLED === 'false') return;
    const minute = Math.floor(Date.now() / 60_000);
    try {
      // One recorder per minute even with several app instances.
      const got = await this.redis.set(KEY.lock(minute), '1', 'EX', 120, 'NX');
      if (got !== 'OK') return;
    } catch {
      // Redis is down: nowhere to record. The live check still reports it.
      return;
    }

    const checks = await this.runChecks();
    const sample: Sample = {
      t: Date.now(),
      c: Object.fromEntries(
        checks.map((c) => [c.id, { s: c.status, ms: c.latency_ms }]),
      ),
    };

    try {
      const today = KEY.day(dayKey());
      const pipe = this.redis.multi();
      pipe.lpush(KEY.samples, JSON.stringify(sample));
      pipe.ltrim(KEY.samples, 0, SAMPLE_LIMIT - 1);
      for (const c of checks) pipe.hincrby(today, `${c.id}:${c.status}`, 1);
      pipe.expire(today, (HISTORY_DAYS + 2) * 86400);
      await pipe.exec();
      await this.trackIncidents(checks);
    } catch (err) {
      this.logger.warn(
        `Status sample not recorded: ${err instanceof Error ? err.message : err}`,
      );
    }
  }

  private async trackIncidents(checks: ComponentCheck[]) {
    const open = (await this.redis.hgetall(KEY.open)) ?? {};
    const now = new Date().toISOString();

    for (const c of checks) {
      const existing = open[c.id] ? (JSON.parse(open[c.id]) as Incident) : null;

      if (c.status === 'operational') {
        if (existing) {
          const resolved = { ...existing, resolved_at: now };
          await this.replaceIncident(resolved);
          await this.redis.hdel(KEY.open, c.id);
        }
        continue;
      }

      if (existing) {
        // Escalate degraded → down on the same incident.
        if (existing.status !== c.status && c.status === 'down') {
          const updated = { ...existing, status: c.status, message: c.message };
          await this.replaceIncident(updated);
          await this.redis.hset(KEY.open, c.id, JSON.stringify(updated));
        }
        continue;
      }

      const incident: Incident = {
        id: `${c.id}-${Date.now()}`,
        component: c.id,
        component_name: c.name,
        status: c.status,
        message: c.message,
        started_at: now,
        resolved_at: null,
      };
      await this.redis.hset(KEY.open, c.id, JSON.stringify(incident));
      await this.redis.lpush(KEY.incidents, JSON.stringify(incident));
      await this.redis.ltrim(KEY.incidents, 0, INCIDENT_LIMIT - 1);
    }
  }

  private async replaceIncident(next: Incident) {
    const list = await this.redis.lrange(KEY.incidents, 0, INCIDENT_LIMIT - 1);
    const idx = list.findIndex((raw) => {
      try {
        return (JSON.parse(raw) as Incident).id === next.id;
      } catch {
        return false;
      }
    });
    if (idx >= 0)
      await this.redis.lset(KEY.incidents, idx, JSON.stringify(next));
  }

  /* ------------------------------ reading ----------------------------- */

  private async history() {
    try {
      const days: string[] = [];
      const d = new Date();
      for (let i = HISTORY_DAYS - 1; i >= 0; i--) {
        const day = new Date(d.getTime() - i * 86400_000);
        days.push(dayKey(day));
      }
      const pipe = this.redis.pipeline();
      for (const day of days) pipe.hgetall(KEY.day(day));
      const res = (await pipe.exec()) ?? [];

      const byComponent: Record<
        string,
        Array<{
          date: string;
          operational: number;
          degraded: number;
          down: number;
        }>
      > = {};
      for (const comp of COMPONENTS) byComponent[comp.id] = [];
      days.forEach((date, i) => {
        const h = (res[i]?.[1] ?? {}) as Record<string, string>;
        for (const comp of COMPONENTS) {
          byComponent[comp.id].push({
            date,
            operational: Number(h[`${comp.id}:operational`] ?? 0),
            degraded: Number(h[`${comp.id}:degraded`] ?? 0),
            down: Number(h[`${comp.id}:down`] ?? 0),
          });
        }
      });

      const samples = (
        await this.redis.lrange(KEY.samples, 0, SAMPLE_LIMIT - 1)
      )
        .map((raw) => {
          try {
            return JSON.parse(raw) as Sample;
          } catch {
            return null;
          }
        })
        .filter((s): s is Sample => Boolean(s))
        .reverse();

      const incidents = (
        await this.redis.lrange(KEY.incidents, 0, INCIDENT_LIMIT - 1)
      )
        .map((raw) => {
          try {
            return JSON.parse(raw) as Incident;
          } catch {
            return null;
          }
        })
        .filter((i): i is Incident => Boolean(i));

      return { days: byComponent, samples, incidents };
    } catch {
      return { days: {}, samples: [], incidents: [] };
    }
  }

  private async metrics() {
    try {
      const [row] = await this.db.query<Array<Record<string, number>>>(`
        SELECT
          (SELECT count(*)::int FROM users) AS users_total,
          (SELECT count(*)::int FROM users WHERE created_at > now() - interval '24 hours') AS users_new_24h,
          (SELECT count(*)::int FROM sessions WHERE started_at > now() - interval '24 hours') AS sessions_started_24h,
          (SELECT count(*)::int FROM sessions WHERE completed AND ended_at > now() - interval '24 hours') AS sessions_completed_24h,
          (SELECT coalesce(sum(actual_duration_minutes), 0)::int FROM sessions
             WHERE type = 'pomodoro' AND started_at > now() - interval '24 hours') AS focus_minutes_24h,
          (SELECT count(*)::int FROM sessions
             WHERE NOT completed AND paused_at IS NULL
               AND coalesce(ended_at, started_at) > now() - interval '2 minutes') AS timers_running,
          (SELECT count(*)::int FROM notifications WHERE created_at > now() - interval '24 hours') AS notifications_24h
      `);
      return row ?? null;
    } catch (err) {
      this.logger.warn(
        `Status metrics failed: ${err instanceof Error ? err.message : err}`,
      );
      return null;
    }
  }

  async snapshot() {
    const [checks, history, metrics] = await Promise.all([
      this.runChecks(),
      this.history(),
      this.metrics(),
    ]);
    const overall: ComponentState = checks.some((c) => c.status === 'down')
      ? 'down'
      : checks.some((c) => c.status === 'degraded')
        ? 'degraded'
        : 'operational';
    return {
      overall,
      checked_at: new Date().toISOString(),
      booted_at: new Date(this.bootedAt).toISOString(),
      environment: process.env.NODE_ENV ?? 'development',
      version:
        process.env.APP_VERSION ?? process.env.npm_package_version ?? null,
      components: checks,
      history,
      metrics,
    };
  }

  /** Cheap public liveness check for uptime monitors. */
  async liveness() {
    let db = true;
    try {
      await withTimeout(this.db.query<unknown>('SELECT 1'), 2000);
    } catch {
      db = false;
    }
    return {
      status: db ? 'ok' : 'degraded',
      uptime_s: Math.round(process.uptime()),
      time: new Date().toISOString(),
    };
  }
}
