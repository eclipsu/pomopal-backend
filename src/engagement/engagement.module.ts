import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EmailEngagement } from '../entities/email-engagement.entity';
import { User } from '../entities/user.entity';
import { EmailEngagementService } from './email-engagement.service';

/** Standalone (no service deps) so auth, sessions and notifications can share it. */
@Module({
  imports: [TypeOrmModule.forFeature([EmailEngagement, User])],
  providers: [EmailEngagementService],
  exports: [EmailEngagementService],
})
export class EngagementModule {}
