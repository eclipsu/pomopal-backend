/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import {
  BadRequestException,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth/jwt-auth.guard';
import { WrappedService } from './wrapped.service';

@UseGuards(JwtAuthGuard)
@Controller('wrapped')
export class WrappedController {
  constructor(private readonly wrappedService: WrappedService) {}

  /** Years that have a generated Wrapped for the signed-in user. */
  @Get()
  list(@Req() req: any) {
    return this.wrappedService.listYears(req.user.sub);
  }

  @Get(':year')
  get(@Req() req: any, @Param('year', ParseIntPipe) year: number) {
    if (year < 2020 || year > 2100) throw new BadRequestException('Bad year');
    return this.wrappedService.get(req.user.sub, year);
  }
}
