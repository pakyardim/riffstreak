import {
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  Max,
  Min,
  Validate,
  ValidateIf,
  type ValidationArguments,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';

import { PRACTICE_MODES, type PracticeMode, type SessionReportJson } from '../songs.types';

/** Longest attempt we accept (24 h). */
export const MAX_ATTEMPT_DURATION_MS = 24 * 60 * 60 * 1000;
export const MAX_TRACK_INDEX = 1000;
export const MAX_BAR_INDEX = 100_000;
export const MAX_TOTAL_NOTES = 1_000_000;

const FINITE_NUMBER = { allowNaN: false, allowInfinity: false } as const;

interface BarRangeFields {
  barStart?: number | null;
  barEnd?: number | null;
}

const hasBarRange = (dto: BarRangeFields): boolean => dto.barStart != null || dto.barEnd != null;

/** barStart / barEnd are either both null (whole song) or an inclusive range with end >= start. */
@ValidatorConstraint({ name: 'barRange', async: false })
export class BarRangeConstraint implements ValidatorConstraintInterface {
  validate(_value: unknown, args: ValidationArguments): boolean {
    const { barStart, barEnd } = args.object as BarRangeFields;
    if (barStart == null && barEnd == null) {
      return true;
    }
    return typeof barStart === 'number' && typeof barEnd === 'number' && barEnd >= barStart;
  }

  defaultMessage(): string {
    return 'barStart and barEnd must both be null or form a range with barEnd >= barStart';
  }
}

/** `POST /songs/:id/attempts` — mirrors `CreateAttemptRequest` in songs-api.ts. */
export class CreateAttemptDto {
  @IsIn(PRACTICE_MODES)
  mode!: PracticeMode;

  @IsInt()
  @Min(0)
  @Max(MAX_TRACK_INDEX)
  trackIndex!: number;

  @IsNumber(FINITE_NUMBER)
  @Min(0.1)
  @Max(2)
  speed!: number;

  /** Inclusive score bar index range; both null = whole song. */
  @ValidateIf(hasBarRange)
  @IsInt()
  @Min(0)
  @Max(MAX_BAR_INDEX)
  barStart!: number | null;

  @ValidateIf(hasBarRange)
  @IsInt()
  @Min(0)
  @Max(MAX_BAR_INDEX)
  @Validate(BarRangeConstraint)
  barEnd!: number | null;

  /** Real (wall clock) duration; fractional values are rounded when stored. */
  @IsNumber(FINITE_NUMBER)
  @Min(0)
  @Max(MAX_ATTEMPT_DURATION_MS)
  durationMs!: number;

  @IsNumber(FINITE_NUMBER)
  @Min(0)
  @Max(100)
  accuracyPct!: number;

  @IsNumber(FINITE_NUMBER)
  @Min(0)
  @Max(100)
  pitchAccuracyPct!: number;

  @IsNumber(FINITE_NUMBER)
  @Min(0)
  @Max(100)
  timingAccuracyPct!: number;

  @IsInt()
  @Min(0)
  @Max(MAX_TOTAL_NOTES)
  totalNotes!: number;

  /**
   * SessionReport (libs/practice-engine), stored as sent (strings cleaned, see `cleanDbJson`).
   * Deliberately validated only as an object: no per-result validation or array size cap, so
   * long loop sessions (tens of thousands of results, compacted or not) fit as long as the body
   * stays under `BODY_LIMIT`.
   */
  @IsObject()
  report!: SessionReportJson;
}
