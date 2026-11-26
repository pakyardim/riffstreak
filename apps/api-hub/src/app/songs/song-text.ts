import { cleanDbText, truncateText } from '../common/db-text';
import { MAX_SONG_TEXT_LENGTH } from './songs.types';

/**
 * Song title / artist as stored: storable characters only, trimmed, and cut to
 * `MAX_SONG_TEXT_LENGTH`. Used for values read from song files, which can be arbitrarily long and
 * are truncated instead of rejected. Returns '' when nothing is left.
 */
export function cleanSongText(value: string): string {
  return truncateText(cleanDbText(value).trim(), MAX_SONG_TEXT_LENGTH).trimEnd();
}
