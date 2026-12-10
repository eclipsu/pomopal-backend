import { Injectable, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Streak } from 'src/entities/streak.entity';
import { User } from 'src/entities/user.entity';
import { IMAGES } from '../notifications/notifications.service';
import {
  todayInTz,
  yesterdayInTz,
  normalizeTimezone,
  streakDateToYmd,
} from 'src/common/time';
import { MailService } from '../mail/mail.service';
import { StreakPause } from 'src/entities/streak-pause.entity';
import {
  applyActivity,
  checkRepair,
  FREEZE_EARN_EVERY,
  isPausedDay,
  MAX_FREEZES,
  RepairCheck,
  StreakPauseRange,
  streakStatus,
} from './streak-protection';

const PAUSE_CACHE_MS = 60_000;

export type StreakReviveStatus = 'none' | 'active' | 'at_risk' | 'broken';

export interface StreakReviveEligibility {
  status: StreakReviveStatus;
  eligible: boolean;
  reason: string;
  current_streak: number;
  displayed_streak: number;
  longest_streak: number;
  last_active_date: string | null;
  grace_days_remaining?: number;
}

@Injectable()
export class StreaksService {
  private pauseCache: { at: number; rows: StreakPauseRange[] } | null = null;

  constructor(
    @InjectRepository(Streak) private streakRepo: Repository<Streak>,
    @InjectRepository(User) private userRepo: Repository<User>,
    @InjectRepository(StreakPause) private pauseRepo: Repository<StreakPause>,
    private readonly mailService: MailService,
  ) {}

  async getRecord(userId: string): Promise<Streak | null> {
    return this.streakRepo.findOne({
      where: { user: { id: userId } },
    });
  }

  /** Admin streak pauses, cached briefly — every streak read needs them. */
  async pauses(): Promise<StreakPauseRange[]> {
    if (this.pauseCache && Date.now() - this.pauseCache.at < PAUSE_CACHE_MS) {
      return this.pauseCache.rows;
    }
    const rows = await this.pauseRepo.find({ order: { start_date: 'ASC' } });
    const ranges = rows.map((r) => ({
      start_date: String(r.start_date).slice(0, 10),
      end_date: String(r.end_date).slice(0, 10),
    }));
    this.pauseCache = { at: Date.now(), rows: ranges };
    return ranges;
  }

  /** Protection-aware status for a stored streak (used by notifications too). */
  async statusOf(streak: Streak, tz: string, today = todayInTz(tz)) {
    const lastActive = streakDateToYmd(streak.last_active_date, tz);
    return streakStatus(
      streak.current_streak,
      lastActive,
      streak.freezes ?? 0,
      today,
      await this.pauses(),
    );
  }

  async update(user: User, date: string) {
    let streak = await this.streakRepo.findOne({
      where: { user: { id: user.id } },
    });

    if (!streak) {
      streak = this.streakRepo.create({
        user,
        current_streak: 1,
        longest_streak: 1,
        last_active_date: date,
        freeze_progress: 1,
      });
      return this.streakRepo.save(streak);
    }

    const lastActive = streakDateToYmd(
      streak.last_active_date,
      normalizeTimezone(user.time_zone),
    );
    if (lastActive && lastActive >= date) return streak;

    const result = applyActivity(
      {
        current_streak: streak.current_streak,
        longest_streak: streak.longest_streak,
        freezes: streak.freezes ?? 0,
        freeze_progress: streak.freeze_progress ?? 0,
        last_active_date: lastActive,
      },
      date,
      await this.pauses(),
    );

    streak.current_streak = result.current_streak;
    streak.longest_streak = result.longest_streak;
    streak.freezes = result.freezes;
    streak.freeze_progress = result.freeze_progress;
    streak.last_active_date = date;
    if (result.frozen.length) {
      streak.frozen_dates = [
        ...(streak.frozen_dates ?? []),
        ...result.frozen,
      ].slice(-30);
    }
    if (result.lost > 0) {
      streak.lost_streak = result.lost;
      streak.lost_on = date;
    }

    return this.streakRepo.save(streak);
  }

  async get(userId: string) {
    const streak = await this.streakRepo.findOne({
      where: { user: { id: userId } },
      relations: ['user'],
    });

    const empty = {
      current_streak: 0,
      longest_streak: streak?.longest_streak ?? 0,
      last_active_date: null,
      grace_days_remaining: 0,
      status: 'none' as const,
      freezes: streak?.freezes ?? 0,
      max_freezes: MAX_FREEZES,
      freeze_progress: streak?.freeze_progress ?? 0,
      freeze_earn_every: FREEZE_EARN_EVERY,
      freezes_pending: 0,
      frozen_dates: streak?.frozen_dates ?? [],
      paused_today: false,
      repair: null as RepairCheck | null,
    };
    if (!streak) return empty;

    const tz = normalizeTimezone(streak.user?.time_zone);
    const today = todayInTz(tz);
    const pauses = await this.pauses();
    const lastActive = streakDateToYmd(streak.last_active_date, tz);
    const st = streakStatus(
      streak.current_streak,
      lastActive,
      streak.freezes ?? 0,
      today,
      pauses,
    );
    const repair = checkRepair(
      this.repairState(streak, lastActive),
      today,
      pauses,
    );

    return {
      ...empty,
      current_streak: st.status === 'broken' ? 0 : streak.current_streak,
      last_active_date: lastActive,
      grace_days_remaining: st.days_remaining,
      status: st.status,
      freezes_pending: st.freezes_pending,
      paused_today: isPausedDay(today, pauses),
      repair,
    };
  }

