/**
 * Song file import: format detection and conversion to an alphaTab Score.
 *
 * - Guitar Pro 3-5 / GPX (6) / GP (7, 8) and MusicXML (plain or .mxl) go through alphaTab's
 *   ScoreLoader.
 * - Standard MIDI files go through `midiToScore`.
 */
import * as alphaTab from '@coderline/alphatab';

import type { SongFormat } from '../types';
import { describeError, SongImportError } from './errors';
import { midiToScore } from './midi-to-score';

export { SongImportError } from './errors';

export interface ImportedSong {
  score: alphaTab.model.Score;
  format: SongFormat;
  warnings: string[];
}

const FORMAT_LABELS: Record<SongFormat, string> = {
  midi: 'MIDI',
  'guitar-pro': 'Guitar Pro',
  musicxml: 'MusicXML',
};

const EXTENSION_FORMATS: Record<string, SongFormat> = {
  mid: 'midi',
  midi: 'midi',
  smf: 'midi',
  kar: 'midi',
  rmi: 'midi',
  gp3: 'guitar-pro',
  gp4: 'guitar-pro',
  gp5: 'guitar-pro',
  gpx: 'guitar-pro',
  gp: 'guitar-pro',
  gp6: 'guitar-pro',
  gp7: 'guitar-pro',
  xml: 'musicxml',
  musicxml: 'musicxml',
  mxl: 'musicxml',
};

const SUPPORTED_TYPES_TEXT =
  'Supported files: MIDI (.mid, .midi), Guitar Pro (.gp3, .gp4, .gp5, .gpx, .gp) and MusicXML (.xml, .musicxml, .mxl).';

/** Lower-case extension without the dot ('' when there is none). */
function extensionOf(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

/** File name without directory and extension. */
function baseNameOf(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return (dot > 0 ? base.slice(0, dot) : base).trim();
}

function startsWithAscii(bytes: Uint8Array, text: string, offset = 0): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

function containsAscii(bytes: Uint8Array, text: string, limit = bytes.length): boolean {
  const end = Math.min(bytes.length, limit) - text.length;
  const first = text.charCodeAt(0);
  outer: for (let i = 0; i <= end; i++) {
    if (bytes[i] !== first) continue;
    for (let j = 1; j < text.length; j++) {
      if (bytes[i + j] !== text.charCodeAt(j)) continue outer;
    }
    return true;
  }
  return false;
}

/** Offset of the "MThd" chunk inside a RIFF RMID container, or -1. */
function findRmidMidiOffset(bytes: Uint8Array): number {
  if (!startsWithAscii(bytes, 'RIFF') || !startsWithAscii(bytes, 'RMID', 8)) return -1;
  const limit = Math.min(bytes.length - 4, 256);
  for (let i = 12; i < limit; i++) {
    if (startsWithAscii(bytes, 'MThd', i)) return i;
  }
  return -1;
}

/** Decodes the beginning of a (possibly BOM-prefixed UTF-8/UTF-16) text file. */
function textHead(bytes: Uint8Array, maxBytes = 4096): string {
  const head = bytes.subarray(0, Math.min(bytes.length, maxBytes));
  try {
    if (head.length >= 2 && head[0] === 0xff && head[1] === 0xfe) {
      return new TextDecoder('utf-16le').decode(head.subarray(2));
    }
    if (head.length >= 2 && head[0] === 0xfe && head[1] === 0xff) {
      return new TextDecoder('utf-16be').decode(head.subarray(2));
    }
    const start =
      head.length >= 3 && head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf ? 3 : 0;
    return new TextDecoder('utf-8').decode(head.subarray(start));
  } catch {
    return '';
  }
}

function looksLikeMusicXml(text: string): boolean {
  const t = text.trimStart();
  if (!(t.startsWith('<?xml') || t.startsWith('<!DOCTYPE') || t.startsWith('<score-')))
    return false;
  return /<score-partwise|<score-timewise|DTD MusicXML/i.test(t);
}

/**
 * Detects the song format from magic bytes, using the extension only to disambiguate zip
 * containers and XML. Returns null for unsupported or unrecognisable content.
 */
export function detectSongFormat(fileName: string, bytes: Uint8Array): SongFormat | null {
  if (bytes.length < 4) return null;
  const ext = extensionOf(fileName);

  if (startsWithAscii(bytes, 'MThd') || findRmidMidiOffset(bytes) >= 0) return 'midi';

  // Guitar Pro 3-5: pascal string "FICHIER GUITAR PRO v3.00" (length byte first).
  if (startsWithAscii(bytes, 'FICHIER GUITAR', 1)) return 'guitar-pro';
  // Guitar Pro 6 (.gpx): BCFZ (compressed) / BCFS container.
  if (startsWithAscii(bytes, 'BCFZ') || startsWithAscii(bytes, 'BCFS')) return 'guitar-pro';

  // Zip: Guitar Pro 7/8 (.gp) or compressed MusicXML (.mxl). File names inside a zip are stored
  // uncompressed, so look for the characteristic entries.
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    if (containsAscii(bytes, 'score.gpif')) return 'guitar-pro';
    if (containsAscii(bytes, 'META-INF/container.xml') || containsAscii(bytes, '.musicxml')) {
      return 'musicxml';
    }
    const byExt = EXTENSION_FORMATS[ext];
    return byExt === 'guitar-pro' || byExt === 'musicxml' ? byExt : null;
  }

  const text = textHead(bytes);
  if (looksLikeMusicXml(text)) return 'musicxml';
  if (/^\s*<\?xml/.test(text) && EXTENSION_FORMATS[ext] === 'musicxml' && !/<GPIF/i.test(text)) {
    // Generic XML with a MusicXML extension: let the MusicXML importer decide.
    return 'musicxml';
  }
  return null;
}

