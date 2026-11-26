import type { InputChannel } from './audio-types';

/**
 * Capture AudioWorklet (loaded from an inline Blob module, so it needs no bundler support).
 *
 * The processor receives the device signal with its real channel count (the node uses
 * channelCountMode 'max', so a mono device arrives as one channel and is never up-mixed),
 * applies the channel selection and posts mono blocks of CAPTURE_BLOCK_SIZE samples together
 * with the AudioContext frame index of their first sample. Doing the channel selection here
 * (instead of a ChannelSplitterNode) means a mono stream is detected from the audio itself:
 * WebKit does not report `channelCount` in MediaTrackSettings, and a splitter would silently
 * halve a mono signal in "mix" mode.
 */

export const CAPTURE_PROCESSOR_NAME = 'riffstreak-capture';
export const CAPTURE_BLOCK_SIZE = 512;

export interface CaptureProcessorOptions {
  blockSize: number;
  channel: InputChannel;
}

/** Main thread -> worklet. */
export type CaptureWorkletCommand = { type: 'channel'; channel: InputChannel } | { type: 'stop' };

/** Worklet -> main thread. */
export type CaptureWorkletMessage =
  | { type: 'block'; samples: Float32Array; startFrame: number }
  | { type: 'channels'; count: number };

export const CAPTURE_WORKLET_CODE = `
class RiffstreakCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.blockSize = opts.blockSize > 0 ? opts.blockSize : ${CAPTURE_BLOCK_SIZE};
    this.channel = opts.channel || 'mix';
    this.buffer = new Float32Array(this.blockSize);
    this.writeIndex = 0;
    this.blockStartFrame = 0;
    this.channelCount = -1;
    this.running = true;
    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === 'channel') {
        this.channel = msg.channel;
      } else if (msg.type === 'stop') {
        this.running = false;
        this.port.onmessage = null;
      }
    };
  }

  process(inputs) {
    if (!this.running) return false;
    const input = inputs[0];
    const channels = input ? input.length : 0;
    if (channels !== this.channelCount) {
      this.channelCount = channels;
      this.port.postMessage({ type: 'channels', count: channels });
    }
    if (channels === 0) return true;

    const left = input[0];
    const right = channels > 1 ? input[1] : null;
    const mode = right ? this.channel : 'left';
    const frames = left.length;
    const frameBase = currentFrame;

    for (let i = 0; i < frames; i++) {
      if (this.writeIndex === 0) this.blockStartFrame = frameBase + i;
      let sample;
      if (mode === 'left') sample = left[i];
      else if (mode === 'right') sample = right[i];
      else sample = 0.5 * (left[i] + right[i]);
      this.buffer[this.writeIndex++] = sample;
      if (this.writeIndex === this.blockSize) {
        const samples = this.buffer;
        this.port.postMessage(
          { type: 'block', samples, startFrame: this.blockStartFrame },
          [samples.buffer]
        );
        this.buffer = new Float32Array(this.blockSize);
        this.writeIndex = 0;
      }
    }
    return true;
  }
}

registerProcessor('${CAPTURE_PROCESSOR_NAME}', RiffstreakCaptureProcessor);
`;

const registered = new WeakMap<BaseAudioContext, Promise<void>>();

/** Adds the capture processor module to `context` once (safe to call repeatedly). */
export function registerCaptureWorklet(context: BaseAudioContext): Promise<void> {
  const existing = registered.get(context);
  if (existing !== undefined) {
    return existing;
  }
  if (!context.audioWorklet) {
    return Promise.reject(new Error('AudioWorklet is not supported by this WebView.'));
  }
  const url = URL.createObjectURL(
    new Blob([CAPTURE_WORKLET_CODE], { type: 'application/javascript' })
  );
  const promise = context.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
  registered.set(context, promise);
  promise.catch(() => registered.delete(context));
  return promise;
}

export function createCaptureNode(
  context: BaseAudioContext,
  channel: InputChannel,
  blockSize = CAPTURE_BLOCK_SIZE
): AudioWorkletNode {
  const processorOptions: CaptureProcessorOptions = { blockSize, channel };
  return new AudioWorkletNode(context, CAPTURE_PROCESSOR_NAME, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    channelCount: 2,
    channelCountMode: 'max',
    channelInterpretation: 'speakers',
    processorOptions,
  });
}
