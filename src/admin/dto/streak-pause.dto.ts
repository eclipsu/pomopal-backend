import { IsDateString, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateStreakPauseDto {
  @IsDateString({ strict: true })
  start_date!: string;

  @IsDateString({ strict: true })
  end_date!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}