  /** User-initiated repair (once per REPAIR_COOLDOWN_DAYS). */
  async repair(userId: string) {
    const streak = await this.streakRepo.findOne({
      where: { user: { id: userId } },
      relations: ['user'],
    });
    if (!streak) throw new BadRequestException('No streak to repair');

    const tz = normalizeTimezone(streak.user?.time_zone);
    const today = todayInTz(tz);
    const lastActive = streakDateToYmd(streak.last_active_date, tz);
    const check = checkRepair(
      this.repairState(streak, lastActive),
      today,
      await this.pauses(),
    );
    if (!check.repairable) throw new BadRequestException(check.reason);

    if (check.mode === 'lost') {
      streak.current_streak = check.streak;
    } else {
      // Back into at-risk: alive, but needs a session today.
      streak.last_active_date = yesterdayInTz(tz);
    }
    streak.longest_streak = Math.max(
      streak.longest_streak,
      streak.current_streak,
    );
    streak.lost_streak = 0;
    streak.lost_on = null;
    streak.last_repair_on = today;
    await this.streakRepo.save(streak);

    return this.get(userId);
  }

  private repairState(streak: Streak, lastActive: string | null) {
    return {
      current_streak: streak.current_streak,
      last_active_date: lastActive,
      freezes: streak.freezes ?? 0,
      lost_streak: streak.lost_streak ?? 0,
      lost_on: streak.lost_on ? String(streak.lost_on).slice(0, 10) : null,
      last_repair_on: streak.last_repair_on
        ? String(streak.last_repair_on).slice(0, 10)
        : null,
    };
  }

  listPauses() {
    return this.pauseRepo.find({ order: { start_date: 'DESC' } });
  }

  async addPause(start_date: string, end_date: string, reason = '') {
    if (end_date < start_date) {
      throw new BadRequestException('end_date must be on or after start_date');
    }
    const row = await this.pauseRepo.save(
      this.pauseRepo.create({ start_date, end_date, reason }),
    );
    this.pauseCache = null;
    return row;
  }

  async removePause(id: string) {
    await this.pauseRepo.delete(id);
    this.pauseCache = null;
    return { deleted: true };
  }

  async getReviveEligibility(userId: string): Promise<StreakReviveEligibility> {
    const streak = await this.streakRepo.findOne({
      where: { user: { id: userId } },
      relations: ['user'],
    });

    if (!streak || !streak.last_active_date) {
      return {
        status: 'none',
        eligible: false,
        reason: 'No streak record for this user',
        current_streak: 0,
        displayed_streak: 0,
        longest_streak: streak?.longest_streak ?? 0,
        last_active_date: null,
        grace_days_remaining: 0,
      };
    }

    const tz = normalizeTimezone(streak.user?.time_zone);
    const today = todayInTz(tz);
    const lastActive = streakDateToYmd(streak.last_active_date, tz);

    const base = {
      current_streak: streak.current_streak,
      longest_streak: streak.longest_streak,
      last_active_date: lastActive,
    };

    if (!lastActive) {
      return {
        ...base,
        status: 'broken',
        eligible: false,
        reason: 'Invalid last active date',
        displayed_streak: 0,
        grace_days_remaining: 0,
      };
    }

    const st = streakStatus(
      streak.current_streak,
      lastActive,
      streak.freezes ?? 0,
      today,
      await this.pauses(),
    );

    if (st.status === 'active') {
      return {
        ...base,
        status: 'active',
        eligible: false,
        reason: 'Streak is active — user focused today',
        displayed_streak: streak.current_streak,
        grace_days_remaining: st.days_remaining,
      };
    }

    if (st.status === 'at_risk') {
      const remaining = st.days_remaining;
      return {
        ...base,
        status: 'at_risk',
        eligible: false,
        reason:
          remaining === 0
            ? 'Streak is at risk — last day before it breaks'
            : `Streak is at risk — ${remaining} day${remaining === 1 ? '' : 's'} left`,
        displayed_streak: streak.current_streak,
        grace_days_remaining: remaining,
      };
    }

    if (streak.current_streak === 0) {
      return {
        ...base,
        status: 'broken',
        eligible: false,
        reason: 'No streak count to restore',
        displayed_streak: 0,
        grace_days_remaining: 0,
      };
    }

    return {
      ...base,
      status: 'broken',
      eligible: true,
      reason: 'Eligible — streak is broken and can be revived',
      displayed_streak: 0,
      grace_days_remaining: 0,
    };
  }

  async reviveStreak(userId: string): Promise<{
    restored: boolean;
    current_streak: number;
  }> {
    const eligibility = await this.getReviveEligibility(userId);
    if (!eligibility.eligible) {
      throw new BadRequestException(eligibility.reason);
    }

    const streak = await this.streakRepo.findOne({
      where: { user: { id: userId } },
      relations: ['user'],
    });
    if (!streak) throw new BadRequestException('No streak found');

    const tz = normalizeTimezone(streak.user?.time_zone);
    // Put user back into at-risk (1 day into grace) so they must focus soon.
    const yesterday = yesterdayInTz(tz);
    streak.last_active_date = yesterday;
    await this.streakRepo.save(streak);

    return { restored: true, current_streak: streak.current_streak };
  }

  async restoreStreak(
    email: string,
  ): Promise<{ restored: boolean; current_streak: number }> {
    const user = await this.userRepo.findOne({ where: { email } });
    if (!user) throw new BadRequestException('User not found');

    const result = await this.reviveStreak(user.id);

    if (this.mailService.isConfigured()) {
      await this.mailService
        .sendAnnouncement({
          to: email,
          title: 'Streak restored',
          body: `Life happens, we understand that you can not always be productive. We restored your ${result.current_streak}-day streak. We will be introducing streak restores rewards in future. Thank you so much for using Pomopal and we hope to see your streak go up again.`,
          imageUrl: IMAGES.super,
        })
        .catch(() => null);
    }

    return result;
  }
}
