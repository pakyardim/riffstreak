/**
 * Test-only fakes for the Web Audio / getUserMedia surface AudioInputEngine uses (AudioContext,
 * AudioWorkletNode, navigator.mediaDevices, Blob URLs). Framework-free so it works under any
 * test environment (node or jsdom). Not imported by app code.
 */

class FakeAudioParam {
  value: number;
  constructor(value: number) {
    this.value = value;
  }
  setTargetAtTime(value: number): void {
    this.value = value;
  }
}

class FakeAudioNode {
  connect(): void {
    // no-op
  }
  disconnect(): void {
    // no-op
  }
}

class FakeGainNode extends FakeAudioNode {
  readonly gain = new FakeAudioParam(1);
}

export class FakeAudioContext {
  state: AudioContextState = 'suspended';
  currentTime = 0;
  readonly sampleRate: number;
  readonly destination = new FakeAudioNode();
  onstatechange: (() => void) | null = null;
  readonly audioWorklet = {
    addModule: (_url: string): Promise<void> => Promise.resolve(),
  };

  constructor(
    private readonly registry: FakeWebAudio,
    options?: AudioContextOptions
  ) {
    this.sampleRate = options?.sampleRate ?? registry.sampleRate;
    registry.contexts.push(this);
  }

  createMediaStreamSource(_stream: unknown): FakeAudioNode {
    return new FakeAudioNode();
  }

  createGain(): FakeGainNode {
    return new FakeGainNode();
  }

  resume(): Promise<void> {
    this.state = 'running';
    return Promise.resolve();
  }

  suspend(): Promise<void> {
    this.state = 'suspended';
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.state = 'closed';
    return Promise.resolve();
  }
}

export class FakeCaptureNode extends FakeAudioNode {
  readonly posted: unknown[] = [];
  readonly port = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    postMessage: (message: unknown): void => {
      this.posted.push(message);
    },
  };

  /** Delivers a processed block as the capture worklet would. */
  emitBlock(samples: Float32Array, startFrame: number): void {
    this.port.onmessage?.({ data: { type: 'block', samples, startFrame } });
  }
}

export class FakeMediaStreamTrack extends EventTarget {
  readyState: MediaStreamTrackState = 'live';
  readonly kind = 'audio';
  constructor(private readonly deviceId: string) {
    super();
  }
  stop(): void {
    this.readyState = 'ended';
  }
  getSettings(): MediaTrackSettings {
    return { deviceId: this.deviceId };
  }
  /** The device went away (unplugged / revoked): fires 'ended' like a real track. */
  end(): void {
    this.readyState = 'ended';
    this.dispatchEvent(new Event('ended'));
  }
}

export class FakeMediaStream {
  readonly tracks: FakeMediaStreamTrack[];
  constructor(deviceId: string) {
    this.tracks = [new FakeMediaStreamTrack(deviceId)];
  }
  getTracks(): FakeMediaStreamTrack[] {
    return this.tracks;
  }
  getAudioTracks(): FakeMediaStreamTrack[] {
    return this.tracks;
  }
  /** Every track was stopped (the device is released). */
  get stopped(): boolean {
    return this.tracks.every((t) => t.readyState === 'ended');
  }
}

interface Deferred {
  resolve(): void;
  reject(err: unknown): void;
}

interface Saved {
  target: object;
  key: PropertyKey;
  descriptor: PropertyDescriptor | undefined;
}

export class FakeWebAudio {
  readonly contexts: FakeAudioContext[] = [];
  readonly captureNodes: FakeCaptureNode[] = [];
  readonly streams: FakeMediaStream[] = [];
  readonly sampleRate: number;
  private readonly deviceEvents = new EventTarget();
  private readonly gates: Array<Promise<void>> = [];
  private readonly saved: Saved[] = [];

  constructor(sampleRate = 48_000) {
    this.sampleRate = sampleRate;
  }

  /** The capture node of the current graph. */
  get captureNode(): FakeCaptureNode {
    const node = this.captureNodes[this.captureNodes.length - 1];
    if (!node) {
      throw new Error('no capture node yet');
    }
    return node;
  }

  get stream(): FakeMediaStream {
    const stream = this.streams[this.streams.length - 1];
    if (!stream) {
      throw new Error('no stream yet');
    }
    return stream;
  }

  /** The next getUserMedia call stays pending until the returned handle settles it. */
  holdNextGetUserMedia(): Deferred {
    let resolve: () => void = () => undefined;
    let reject: (err: unknown) => void = () => undefined;
    const gate = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    this.gates.push(gate);
    return { resolve: () => resolve(), reject: (err) => reject(err) };
  }

  private readonly getUserMedia = (
    constraints?: MediaStreamConstraints
  ): Promise<FakeMediaStream> => {
    const audio = constraints?.audio;
    const deviceConstraint =
      typeof audio === 'object' && audio.deviceId ? (audio.deviceId as { exact?: string }) : null;
    const deviceId = deviceConstraint?.exact ?? 'default';
    const make = (): FakeMediaStream => {
      const stream = new FakeMediaStream(deviceId);
      this.streams.push(stream);
      return stream;
    };
    const gate = this.gates.shift();
    return gate !== undefined ? gate.then(make) : Promise.resolve(make());
  };

  install(): this {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const registry = this;
    class AudioContextStub extends FakeAudioContext {
      constructor(options?: AudioContextOptions) {
        super(registry, options);
      }
    }
    class AudioWorkletNodeStub extends FakeCaptureNode {
      constructor() {
        super();
        registry.captureNodes.push(this);
      }
    }
    const mediaDevices = {
      getUserMedia: this.getUserMedia,
      enumerateDevices: (): Promise<MediaDeviceInfo[]> => Promise.resolve([]),
      addEventListener: (type: string, listener: EventListener): void =>
        this.deviceEvents.addEventListener(type, listener),
      removeEventListener: (type: string, listener: EventListener): void =>
        this.deviceEvents.removeEventListener(type, listener),
    };
    this.override(globalThis, 'AudioContext', AudioContextStub);
    this.override(globalThis, 'AudioWorkletNode', AudioWorkletNodeStub);
    this.override(globalThis.navigator, 'mediaDevices', mediaDevices);
    this.override(URL, 'createObjectURL', () => 'blob:fake-capture-worklet');
    this.override(URL, 'revokeObjectURL', () => undefined);
    return this;
  }

  uninstall(): void {
    for (const { target, key, descriptor } of this.saved.reverse()) {
      if (descriptor) {
        Object.defineProperty(target, key, descriptor);
      } else {
        delete (target as Record<PropertyKey, unknown>)[key];
      }
    }
    this.saved.length = 0;
  }

  private override(target: object, key: PropertyKey, value: unknown): void {
    this.saved.push({ target, key, descriptor: Object.getOwnPropertyDescriptor(target, key) });
    Object.defineProperty(target, key, { value, configurable: true, writable: true });
  }
}

/** A block of `length` samples of a constant-amplitude signal (RMS = |amplitude|). */
export function constantBlock(length: number, amplitude: number): Float32Array {
  return new Float32Array(length).fill(amplitude);
}
