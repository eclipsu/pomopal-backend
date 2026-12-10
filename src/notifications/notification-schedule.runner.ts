import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThanOrEqual, Repository } from 'typeorm';
import { Streak } from '../entities/streak.entity';
import { Session, SessionType } from '../entities/sessions.entity';
import { DailyStat } from '../entities/daily-stat.entity';
import { User } from '../entities/user.entity';
import { NotificationsService } from './notifications.service';
import { NotificationStatsService } from './notification-stats.service';
import { LeaderboardService } from '../leaderboard/leaderboard.service';
import {
  daysBetweenYmd,
  localHourInTz,
  localMinuteOfDayInTz,
  localWeekdayInTz,
  normalizeTimezone,
  streakDateToYmd,
  todayInTz,
} from '../common/time';
import { STREAK_GRACE_DAYS } from '../streaks/streak.constants';
import { StreaksService } from '../streaks/streaks.service';
import type { EvaluateUserJob } from './notification-jobs.types';
import { computeFocusInsights, INSIGHTS_LOOKBACK_DAYS } from './focus-insights';
import {
  isSlotOpen,
  nudgeWindow,
  SEND_WINDOWS,
  SendWindow,
} from './send-slots';
import { EmailEngagementService } from '../engagement/email-engagement.service';

const MIN_SESSIONS_FOR_NUDGE = 5;
const COMEBACK_DAYS = STREAK_GRACE_DAYS + 1;
const DEFAULT_FOCUS_HOUR = 17;
const SUNDAY = 0;
const MONDAY = 1;
const WEDNESDAY = 3;

type Check = EvaluateUserJob['checks'][number];

/**
 * Order matters when two slots open on the same tick: the engagement gate
 * lets only one email through, so the more important check goes first.
 */
const CHECK_PRIORITY: Check[] = [
  'streak_last_call',
  'streak_at_risk',
  'streak_update',
  'weekly_rank',
  'focus_insights',
  'daily_nudge',
  'comeback',
  'winback',
];

@Injectable()
export class NotificationScheduleRunner {
  private readonly logger = new Logger(NotificationScheduleRunner.name);
  private scanInFlight = false;
  /** userId → preferred hour, recomputed once per local day. */
  private readonly preferredHourCache = new Map<
    string,
    { day: string; hour: number | null }
  >();

  constructor(
    @InjectRepository(Streak)
    private readonly streakRepo: Repository<Streak>,
    @InjectRepository(Session)
    private readonly sessionRepo: Repository<Session>,
    @InjectRepository(DailyStat)
    private readonly dailyStatRepo: Repository<DailyStat>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly notifications: NotificationsService,
    private readonly stats: NotificationStatsService,
    private readonly leaderboard: LeaderboardService,
    private readonly engagement: EmailEngagementService,
    private readonly streaks: StreaksService,
  ) {}

  /**
   * Retention sweep, every SCAN_EVERY_MINUTES. Each check fires at a
   * per-user, per-day random minute inside its window (see send-slots.ts);
   * the engagement gate then decides whether an email may actually go out.
   */
  async scanTick(): Promise<{ users: number; enqueued: number }> {
    if (this.scanInFlight) {
      this.logger.warn('scan already running; skipping overlap');
      return { users: 0, enqueued: 0 };
    }
    this.scanInFlight = true;
    try {
      const users = await this.userRepo.find({
        select: ['id', 'email', 'time_zone'],
      });
      let enqueued = 0;

      for (const user of users) {
        const tz = normalizeTimezone(user.time_zone);
        const today = todayInTz(tz);
        const checks = await this.dueChecks(
          user.id,
          tz,
          today,
          localMinuteOfDayInTz(tz),
          localWeekdayInTz(tz),
        );
        if (checks.length === 0) continue;

        try {
          await this.evaluateUser({
            v: 1,
            userId: user.id,
            email: user.email,
            tz,
            today,
            hour: localHourInTz(tz),
            checks,
          });
          enqueued += 1;
        } catch (err) {
          this.logger.warn(
            `evaluate failed ${user.id}: ${err instanceof Error ? err.message : err}`,
          );
        }
      }

      if (enqueued > 0) {
        this.logger.log(
          `scan done: ${enqueued}/${users.length} users had checks`,
        );
      }
      return { users: users.length, enqueued };
    } finally {
      this.scanInFlight = false;
    }
  }

