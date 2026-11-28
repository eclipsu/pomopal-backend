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
import {
  WARMUP_MS,
  downtimeGap,
  effectiveState,
  isCore,
  nextStreak,
  overallState,
  type ProbeState,
  type ShownState,
} from './status-policy';

export type ComponentState = ShownState;

export interface ComponentCheck {
  id: string;
  name: string;
  description: string;
  status: ComponentState;
  /** This probe's own result, before streak / warm-up / core rules. */
  raw_status?: ProbeState;
  core?: boolean;
  latency_ms: number | null;
  message: string | null;
  details?: Record<string, unknown>;
}

interface RawCheck extends ComponentCheck {
  status: ProbeState;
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
  /** Consecutive bad probes per component (hash id → count). */
  streak: 'status:streak',
  /** Set by the deploy workflow around the restart (value: start ms). */
  maintenance: 'status:maintenance',
  /** Last deploy window "fromMs|toMs", so its restart isn't counted as downtime. */
  lastDeploy: 'status:deploy:last',
};

const SAMPLE_LIMIT = 180; // 3h at one probe a minute
const HISTORY_DAYS = 90;
const INCIDENT_LIMIT = 50;
const PROBE_TIMEOUT_MS = 4000;
const RETRY_DELAY_MS = 1000;
const EMAIL_OK_CACHE_MS = 10 * 60_000;
const EMAIL_FAIL_CACHE_MS = 2 * 60_000;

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
  private mailCache: { at: number; check: RawCheck } | null = null;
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

  /**
   * Times only `probe` (a bare round trip), then collects `details` outside
   * the timer so slow bookkeeping queries don't read as a slow service.
   * A failed probe is retried once before it counts as down.
   */
  private async timed(
    id: string,
    probe: () => Promise<unknown>,
    degradedAboveMs: number,
    opts: {
      details?: () => Promise<Pick<ComponentCheck, 'details'> | void>;
      timeoutMs?: number;
    } = {},
  ): Promise<RawCheck> {
    const timeoutMs = opts.timeoutMs ?? PROBE_TIMEOUT_MS;
    let latency = 0;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
      const started = Date.now();
      try {
        await withTimeout(probe(), timeoutMs);
        latency = Date.now() - started;
        lastError = null;
        break;
      } catch (err) {
        latency = Date.now() - started;
        lastError = err;
      }
    }

    if (lastError) {
      return {
        ...this.meta(id),
        status: 'down',
        latency_ms: latency,
        message:
          lastError instanceof Error ? lastError.message : String(lastError),
      };
    }

    let extra: Pick<ComponentCheck, 'details'> = {};
    try {
      extra = (opts.details && (await withTimeout(opts.details()))) || {};
    } catch {
      // Details are nice-to-have; the probe itself succeeded.
    }
    const slow = latency > degradedAboveMs;
    return {
      ...this.meta(id),
      status: slow ? 'degraded' : 'operational',
      latency_ms: latency,
      message: slow ? `Slow response (${latency}ms)` : null,
      ...extra,
    };
  }

  private async checkApi(): Promise<RawCheck> {
    const lag = await eventLoopLag();
    const mem = process.memoryUsage();
    const status: ProbeState = lag > 200 ? 'degraded' : 'operational';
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
    return this.timed('database', () => this.db.query('SELECT 1'), 500, {
      details: async () => {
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
    });
  }

  private checkRedis() {
    return this.timed(
      'redis',
      async () => {
        const pong = await this.redis.ping();
        if (pong !== 'PONG') throw new Error('Unexpected PING reply');
      },
      300,
      {
        details: async () => {
          const info = await this.redis.info('memory');
          const used = /used_memory:(\d+)/.exec(info)?.[1];
          const max = /maxmemory:(\d+)/.exec(info)?.[1];
          return {
            details: {
              used_mb: used ? Math.round(Number(used) / 1048576) : null,
              max_mb:
                max && Number(max) > 0
                  ? Math.round(Number(max) / 1048576)
                  : null,
            },
          };
        },
      },
    );
  }

  private async checkQueues(): Promise<RawCheck> {
    let rows: Array<{
      name: string;
      workers: number | null;
      waiting: number;
      failed: number;
    }> = [];
    const base = await this.timed(
      'queues',
      async () => {
        const queues = [this.scheduleQueue, this.eventsQueue, this.emailQueue];
        rows = await Promise.all(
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
            return {
              name: q.name,
              workers,
              waiting: counts.waiting ?? 0,
              failed: counts.failed ?? 0,
              ...counts,
            };
          }),
        );
      },
      1000,
    );
    if (base.status === 'down') return base;
    base.details = { queues: rows };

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

  private mailInFlight: Promise<RawCheck> | null = null;

  private verifyEmail(): Promise<RawCheck> {
    this.mailInFlight ??= (async () => {
      const check = await this.timed('email', () => this.mail.verify(), 5000, {
        timeoutMs: 10_000,
      });
      if (check.status === 'down' && !this.mail.isConfigured()) {
        check.message = `Missing env: ${this.mail.missingConfigKeys().join(', ')}`;
      }
      this.mailCache = { at: Date.now(), check };
      return check;
    })().finally(() => {
      this.mailInFlight = null;
    });
    return this.mailInFlight;
  }

  /**
   * SMTP handshakes are slow and rate-limited by providers: a good result is
   * reused for 10 min, a bad one re-checked after 2. A stale result is
   * refreshed in the background so the status page never waits on SMTP.
   */
  private async checkEmail(): Promise<RawCheck> {
    const cached = this.mailCache;
    if (cached) {
      const ttl =
        cached.check.status === 'down'
          ? EMAIL_FAIL_CACHE_MS
          : EMAIL_OK_CACHE_MS;
      if (Date.now() - cached.at >= ttl) void this.verifyEmail();
      return cached.check;
    }
    return this.verifyEmail();
  }

  private checkStorage() {
    return this.timed('storage', () => this.storage.ping(), 1500);
  }

  /** Raw results of every probe, one attempt + one retry each. */
  async runChecks(): Promise<RawCheck[]> {
    return Promise.all([
      this.checkApi(),
      this.checkDatabase(),
      this.checkRedis(),
      this.checkQueues(),
      this.checkEmail(),
      this.checkStorage(),
    ]);
  }

  private warmingUp(): boolean {
    return Date.now() - this.bootedAt < WARMUP_MS;
  }

  private async readStreaks(): Promise<Record<string, number>> {
    try {
      const h = (await this.redis.hgetall(KEY.streak)) ?? {};
      return Object.fromEntries(
        Object.entries(h).map(([k, v]) => [k, Number(v) || 0]),
      );
    } catch {
      return {};
    }
  }

  private async maintenance(): Promise<{ since: string } | null> {
    try {
      const v = await this.redis.get(KEY.maintenance);
      if (!v) return null;
      const ms = Number(v);
      return {
        since: new Date(
          Number.isFinite(ms) && ms > 0 ? ms : Date.now(),
        ).toISOString(),
      };
    } catch {
      return null;
    }
  }

  /** Apply streak / warm-up / core rules to raw probe results. */
  private evaluate(
    raw: RawCheck[],
    prevStreaks: Record<string, number>,
  ): { checks: ComponentCheck[]; streaks: Record<string, number> } {
    const warmingUp = this.warmingUp();
    const streaks: Record<string, number> = {};
    const checks = raw.map((c): ComponentCheck => {
      const streak = nextStreak(c.status, prevStreaks[c.id] ?? 0);
      streaks[c.id] = streak;
      const status = effectiveState(c.id, c.status, streak, { warmingUp });
      return {
        ...c,
        status,
        raw_status: c.status,
        core: isCore(c.id),
        // A hidden blip keeps its latency but not the alarming message.
        message: status === 'operational' ? null : c.message,
      };
    });
    return { checks, streaks };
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

    await this.recordDowntimeGap();

    const [raw, prevStreaks, maintenance] = await Promise.all([
      this.runChecks(),
      this.readStreaks(),
      this.maintenance(),
    ]);
    const { checks, streaks } = this.evaluate(raw, prevStreaks);
    const sample: Sample = {
      t: Date.now(),
      c: Object.fromEntries(
        checks.map((c) => [c.id, { s: c.status, ms: c.latency_ms }]),
      ),
    };

    try {
      const pipe = this.redis.multi();
      // Samples are always kept: they're also the "API was alive" heartbeat.
      pipe.lpush(KEY.samples, JSON.stringify(sample));
      pipe.ltrim(KEY.samples, 0, SAMPLE_LIMIT - 1);
      pipe.hset(KEY.streak, streaks);
      // Planned deploys and boot warm-up don't count against uptime.
      if (!maintenance) {
        const today = KEY.day(dayKey());
        for (const c of checks) {
          if (c.status === 'starting') continue;
          pipe.hincrby(today, `${c.id}:${c.status}`, 1);
        }
        pipe.expire(today, (HISTORY_DAYS + 2) * 86400);
      }
      await pipe.exec();
      if (!maintenance) await this.trackIncidents(checks);
    } catch (err) {
      this.logger.warn(
        `Status sample not recorded: ${err instanceof Error ? err.message : err}`,
      );
    }
  }

  /**
   * The API probes itself, so while it's down nothing is recorded. On the
   * first probe after boot, turn that silence into a recorded API outage,
   * unless it was a planned deploy.
   */
  private gapChecked = false;

  private async recordDowntimeGap(): Promise<void> {
    if (this.gapChecked) return;
    this.gapChecked = true;
    try {
      const [last] = await this.redis.lrange(KEY.samples, 0, 0);
      const lastAt = last ? (JSON.parse(last) as Sample).t : null;
      const gap = downtimeGap(lastAt, Date.now());
      if (!gap) return;

      if (await this.redis.exists(KEY.maintenance)) return;
      const deploy = await this.redis.get(KEY.lastDeploy);
      if (deploy) {
        const [from, to] = deploy.split('|').map(Number);
        // Planned if the deploy window overlaps the silent window.
        if (from <= gap.to && (to || Date.now()) >= gap.from) return;
      }

      const pipe = this.redis.multi();
      const perDay = new Map<string, number>();
      for (let t = gap.from; t < gap.from + gap.minutes * 60_000; t += 60_000) {
        const day = KEY.day(dayKey(new Date(t)));
        perDay.set(day, (perDay.get(day) ?? 0) + 1);
      }
      for (const [day, n] of perDay) {
        pipe.hincrby(day, 'api:down', n);
        pipe.expire(day, (HISTORY_DAYS + 2) * 86400);
      }
      const incident: Incident = {
        id: `api-${gap.from}`,
        component: 'api',
        component_name: this.meta('api').name,
        status: 'down',
        message: `API unreachable for ~${gap.minutes} min (no probes recorded)`,
        started_at: new Date(gap.from).toISOString(),
        resolved_at: new Date(gap.to).toISOString(),
      };
      pipe.lpush(KEY.incidents, JSON.stringify(incident));
      pipe.ltrim(KEY.incidents, 0, INCIDENT_LIMIT - 1);
      await pipe.exec();
      this.logger.warn(incident.message);
    } catch (err) {
      this.logger.warn(
        `Downtime gap check failed: ${err instanceof Error ? err.message : err}`,
      );
    }
  }

  private async trackIncidents(checks: ComponentCheck[]) {
    const open = (await this.redis.hgetall(KEY.open)) ?? {};
    const now = new Date().toISOString();

    for (const c of checks) {
      // Warming up: leave incidents as they are until we know more.
      if (c.status === 'starting') continue;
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
    const [raw, prevStreaks, maintenance, history, metrics] = await Promise.all(
      [
        this.runChecks(),
        this.readStreaks(),
        this.maintenance(),
        this.history(),
        this.metrics(),
      ],
    );
    // Live probe + the streak the recorder has seen, so one bad live probe
    // can't flip the page to an outage on its own.
    const { checks } = this.evaluate(raw, prevStreaks);
    const overall = overallState(
      checks.map((c) => c.status),
      { maintenance: Boolean(maintenance) },
    );
    return {
      overall,
      maintenance,
      warming_up: this.warmingUp(),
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
