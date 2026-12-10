import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DailyStat } from '../entities/daily-stat.entity';
import { UserBadge } from '../entities/user-badge.entity';
import { User } from '../entities/user.entity';
import { BadgesService } from './badges.service';

@Module({
  imports: [TypeOrmModule.forFeature([UserBadge, User, DailyStat])],
  providers: [BadgesService],
  exports: [BadgesService],
})
export class BadgesModule {}
