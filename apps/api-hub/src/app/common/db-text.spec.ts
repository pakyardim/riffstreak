import { cleanDbJson, cleanDbText, truncateText } from './db-text';

describe('cleanDbText', () => {
  it('removes NUL and other C0 control characters but keeps tab and line feed', () => {
    expect(cleanDbText('Guitar\u0000')).toBe('Guitar');
    expect(cleanDbText('\u0000\u0001My\u0008 Song\u001f\u000b\u000c\r')).toBe('My Song');
    expect(cleanDbText('a\tb\nc')).toBe('a\tb\nc');
  });

  it('replaces lone surrogates and keeps valid pairs', () => {
    expect(cleanDbText('ok 🎸')).toBe('ok 🎸');
    expect(cleanDbText('a\ud800b')).toBe('a�b');
    expect(cleanDbText('a\udc00')).toBe('a�');
    expect(cleanDbText('end\ud83c')).toBe('end�');
  });

  it('returns clean strings unchanged', () => {
    const text = 'Şarkı — “Song” ✓';
    expect(cleanDbText(text)).toBe(text);
    expect(cleanDbText('')).toBe('');
  });
});

describe('cleanDbJson', () => {
  it('cleans every nested string and object key', () => {
    const dirty = {
      title: 'My Song\u0000',
      tracks: [{ name: 'Guitar\u0000\u0000', tuning: [40, 45], isGuitarLike: true }],
      'k\u0000ey': { deep: ['x\u0007', null, 3] },
    };
    const cleaned = cleanDbJson(dirty);
    expect(cleaned).toEqual({
      title: 'My Song',
      tracks: [{ name: 'Guitar', tuning: [40, 45], isGuitarLike: true }],
      key: { deep: ['x', null, 3] },
    });
    expect(JSON.stringify(cleaned)).not.toMatch(/\\u000[0-8]/);
    // The input is not mutated.
    expect(dirty.title).toBe('My Song\u0000');
  });

  it('returns clean values (and clean subtrees) by reference', () => {
    const clean = { a: [1, 'two', { three: true }], b: null };
    expect(cleanDbJson(clean)).toBe(clean);

    const cleanBranch = { results: [{ verdict: 'hit' }] };
    const cleaned = cleanDbJson({ title: 'x\u0000', cleanBranch });
    expect(cleaned.cleanBranch).toBe(cleanBranch);
  });

  it('keeps a "__proto__" key as a plain own property', () => {
    const parsed = JSON.parse(
      '{"__proto__": {"polluted": "yes\\u0000"}, "a": "b\\u0000"}'
    ) as Record<string, unknown>;
    const cleaned = cleanDbJson(parsed);
    expect(Object.getPrototypeOf(cleaned)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(cleaned, '__proto__')).toBe(true);
    expect(JSON.parse(JSON.stringify(cleaned))).toEqual(
      JSON.parse('{"__proto__": {"polluted": "yes"}, "a": "b"}')
    );
  });

  it('leaves primitives other than strings alone', () => {
    expect(cleanDbJson(42)).toBe(42);
    expect(cleanDbJson(null)).toBeNull();
    expect(cleanDbJson(false)).toBe(false);
  });
});

describe('truncateText', () => {
  it('cuts to the limit without splitting a surrogate pair', () => {
    expect(truncateText('abcdef', 4)).toBe('abcd');
    expect(truncateText('abc', 4)).toBe('abc');
    // "ab" + 🎸 (2 code units): a cut at 3 would leave a lone high surrogate.
    expect(truncateText('ab🎸c', 3)).toBe('ab');
    expect(truncateText('ab🎸c', 4)).toBe('ab🎸');
  });
});
