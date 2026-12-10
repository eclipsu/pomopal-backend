import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import {
  GRANTABLE_BADGES,
  type GrantableBadge,
} from '../../badges/badge-catalog';

export class GrantBadgeDto {
  @IsIn(GRANTABLE_BADGES)
  badge!: GrantableBadge;

  /** Why it was given, e.g. "Timer drift on Safari". Shown only to admins. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;
}