  private async dueChecks(
    userId: string,
    tz: string,
    today: string,
    nowMinute: number,
    weekday: number,
  ): Promise<Check[]> {
    const open = (check: Check, window: SendWindow) =>
      isSlotOpen(nowMinute, userId, check, today, window);
    const due = new Set<Check>();

    if (open('streak_at_risk', SEND_WINDOWS.streak_at_risk)) {
      due.add('streak_at_risk');
    }
    if (open('streak_last_call', SEND_WINDOWS.streak_last_call)) {
      due.add('streak_last_call');
    }
    if (open('comeback', SEND_WINDOWS.comeback)) due.add('comeback');
    if (open('winback', SEND_WINDOWS.winback)) due.add('winback');
    if (
      weekday === SUNDAY &&
      open('streak_update', SEND_WINDOWS.streak_update)
    ) {
      due.add('streak_update');
    }
    if (weekday === MONDAY && open('weekly_rank', SEND_WINDOWS.weekly_rank)) {
      due.add('weekly_rank');
    }
    if (
      weekday === WEDNESDAY &&
      open('focus_insights', SEND_WINDOWS.focus_insights)
    ) {
      due.add('focus_insights');
    }

    const preferred = await this.cachedPreferredHour(userId, tz, today);
    if (open('daily_nudge', nudgeWindow(preferred ?? DEFAULT_FOCUS_HOUR))) {
      due.add('daily_nudge');
    }

    return CHECK_PRIORITY.filter((c) => due.has(c));
  }

  private async cachedPreferredHour(
    userId: string,
    tz: string,
    today: string,
  ): Promise<number | null> {
    const hit = this.preferredHourCache.get(userId);
    if (hit?.day === today) return hit.hour;
    const hour = await this.preferredFocusHour(userId, tz);
    this.preferredHourCache.set(userId, { day: today, hour });
    return hour;
  }

  async evaluateUser(job: EvaluateUserJob): Promise<void> {
    for (const check of job.checks) {
      try {
        switch (check) {
          case 'streak_at_risk':
            await this.maybeStreakAtRisk(job, false);
            break;
          case 'streak_last_call':
            await this.maybeStreakAtRisk(job, true);
            break;
          case 'comeback':
            await this.maybeComeback(job);
            break;
          case 'streak_update':
            await this.maybeStreakUpdate(job);
            break;
          case 'daily_nudge':
            await this.maybeDailyNudge(job);
            break;
          case 'weekly_rank':
            await this.maybeWeeklyRank(job);
            break;
          case 'focus_insights':
            await this.maybeFocusInsights(job);
            break;
          case 'winback':
            await this.maybeWinback(job);
            break;
        }
      } catch (err) {
        this.logger.warn(
          `${check} failed for ${job.userId}: ${err instanceof Error ? err.message : err}`,
        );
      }
    }
  }

  async preferredFocusHour(userId: string, tz: string): Promise<number | null> {
    const rows = await this.sessionRepo
      .createQueryBuilder('s')
      .select(`EXTRACT(HOUR FROM s.started_at AT TIME ZONE :tz)`, 'hour')
      .addSelect('COUNT(*)', 'cnt')
      .where('s.userId = :userId', { userId })
      .andWhere('s.completed = true')
      .andWhere('s.type = :type', { type: SessionType.POMODORO })
      .groupBy('hour')
      .orderBy('cnt', 'DESC')
      .setParameter('tz', tz)
      .limit(1)
      .getRawOne<{ hour: string }>();

    if (!rows?.hour) return null;
    return Number(rows.hour);
  }

  private async maybeStreakUpdate(job: EvaluateUserJob): Promise<void> {
    const streak = await this.streakRepo.findOne({
      where: { user: { id: job.userId } },
    });
    if (!streak || streak.current_streak <= 0) return;

    const st = await this.streaks.statusOf(streak, job.tz, job.today);
    if (st.status !== 'active' && st.status !== 'at_risk') return;

    await this.notifications.notifyStreakUpdate(
      job.userId,
      streak.current_streak,
      job.today,
      job.email,
      { today: job.today, streak: streak.current_streak },
    );
  }

