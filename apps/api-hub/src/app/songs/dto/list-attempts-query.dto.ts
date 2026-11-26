import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, Max, Min } from 'class-validator';

export const DEFAULT_ATTEMPT_LIMIT = 20;
export const MAX_ATTEMPT_LIMIT = 200;

/** Query strings arrive as strings: "true"/"1" -> true, "false"/"0" -> false, others stay invalid. */
function parseBooleanFlag({ value }: { value: unknown }): unknown {
  if (value === true || value === 'true' || value === '1') {
    return true;
  }
  if (value === false || value === 'false' || value === '0') {
    return false;
  }
  return value;
}

/** `GET /songs/:id/attempts?limit=20&full=true` */
export class ListAttemptsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_ATTEMPT_LIMIT)
  limit?: number;

  /** Include each attempt's full SessionReport. */
  @IsOptional()
  @Transform(parseBooleanFlag)
  @IsBoolean()
  full?: boolean;
}
