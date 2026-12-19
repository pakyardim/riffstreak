// @vitest-environment jsdom
import React, { act } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type BackingRenderer,
  takeTransition,
  type UseTakeRecordingResult,
  useTakeRecording,
} from './use-take-recording';
import type { RecordingInput, RecordingSource, RecordingSummary, TakeInfo } from './recording-api';
import type { PracticeSessionStatus } from '../use-practice-session';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const invokeMock = vi.mocked(invoke);

let root: Root | null = null;
let result: UseTakeRecordingResult;
let enabled = true;
const INPUT: RecordingInput = { deviceName: 'UMC202HD 192k', channel: 'left' };
/** Where the native recorder says the guitar comes from. */
let source: RecordingSource = { kind: 'logic' };
/** Renderer handed out when a take starts (undefined: the page renders nothing). */
let renderer: BackingRenderer | undefined;

const Probe: React.FC<{ status: PracticeSessionStatus }> = ({ status }) => {
  result = useTakeRecording(
    status,
    () => enabled,
    () => INPUT,
    renderer === undefined ? undefined : () => renderer ?? null
  );
  return null;
};

async function render(status: PracticeSessionStatus): Promise<void> {
  await act(() => {
    root ??= createRoot(document.createElement('div'));
    root.render(<Probe status={status} />);
    return Promise.resolve();
  });
}

/** Lets the queued recorder calls run. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 5; i++) {
      await Promise.resolve();
    }
  });
}

function commands(): string[] {
  return invokeMock.mock.calls.map(([command]) => command);
}

function summary(sessionId: string, patch: Partial<RecordingSummary> = {}): RecordingSummary {
  return {
    sessionId,
    path: `/cache/recordings/session-${sessionId}-1.wav`,
    durationSecs: 42,
    sampleRate: 48_000,
    channels: 4,
    peakDb: -12,
    droppedFrames: 0,
    source,
    silent: false,
    hasBacking: true,
    ...patch,
  };
}

/** Recorder that starts fine and stops with a summary for the session it started. */
function workingRecorder(patch: Partial<RecordingSummary> = {}): void {
  let started: string | null = null;
  invokeMock.mockImplementation((command, args) => {
    if (command === 'recording_start') {
      started = (args as { sessionId: string }).sessionId;
      return Promise.resolve({
        sessionId: started,
        path: '',
        sampleRate: 48_000,
        channels: 2,
        source,
      });
    }
    if (command === 'recording_stop') {
      const id = started;
      started = null;
      return Promise.resolve(id ? summary(id, patch) : null);
    }
    if (command === 'recording_replace_backing') {
      // Raw body: the path, then each stem (none drops the backing).
      const body = args as Uint8Array;
      const view = new DataView(body.buffer);
      let at = 4 + view.getUint32(0, true);
      let stems = 0;
      while (at < body.length) {
        at += 12 + (view.getUint32(at + 4, true) + view.getUint32(at + 8, true)) * 4;
        stems++;
      }
      return Promise.resolve({ hasBacking: stems > 0, stems });
    }
    if (command === 'recording_keep') {
      return Promise.resolve({ id: 'Kept', fileName: 'Kept.m4a', keptAtMs: 1, durationSecs: 42 });
    }
    return Promise.reject(new Error(`unexpected ${command}`));
  });
}

const TAKE: TakeInfo = {
  songId: 's',
  songTitle: 'Song',
  artist: null,
  takeStartedAt: '2026-12-02T18:00:00.000Z',
  accuracyPct: 80,
  mode: 'realtime',
  speed: 1,
  barRange: null,
};

