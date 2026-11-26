/** Max stored file name length (common file system limit). */
const MAX_FILE_NAME_LENGTH = 255;

/** Used when the client sent no usable file name. */
export const DEFAULT_SONG_FILE_NAME = 'song';

/**
 * Multer (busboy) decodes the multipart `filename` parameter as latin1, while browsers send the
 * raw UTF-8 bytes of the name. Re-decode such names as UTF-8 so "Şarkı.gp" is not stored as
 * "Å\u009EarkÄ±.gp". Names that are pure ASCII, already contain characters latin1 cannot produce
 * (RFC 5987 `filename*` was used), or are not valid UTF-8 are returned unchanged.
 */
export function decodeMultipartFileName(name: string): string {
  let hasHighLatin1 = false;
  for (const char of name) {
    const code = char.codePointAt(0) ?? 0;
    if (code > 0xff) {
      return name;
    }
    if (code >= 0x80) {
      hasHighLatin1 = true;
    }
  }
  if (!hasHighLatin1) {
    return name;
  }
  const decoded = Buffer.from(name, 'latin1').toString('utf8');
  return decoded.includes('�') ? name : decoded;
}

/** Removes path separators and control characters, trims and length-limits a file name. */
export function sanitizeFileName(name: string): string {
  let cleaned = '';
  for (const char of name) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) {
      continue;
    }
    cleaned += char === '/' || char === '\\' ? '_' : char;
  }
  cleaned = cleaned.trim();
  if (cleaned.length > MAX_FILE_NAME_LENGTH) {
    const dot = cleaned.lastIndexOf('.');
    const extension = dot > 0 && cleaned.length - dot <= 16 ? cleaned.slice(dot) : '';
    cleaned = cleaned.slice(0, MAX_FILE_NAME_LENGTH - extension.length) + extension;
  }
  return cleaned.length > 0 ? cleaned : DEFAULT_SONG_FILE_NAME;
}

/** "My Song.gp5" -> "My Song". Dot files and names without an extension are returned as is. */
export function fileNameStem(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * Builds a `Content-Disposition` header value with an ASCII fallback `filename` and an
 * RFC 5987 / RFC 6266 `filename*` carrying the exact UTF-8 name.
 */
export function contentDisposition(
  fileName: string,
  type: 'attachment' | 'inline' = 'attachment'
): string {
  let fallback = '';
  for (const char of fileName) {
    const code = char.codePointAt(0) ?? 0;
    fallback += code < 0x20 || code > 0x7e || char === '"' || char === '\\' ? '_' : char;
  }
  const encoded = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
