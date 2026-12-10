import {
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { DailyStat } from '../entities/daily-stat.entity';
import { UserBadge } from '../entities/user-badge.entity';
import { User } from '../entities/user.entity';
import {
  badgesFor,
  GEEKED_MINUTES,
  previousWeekStart,
  type BadgeDto,
  type GrantableBadge,
} from './badge-catalog';

@Injectable()
export class BadgesService implements OnApplicationBootstrap {
  private readonly logger = new Logger(BadgesService.name);

  constructor(
    @InjectRepository(UserBadge)
    private readonly badgeRepo: Repository<UserBadge>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(DailyStat)
    private readonly dailyRepo: Repository<DailyStat>,
  ) {}

  /** Badges for many users at once (3 queries total). */
  async forUsers(userIds: string[]): Promise<Map<string, BadgeDto[]>> {
    const ids = [...new Set(userIds.filter(Boolean))];
    const out = new Map<string, BadgeDto[]>();
    if (!ids.length) return out;

    const [users, stored, geeked] = await Promise.all([
      this.userRepo.find({
        where: { id: In(ids) },
        select: ['id', 'role', 'created_at'],
      }),
      this.badgeRepo.find({ where: { user_id: In(ids) } }),
      this.dailyRepo
        .createQueryBuilder('d')
        .select('d."userId"', 'user_id')
        .addSelect('COUNT(*)', 'days')
        .where('d."userId" IN (:...ids)', { ids })
        .andWhere('d.total_focus_minutes >= :min', { min: GEEKED_MINUTES })
        .groupBy('d."userId"')
        .getRawMany<{ user_id: string; days: string }>(),
    ]);

    const geekedDays = new Map(geeked.map((r) => [r.user_id, Number(r.days)]));
    for (const u of users) {
      out.set(
        u.id,
        badgesFor({
          role: u.role,
          createdAt: u.created_at,
          stored: stored.filter((b) => b.user_id === u.id),
          geekedDays: geekedDays.get(u.id) ?? 0,
        }),
      );
    }
    return out;
  }

  async forUser(userId: string): Promise<BadgeDto[]> {
    return (await this.forUsers([userId])).get(userId) ?? [];
  }

  /** Add `badges` to leaderboard rows (or anything with a user_id). */
  async attach<T extends { user_id: string }>(
    rows: T[],
  ): Promise<(T & { badges: BadgeDto[] })[]> {
    try {
      const map = await this.forUsers(rows.map((r) => r.user_id));
      return rows.map((r) => ({ ...r, badges: map.get(r.user_id) ?? [] }));
    } catch (err) {
      // Badges are decoration; never break the leaderboard over them.
      this.logger.warn(`Badge lookup failed: ${(err as Error).message}`);
      return rows.map((r) => ({ ...r, badges: [] }));
    }
  }

  // --- Max: #1 on the weekly leaderboard -----------------------------------

  onApplicationBootstrap() {
    // Catch up if the box was down when Monday's job should have run.
    void this.awardWeeklyMax().catch((err: Error) =>
      this.logger.warn(`Weekly Max catch-up failed: ${err.message}`),
    );
  }

  /** Mondays 00:15 UTC: give Max to last week's #1. Safe to run twice. */
  @Cron('15 0 * * 1', { timeZone: 'UTC' })
  async awardWeeklyMax(now: Date = new Date()): Promise<string | null> {
    const week = previousWeekStart(now);

    const done = await this.badgeRepo
      .createQueryBuilder('b')
      .where('b.badge = :badge', { badge: 'max' })
      .andWhere('b.last_awarded_for >= :week', { week })
      .getCount();
    if (done > 0) return null;

    const winner = await this.dailyRepo
      .createQueryBuilder('d')
      .select('d."userId"', 'user_id')
      .addSelect('SUM(d.total_focus_minutes)', 'minutes')
      .leftJoin('user_privacy', 'p', 'p.user_id = d."userId"')
      .where('COALESCE(p.show_on_leaderboard, true)')
      .andWhere('d.date >= :week', { week })
      .andWhere('d.date < CAST(:week AS date) + 7', { week })
      .groupBy('d."userId"')
      .having('SUM(d.total_focus_minutes) > 0')
      .orderBy('minutes', 'DESC')
      .addOrderBy('d."userId"', 'ASC')
      .limit(1)
      .getRawOne<{ user_id: string; minutes: string }>();
    if (!winner) return null;

    await this.badgeRepo.query(
      `INSERT INTO user_badges (user_id, badge, count, last_awarded_for)
       VALUES ($1, 'max', 1, $2)
       ON CONFLICT (user_id, badge) DO UPDATE
         SET count = user_badges.count + 1,
             last_awarded_for = EXCLUDED.last_awarded_for,
             updated_at = now()
         WHERE user_badges.last_awarded_for IS NULL
            OR user_badges.last_awarded_for < EXCLUDED.last_awarded_for`,
      [winner.user_id, week],
    );
    this.logger.log(
      `Max for week of ${week}: user ${winner.user_id} (${winner.minutes} min)`,
    );
    return winner.user_id;
  }

  // --- Admin ----------------------------------------------------------------

  async grant(
    userId: string,
    badge: GrantableBadge,
    adminId: string,
    note?: string | null,
  ) {
    const user = await this.userRepo.findOne({
      where: { id: userId },
      select: ['id'],
    });
    if (!user) throw new NotFoundException('User not found');
    await this.badgeRepo.query(
      `INSERT INTO user_badges (user_id, badge, count, note, awarded_by)
       VALUES ($1, $2, 1, $3, $4)
       ON CONFLICT (user_id, badge) DO UPDATE
         SET note = COALESCE(EXCLUDED.note, user_badges.note),
             awarded_by = EXCLUDED.awarded_by,
             updated_at = now()`,
      [userId, badge, note?.trim() || null, adminId],
    );
    return this.forUser(userId);
  }

  async revoke(userId: string, badge: GrantableBadge) {
    await this.badgeRepo.delete({ user_id: userId, badge });
    return this.forUser(userId);
  }
}
