import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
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

@Controller('admin')
@UseGuards(AdminGuard)
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly streaks: StreaksService,
  ) {}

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
