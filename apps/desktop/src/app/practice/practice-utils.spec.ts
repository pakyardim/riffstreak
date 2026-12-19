import { describe, expect, it } from 'vitest';
import {
  averageSpeed,
  calibrationStats,
  clampSpeed,
  effectiveBackingSource,
  effectivePartVolume,
  effectivePlayback,
  formatDuration,
  formatOffsetMs,
  isSupportedSongFile,
  mergeLatestResults,
  normalizeBarRange,
  orderTracksForPractice,
  planBacking,
  recordingInactiveReason,
  practiceTrackLabel,
  resolvePracticeSettings,
  resultTone,
  sameSettings,
  sheetNotationFor,
  playedStemGains,
  stepSpeed,
  tendencyText,
  titleFromFileName,
  toSongPracticeSettings,
} from './practice-utils';
import type { NoteResult, SongSummary, TrackSummary } from '@riffstreak/practice-engine';

function track(partial: Partial<TrackSummary> & { index: number }): TrackSummary {
  return {
    name: `Track ${partial.index}`,
    isPercussion: false,
    stringCount: 6,
    tuning: [40, 45, 50, 55, 59, 64],
    capo: 0,
    noteCount: 100,
    isGuitarLike: true,
    ...partial,
  };
}

function summary(tracks: TrackSummary[], extra: Partial<SongSummary> = {}): SongSummary {
  return {
    title: 'Song',
    artist: 'Band',
    format: 'guitar-pro',
    tracks,
    barCount: 40,
    durationMs: 120000,
    initialTempo: 120,
    timeSignature: [4, 4],
    suggestedTrackIndex: tracks[0]?.index ?? 0,
    ...extra,
  };
}

function result(partial: Partial<NoteResult> & { beatId: number; pass: number }): NoteResult {
  return {
    eventId: partial.beatId,
    barIndex: 0,
    playbackBarIndex: 0,
    verdict: 'hit',
    timingOffsetMs: 0,
    timingGrade: 'perfect',
    expectedMidi: [40],
    playedMidi: [40],
    matchedNoteCount: 1,
    expectedNoteCount: 1,
    playedSongMs: 0,
    ...partial,
  };
}

describe('files', () => {
  it('accepts MIDI, Guitar Pro and MusicXML extensions case-insensitively', () => {
    for (const name of [
      'a.mid',
      'b.MIDI',
      'c.gp',
      'd.GP5',
      'e.gpx',
      'f.musicxml',
      'g.xml',
      'h.mxl',
    ]) {
      expect(isSupportedSongFile(name)).toBe(true);
    }
    expect(isSupportedSongFile('song.mp3')).toBe(false);
    expect(isSupportedSongFile('README')).toBe(false);
  });

  it('derives a readable title from the file name', () => {
    expect(titleFromFileName('/tmp/Master_of_Puppets.gp5')).toBe('Master of Puppets');
    expect(titleFromFileName('C:\\songs\\riff.mid')).toBe('riff');
    expect(titleFromFileName('.gp')).toBe('.gp');
  });
});

describe('formatting', () => {
  it('formats durations and signed offsets', () => {
    expect(formatDuration(83500)).toBe('1:24');
    expect(formatDuration(3725000)).toBe('1:02:05');
    expect(formatOffsetMs(12.4)).toBe('+12 ms');
    expect(formatOffsetMs(-40)).toBe('\u221240 ms');
    expect(formatOffsetMs(0.2)).toBe('0 ms');
    expect(formatOffsetMs(null)).toBe('–');
  });

  it('describes the timing tendency', () => {
    expect(tendencyText(-42)).toContain('rush');
    expect(tendencyText(35)).toContain('drag');
    expect(tendencyText(5)).toContain('centred');
    expect(tendencyText(null)).toContain('Not enough');
    expect(tendencyText(5, 'late')).toContain('drag');
  });
});

