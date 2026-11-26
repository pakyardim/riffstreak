/**
 * Where each @tonejs/midi track came from.
 *
 * @tonejs/midi (2.0.28) splits every MTrk chunk into one track per [program, channel] pair
 * (`splitTracks` in its Midi.js), and in format-1 files it drops the first track when that one has
 * no notes. After that it is no longer known which MTrk a track came from. Two common cases go
 * wrong because of it:
 * - Guitar Pro, TuxGuitar and alphaTab play bent, whammy and vibrato notes on a second ("effect")
 *   channel of the same MTrk, so one guitar part turns into two tracks;
 * - the track name, and CC7 / CC10 written before the program change (the usual GM / GS order),
 *   land on a split that has no notes, so the notes lose them.
 *
 * This module reads the chunk structure again, with the same event grammar as midi-file (the
 * parser @tonejs/midi uses), and repeats the split. Each @tonejs track can then be traced back to
 * its MTrk, channel and program, together with that MTrk's name, program changes and controllers.
 *
 * Internal to the score module (not re-exported from the package index).
 */

export interface SmfProgramChange {
  /** Absolute tick in the file's own resolution. */
  tick: number;
  channel: number;
  program: number;
}

export interface SmfController {
  /** Absolute tick in the file's own resolution. */
  tick: number;
  channel: number;
  controller: number;
  /** Raw value 0..127. */
  value: number;
}

/** One MTrk chunk. */
export interface SmfSource {
  /** Text of the first track-name meta event ('' when there is none). */
  name: string;
  /** Channel of the chunk's first split (the one that also holds the meta events), or null. */
  defaultChannel: number | null;
  programChanges: SmfProgramChange[];
  /** Volume (CC7) and pan (CC10) events only. */
  controllers: SmfController[];
}

/** One @tonejs/midi track: the [program, channel] split of an MTrk. */
export interface SmfSplit {
  /** Index into `SmfLayout.sources`. */
  source: number;
  /** Channel of the split's channel events, or null when it holds meta / sysex events only. */
  channel: number | null;
  noteOns: number;
}

export interface SmfLayout {
  format: number;
  sources: SmfSource[];
  /** One entry per track of `new Midi(bytes).tracks`, in the same order. */
  tracks: SmfSplit[];
}

/** The parts of an @tonejs/midi track that are used to check the replayed split. */
export interface ToneTrackShape {
  channel: number;
  notes: readonly unknown[];
}

const LAYOUT_CONTROLLERS = new Set([7, 10]);

class ByteCursor {
  pos = 0;

  constructor(
    private readonly bytes: Uint8Array,
    private readonly end: number
  ) {}

  get eof(): boolean {
    return this.pos >= this.end;
  }

  u8(): number {
    if (this.pos >= this.end) throw new RangeError('unexpected end of chunk');
    return this.bytes[this.pos++];
  }

  /** Variable-length quantity, read like midi-file does (a premature end returns what was read). */
  varInt(): number {
    let result = 0;
    while (!this.eof) {
      const b = this.u8();
      if (b & 0x80) {
        result = (result + (b & 0x7f)) * 128;
      } else {
        return result + b;
      }
    }
    return result;
  }

  skip(length: number): void {
    // midi-file slices past the end without failing; the chunk simply ends there.
    this.pos = Math.min(this.end, this.pos + length);
  }

  text(length: number): string {
    const stop = Math.min(this.end, this.pos + length);
    let out = '';
    // midi-file decodes texts byte by byte (String.fromCharCode); keep the same result.
    for (let i = this.pos; i < stop; i++) out += String.fromCharCode(this.bytes[i]);
    this.pos = stop;
    return out;
  }
}

