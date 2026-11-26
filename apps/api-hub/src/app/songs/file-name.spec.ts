import {
  contentDisposition,
  decodeMultipartFileName,
  DEFAULT_SONG_FILE_NAME,
  fileNameStem,
  sanitizeFileName,
} from './file-name';

const asLatin1 = (utf8: string): string => Buffer.from(utf8, 'utf8').toString('latin1');

describe('decodeMultipartFileName', () => {
  it('re-decodes UTF-8 bytes that busboy read as latin1', () => {
    expect(decodeMultipartFileName(asLatin1('Şarkı – Ölü.gp'))).toBe('Şarkı – Ölü.gp');
    expect(decodeMultipartFileName(asLatin1('曲.mid'))).toBe('曲.mid');
  });

  it('leaves ASCII names unchanged', () => {
    expect(decodeMultipartFileName('Song (live).gp5')).toBe('Song (live).gp5');
  });

  it('leaves names that are already proper unicode unchanged', () => {
    expect(decodeMultipartFileName('Şarkı.gp')).toBe('Şarkı.gp');
  });

  it('leaves genuine latin1 names that are not valid UTF-8 unchanged', () => {
    expect(decodeMultipartFileName('Café.mid')).toBe('Café.mid');
  });
});

describe('sanitizeFileName', () => {
  it('removes control characters and path separators', () => {
    expect(sanitizeFileName(' a/b\\c\u0000\n.gp ')).toBe('a_b_c.gp');
  });

  it('falls back to a default name when nothing is left', () => {
    expect(sanitizeFileName(' \u0001 ')).toBe(DEFAULT_SONG_FILE_NAME);
  });

  it('truncates long names but keeps the extension', () => {
    const result = sanitizeFileName(`${'x'.repeat(400)}.gpx`);
    expect(result).toHaveLength(255);
    expect(result.endsWith('.gpx')).toBe(true);
  });
});

describe('fileNameStem', () => {
  it.each([
    ['My Song.gp5', 'My Song'],
    ['archive.tar.gz', 'archive.tar'],
    ['noextension', 'noextension'],
    ['.hidden', '.hidden'],
  ])('%s -> %s', (name, stem) => {
    expect(fileNameStem(name)).toBe(stem);
  });
});

describe('contentDisposition', () => {
  it('provides an ASCII fallback and an RFC 5987 UTF-8 name', () => {
    expect(contentDisposition('Şarkı "1".gp')).toBe(
      `attachment; filename="_ark_ _1_.gp"; filename*=UTF-8''%C5%9Eark%C4%B1%20%221%22.gp`
    );
  });

  it('escapes characters outside the RFC 5987 attr-char set', () => {
    expect(contentDisposition("it's (live)*.mid")).toBe(
      `attachment; filename="it's (live)*.mid"; filename*=UTF-8''it%27s%20%28live%29%2A.mid`
    );
  });
});