describe('speed', () => {
  it('snaps to 5 % steps within 25–125 %', () => {
    expect(clampSpeed(0.77)).toBe(0.75);
    expect(clampSpeed(0.1)).toBe(0.25);
    expect(clampSpeed(2)).toBe(1.25);
    expect(clampSpeed(Number.NaN)).toBe(1);
    expect(stepSpeed(1, 1)).toBe(1.05);
    expect(stepSpeed(0.25, -1)).toBe(0.25);
  });

  it('averages speed segments by duration', () => {
    expect(
      averageSpeed([
        { speed: 1, durationMs: 1000 },
        { speed: 0.5, durationMs: 2000 },
      ])
    ).toBe(0.65);
    expect(averageSpeed([{ speed: 0.8, durationMs: 0 }])).toBe(0.8);
  });
});

describe('tracks and settings', () => {
  it('orders guitar-like tracks first and drops drums / empty tracks', () => {
    const ordered = orderTracksForPractice([
      track({ index: 0, isGuitarLike: false, stringCount: 4, name: 'Bass' }),
      track({ index: 1, isPercussion: true, isGuitarLike: false, stringCount: 0 }),
      track({ index: 2, name: 'Lead' }),
      track({ index: 3, noteCount: 0 }),
      track({ index: 4, isGuitarLike: false, stringCount: 0, name: 'Piano' }),
    ]);
    expect(ordered.map((t) => t.index)).toEqual([2, 0, 4]);
  });

  it('ranks parts without tablature after every stringed part', () => {
    const ordered = orderTracksForPractice([
      track({ index: 0, isGuitarLike: false, stringCount: 0, tuning: [], name: 'Lead (MusicXML)' }),
      track({ index: 1, isGuitarLike: false, stringCount: 4, tuning: [28, 33, 38, 43] }),
      track({ index: 2 }),
    ]);
    expect(ordered.map((t) => t.index)).toEqual([2, 1, 0]);
  });

  it('labels parts without tablature', () => {
    expect(practiceTrackLabel(track({ index: 0, name: 'Lead' }))).toBe('Lead · 6-string');
    expect(
      practiceTrackLabel(
        track({ index: 1, name: 'Piano', stringCount: 0, tuning: [], isGuitarLike: false })
      )
    ).toBe('Piano · no tab');
    expect(practiceTrackLabel(track({ index: 2, name: ' ' }))).toBe('Track 3 · 6-string');
  });

  it('draws only staves with strings and tablature as tab', () => {
    expect(sheetNotationFor({ showTablature: true, tuning: [40, 45, 50, 55, 59, 64] })).toBe('tab');
    expect(sheetNotationFor({ showTablature: false, tuning: [] })).toBe('standard');
    expect(sheetNotationFor({ showTablature: true, tuning: [] })).toBe('standard');
    expect(sheetNotationFor({ showTablature: false, tuning: [40, 45, 50, 55, 59, 64] })).toBe(
      'standard'
    );
    expect(sheetNotationFor(undefined)).toBe('standard');
  });

  it('defaults to a part with tablature when the suggestion has none', () => {
    const noTab = track({ index: 0, stringCount: 0, tuning: [], isGuitarLike: false });
    const s = summary([noTab, track({ index: 1 })], { suggestedTrackIndex: 0 });
    expect(resolvePracticeSettings(null, s).trackIndex).toBe(1);
    // ...but keeps a part the user picked, and the suggestion when nothing has tablature.
    expect(resolvePracticeSettings({ trackIndex: 0 }, s).trackIndex).toBe(0);
    const onlyNoTab = summary([noTab, { ...noTab, index: 1 }], { suggestedTrackIndex: 1 });
    expect(resolvePracticeSettings(null, onlyNoTab).trackIndex).toBe(1);
  });

  it('fills defaults and repairs stale saved settings', () => {
    const s = summary([track({ index: 0 }), track({ index: 1 })], { suggestedTrackIndex: 1 });
    const resolved = resolvePracticeSettings(
      { trackIndex: 7, speed: 3, loopBars: [50, 30], backing: 'bogus' as never },
      s
    );
    expect(resolved.trackIndex).toBe(1);
    expect(resolved.speed).toBe(1.25);
    expect(resolved.loopBars).toEqual([30, 39]);
    expect(resolved.backing).toBe('mute-mine');
    expect(resolved.mode).toBe('realtime');
    expect(resolved.countIn).toBe(true);
    expect(resolved.metronome).toBe(false);
  });

  it('turns the metronome on by default for single-track songs', () => {
    const resolved = resolvePracticeSettings(null, summary([track({ index: 0 })]));
    expect(resolved.metronome).toBe(true);
    expect(resolved.trackIndex).toBe(0);
  });

  it('normalises bar ranges', () => {
    expect(normalizeBarRange([5, 2], 10)).toEqual([2, 5]);
    expect(normalizeBarRange([-3, 99], 10)).toEqual([0, 9]);
    expect(normalizeBarRange(null, 10)).toBeNull();
    expect(normalizeBarRange([1, 2], 0)).toBeNull();
  });

  it('compares settings including the loop range', () => {
    const s = resolvePracticeSettings(null, summary([track({ index: 0 })]));
    expect(sameSettings(s, { ...s })).toBe(true);
    expect(sameSettings({ ...s, loopBars: [1, 2] }, { ...s, loopBars: [1, 2] })).toBe(true);
    expect(sameSettings({ ...s, loopBars: [1, 2] }, { ...s, loopBars: [1, 3] })).toBe(false);
    expect(sameSettings(s, { ...s, backingVolume: 0.5 })).toBe(false);
    expect(sameSettings(s, { ...s, partVolume: 0.5 })).toBe(false);
  });

  it('starts a take\'s stems at the gains they played at', () => {
    expect(playedStemGains('full', 0.6)).toEqual({ song: 1, part: 0.6 });
    expect(playedStemGains('mute-mine', 0.6)).toEqual({ song: 1, part: 0 });
    expect(playedStemGains('mine-only', 0.6)).toEqual({ song: 0, part: 1 });
    expect(playedStemGains('none', 0.6)).toEqual({ song: 0, part: 0 });
  });

  it('plays the song\'s own part at its volume only under a full backing while practising', () => {
    const tracks = summary([track({ index: 0 })]);
    expect(resolvePracticeSettings(null, tracks).partVolume).toBe(1);
    expect(resolvePracticeSettings({ partVolume: 0.33 }, tracks).partVolume).toBe(0.35);
    const s = { ...resolvePracticeSettings({ backing: 'full' }, tracks), partVolume: 0.3 };
    expect(toSongPracticeSettings(s).partVolume).toBe(0.3);
    expect(effectivePartVolume(s, { listening: false })).toBe(0.3);
    expect(effectivePartVolume(s, { listening: true })).toBe(1);
    expect(effectivePartVolume({ ...s, backing: 'mute-mine' }, { listening: false })).toBe(1);
    expect(effectivePartVolume({ ...s, mode: 'free' }, { listening: false })).toBe(1);
  });

  it('defaults the backing volume to full and repairs bad saved values', () => {
    const tracks = summary([track({ index: 0 })]);
    expect(resolvePracticeSettings(null, tracks).backingVolume).toBe(1);
    expect(resolvePracticeSettings({ backingVolume: 0.4 }, tracks).backingVolume).toBe(0.4);
    expect(resolvePracticeSettings({ backingVolume: 7 }, tracks).backingVolume).toBe(1);
    expect(resolvePracticeSettings({ backingVolume: -1 }, tracks).backingVolume).toBe(0);
    expect(resolvePracticeSettings({ backingVolume: NaN }, tracks).backingVolume).toBe(1);
  });

  it('keeps the tuning offset per song in whole semitones', () => {
    const tracks = summary([track({ index: 0 })]);
    const resolve = (tuningOffset: number | undefined): number =>
      resolvePracticeSettings({ tuningOffset }, tracks).tuningOffset;
    expect(resolve(undefined)).toBe(0);
    expect(resolve(4)).toBe(4);
    expect(resolve(-2.4)).toBe(-2);
    expect(resolve(40)).toBe(12);
    expect(resolve(NaN)).toBe(0);
    const s = resolvePracticeSettings({ tuningOffset: 4 }, tracks);
    expect(toSongPracticeSettings(s).tuningOffset).toBe(4);
    expect(sameSettings(s, { ...s, tuningOffset: 0 })).toBe(false);
  });

  it('plays the recording by default and keeps the tab when chosen', () => {
    const tracks = summary([track({ index: 0 })]);
    expect(resolvePracticeSettings({}, tracks).backingSource).toBe('recording');
    expect(resolvePracticeSettings({ backingSource: 'tab' }, tracks).backingSource).toBe('tab');
    const s = resolvePracticeSettings({ backingSource: 'tab' }, tracks);
    expect(toSongPracticeSettings(s).backingSource).toBe('tab');
    expect(sameSettings(s, { ...s, backingSource: 'recording' })).toBe(false);
  });
});

