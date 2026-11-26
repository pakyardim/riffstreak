import { describe, expect, it } from 'vitest';
import { MAX_OPEN_SONGS, routeAfterClosing, withOpenSong } from './navigation';

const songs = (...ids: string[]) => ids.map((songId) => ({ songId, title: songId.toUpperCase() }));

describe('open song tabs', () => {
  it('adds a song once and relabels it', () => {
    const one = withOpenSong([], 'a', 'Plug In Baby');
    expect(one).toEqual([{ songId: 'a', title: 'Plug In Baby' }]);
    expect(withOpenSong(one, 'a')).toBe(one);
    expect(withOpenSong(one, 'a', 'Hysteria')).toEqual([{ songId: 'a', title: 'Hysteria' }]);
  });

  it('drops the oldest tab beyond the limit', () => {
    let list = songs();
    for (let i = 0; i <= MAX_OPEN_SONGS; i++) {
      list = withOpenSong(list, `s${i}`);
    }
    expect(list).toHaveLength(MAX_OPEN_SONGS);
    expect(list[0].songId).toBe('s1');
    expect(list[list.length - 1].songId).toBe(`s${MAX_OPEN_SONGS}`);
  });

  it('shows the right neighbour, then the left one, then the Library after closing', () => {
    expect(routeAfterClosing(songs('a', 'b', 'c'), 'b')).toEqual({ name: 'song', songId: 'c' });
    expect(routeAfterClosing(songs('a', 'b', 'c'), 'c')).toEqual({ name: 'song', songId: 'b' });
    expect(routeAfterClosing(songs('a'), 'a')).toEqual({ name: 'library' });
  });
});