  /**
   * Grace day 1 (no focus yet today) → evening nudge.
   * Last grace day (missed yesterday) → one "ends at midnight" email instead,
   * so the two never stack on the same evening.
   */
  private async maybeStreakAtRisk(
    job: EvaluateUserJob,
    lastCall: boolean,
  ): Promise<void> {
    const streak = await this.streakRepo.findOne({
      where: { user: { id: job.userId } },
    });
    if (!streak || streak.current_streak <= 0) return;

    const lastActive = streakDateToYmd(streak.last_active_date, job.tz);
    if (!lastActive || lastActive === job.today) return;

    const st = await this.streaks.statusOf(streak, job.tz, job.today);
    if (st.status !== 'at_risk') return;
    const gap = st.gap;

    const stat = await this.dailyStatRepo.findOne({
      where: { user: { id: job.userId }, date: job.today },
    });
    if (stat && stat.session_count > 0) return;

    const graceDaysRemaining = st.days_remaining;
    const isLastChance = graceDaysRemaining === 0;
    if (isLastChance !== lastCall) return;
    await this.notifications.notifyStreakAtRisk(
      job.userId,
      streak.current_streak,
      job.today,
      job.email,
      isLastChance,
      {
        today: job.today,
        graceDays: STREAK_GRACE_DAYS,
        graceDaysRemaining,
        daysAway: gap,
      },
    );
  }

  private async maybeDailyNudge(job: EvaluateUserJob): Promise<void> {
    const completedCount = await this.sessionRepo.count({
      where: {
        user: { id: job.userId },
        completed: true,
        type: SessionType.POMODORO,
      },
    });
    if (completedCount < MIN_SESSIONS_FOR_NUDGE) return;

    const stat = await this.dailyStatRepo.findOne({
      where: { user: { id: job.userId }, date: job.today },
    });
    if (stat && stat.session_count > 0) return;

    const streak = await this.streakRepo.findOne({
      where: { user: { id: job.userId } },
    });
    const lastActive = streak
      ? streakDateToYmd(streak.last_active_date, job.tz)
      : null;
    if (lastActive === job.today) return;

    await this.notifications.notifyDailyNudge(
      job.userId,
      job.today,
      job.email,
      {
        streak: streak?.current_streak ?? 0,
        completedSessions: completedCount,
        today: job.today,
      },
    );
  }

  private async maybeComeback(job: EvaluateUserJob): Promise<void> {
    const lastSession = await this.sessionRepo.findOne({
      where: {
        user: { id: job.userId },
        completed: true,
        type: SessionType.POMODORO,
      },
      order: { ended_at: 'DESC' },
    });

    if (!lastSession?.ended_at) return;

    const lastFocusDate = streakDateToYmd(lastSession.ended_at, job.tz);
    if (!lastFocusDate) return;

    const daysAway = daysBetweenYmd(lastFocusDate, job.today);
    if (daysAway < COMEBACK_DAYS) return;

    const stat = await this.dailyStatRepo.findOne({
      where: { user: { id: job.userId }, date: job.today },
    });
    if (stat && stat.session_count > 0) return;

    await this.notifications.notifyComeback(job.userId, daysAway, job.email, {
      today: job.today,
    });
  }

  private async maybeWeeklyRank(job: EvaluateUserJob): Promise<void> {
    const weekMinutes = await this.stats.weekMinutes(job.userId, job.today);
    if (weekMinutes <= 0) return;
    const weekSessions = await this.stats.weekSessionCount(
      job.userId,
      job.today,
    );
    const rank = await this.leaderboard.getGlobalWeekRank(job.userId);
    await this.notifications.notifyWeeklyRank({
      userId: job.userId,
      email: job.email,
      today: job.today,
      weekMinutes,
      weekSessions,
      rank,
    });
  }

  private async maybeFocusInsights(job: EvaluateUserJob): Promise<void> {
    const since = new Date(
      Date.now() - INSIGHTS_LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
    );
    const sessions = await this.sessionRepo.find({
      where: {
        user: { id: job.userId },
        type: SessionType.POMODORO,
        started_at: MoreThanOrEqual(since),
      },
      select: [
        'id',
        'started_at',
        'planned_duration_minutes',
        'actual_duration_minutes',
        'completed',
      ],
    });

    const insights = computeFocusInsights(
      sessions
        .filter((s) => s.started_at)
        .map((s) => ({
          startedAt: s.started_at,
          plannedMinutes: s.planned_duration_minutes,
          actualMinutes: s.actual_duration_minutes ?? null,
          completed: s.completed,
        })),
      job.tz,
    );
    if (!insights) return;

    await this.notifications.notifyFocusInsights(
      job.userId,
      job.today,
      insights,
      job.email,
    );
  }

  private async maybeWinback(job: EvaluateUserJob): Promise<void> {
    const due = await this.engagement.dueWinback(job.userId);
    if (!due) return;
    await this.notifications.notifyWinback({
      userId: job.userId,
      email: job.email,
      day: due.day,
      cycle: due.cycle,
      extraContext: { today: job.today },
    });
  }
}
