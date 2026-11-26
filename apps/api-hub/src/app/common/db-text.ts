/**
 * Postgres rejects some strings that JavaScript (and JSON) happily carry, and the insert then
 * fails with a driver error that surfaces as HTTP 500:
 * - U+0000 in TEXT ("invalid byte sequence for encoding UTF8: 0x00", SQLSTATE 22021) and as
 *   `\u0000` in JSONB ("unsupported Unicode escape sequence", SQLSTATE 22P05);
 * - lone UTF-16 surrogates as `\udXXX` escapes in JSONB.
 * Song metadata comes from user files (some sequencers NUL-pad MIDI track and header names), so
 * every client-provided string is cleaned with these helpers before it is written.
 */

const TAB = 0x09;
const LINE_FEED = 0x0a;
const REPLACEMENT_CHARACTER = '�';

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** C0 control characters, except tab and line feed. */
function isRemovedControl(code: number): boolean {
  return code < 0x20 && code !== TAB && code !== LINE_FEED;
}

function needsCleaning(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (isRemovedControl(code) || isHighSurrogate(code) || isLowSurrogate(code)) {
      return true;
    }
  }
  return false;
}

/**
 * Makes a string storable in a Postgres TEXT / JSONB value: removes C0 control characters other
 * than tab and line feed (NUL included) and replaces lone surrogates with U+FFFD.
 * Clean strings are returned unchanged.
 */
export function cleanDbText(text: string): string {
  if (!needsCleaning(text)) {
    return text;
  }
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (isRemovedControl(code)) {
      continue;
    }
    if (isHighSurrogate(code) && isLowSurrogate(text.charCodeAt(i + 1))) {
      out += text.slice(i, i + 2);
      i += 1;
    } else if (isHighSurrogate(code) || isLowSurrogate(code)) {
      out += REPLACEMENT_CHARACTER;
    } else {
      out += text[i];
    }
  }
  return out;
}

function cleanJsonValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return cleanDbText(value);
  }
  if (Array.isArray(value)) {
    let copy: unknown[] | null = null;
    for (let i = 0; i < value.length; i++) {
      const item: unknown = value[i];
      const cleaned = cleanJsonValue(item);
      if (copy === null && !Object.is(cleaned, item)) {
        copy = value.slice(0, i);
      }
      copy?.push(cleaned);
    }
    return copy ?? value;
  }
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    let copy: Array<[string, unknown]> | null = null;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const cleanedKey = cleanDbText(key);
      const cleanedItem = cleanJsonValue(record[key]);
      if (copy === null && (cleanedKey !== key || !Object.is(cleanedItem, record[key]))) {
        copy = keys.slice(0, i).map((kept): [string, unknown] => [kept, record[kept]]);
      }
      copy?.push([cleanedKey, cleanedItem]);
    }
    // fromEntries defines own properties, so a "__proto__" key stays a plain key.
    return copy === null ? value : Object.fromEntries(copy);
  }
  return value;
}

/**
 * Applies `cleanDbText` to every string and object key of a JSON value (SongSummary, settings,
 * SessionReport). Subtrees that need no change are reused, so a clean multi-megabyte report
 * costs a single read-only walk.
 */
export function cleanDbJson<T>(value: T): T {
  return cleanJsonValue(value) as T;
}

/** The first `max` UTF-16 code units of `text`, never splitting a surrogate pair. */
export function truncateText(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  const end = max > 0 && isHighSurrogate(text.charCodeAt(max - 1)) ? max - 1 : max;
  return text.slice(0, end);
}