/**
 * Imports a song file. Throws SongImportError (with a user-readable message) for unsupported,
 * empty or corrupt files.
 */
export function importSongFile(bytes: Uint8Array, fileName: string): ImportedSong {
  if (bytes.length === 0) {
    throw new SongImportError('The file is empty.');
  }
  const format = detectSongFormat(fileName, bytes);
  if (!format) {
    const expected = EXTENSION_FORMATS[extensionOf(fileName)];
    if (expected) {
      throw new SongImportError(
        `"${fileName}" has a ${FORMAT_LABELS[expected]} file name, but its content is not a valid ${FORMAT_LABELS[expected]} file. It may be corrupt, truncated or a different format.`
      );
    }
    throw new SongImportError(`Unsupported file type. ${SUPPORTED_TYPES_TEXT}`);
  }

  const title = baseNameOf(fileName);
  let imported: ImportedSong;
  if (format === 'midi') {
    const offset = findRmidMidiOffset(bytes);
    const midiBytes = offset > 0 ? bytes.subarray(offset) : bytes;
    const { score, warnings } = midiToScore(midiBytes, { title });
    imported = { score, format, warnings };
  } else {
    imported = { score: loadWithAlphaTab(bytes, format), format, warnings: [] };
  }

  validateScore(imported.score, format);
  if (!imported.score.title.trim() && title) {
    imported.score.title = title;
  }
  imported.warnings.push(...collectScoreWarnings(imported.score));
  return imported;
}

function loadWithAlphaTab(bytes: Uint8Array, format: SongFormat): alphaTab.model.Score {
  const label = FORMAT_LABELS[format];
  try {
    return alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, new alphaTab.Settings());
  } catch (error) {
    throw new SongImportError(alphaTabErrorMessage(error, label), { cause: error });
  }
}

function alphaTabErrorMessage(error: unknown, label: string): string {
  if (error instanceof alphaTab.importer.UnsupportedFormatError) {
    return `This ${label} file could not be read. It may be corrupt, or saved in a version that is not supported.`;
  }
  // EndOfReaderError is not exported at runtime by alphaTab, so match it by name / message.
  const names = error instanceof Error ? `${error.name} ${error.constructor?.name ?? ''}` : '';
  const message = describeError(error);
  if (/EndOfReader/i.test(names) || /unexpected end/i.test(message)) {
    return `This ${label} file ended unexpectedly. It is probably truncated or corrupt.`;
  }
  if (error instanceof RangeError || error instanceof TypeError) {
    return `This ${label} file is damaged and could not be read.`;
  }
  return `This ${label} file could not be read: ${message}`;
}

function validateScore(score: alphaTab.model.Score, format: SongFormat): void {
  const label = FORMAT_LABELS[format];
  if (score.tracks.length === 0) {
    throw new SongImportError(`This ${label} file contains no tracks.`);
  }
  if (score.masterBars.length === 0) {
    throw new SongImportError(`This ${label} file contains no bars.`);
  }
}

function collectScoreWarnings(score: alphaTab.model.Score): string[] {
  const warnings: string[] = [];
  const hasNotes = score.tracks.some((track) =>
    track.staves.some((staff) =>
      staff.bars.some((bar) => bar.voices.some((voice) => voice.beats.some((b) => !b.isRest)))
    )
  );
  if (!hasNotes) {
    warnings.push('The song contains no notes.');
  }
  return warnings;
}
