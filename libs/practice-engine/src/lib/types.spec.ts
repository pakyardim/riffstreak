import * as alphaTab from '@coderline/alphatab';

import {
  DEFAULT_MATCH_OPTIONS,
  PPQ,
  SALIENCE_MAX_MIDI,
  SALIENCE_MIN_MIDI,
  SALIENCE_SIZE,
} from './types';

function quarterTicksOfGeneratedMidi(): number {
  // A one-bar 4/4 score: its bar must span exactly 4 quarters in alphaTab ticks.
  const importer = new alphaTab.importer.AlphaTexImporter();
  const settings = new alphaTab.Settings();
  importer.initFromString('\\ts 4 4 . 0.6.4 0.6.4 0.6.4 0.6.4', settings);
  const score = importer.readScore();
  const gen = new alphaTab.midi.MidiFileGenerator(
    score,
    settings,
    new alphaTab.midi.AlphaSynthMidiFileHandler(new alphaTab.midi.MidiFile())
  );
  gen.generate();
  const bar = gen.tickLookup.masterBars[0];
  return (bar.end - bar.start) / 4;
}

describe('types contract', () => {
  it('salience range is consistent', () => {
    expect(SALIENCE_SIZE).toBe(SALIENCE_MAX_MIDI - SALIENCE_MIN_MIDI + 1);
  });

  it('PPQ matches alphaTab ticks per quarter', () => {
    expect(PPQ).toBe(960);
    expect(quarterTicksOfGeneratedMidi()).toBe(PPQ);
  });

  it('default windows are ordered', () => {
    const o = DEFAULT_MATCH_OPTIONS;
    expect(o.perfectWindowMs).toBeLessThan(o.goodWindowMs);
    expect(o.goodWindowMs).toBeLessThan(o.hitWindowMs);
  });
});
