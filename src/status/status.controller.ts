import { Controller, Get, HttpCode, UseGuards } from '@nestjs/common';
import { AdminGuard } from '../auth/guards/admin/admin.guard';
import { StatusService } from './status.service';

@Controller()
export class StatusController {
  constructor(private readonly status: StatusService) {}

  /** Admin status page: live checks, 90-day history, incidents, usage. */
  @Get('admin/status')
  @UseGuards(AdminGuard)
  snapshot() {
    return this.status.snapshot();
  }

  /** Public liveness probe (no auth, no details). */
  @Get('health')
  @HttpCode(200)
  health() {
    return this.status.liveness();
  }
}
