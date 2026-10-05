import { Module } from '@nestjs/common';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';
import { Session } from 'src/entities/sessions.entity';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DailyStatsModule } from 'src/daily-stats/daily-stats.module';
import { StreaksModule } from 'src/streaks/streaks.module';
import { NotificationsModule } from 'src/notifications/notifications.module';
import { LeaderboardModule } from 'src/leaderboard/leaderboard.module';
import { User } from 'src/entities/user.entity';
import { EngagementModule } from 'src/engagement/engagement.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([Session]),
    TypeOrmModule.forFeature([User]),
    DailyStatsModule,
    StreaksModule,
    NotificationsModule,
    LeaderboardModule,
    EngagementModule,
  ],
  controllers: [SessionsController],
  providers: [SessionsService],
})
export class SessionsModule {}
