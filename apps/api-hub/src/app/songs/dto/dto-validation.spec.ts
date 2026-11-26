import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CreateAttemptDto } from './create-attempt.dto';
import { ListAttemptsQueryDto } from './list-attempts-query.dto';
import { UpdateSongDto } from './update-song.dto';
import { UploadSongDto } from './upload-song.dto';

/** Mirrors the global ValidationPipe({ transform: true }): plainToInstance, then validate. */
async function check<T extends object>(
  cls: new () => T,
  plain: Record<string, unknown>
): Promise<{ instance: T; failed: string[] }> {
  const instance = plainToInstance(cls, plain);
  const errors = await validate(instance);
  return { instance, failed: errors.map((error) => error.property).sort() };
}

const VALID_ATTEMPT = {
  mode: 'realtime',
  trackIndex: 1,
  speed: 0.75,
  barStart: null,
  barEnd: null,
  durationMs: 93512.6,
  accuracyPct: 88.4,
  pitchAccuracyPct: 91,
  timingAccuracyPct: 76.5,
  totalNotes: 240,
  report: { version: 1, results: [] },
};

describe('CreateAttemptDto', () => {
  it('accepts a valid whole-song attempt', async () => {
    const { failed } = await check(CreateAttemptDto, VALID_ATTEMPT);
    expect(failed).toEqual([]);
  });

  it('accepts a valid bar range and free mode', async () => {
    const { failed } = await check(CreateAttemptDto, {
      ...VALID_ATTEMPT,
      mode: 'free',
      barStart: 3,
      barEnd: 3,
    });
    expect(failed).toEqual([]);
  });

  it('accepts omitted bar fields as "whole song"', async () => {
    const { barStart: _start, barEnd: _end, ...withoutBars } = VALID_ATTEMPT;
    const { failed } = await check(CreateAttemptDto, withoutBars);
    expect(failed).toEqual([]);
  });

  it.each([
    ['mode', { mode: 'practice' }],
    ['mode', { mode: undefined }],
    ['speed', { speed: 0.05 }],
    ['speed', { speed: 2.5 }],
    ['speed', { speed: '1' }],
    ['accuracyPct', { accuracyPct: -1 }],
    ['accuracyPct', { accuracyPct: 100.5 }],
    ['pitchAccuracyPct', { pitchAccuracyPct: 101 }],
    ['timingAccuracyPct', { timingAccuracyPct: null }],
    ['trackIndex', { trackIndex: 1.5 }],
    ['trackIndex', { trackIndex: -1 }],
    ['totalNotes', { totalNotes: 3.2 }],
    ['durationMs', { durationMs: -5 }],
    ['durationMs', { durationMs: 25 * 60 * 60 * 1000 }],
    ['report', { report: 'nope' }],
    ['report', { report: [1, 2] }],
    ['report', { report: undefined }],
  ])('rejects an invalid %s', async (property, patch) => {
    const { failed } = await check(CreateAttemptDto, { ...VALID_ATTEMPT, ...patch });
    expect(failed).toEqual([property]);
  });

  it('rejects an inverted bar range', async () => {
    const { failed } = await check(CreateAttemptDto, { ...VALID_ATTEMPT, barStart: 8, barEnd: 4 });
    expect(failed).toEqual(['barEnd']);
  });

  it('rejects a half-open bar range', async () => {
    const onlyStart = await check(CreateAttemptDto, { ...VALID_ATTEMPT, barStart: 2 });
    expect(onlyStart.failed).toEqual(['barEnd']);
    const onlyEnd = await check(CreateAttemptDto, { ...VALID_ATTEMPT, barEnd: 2 });
    expect(onlyEnd.failed).toEqual(['barEnd', 'barStart']);
  });

  it('rejects negative bar indexes', async () => {
    const { failed } = await check(CreateAttemptDto, {
      ...VALID_ATTEMPT,
      barStart: -1,
      barEnd: 2,
    });
    expect(failed).toEqual(['barStart']);
  });
});

describe('UpdateSongDto', () => {
  it('accepts a partial update and trims strings', async () => {
    const { instance, failed } = await check(UpdateSongDto, {
      title: '  New name ',
      artist: null,
      settings: { speed: 0.8, loopBars: [1, 4] },
    });
    expect(failed).toEqual([]);
    expect(instance.title).toBe('New name');
    expect(instance.artist).toBeNull();
  });

  it('strips NUL / control characters from title and artist', async () => {
    const { instance, failed } = await check(UpdateSongDto, {
      title: 'Re\u0000named',
      artist: 'Band\u0000',
    });
    expect(failed).toEqual([]);
    expect(instance.title).toBe('Renamed');
    expect(instance.artist).toBe('Band');
  });

  it('accepts an empty patch', async () => {
    const { failed } = await check(UpdateSongDto, {});
    expect(failed).toEqual([]);
  });

  it.each([
    ['title', { title: '' }],
    ['title', { title: '   ' }],
    ['title', { title: null }],
    ['title', { title: 42 }],
    ['title', { title: 'x'.repeat(301) }],
    ['title', { title: '\u0000\u0000' }],
    ['artist', { artist: 7 }],
    ['settings', { settings: 'fast' }],
    ['settings', { settings: [1, 2] }],
  ])('rejects an invalid %s', async (property, plain) => {
    const { failed } = await check(UpdateSongDto, plain);
    expect(failed).toEqual([property]);
  });
});

describe('ListAttemptsQueryDto', () => {
  it('converts query strings', async () => {
    const { instance, failed } = await check(ListAttemptsQueryDto, { limit: '5', full: 'true' });
    expect(failed).toEqual([]);
    expect(instance.limit).toBe(5);
    expect(instance.full).toBe(true);
  });

  it('treats full=false as false', async () => {
    const { instance, failed } = await check(ListAttemptsQueryDto, { full: 'false' });
    expect(failed).toEqual([]);
    expect(instance.full).toBe(false);
  });

  it.each([
    ['limit', { limit: '0' }],
    ['limit', { limit: '201' }],
    ['limit', { limit: 'ten' }],
    ['full', { full: 'yes' }],
  ])('rejects an invalid %s', async (property, plain) => {
    const { failed } = await check(ListAttemptsQueryDto, plain);
    expect(failed).toEqual([property]);
  });
});

describe('UploadSongDto', () => {
  it('requires a summary string', async () => {
    expect((await check(UploadSongDto, { summary: '{}' })).failed).toEqual([]);
    expect((await check(UploadSongDto, {})).failed).toEqual(['summary']);
    expect((await check(UploadSongDto, { summary: '' })).failed).toEqual(['summary']);
  });

  it('truncates an overlong title and artist instead of rejecting them', async () => {
    const { instance, failed } = await check(UploadSongDto, {
      summary: '{}',
      title: ` ${'t'.repeat(400)} `,
      artist: 'a'.repeat(301),
    });
    expect(failed).toEqual([]);
    expect(instance.title).toBe('t'.repeat(300));
    expect(instance.artist).toBe('a'.repeat(300));
  });

  it('strips NUL / control characters from title and artist', async () => {
    const { instance, failed } = await check(UploadSongDto, {
      summary: '{}',
      title: 'My Song\u0000',
      artist: '\u0000\u0001',
    });
    expect(failed).toEqual([]);
    expect(instance.title).toBe('My Song');
    expect(instance.artist).toBe('');
  });

  it('still rejects non-string title / artist', async () => {
    const { failed } = await check(UploadSongDto, { summary: '{}', title: 5, artist: {} });
    expect(failed).toEqual(['artist', 'title']);
  });
});
