/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import {
  Controller,
  Get,
  Param,
  Post,
  Body,
  Patch,
  Req,
  UseGuards,
  Query,
  ParseUUIDPipe,
} from '@nestjs/common';
import { CreateSessionDto } from './dto/createSessions.dto';
import { SessionsService } from './sessions.service';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth/jwt-auth.guard';

@UseGuards(JwtAuthGuard)
@Controller('sessions')
export class SessionsController {
  constructor(private sessionsService: SessionsService) {}

  @Post()
  start(@Req() req: any, @Body() dto: CreateSessionDto): any {
    return this.sessionsService.start(req.user.sub, dto);
  }

  @Get()
  list(
    @Req() req: any,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.sessionsService.list(req.user.sub, {
      limit: limit ? parseInt(limit) : undefined,
      offset: offset ? parseInt(offset) : undefined,
    });
  }

  @Patch(':id/heartbeat')
  apply(
    @Req() req: any,
    @Param('id') id: string,
    @Body('elapsed_seconds') elapsedSeconds?: number,
  ) {
    return this.sessionsService.apply(req.user.sub, id, elapsedSeconds);
  }

  @Patch(':id/pause')
  pause(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.sessionsService.pause(req.user.sub, id);
  }

  @Patch(':id/resume')
  resume(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.sessionsService.resume(req.user.sub, id);
  }

  @Patch(':id/complete')
  complete(@Req() req: any, @Param('id') id: string) {
    return this.sessionsService.complete(req.user.sub, id);
  }
}