describe('backing', () => {
  const all = [0, 1, 2];
  it('plans mute states for every backing mode', () => {
    expect(planBacking('full', all, 1)).toEqual({ mute: [], unmute: [0, 1, 2] });
    expect(planBacking('mute-mine', all, 1)).toEqual({ mute: [1], unmute: [0, 2] });
    expect(planBacking('mine-only', all, 1)).toEqual({ mute: [0, 2], unmute: [1] });
    expect(planBacking('none', all, 1)).toEqual({ mute: [0, 1, 2], unmute: [] });
  });

  it('plays the recording only when it is picked, made and heard', () => {
    const s = {
      backingSource: 'recording' as const,
      backing: 'mute-mine' as const,
      mode: 'realtime' as const,
    };
    expect(effectiveBackingSource(s, true)).toBe('recording');
    expect(effectiveBackingSource(s, false)).toBe('tab');
    expect(effectiveBackingSource({ ...s, backingSource: 'tab' }, true)).toBe('tab');
    expect(effectiveBackingSource({ ...s, mode: 'free' }, true)).toBe('tab');
    expect(effectiveBackingSource({ ...s, backing: 'none' }, true)).toBe('tab');
    expect(recordingInactiveReason(s)).toBeNull();
    expect(recordingInactiveReason({ ...s, backing: 'none' })).toMatch(/Metronome Only/);
    expect(recordingInactiveReason({ ...s, mode: 'free' })).toMatch(/Free mode/);
  });

  it('never plays the song in free mode and forces the click for metronome-only', () => {
    expect(
      effectivePlayback({ backing: 'full', metronome: false, mode: 'free' }, { listening: false })
    ).toEqual({
      backing: 'none',
      metronome: false,
    });
    expect(
      effectivePlayback(
        { backing: 'none', metronome: false, mode: 'realtime' },
        { listening: false }
      )
    ).toEqual({
      backing: 'none',
      metronome: true,
    });
    expect(
      effectivePlayback({ backing: 'none', metronome: false, mode: 'free' }, { listening: true })
    ).toEqual({
      backing: 'full',
      metronome: false,
    });
  });
});

