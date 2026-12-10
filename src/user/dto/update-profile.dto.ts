import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { STATUS_DURATIONS, type StatusDuration } from '../profile-status';

export class UpdateBioDto {
  /** Empty string or null clears the bio. */
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(190)
  bio!: string | null;
}

export class SetStatusDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  text!: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  emoji?: string | null;

  @IsIn(STATUS_DURATIONS)
  duration!: StatusDuration;
}

/** Crop rectangle (source pixels) for animated avatars; stills are cropped client-side. */
export class AvatarCropDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  crop_x?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  crop_y?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  crop_w?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  crop_h?: number;
}
