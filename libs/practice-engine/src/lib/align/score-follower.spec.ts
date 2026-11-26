import { ScoreFollower } from './score-follower';
import { makeOnset, makeReference, quarterNotes } from '../../test-fixtures/align-fixtures';

describe('ScoreFollower', () => {
  const ref = makeReference({
    bpm: 120,
    events: quarterNotes(12, [[40], [43], [45], [47], [50], [52]]),
  });
  const pitchOf = (id: number): number => ref.events[id].notes[0].midi;

  it('starts at the first event and follows a clean performance at any tempo', () => {
    const f = new ScoreFollower(ref, null);
    expect(f.position).toBe(0);
    for (let id = 0; id < 12; id++) {
      // Played at 70 % tempo: 500 ms reference gaps become ~714 ms.
      const update = f.push({ onset: makeOnset([pitchOf(id)]), timeMs: 2000 + id * 714 });
      expect(update).toEqual({ currentEventId: id, matched: true });
    }
    expect(f.position).toBe(11);
    expect(f.playedPerReference).toBeCloseTo(1.428, 2);
  });

  it('jumps over skipped notes and ignores wrong / extra notes', () => {
    const f = new ScoreFollower(ref, null);
    f.push({ onset: makeOnset([40]), timeMs: 0 }); // event 0
    f.push({ onset: makeOnset([43]), timeMs: 500 }); // event 1
    // Event 2 (45) skipped, event 3 (47) played.
    expect(f.push({ onset: makeOnset([47]), timeMs: 1500 })).toEqual({
      currentEventId: 3,
      matched: true,
    });
    // A wrong note matches nothing in the look-ahead: cursor stays.
    expect(f.push({ onset: makeOnset([61]), timeMs: 1800 })).toEqual({
      currentEventId: 3,
      matched: false,
    });
    expect(f.push({ onset: makeOnset([50]), timeMs: 2000 }).currentEventId).toBe(4);
  });

  it('does not advance on a quick re-trigger of the note just played', () => {
    const repeated = makeReference({ bpm: 120, events: quarterNotes(8, [[40]]) });
    const f = new ScoreFollower(repeated, null);
    f.push({ onset: makeOnset([40]), timeMs: 0 });
    f.push({ onset: makeOnset([40]), timeMs: 500 });
    f.push({ onset: makeOnset([40]), timeMs: 1000 });
    expect(f.position).toBe(2);
    expect(f.push({ onset: makeOnset([40]), timeMs: 1030 }).matched).toBe(false);
    expect(f.push({ onset: makeOnset([40]), timeMs: 1500 })).toEqual({
      currentEventId: 3,
      matched: true,
    });
  });

  it('looks ahead at most 6 events, then widens the search after repeated misses', () => {
    const chromatic = makeReference({
      bpm: 120,
      events: Array.from({ length: 12 }, (_, k) => ({ beat: k, midi: [40 + k] })),
    });
    const f = new ScoreFollower(chromatic, null);
    f.push({ onset: makeOnset([40]), timeMs: 0 }); // event 0; next expected is event 1
    // Event 8 (pitch 48) is 7 events ahead of the cursor: out of reach at first.
    for (let k = 0; k < 4; k++) {
      expect(f.push({ onset: makeOnset([48]), timeMs: 4000 + k * 100 }).matched).toBe(false);
    }
    expect(f.position).toBe(0);
    // After 4 unmatched detections in a row the follower assumes the player jumped ahead.
    expect(f.push({ onset: makeOnset([48]), timeMs: 4500 })).toEqual({
      currentEventId: 8,
      matched: true,
    });
  });

  it('respects the range and handles an empty range', () => {
    const f = new ScoreFollower(ref, { startTick: 4 * 960, endTick: 8 * 960 });
    expect(f.position).toBe(4);
    expect(f.push({ onset: makeOnset([pitchOf(4)]), timeMs: 0 }).currentEventId).toBe(4);
    const empty = new ScoreFollower(ref, { startTick: 100 * 960, endTick: 101 * 960 });
    expect(empty.position).toBe(-1);
    expect(empty.push({ onset: makeOnset([40]), timeMs: 0 })).toEqual({
      currentEventId: null,
      matched: false,
    });
  });
});
