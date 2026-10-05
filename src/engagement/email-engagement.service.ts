import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { EmailEngagement } from '../entities/email-engagement.entity';
import { User } from '../entities/user.entity';
import {
  afterRetentionEmail,
  afterWinbackEmail,
  canSendRetention,
  EngagementSnapshot,
  GateResult,
  initialSnapshot,
  reconcile,
  winbackDue,
} from './engagement-policy';

/** Skip rewriting last_active_at more often than this. */
const ACTIVITY_THROTTLE_SQL = "interval '5 minutes'";

@Injectable()
export class EmailEngagementService {
  private readonly logger = new Logger(EmailEngagementService.name);

  constructor(
    @InjectRepository(EmailEngagement)
    private readonly repo: Repository<EmailEngagement>,
    @InjectRepository(User)
    private readonly users: Repository<User>,
  ) {}

  /**
   * App open, login/refresh, pomodoro start. Answers a pending email if
   * within the response window and brings suppressed/gone users back.
   * Never throws — callers are on hot auth paths.
   */
  async recordActivity(userId: string): Promise<void> {
    try {
      const now = new Date();
      await this.users.query(
        `UPDATE users SET last_active_at = now()
          WHERE id = $1
            AND (last_active_at IS NULL OR last_active_at < now() - ${ACTIVITY_THROTTLE_SQL})`,
        [userId],
      );
      const row = await this.repo.findOne({ where: { user_id: userId } });
      if (!row) return;
      const before = this.toSnapshot(row);
      const after = reconcile(before, now, now);
      if (after !== before) await this.save(userId, after);
    } catch (err) {
      this.logger.warn(
        `recordActivity failed for ${userId}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }

  /** Load + reconcile (expires response windows). Persists any change. */
  async refresh(userId: string, now = new Date()): Promise<EngagementSnapshot> {
    const [row, user] = await Promise.all([
      this.repo.findOne({ where: { user_id: userId } }),
      this.users.findOne({
        where: { id: userId },
        select: ['id', 'last_active_at'],
      }),
    ]);
    const activityAt = user?.last_active_at ?? null;

    if (!row) {
      const initial = initialSnapshot(activityAt, now);
      await this.save(userId, initial);
      return initial;
    }

    const before = this.toSnapshot(row);
    const after = reconcile(before, activityAt, now);
    if (after !== before) await this.save(userId, after);
    return after;
  }

  async gateRetention(userId: string, urgent = false): Promise<GateResult> {
    const now = new Date();
    return canSendRetention(await this.refresh(userId, now), now, urgent);
  }

  async recordRetentionEmail(userId: string): Promise<void> {
    const now = new Date();
    const snap = await this.refresh(userId, now);
    await this.save(userId, afterRetentionEmail(snap, now));
  }

  /** Due win-back day plus a per-suppression id for dedupe, or null. */
  async dueWinback(
    userId: string,
  ): Promise<{ day: number; cycle: string } | null> {
    const now = new Date();
    const snap = await this.refresh(userId, now);
    const day = winbackDue(snap, now);
    if (day == null || !snap.suppressedAt) return null;
    return { day, cycle: snap.suppressedAt.toISOString().slice(0, 10) };
  }

  async recordWinback(userId: string): Promise<void> {
    const now = new Date();
    const snap = await this.refresh(userId, now);
    await this.save(userId, afterWinbackEmail(snap, now));
  }

  /** For broadcasts: user ids we should not email at all. */
  async goneUserIds(userIds: string[]): Promise<Set<string>> {
    if (!userIds.length) return new Set();
    const rows = await this.repo.find({
      where: { user_id: In(userIds), state: 'gone' },
      select: ['user_id'],
    });
    return new Set(rows.map((r) => r.user_id));
  }

  private toSnapshot(row: EmailEngagement): EngagementSnapshot {
    return {
      state: row.state,
      unansweredCount: row.unanswered_count,
      pendingEmailAt: row.pending_email_at,
      suppressedAt: row.suppressed_at,
      winbackStep: row.winback_step,
      recentEmailAt: (row.recent_email_at ?? []).map((s) => new Date(s)),
    };
  }

  private async save(userId: string, s: EngagementSnapshot): Promise<void> {
    await this.repo.save({
      user_id: userId,
      state: s.state,
      unanswered_count: s.unansweredCount,
      pending_email_at: s.pendingEmailAt,
      suppressed_at: s.suppressedAt,
      winback_step: s.winbackStep,
      recent_email_at: s.recentEmailAt.map((d) => d.toISOString()),
    });
  }
}
