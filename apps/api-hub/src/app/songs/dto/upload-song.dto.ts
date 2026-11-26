import { Transform } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

import { cleanSongText } from '../song-text';

/**
 * title / artist are read from the song file's own metadata, which can be longer than
 * MAX_SONG_TEXT_LENGTH or contain control characters: they are cleaned and truncated instead of
 * rejected (a blank result falls back to the summary / file name in SongsService).
 */
const toSongText = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? cleanSongText(value) : value;

/** Text fields of the `POST /songs` multipart body (the file itself is `file`). */
export class UploadSongDto {
  /** JSON-encoded SongSummary. */
  @IsString()
  @IsNotEmpty()
  summary!: string;

  /** Overrides summary.title. Blank = fall back to the summary / file name. */
  @IsOptional()
  @Transform(toSongText)
  @IsString()
  title?: string;

  /** Overrides summary.artist. Blank = fall back to the summary. */
  @IsOptional()
  @Transform(toSongText)
  @IsString()
  artist?: string;
}