describe('results', () => {
  it('grades results into green / yellow / red', () => {
    expect(resultTone({ verdict: 'hit', timingGrade: 'good' })).toBe('good');
    expect(resultTone({ verdict: 'hit', timingGrade: 'late' })).toBe('warn');
    expect(resultTone({ verdict: 'partial-chord', timingGrade: 'perfect' })).toBe('warn');
    expect(resultTone({ verdict: 'wrong-pitch', timingGrade: 'perfect' })).toBe('bad');
    expect(resultTone({ verdict: 'missed', timingGrade: null })).toBe('bad');
  });

  it('keeps the latest pass per beat', () => {
    const map = new Map<number, NoteResult>();
    mergeLatestResults(map, [result({ beatId: 1, pass: 0, verdict: 'missed' })]);
    mergeLatestResults(map, [result({ beatId: 1, pass: 1, verdict: 'hit' })]);
    expect(map.get(1)?.verdict).toBe('hit');
    const changed = mergeLatestResults(map, [
      result({ beatId: 1, pass: 0, verdict: 'wrong-pitch' }),
    ]);
    expect(changed).toBe(false);
    expect(map.get(1)?.pass).toBe(1);
  });
});

describe('calibration', () => {
  it('needs at least 8 hits', () => {
    expect(calibrationStats([10, 12, 14]).enough).toBe(false);
  });

  it('uses the median of the middle 60 % and ignores outliers', () => {
    const offsets = [41, 39, 40, 42, 38, 40, 41, 39, 300, -150];
    const stats = calibrationStats(offsets);
    expect(stats.enough).toBe(true);
    expect(stats.count).toBe(10);
    expect(stats.medianMs).toBe(40);
    expect(stats.spreadMs).not.toBeNull();
    expect(stats.spreadMs!).toBeLessThan(2);
  });
});