beforeEach(() => {
  enabled = true;
  source = { kind: 'logic' };
  renderer = undefined;
  invokeMock.mockReset();
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

describe('takeTransition', () => {
  it('begins in preparing and ends when the take is no longer live', () => {
    expect(takeTransition('idle', 'preparing')).toBe('begin');
    expect(takeTransition('finished', 'preparing')).toBe('begin');
    expect(takeTransition('preparing', 'count-in')).toBeNull();
    expect(takeTransition('count-in', 'running')).toBeNull();
    expect(takeTransition('running', 'finishing')).toBe('end');
    expect(takeTransition('preparing', 'idle')).toBe('end');
    expect(takeTransition('finishing', 'finished')).toBeNull();
    expect(takeTransition('idle', 'idle')).toBeNull();
  });
});

describe('useTakeRecording', () => {
  it('records a take and offers its audio when it ends', async () => {
    workingRecorder();
    await render('idle');
    // A sync act runs the effect but not the queued start, so the lamp shows "starting" first.
    act(() => root?.render(<Probe status="preparing" />));
    expect(result.live).toEqual({ state: 'starting' });
    await settle();
    expect(result.live).toEqual({ state: 'recording', source: { kind: 'logic' } });
    // The input goes along, for when Logic Pro is not running.
    expect(invokeMock).toHaveBeenCalledWith('recording_start', {
      sessionId: expect.stringMatching(/^take-/),
      input: INPUT,
    });
    await render('running');
    await render('finishing');
    expect(result.live).toEqual({ state: 'off' });
    await settle();
    expect(commands()).toEqual(['recording_start', 'recording_stop']);
    expect(result.lastTake).toMatchObject({ durationSecs: 42, silent: false, saved: null });

    // The next take starts fresh.
    await render('preparing');
    expect(result.lastTake).toBeNull();
  });

  it('tells where the guitar was recorded from', async () => {
    source = { kind: 'input', name: 'UMC202HD 192k' };
    workingRecorder();
    await render('idle');
    await render('preparing');
    await settle();
    expect(result.live).toEqual({ state: 'recording', source });
    await render('finishing');
    await settle();
    expect(result.lastTake?.source).toEqual(source);
  });

  it('keeps the finished take under the given name, mixed with the chosen gains', async () => {
    workingRecorder();
    await render('idle');
    await render('preparing');
    await settle();
    await render('finishing');
    await settle();
    expect(result.lastTake?.stems).toEqual([{ kind: 'backing', heard: 1 }]);
    const path = result.lastTake?.path;
    act(() => result.keep('Song – 2026-12-02 19.00', TAKE, { guitar: 1, stems: [0.5] }));
    expect(result.lastTake?.saving).toBe(true);
    await settle();
    expect(invokeMock).toHaveBeenLastCalledWith('recording_keep', {
      path,
      name: 'Song – 2026-12-02 19.00',
      take: TAKE,
      gains: { guitar: 1, stems: [0.5] },
    });
    expect(result.lastTake).toMatchObject({ saving: false, saved: { id: 'Kept' } });
  });

  it('replaces the recorded backing with stems rendered without the metronome', async () => {
    let finishRender: (() => void) | null = null;
    renderer = vi.fn<BackingRenderer>(
      (sampleRate) =>
        new Promise((resolve) => {
          finishRender = () =>
            resolve([
              { kind: 'song', played: 1, first: new Int16Array([sampleRate % 7, 1]), looped: null },
              { kind: 'part', played: 0.6, first: new Int16Array([2, 3]), looped: null },
            ]);
        })
    );
    workingRecorder();
    await render('idle');
    await render('preparing');
    await settle();
    await render('finishing');
    await settle();
    expect(renderer).toHaveBeenCalledWith(48_000);
    expect(result.lastTake).toMatchObject({
      stems: [{ kind: 'backing', heard: 1 }],
      preparingBacking: true,
    });
    // Nothing can be kept until the backing is final.
    act(() => result.keep('x', TAKE, { guitar: 1, stems: [1] }));
    expect(commands()).not.toContain('recording_keep');

    await act(async () => {
      finishRender?.();
      await Promise.resolve();
    });
    await settle();
    expect(commands()).toContain('recording_replace_backing');
    // The take's mix starts as it was heard.
    expect(result.lastTake).toMatchObject({
      stems: [
        { kind: 'song', heard: 1 },
        { kind: 'part', heard: 0.6 },
      ],
      preparingBacking: false,
    });
  });

  it('drops the backing when the take played only the metronome or the render fails', async () => {
    for (const make of [
      (): BackingRenderer => () => Promise.resolve([]),
      (): BackingRenderer => () => Promise.reject(new Error('no sounds')),
    ]) {
      invokeMock.mockReset();
      renderer = make();
      workingRecorder();
      await render('idle');
      await render('preparing');
      await settle();
      await render('finishing');
      await settle();
      await settle();
      expect(commands()).toContain('recording_replace_backing');
      expect(result.lastTake).toMatchObject({ stems: [], preparingBacking: false });
    }
  });

  it('keeps the guitar alone when no backing was recorded', async () => {
    workingRecorder({ hasBacking: false, channels: 2 });
    await render('idle');
    await render('preparing');
    await settle();
    await render('finishing');
    await settle();
    act(() => result.keep('Song', TAKE, { guitar: 1, stems: [1] }));
    await settle();
    expect(invokeMock).toHaveBeenLastCalledWith(
      'recording_keep',
      expect.objectContaining({ gains: { guitar: 1, stems: [] } })
    );
  });

  it('does not offer to keep a silent take', async () => {
    workingRecorder({ silent: true });
    await render('idle');
    await render('preparing');
    await settle();
    await render('idle');
    await settle();
    act(() => result.keep('x', TAKE, { guitar: 1, stems: [1] }));
    expect(commands()).not.toContain('recording_keep');
  });

  it('stops a recording whose take ended while it was still starting', async () => {
    let resolveStart: (() => void) | null = null;
    invokeMock.mockImplementation((command, args) => {
      if (command === 'recording_start') {
        const sessionId = (args as { sessionId: string }).sessionId;
        return new Promise((resolve) => {
          resolveStart = () => resolve({ sessionId, path: '', sampleRate: 48_000, channels: 2 });
        });
      }
      if (command === 'recording_stop') {
        const start = invokeMock.mock.calls.find(([c]) => c === 'recording_start');
        return Promise.resolve(summary((start?.[1] as { sessionId: string }).sessionId));
      }
      return Promise.reject(new Error(`unexpected ${command}`));
    });
    await render('idle');
    await render('preparing');
    await settle();
    await render('idle'); // e.g. the audio input failed
    await settle();
    expect(commands()).toEqual(['recording_start']);
    await act(() => {
      resolveStart?.();
      return Promise.resolve();
    });
    await settle();
    expect(commands()).toEqual(['recording_start', 'recording_stop']);
    expect(result.live).toEqual({ state: 'off' });
  });

  it('shows why a take is not recorded', async () => {
    invokeMock.mockImplementation((command) =>
      // Tauri commands reject with the error string, not an Error.
      command === 'recording_start'
        ? Promise.reject('Logic Pro is not running. Open it to record your tone.')
        : Promise.resolve(null)
    );
    await render('idle');
    await render('preparing');
    await settle();
    expect(result.live).toEqual({
      state: 'failed',
      reason: 'Logic Pro is not running. Open it to record your tone.',
    });
    await render('idle');
    await settle();
    expect(result.lastTake).toBeNull();
  });

  it('records nothing while turned off', async () => {
    workingRecorder();
    enabled = false;
    await render('idle');
    await render('preparing');
    await render('running');
    await render('finishing');
    await settle();
    expect(invokeMock).not.toHaveBeenCalled();
    expect(result.live).toEqual({ state: 'off' });
  });

  it('finishes the file when the page goes away mid-take', async () => {
    workingRecorder();
    await render('idle');
    await render('preparing');
    await settle();
    act(() => root?.unmount());
    root = null;
    await settle();
    expect(commands()).toEqual(['recording_start', 'recording_stop']);
  });
});
