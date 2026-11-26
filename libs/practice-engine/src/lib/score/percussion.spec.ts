import * as alphaTab from '@coderline/alphatab';

import {
  addPercussionNote,
  appendBar,
  appendBeat,
  appendMasterBar,
  createScore,
  createTrack,
} from './model-builder';
import {
  articulationOutputKey,
  createArticulation,
  drumKeyToArticulationId,
  isKnownDrumKey,
  knownArticulationIds,
} from './percussion';

/** Drum staff with one beat holding a note per articulation id, unregistered (alphaTab fallback). */
function fallbackNotes(ids: number[]): alphaTab.model.Note[] {
  const score = createScore('t');
  appendMasterBar(score, 4, 4);
  const track = createTrack(score, {
    name: 'Drums',
    kind: 'percussion',
    program: 0,
    primaryChannel: 9,
    secondaryChannel: 9,
  });
  const voice = appendBar(track.staves[0]);
  const beat = appendBeat(voice, {
    duration: alphaTab.model.Duration.Whole,
    dots: 0,
    triplet: false,
    ticks: 3840,
  });
  const notes = ids.map((id) => addPercussionNote(beat, id));
  score.finish(new alphaTab.Settings());
  return notes;
}

describe('percussion articulations', () => {
  it('match the output keys alphaTab uses for the same ids', () => {
    const ids = knownArticulationIds();
    const notes = fallbackNotes(ids);
    notes.forEach((note, i) => {
      expect(note.realValue).toBe(articulationOutputKey(ids[i]));
    });
  });

  it('cover every General MIDI drum key', () => {
    for (let key = 35; key <= 81; key++) {
      expect(isKnownDrumKey(key)).toBe(true);
      expect(drumKeyToArticulationId(key)).toBe(key);
    }
    expect(drumKeyToArticulationId(28)).toBe(39);
    expect(drumKeyToArticulationId(100)).toBe(38);
  });

  it('creates articulations with alphaTab unique ids', () => {
    const kick = createArticulation(36);
    expect(kick.uniqueId).toBe('Kick Drum.36');
    expect(kick.outputMidiNumber).toBe(36);
    expect(createArticulation(42).uniqueId).toBe('Charley.42');
  });
});
