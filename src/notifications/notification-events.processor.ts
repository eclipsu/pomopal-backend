import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import {
  JOB_PAUSE_NUDGE,
  JOB_POMODORO_COMPLETED,
  QUEUE_EVENTS,
} from '../queue/queue.constants';
import type {
  PauseNudgeJob,
  PomodoroCompletedJob,
} from './notification-jobs.types';
import { NotificationsService } from './notifications.service';

@Processor(QUEUE_EVENTS)
export class NotificationEventsProcessor extends WorkerHost {
  private readonly logger = new Logger(NotificationEventsProcessor.name);

  constructor(private readonly notifications: NotificationsService) {
    super();
  }

  async process(job: Job<PomodoroCompletedJob | PauseNudgeJob>): Promise<void> {
    if (job.name === JOB_PAUSE_NUDGE) {
      await this.notifications.handlePauseNudge(job.data as PauseNudgeJob);
      return;
    }
    if (job.name !== JOB_POMODORO_COMPLETED) return;
    const data = job.data as PomodoroCompletedJob;
    try {
      await this.notifications.handlePomodoroCompleted(data);
    } catch (err) {
      this.logger.error(
        `pomodoro-completed failed ${data.sessionId}`,
        err instanceof Error ? err.stack : String(err),
      );
      throw err;
    }
  }
}
