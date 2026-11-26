import { describe, expect, it } from 'vitest';
import { hashString, songArtwork, songInitials } from './song-artwork';

describe('songInitials', () => {
  it('takes the first letter of the first two words', () => {
    expect(songInitials('Back in Black')).toBe('BI');
    expect(songInitials('smoke on the water')).toBe('SO');
  });

  it('uses a single initial for one-word titles and ignores punctuation', () => {
    expect(songInitials('Thunderstruck')).toBe('T');
    expect(songInitials('"Hey" - Joe!')).toBe('HJ');
    expect(songInitials('Ölüdeniz Blues')).toBe('ÖB');
  });

  it('falls back to a note symbol when there are no letters or digits', () => {
    expect(songInitials('   ')).toBe('♪');
    expect(songInitials('---')).toBe('♪');
  });
});

describe('songArtwork', () => {
  it('is deterministic and ignores case and surrounding whitespace', () => {
    expect(songArtwork('Wonderwall')).toEqual(songArtwork('Wonderwall'));
    expect(songArtwork('  wonderwall ').background).toBe(songArtwork('Wonderwall').background);
  });

  it('gives different titles different gradients', () => {
    expect(songArtwork('Wonderwall').background).not.toBe(songArtwork('Layla').background);
  });

  it('builds a low-chroma two-stop gradient blended with the window token', () => {
    const { background } = songArtwork('Layla');
    expect(background).toMatch(/^linear-gradient\(\d+deg, /);
    expect(background.match(/var\(--rs-window\)/g)).toHaveLength(2);
    expect(background).not.toMatch(/#[0-9a-f]{3,8}/i);
  });

  it('hashes with 32-bit FNV-1a', () => {
    expect(hashString('')).toBe(0x811c9dc5);
    expect(hashString('a')).toBe(0xe40c292c);
  });
});
