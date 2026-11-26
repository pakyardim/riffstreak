import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  CAPTURE_BLOCK_SIZE,
  CAPTURE_PROCESSOR_NAME,
  CAPTURE_WORKLET_CODE,
  type CaptureWorkletMessage,
} from './capture-worklet';
import type { InputChannel } from './audio-types';

interface FakeProcessor {
  port: FakePort;
  process(inputs: Float32Array[][]): boolean;
}

class FakePort {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  readonly posted: Array<{ message: CaptureWorkletMessage; transfer?: unknown[] }> = [];
  postMessage(message: CaptureWorkletMessage, transfer?: unknown[]): void {
    this.posted.push({ message, transfer });
  }
}

/** Evaluates the real worklet source in a sandbox that mimics AudioWorkletGlobalScope. */
function loadProcessor(channel: InputChannel = 'mix', blockSize = CAPTURE_BLOCK_SIZE) {
  const registry = new Map<string, new (options: unknown) => FakeProcessor>();
  const sandbox = {
    currentFrame: 0,
    AudioWorkletProcessor: class {
      port = new FakePort();
    },
    registerProcessor: (name: string, ctor: new (options: unknown) => FakeProcessor) => {
      registry.set(name, ctor);
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(CAPTURE_WORKLET_CODE, sandbox);
  const Ctor = registry.get(CAPTURE_PROCESSOR_NAME);
  if (!Ctor) {
    throw new Error('processor not registered');
  }
  const processor = new Ctor({ processorOptions: { channel, blockSize } });
  const run = (inputs: Float32Array[][]): boolean => processor.process(inputs);
  const blocks = (): Array<{ samples: number[]; startFrame: number }> =>
    processor.port.posted
      .map((p) => p.message)
      .filter((m): m is Extract<CaptureWorkletMessage, { type: 'block' }> => m.type === 'block')
      .map((m) => ({ samples: Array.from(m.samples), startFrame: m.startFrame }));
  return { sandbox, processor, run, blocks };
}

const quantum = (fill: (i: number) => number, length = 128): Float32Array => {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    out[i] = fill(i);
  }
  return out;
};

describe('capture worklet', () => {
  it('mixes stereo to mono and posts 512-sample blocks with their start frame', () => {
    const { sandbox, run, blocks, processor } = loadProcessor('mix');
    for (let q = 0; q < 8; q++) {
      sandbox.currentFrame = q * 128;
      expect(run([[quantum(() => 0.5), quantum(() => -0.1)]])).toBe(true);
    }
    const out = blocks();
    expect(out).toHaveLength(2);
    expect(out[0].startFrame).toBe(0);
    expect(out[1].startFrame).toBe(512);
    expect(out[0].samples).toHaveLength(512);
    expect(out[0].samples.every((s) => Math.abs(s - 0.2) < 1e-6)).toBe(true);
    // The block buffer is transferred.
    const posted = processor.port.posted.find((p) => p.message.type === 'block');
    expect(posted?.transfer).toHaveLength(1);
  });

  it('selects left or right, and switches live on a channel command', () => {
    const { sandbox, run, blocks, processor } = loadProcessor('right', 128);
    const stereo = [quantum(() => 1), quantum(() => 2)];
    run([stereo]);
    processor.port.onmessage?.({ data: { type: 'channel', channel: 'left' } });
    sandbox.currentFrame = 128;
    run([stereo]);
    const out = blocks();
    expect(out[0].samples[0]).toBe(2);
    expect(out[1].samples[0]).toBe(1);
  });

  it('uses channel 0 for every option when the input is mono', () => {
    for (const channel of ['mix', 'left', 'right'] as const) {
      const { run, blocks } = loadProcessor(channel, 128);
      run([[quantum((i) => i / 128)]]);
      expect(blocks()[0].samples[64]).toBeCloseTo(0.5);
    }
  });

  it('reports the channel count when it changes', () => {
    const { run, processor } = loadProcessor('mix', 128);
    run([[quantum(() => 0)]]);
    run([[quantum(() => 0)]]);
    run([[quantum(() => 0), quantum(() => 0)]]);
    run([[]]);
    const counts = processor.port.posted
      .map((p) => p.message)
      .filter((m) => m.type === 'channels')
      .map((m) => (m.type === 'channels' ? m.count : -1));
    expect(counts).toEqual([1, 2, 0]);
  });

  it('tracks start frames for render quanta that do not divide the block size', () => {
    const { sandbox, run, blocks } = loadProcessor('mix', 256);
    for (let q = 0; q < 6; q++) {
      sandbox.currentFrame = 1000 + q * 100;
      run([[quantum((i) => q * 100 + i, 100)]]);
    }
    const out = blocks();
    expect(out.map((b) => b.startFrame)).toEqual([1000, 1256]);
    expect(out[1].samples[0]).toBe(256);
  });

  it('stops processing after a stop command', () => {
    const { run, processor } = loadProcessor();
    processor.port.onmessage?.({ data: { type: 'stop' } });
    expect(run([[quantum(() => 0)]])).toBe(false);
  });
});
