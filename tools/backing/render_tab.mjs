// Renders a Guitar Pro file with alphaTab's own synth (as RiffStreak plays it, no metronome) and
// writes the played bar timeline: node render_tab.mjs <file.gp> <soundfont.sf2> <out-prefix>
// Optional 4th arg: sync points JSON (flat) -> renders warped onto the recording's time axis.
// Optional 5th arg: track indexes to render, comma-separated (e.g. 4,3); the others are silent.
import * as alphaTab from '@coderline/alphatab';
import fs from 'node:fs';

const [gpPath, sfPath, outPrefix, syncArg, tracksArg] = process.argv.slice(2);
const syncPath = syncArg && syncArg !== '-' ? syncArg : undefined;
const onlyTracks = tracksArg ? new Set(tracksArg.split(',').map(Number)) : null;
const settings = new alphaTab.Settings();
const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(new Uint8Array(fs.readFileSync(gpPath)), settings);
if (syncPath) score.applyFlatSyncPoints(JSON.parse(fs.readFileSync(syncPath, 'utf8')));

const midi = new alphaTab.midi.MidiFile();
const generator = new alphaTab.midi.MidiFileGenerator(score, settings, new alphaTab.midi.AlphaSynthMidiFileHandler(midi));
generator.applyTranspositionPitches = false;
generator.generate();

// Tempo map (ticks -> ms) from the generated MIDI.
const tempos = [];
for (const track of midi.tracks) for (const e of track.events)
  if (e instanceof alphaTab.midi.TempoChangeEvent) tempos.push({ tick: e.tick, bpm: e.beatsPerMinute });
tempos.sort((a, b) => a.tick - b.tick);
const QUARTER = midi.division || 960;
function tickToMs(tick) {
  let ms = 0, lastTick = 0, bpm = tempos.length ? tempos[0].bpm : 120;
  for (const t of tempos) {
    if (t.tick > tick) break;
    ms += ((t.tick - lastTick) / QUARTER) * (60000 / bpm);
    lastTick = t.tick; bpm = t.bpm;
  }
  return ms + ((tick - lastTick) / QUARTER) * (60000 / bpm);
}

const occurrences = new Map();
const bars = generator.tickLookup.masterBars.map((mb) => {
  const index = mb.masterBar.index;
  const occurrence = occurrences.has(index) ? occurrences.get(index) + 1 : 0;
  occurrences.set(index, occurrence);
  return {
    barIndex: index, barOccurence: occurrence, startTick: mb.start, endTick: mb.end,
    startMs: tickToMs(mb.start), endMs: tickToMs(mb.end),
    numerator: mb.masterBar.timeSignatureNumerator, denominator: mb.masterBar.timeSignatureDenominator,
  };
});
fs.writeFileSync(`${outPrefix}.bars.json`, JSON.stringify({
  title: score.title, tracks: score.tracks.map((t) => t.name), tempos, bars,
}, null, 1));

const options = new alphaTab.synth.AudioExportOptions();
options.sampleRate = 44100;
options.masterVolume = 1;
options.metronomeVolume = 0;
options.useSyncPoints = !!syncPath;
options.soundFonts = [new Uint8Array(fs.readFileSync(sfPath))];
if (onlyTracks) {
  for (const track of score.tracks) {
    const volume = onlyTracks.has(track.index) ? 1 : 0;
    options.trackVolume.set(track.playbackInfo.primaryChannel, volume);
    options.trackVolume.set(track.playbackInfo.secondaryChannel, volume);
  }
}
// AlphaSynth wants an output device; exportAudio never plays through it.
const noop = { on() {}, off() {} };
const silentOutput = { sampleRate: 44100, ready: noop, sampleRequest: noop, samplesPlayed: noop, open() {} };
const synth = new alphaTab.synth.AlphaSynth(silentOutput, 500);
const syncPoints = syncPath ? alphaTab.midi.MidiFileGenerator.generateSyncPoints(score) : [];
const exporter = synth.exportAudio(options, midi, syncPoints, new Map());
const chunks = [];
let total = 0;
for (;;) {
  const c = exporter.render(5000);
  if (!c) break;
  chunks.push(c.samples); total += c.samples.length;
}
const all = new Float32Array(total);
let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
// Float32 stereo WAV.
const header = Buffer.alloc(44);
header.write('RIFF', 0); header.writeUInt32LE(36 + all.length * 4, 4); header.write('WAVE', 8);
header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(3, 20); header.writeUInt16LE(2, 22);
header.writeUInt32LE(44100, 24); header.writeUInt32LE(44100 * 8, 28); header.writeUInt16LE(8, 32); header.writeUInt16LE(32, 34);
header.write('data', 36); header.writeUInt32LE(all.length * 4, 40);
fs.writeFileSync(`${outPrefix}.wav`, Buffer.concat([header, Buffer.from(all.buffer)]));
console.log(`${score.title}: ${bars.length} played bars, ${(tickToMs(bars.at(-1).endTick) / 1000).toFixed(1)} s tab, ${(all.length / 2 / 44100).toFixed(1)} s rendered, tracks: ${score.tracks.map((t) => t.name).join(', ')}`);
