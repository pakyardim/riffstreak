import { BadRequestException } from '@nestjs/common';

import { cleanDbJson } from '../common/db-text';
import { isPlainObject, isSongFormat, SONG_FORMATS, type SongSummaryJson } from './songs.types';

/**
 * Parses and validates the `summary` multipart field of `POST /songs`.
 * Only the fields the server relies on are checked; the object is stored as sent, except that
 * every string is made storable (`cleanDbJson`: file metadata such as MIDI track names can
 * carry NUL bytes, which Postgres rejects).
 * Throws `BadRequestException` with a user-readable message when invalid.
 */
export function parseSongSummary(raw: string): SongSummaryJson {
  let value: unknown;
  try {
    value = cleanDbJson<unknown>(JSON.parse(raw));
  } catch {
    throw new BadRequestException('summary must be a valid JSON string');
  }
  if (!isPlainObject(value)) {
    throw new BadRequestException('summary must be a JSON object');
  }
  const { title, artist, format, tracks } = value;
  if (typeof title !== 'string') {
    throw new BadRequestException('summary.title must be a string');
  }
  if (artist !== undefined && artist !== null && typeof artist !== 'string') {
    throw new BadRequestException('summary.artist must be a string');
  }
  if (!isSongFormat(format)) {
    throw new BadRequestException(`summary.format must be one of: ${SONG_FORMATS.join(', ')}`);
  }
  if (!Array.isArray(tracks) || !tracks.every((track) => isPlainObject(track))) {
    throw new BadRequestException('summary.tracks must be an array of track objects');
  }
  return value as unknown as SongSummaryJson;
}
