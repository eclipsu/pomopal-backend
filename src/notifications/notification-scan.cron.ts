import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { NotificationScheduleRunner } from './notification-schedule.runner';

/**
 * Nest cron drives the retention scan every 10 minutes (SCAN_EVERY_MINUTES);
 * per-user random send slots live in send-slots.ts.
 * BullMQ upsertJobScheduler previously registered scan-hour but stopped
 * advancing (next run stuck in the past) — zero real notifs for days.
 */
@Injectable()
export class NotificationScanCron {
  private readonly logger = new Logger(NotificationScanCron.name);

  constructor(private readonly runner: NotificationScheduleRunner) {}

  @Cron('*/10 * * * *')
  async handleScan(): Promise<void> {
    if (process.env.NOTIFICATION_WORKERS_ENABLED === 'false') {
      this.logger.warn('scan-hour skipped (NOTIFICATION_WORKERS_ENABLED=false)');
      return;
    }
    try {
      const result = await this.runner.scanTick();
      this.logger.debug(
        `Nest cron scan finished users=${result.users} withChecks=${result.enqueued}`,
      );
    } catch (err) {
      this.logger.error(
        `Nest cron scan-hour failed: ${err instanceof Error ? err.message : err}`,
        err instanceof Error ? err.stack : undefined,
      );
    }
  }
}
