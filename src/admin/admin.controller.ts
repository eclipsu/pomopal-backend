import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AdminGuard } from '../auth/guards/admin/admin.guard';
import { AdminService } from './admin.service';
import { TestSendNotificationDto } from './dto/test-send.dto';
import { ReviveStreakDto } from './dto/revive-streak.dto';
import { BroadcastAnnouncementDto } from './dto/announcement.dto';
import { PreviewNotificationDto } from './dto/preview-notification.dto';
import { CreateStreakPauseDto } from './dto/streak-pause.dto';
import { StreaksService } from '../streaks/streaks.service';
import { BadgesService } from '../badges/badges.service';
import { GRANTABLE_BADGES, type GrantableBadge } from '../badges/badge-catalog';
import { GrantBadgeDto } from './dto/grant-badge.dto';

@Controller('admin')
@UseGuards(AdminGuard)
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly streaks: StreaksService,
    private readonly badges: BadgesService,
  ) {}

  /** Badges a user shows (computed + stored). */
  @Get('users/:id/badges')
  getUserBadges(@Param('id', ParseUUIDPipe) id: string) {
    return this.badges.forUser(id);
  }

  @Post('users/:id/badges')
  grantBadge(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: GrantBadgeDto,
    @Req() req: { user: { sub: string } },
  ) {
    return this.badges.grant(id, dto.badge, String(req.user.sub), dto.note);
  }

  @Delete('users/:id/badges/:badge')
  revokeBadge(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('badge') badge: string,
  ) {
    if (!(GRANTABLE_BADGES as readonly string[]).includes(badge)) {
      throw new BadRequestException(`${badge} can't be removed by hand`);
    }
    return this.badges.revoke(id, badge as GrantableBadge);
  }

  @Get('users')
  listUsers(@Query('q') q?: string, @Query('limit') limit?: string) {
    return this.admin.listUsers(q, limit ? Number(limit) : 50);
  }

  @Get('users/:id/streak-status')
  getUserStreakStatus(@Param('id') id: string) {
    return this.admin.getUserStreakStatus(id);
  }

  @Post('test-send')
  testSend(@Body() dto: TestSendNotificationDto) {
    return this.admin.testSend(dto);
  }

  @Post('run-notification-scan')
  runNotificationScan() {
    return this.admin.runNotificationScan();
  }

  @Post('revive-streak')
  reviveStreak(@Body() dto: ReviveStreakDto) {
    return this.admin.reviveStreak(dto);
  }

  /** Date ranges (e.g. outages) that never count against anyone's streak. */
  @Get('streak-pauses')
  listStreakPauses() {
    return this.streaks.listPauses();
  }

  @Post('streak-pauses')
  addStreakPause(@Body() dto: CreateStreakPauseDto) {
    return this.streaks.addPause(dto.start_date, dto.end_date, dto.reason);
  }

  @Delete('streak-pauses/:id')
  removeStreakPause(@Param('id', ParseUUIDPipe) id: string) {
    return this.streaks.removePause(id);
  }

  @Post('announcement')
  broadcastAnnouncement(@Body() dto: BroadcastAnnouncementDto) {
    return this.admin.broadcastAnnouncement(dto);
  }

  @Post('preview-notification')
  previewNotification(@Body() dto: PreviewNotificationDto) {
    return this.admin.previewNotification(dto);
  }
}