interface ScannedEvent {
  tick: number;
  /** Set for channel messages and the channel-prefix meta event (as midi-file does). */
  channel?: number;
  program?: number;
  controller?: number;
  value?: number;
  noteOn?: boolean;
  trackName?: string;
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = offset; i < offset + length && i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function readU16(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) * 0x1000000 +
      ((bytes[offset + 1] ?? 0) << 16) +
      ((bytes[offset + 2] ?? 0) << 8) +
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

/** Events of one MTrk chunk, or null when the chunk does not parse cleanly. */
function scanTrack(bytes: Uint8Array, start: number, end: number): ScannedEvent[] | null {
  const p = new ByteCursor(bytes, end);
  p.pos = start;
  const events: ScannedEvent[] = [];
  let tick = 0;
  // midi-file keeps running status across meta and sysex events and never resets it.
  let runningStatus: number | null = null;
  try {
    while (!p.eof) {
      tick += p.varInt();
      let status = p.u8();
      const event: ScannedEvent = { tick };
      if ((status & 0xf0) === 0xf0) {
        if (status === 0xff) {
          const metaType = p.u8();
          const length = p.varInt();
          if (metaType === 0x03) {
            event.trackName = p.text(length);
          } else if (metaType === 0x20 && length === 1) {
            event.channel = p.u8();
          } else {
            p.skip(length);
          }
        } else if (status === 0xf0 || status === 0xf7) {
          p.skip(p.varInt());
        } else {
          return null;
        }
      } else {
        let param1: number;
        if ((status & 0x80) === 0) {
          if (runningStatus === null) return null;
          param1 = status;
          status = runningStatus;
        } else {
          param1 = p.u8();
          runningStatus = status;
        }
        event.channel = status & 0x0f;
        switch (status >> 4) {
          case 0x8:
          case 0xa:
          case 0xe:
            p.u8();
            break;
          case 0x9:
            event.noteOn = p.u8() > 0;
            break;
          case 0xb:
            event.controller = param1;
            event.value = p.u8();
            break;
          case 0xc:
            event.program = param1;
            break;
          case 0xd:
            break;
          default:
            return null;
        }
      }
      events.push(event);
    }
  } catch {
    return null;
  }
  return events;
}

/**
 * Replays @tonejs/midi's track split over the raw chunks. Returns null when the file cannot be
 * read the same way, or when the result does not match `toneTracks` (callers then treat every
 * @tonejs track as its own source).
 */
export function readSmfLayout(
  bytes: Uint8Array,
  toneTracks: readonly ToneTrackShape[]
): SmfLayout | null {
  if (bytes.length < 14 || readAscii(bytes, 0, 4) !== 'MThd') return null;
  const headerLength = readU32(bytes, 4);
  const format = readU16(bytes, 8);
  const trackCount = readU16(bytes, 10);

  const sources: SmfSource[] = [];
  const splits: SmfSplit[] = [];
  let pos = 8 + headerLength;
  for (let i = 0; pos < bytes.length && i < trackCount; i++) {
    if (readAscii(bytes, pos, 4) !== 'MTrk') return null;
    const length = readU32(bytes, pos + 4);
    const dataStart = pos + 8;
    const dataEnd = Math.min(bytes.length, dataStart + length);
    pos = dataStart + length;
    const events = scanTrack(bytes, dataStart, dataEnd);
    if (!events) return null;

    const sourceIndex = sources.length;
    const source: SmfSource = {
      name: '',
      defaultChannel: null,
      programChanges: [],
      controllers: [],
    };
    sources.push(source);

    // Same bookkeeping as @tonejs/midi's splitTracks.
    const defaultSplit = splits.length;
    const splitByKey = new Map<string, number>();
    const currentProgram: number[] = new Array(16).fill(0);
    let nameSeen = false;
    for (const event of events) {
      let target = defaultSplit;
      const channel = event.channel;
      if (channel !== undefined) {
        if (event.program !== undefined) {
          currentProgram[channel] = event.program;
          source.programChanges.push({ tick: event.tick, channel, program: event.program });
        }
        if (
          event.controller !== undefined &&
          event.value !== undefined &&
          LAYOUT_CONTROLLERS.has(event.controller)
        ) {
          source.controllers.push({
            tick: event.tick,
            channel,
            controller: event.controller,
            value: event.value,
          });
        }
        // An out-of-range channel-prefix channel gives "undefined N" in @tonejs/midi as well.
        const key = `${currentProgram[channel]} ${channel}`;
        const known = splitByKey.get(key);
        if (known !== undefined) {
          target = known;
        } else {
          target = defaultSplit + splitByKey.size;
          splitByKey.set(key, target);
        }
      }
      if (target >= splits.length) {
        splits.push({ source: sourceIndex, channel: null, noteOns: 0 });
      }
      const split = splits[target];
      if (channel !== undefined && split.channel === null) split.channel = channel;
      if (event.noteOn) split.noteOns++;
      if (event.trackName !== undefined && !nameSeen) {
        source.name = event.trackName;
        nameSeen = true;
      }
    }
    if (splits.length > defaultSplit) source.defaultChannel = splits[defaultSplit].channel;
  }

  // @tonejs/midi drops a note-less first track of format-1 files.
  let tracks = splits;
  if (format === 1 && splits.length === toneTracks.length + 1) {
    tracks = splits.slice(1);
  }
  if (tracks.length !== toneTracks.length) return null;
  for (let i = 0; i < tracks.length; i++) {
    const tone = toneTracks[i];
    const split = tracks[i];
    if (tone.notes.length > split.noteOns) return null;
    if (tone.notes.length > 0 && tone.channel !== split.channel) return null;
  }
  return { format, sources, tracks };
}
