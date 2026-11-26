import { describe, expect, it } from 'vitest';
import { normalizeGifUrl } from './coach-media';

describe('normalizeGifUrl', () => {
  it('turns Giphy page and embed links into the GIF', () => {
    expect(normalizeGifUrl('https://giphy.com/gifs/whiplash-abc123XYZ')).toBe(
      'https://media.giphy.com/media/abc123XYZ/giphy.gif'
    );
    expect(normalizeGifUrl(' https://www.giphy.com/embed/abc123XYZ ')).toBe(
      'https://media.giphy.com/media/abc123XYZ/giphy.gif'
    );
  });

  it('keeps direct image links and refuses non-links', () => {
    expect(normalizeGifUrl('https://media.tenor.com/x/y.gif')).toBe(
      'https://media.tenor.com/x/y.gif'
    );
    expect(normalizeGifUrl('fletcher.gif')).toBeNull();
    expect(normalizeGifUrl('javascript:alert(1)')).toBeNull();
  });
});
