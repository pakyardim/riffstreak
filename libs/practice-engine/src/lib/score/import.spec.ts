import * as alphaTab from '@coderline/alphatab';

import { buildMidi, exportGp7, loadTex } from '../../test-fixtures/score-fixtures';
import { detectSongFormat, importSongFile, SongImportError } from './import';
import { buildReference } from './reference';
import { summarizeScore } from './summary';

const encoder = new TextEncoder();

const MUSIC_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="3.1">
  <work><work-title>XML Song</work-title></work>
  <part-list><score-part id="P1"><part-name>Guitar</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration><type>half</type></note>
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>2</duration><type>half</type></note>
    </measure>
  </part>
</score-partwise>`;

function gp5Header(): Uint8Array {
  const bytes = new Uint8Array(64);
  const text = 'FICHIER GUITAR PRO v5.00';
  bytes[0] = text.length;
  bytes.set(encoder.encode(text), 1);
  return bytes;
}

function simpleMidi(): Uint8Array {
  return buildMidi({
    tracks: [
      {
        name: 'Guitar',
        channel: 0,
        program: 27,
        notes: [0, 1, 2, 3].map((beat) => ({ midi: 52, beat, length: 1 })),
      },
    ],
  });
}

describe('detectSongFormat', () => {
  it('recognises formats by their magic bytes', () => {
    expect(detectSongFormat('a.mid', simpleMidi())).toBe('midi');
    expect(detectSongFormat('a.gp5', gp5Header())).toBe('guitar-pro');
    expect(detectSongFormat('a.gpx', encoder.encode('BCFZ....'))).toBe('guitar-pro');
    expect(detectSongFormat('a.gpx', encoder.encode('BCFS....'))).toBe('guitar-pro');
    expect(detectSongFormat('a.gp', exportGp7(loadTex('0.6.1')))).toBe('guitar-pro');
    expect(detectSongFormat('a.xml', encoder.encode(MUSIC_XML))).toBe('musicxml');
    expect(
      detectSongFormat('a.musicxml', encoder.encode('<score-partwise></score-partwise>'))
    ).toBe('musicxml');
  });

  it('trusts the content over the extension', () => {
    expect(detectSongFormat('song.gp5', simpleMidi())).toBe('midi');
    expect(detectSongFormat('song.txt', exportGp7(loadTex('0.6.1')))).toBe('guitar-pro');
  });

  it('uses the extension to tell zip containers apart', () => {
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6]);
    expect(detectSongFormat('x.mxl', zip)).toBe('musicxml');
    expect(detectSongFormat('x.gp', zip)).toBe('guitar-pro');
    expect(detectSongFormat('x.zip', zip)).toBeNull();
    const mxl = new Uint8Array(64);
    mxl.set([0x50, 0x4b, 0x03, 0x04]);
    mxl.set(encoder.encode('META-INF/container.xml'), 30);
    expect(detectSongFormat('unknown.zip', mxl)).toBe('musicxml');
  });

  it('finds MIDI inside a RIFF RMID container', () => {
    const midi = simpleMidi();
    const riff = new Uint8Array(20 + midi.length);
    riff.set(encoder.encode('RIFF'), 0);
    riff.set(encoder.encode('RMIDdata'), 8);
    riff.set(midi, 20);
    expect(detectSongFormat('a.rmi', riff)).toBe('midi');
    expect(importSongFile(riff, 'a.rmi').score.tracks).toHaveLength(1);
  });

  it('rejects unknown content', () => {
    expect(detectSongFormat('a.txt', encoder.encode('hello world'))).toBeNull();
    expect(detectSongFormat('a.xml', encoder.encode('<?xml version="1.0"?><svg/>'))).toBe(
      'musicxml'
    );
    expect(detectSongFormat('a.svg', encoder.encode('<?xml version="1.0"?><svg/>'))).toBeNull();
    expect(detectSongFormat('a.mid', new Uint8Array([1, 2]))).toBeNull();
  });
});

describe('importSongFile', () => {
  it('imports MIDI through midiToScore and names it after the file', () => {
    const song = importSongFile(simpleMidi(), '/music/My Riff.mid');
    expect(song.format).toBe('midi');
    expect(song.score.title).toBe('My Riff');
    expect(song.warnings).toEqual([]);
    expect(buildReference(song.score, 0).events).toHaveLength(4);
  });

  it('imports Guitar Pro 7 files', () => {
    const bytes = exportGp7(loadTex("\\title 'GP Song' . 3.3.4 5.3.4 7.3.2"));
    const song = importSongFile(bytes, 'song.gp');
    expect(song.format).toBe('guitar-pro');
    expect(song.score.title).toBe('GP Song');
    expect(buildReference(song.score, 0).events.map((e) => e.notes[0].fret)).toEqual([3, 5, 7]);
  });

  it('imports MusicXML files', () => {
    const song = importSongFile(encoder.encode(MUSIC_XML), 'song.xml');
    expect(song.format).toBe('musicxml');
    // alphaTab turns spaces in MusicXML titles into no-break spaces; summaries normalise them.
    expect(song.score.title.replace(/\s/g, ' ')).toBe('XML Song');
    expect(summarizeScore(song.score, song.format).title).toBe('XML Song');
    const ref = buildReference(song.score, 0);
    expect(ref.events.map((e) => e.notes[0].midi)).toEqual([64, 67]);
  });

  it('reports readable errors for bad files', () => {
    // alphaTab logs import failures to the console; keep the test output clean.
    const previousLevel = alphaTab.Logger.logLevel;
    alphaTab.Logger.logLevel = alphaTab.LogLevel.None;
    onTestFinished(() => {
      alphaTab.Logger.logLevel = previousLevel;
    });
    const cases: Array<[Uint8Array, string, RegExp]> = [
      [new Uint8Array(0), 'empty.gp5', /empty/],
      [encoder.encode('just some text'), 'notes.txt', /Unsupported file type/],
      [encoder.encode('just some text'), 'song.gp5', /Guitar Pro file name/],
      [gp5Header(), 'broken.gp5', /Guitar Pro file/],
      [exportGp7(loadTex('0.6.1')).slice(0, 200), 'broken.gp', /Guitar Pro file/],
      [encoder.encode(`BCFZ${'\u0000'.repeat(40)}`), 'broken.gpx', /Guitar Pro file/],
      [new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1]), 'broken.mid', /MIDI file/],
    ];
    for (const [bytes, name, message] of cases) {
      let error: unknown = null;
      try {
        importSongFile(bytes, name);
      } catch (e) {
        error = e;
      }
      expect(error, name).toBeInstanceOf(SongImportError);
      expect((error as Error).message, name).toMatch(message);
      expect((error as Error).name).toBe('SongImportError');
    }
  });
});
