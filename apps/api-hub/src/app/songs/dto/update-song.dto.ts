import { Transform } from 'class-transformer';
import { IsNotEmpty, IsObject, IsOptional, IsString, MaxLength, ValidateIf } from 'class-validator';

import { cleanDbText } from '../../common/db-text';
import { MAX_SONG_TEXT_LENGTH, type SongPracticeSettings } from '../songs.types';

/** Drops characters Postgres cannot store, then trims, so a title of only NUL bytes is "empty". */
const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? cleanDbText(value).trim() : value;

/** `PATCH /songs/:id`. Omitted fields are left unchanged. */
export class UpdateSongDto {
  /** Must be a non-empty string when present (null is rejected). */
  @ValidateIf((_dto: UpdateSongDto, value: unknown) => value !== undefined)
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_SONG_TEXT_LENGTH)
  title?: string;

  /** null or a blank string clears the artist. */
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(MAX_SONG_TEXT_LENGTH)
  artist?: string | null;

  /** Replaces the stored practice settings as a whole; null clears them. */
  @IsOptional()
  @IsObject()
  settings?: SongPracticeSettings | null;
}
