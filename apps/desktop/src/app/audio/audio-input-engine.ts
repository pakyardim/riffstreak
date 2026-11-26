import {
  describeAudioError,
  devicesEqual,
  isDeviceUnavailableError,
  meanSquareToDb,
  measureBlock,
  SILENT_DB,
  toInputDevices,
} from './audio-utils';
import {
  type CaptureWorkletCommand,
  type CaptureWorkletMessage,
  createCaptureNode,
  registerCaptureWorklet,
} from './capture-worklet';
import type {
  AudioBlockListener,
  AudioInputDevice,
  AudioInputSettings,
  AudioInputStatus,
} from './audio-types';

/** Observable state of the engine (mirrored into React state by AudioInputProvider). */
export interface AudioInputEngineState {
  status: AudioInputStatus;
  error: string | null;
  devices: AudioInputDevice[];
  audioContext: AudioContext | null;
  mediaStream: MediaStream | null;
  sampleRate: number | null;
  levelDb: number;
  /** Channels the device actually delivers (1 = mono, 2 = stereo), null until audio flows. */
  inputChannelCount: number | null;
  /** deviceId reported by the open track ('' when unknown / not running). */
  activeDeviceId: string;
  /** The preferred device was unavailable, so the system default input is used instead. */
  usingFallbackDevice: boolean;
}

export const INITIAL_ENGINE_STATE: AudioInputEngineState = {
  status: 'idle',
  error: null,
  devices: [],
  audioContext: null,
  mediaStream: null,
  sampleRate: null,
  levelDb: SILENT_DB,
  inputChannelCount: null,
  activeDeviceId: '',
  usingFallbackDevice: false,
};

interface InputGraph {
  context: AudioContext;
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
  gain: GainNode;
  capture: AudioWorkletNode;
  /** Zero-gain node that pulls the capture node without making the input audible. */
  sink: GainNode;
  track: MediaStreamTrack | null;
  onTrackEnded: () => void;
}

/**
 * A running input that nothing holds (acquire()) or listens to (subscribe()) is stopped after this
 * long. The delay keeps the stream open across short gaps such as navigating between two pages
 * that both use the input, or the retake after a song take.
 */
export const IDLE_STOP_DELAY_MS = 5_000;

/** Level updates per second. */
const LEVEL_RATE_HZ = 10;
/** How long `start()` waits for AudioContext.resume() before falling back to a user gesture. */
const RESUME_TIMEOUT_MS = 1000;
const GAIN_SMOOTHING_SEC = 0.015;

function buildConstraints(deviceId: string): MediaStreamConstraints {
  return {
    audio: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: { ideal: 2 },
    },
    video: false,
  };
}

function stopStream(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

function safeDisconnect(node: AudioNode): void {
  try {
    node.disconnect();
  } catch {
    // already disconnected
  }
}

function getAudioContextConstructor(): typeof AudioContext | undefined {
  if (typeof AudioContext !== 'undefined') {
    return AudioContext;
  }
  const legacy = globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext };
  return legacy.webkitAudioContext;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Owns the single input AudioContext, the getUserMedia stream and the capture graph:
 *
 *   MediaStreamSource -> GainNode(gain) -> capture worklet (channel select, 512-sample blocks)
 *                                               -> GainNode(0) -> destination
 *
 * Framework-agnostic; AudioInputProvider wires it to React. Channel and gain changes apply live,
 * a device change restarts the stream (the AudioContext and its frame clock are kept).
 *
 * Ownership: anyone may start() the input, but it only stays open while it is in use, i.e. while
 * something holds it (acquire(), e.g. the practice-time tracker or a visible level meter) or
 * listens to its blocks (subscribe(), e.g. a song take's onset analysis). Once nothing does, the
 * input stops after IDLE_STOP_DELAY_MS, so a take or a settings meter that started it never
 * leaves the microphone open after the user stopped the tracker.
 */
export class AudioInputEngine {
  private settings: AudioInputSettings;
  private readonly emit: (patch: Partial<AudioInputEngineState>) => void;
  private readonly listeners = new Set<AudioBlockListener>();
  private holds = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private context: AudioContext | null = null;
  private graph: InputGraph | null = null;
  private status: AudioInputStatus = 'idle';
  private devices: AudioInputDevice[] = [];
  private generation = 0;
  private startPromise: Promise<void> | null = null;
  private attached = false;
  private removeGestureListener: (() => void) | null = null;
  private activeDeviceId = '';
  private usingFallbackDevice = false;
  private meterSumSquares = 0;
  private meterCount = 0;
  private meterWindow = 4800;
  private lastLevelDb = SILENT_DB;

  private readonly onDeviceChange = (): void => {
    void this.handleDeviceChange();
  };

  constructor(settings: AudioInputSettings, emit: (patch: Partial<AudioInputEngineState>) => void) {
    this.settings = settings;
    this.emit = emit;
  }

  /** Installs device listeners and optionally starts the input. Paired with detach(). */
  attach(autoStart: boolean): void {
    if (this.attached) {
      return;
    }
    this.attached = true;
    navigator.mediaDevices?.addEventListener?.('devicechange', this.onDeviceChange);
    void this.refreshDevices();
    if (autoStart) {
      void this.start();
    }
  }

  /** Stops the input, closes the AudioContext and removes listeners. attach() may be called again. */
  detach(): void {
    if (!this.attached) {
      return;
    }
    this.attached = false;
    navigator.mediaDevices?.removeEventListener?.('devicechange', this.onDeviceChange);
    this.stop();
    const context = this.context;
    this.context = null;
    if (context && context.state !== 'closed') {
      context.close().catch(() => undefined);
    }
    this.emit({ audioContext: null, sampleRate: null });
  }

  start(): Promise<void> {
    if (this.startPromise !== null) {
      return this.startPromise;
    }
    if (this.status === 'running' && this.graph && this.isTrackLive(this.graph)) {
      // An explicit start gives an unused input a fresh idle grace period.
      this.scheduleIdleStop();
      return Promise.resolve();
    }
    return this.launch();
  }

  stop(): void {
    this.generation++;
    this.startPromise = null;
    this.clearIdleTimer();
    this.clearGestureListener();
    this.teardownGraph();
    const context = this.context;
    if (context?.state === 'running') {
      // Keep the context (and its frame clock) for the next start, but stop burning CPU.
      context.suspend().catch(() => undefined);
    }
    this.setStatus('idle', null);
  }

  /** Applies new settings: gain and channel live, device by restarting the stream. */
  applySettings(next: AudioInputSettings): void {
    const prev = this.settings;
    this.settings = next;
    const graph = this.graph;
    if (graph) {
      if (next.gain !== prev.gain) {
        graph.gain.gain.setTargetAtTime(next.gain, graph.context.currentTime, GAIN_SMOOTHING_SEC);
      }
      if (next.channel !== prev.channel) {
        const command: CaptureWorkletCommand = { type: 'channel', channel: next.channel };
        graph.capture.port.postMessage(command);
      }
    }
    if (next.deviceId !== prev.deviceId && this.status !== 'idle') {
      void this.launch();
    }
  }

  async refreshDevices(): Promise<void> {
    if (!navigator.mediaDevices?.enumerateDevices) {
      return;
    }
    try {
      const list = toInputDevices(await navigator.mediaDevices.enumerateDevices());
      if (!devicesEqual(list, this.devices)) {
        this.devices = list;
        this.emit({ devices: list });
      }
    } catch (err) {
      console.warn('Could not enumerate audio devices', err);
    }
  }

  subscribe(listener: AudioBlockListener): () => void {
    this.listeners.add(listener);
    this.clearIdleTimer();
    return () => {
      if (this.listeners.delete(listener) && this.listeners.size === 0) {
        this.scheduleIdleStop();
      }
    };
  }

  /**
   * Marks the input as in use: it is not stopped for being idle while any hold exists. Does not
   * start it. Returns an idempotent release; after the last release (and with no block listener)
   * the input stops after IDLE_STOP_DELAY_MS.
   */
  acquire(): () => void {
    this.holds++;
    this.clearIdleTimer();
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      this.holds--;
      this.scheduleIdleStop();
    };
  }

  /** Something holds the input or listens to its blocks. */
  get inUse(): boolean {
    return this.holds > 0 || this.listeners.size > 0;
  }

  /** Stops the input right away unless something holds or listens to it. Returns true if stopped. */
  stopIfUnused(): boolean {
    if (this.inUse || this.status === 'idle') {
      return false;
    }
    this.stop();
    return true;
  }

  /**
   * Input-clock time in seconds (AudioContext.currentTime). The context and its clock are kept
   * across device relaunches, so this keeps advancing while a relaunch is 'starting'; it is 0
   * only when there is no (open) context, i.e. before the first start or after detach().
   */
  now(): number {
    const context = this.context;
    return context && context.state !== 'closed' ? context.currentTime : 0;
  }

  // -------------------------------------------------------------------------------------------

  private scheduleIdleStop(): void {
    if (this.inUse || this.status === 'idle') {
      return;
    }
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      // Still 'starting' (e.g. waiting for the permission prompt): open() re-arms on success.
      if (!this.inUse && this.status === 'running') {
        this.stop();
      }
    }, IDLE_STOP_DELAY_MS);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private setStatus(status: AudioInputStatus, error: string | null): void {
    this.status = status;
    this.emit({ status, error });
  }

  private isTrackLive(graph: InputGraph): boolean {
    return graph.track ? graph.track.readyState === 'live' : true;
  }

  private launch(): Promise<void> {
    const generation = ++this.generation;
    this.setStatus('starting', null);
    const promise: Promise<void> = this.open(generation).finally(() => {
      if (this.startPromise === promise) {
        this.startPromise = null;
      }
    });
    this.startPromise = promise;
    return promise;
  }

  private async open(generation: number): Promise<void> {
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('audio capture is not available in this environment');
      }
      const context = this.ensureContext();
      await registerCaptureWorklet(context);
      if (generation !== this.generation) {
        return;
      }

      const preferred = this.settings.deviceId;
      let stream: MediaStream;
      let usingFallbackDevice = false;
      try {
        stream = await navigator.mediaDevices.getUserMedia(buildConstraints(preferred));
      } catch (err) {
        if (!preferred || !isDeviceUnavailableError(err) || generation !== this.generation) {
          throw err;
        }
        // Preferred interface unplugged: use the system default for now, keep the preference.
        stream = await navigator.mediaDevices.getUserMedia(buildConstraints(''));
        usingFallbackDevice = true;
      }
      if (generation !== this.generation || context !== this.context) {
        stopStream(stream);
        return;
      }

      this.teardownGraph();
      this.buildGraph(context, stream);
      await this.resumeContext(context);
      if (generation !== this.generation) {
        return;
      }

      const track = stream.getAudioTracks()[0];
      this.activeDeviceId = track?.getSettings().deviceId ?? '';
      this.usingFallbackDevice = usingFallbackDevice;
      this.setStatus('running', null);
      this.emit({
        mediaStream: stream,
        audioContext: context,
        sampleRate: context.sampleRate,
        activeDeviceId: this.activeDeviceId,
        usingFallbackDevice,
      });
      // Started but not (or no longer) used by anyone: give the starter a grace period.
      this.scheduleIdleStop();
      // Device labels are only exposed after permission was granted.
      void this.refreshDevices();
    } catch (err) {
      if (generation !== this.generation) {
        return;
      }
      this.teardownGraph();
      this.setStatus('error', describeAudioError(err));
    }
  }

  private ensureContext(): AudioContext {
    if (this.context && this.context.state !== 'closed') {
      return this.context;
    }
    const Ctor = getAudioContextConstructor();
    if (!Ctor) {
      throw new Error('Web Audio is not supported by this WebView');
    }
    const context = new Ctor({ latencyHint: 'interactive' });
    context.onstatechange = () => this.handleContextStateChange(context);
    this.context = context;
    this.emit({ audioContext: context, sampleRate: context.sampleRate });
    return context;
  }

  private async resumeContext(context: AudioContext): Promise<void> {
    if (context.state === 'running' || context.state === 'closed') {
      return;
    }
    try {
      // resume() can stay pending until a user gesture (autoplay policy) — don't block on it.
      await Promise.race([context.resume(), delay(RESUME_TIMEOUT_MS)]);
    } catch {
      // handled below
    }
    if ((context.state as string) !== 'running' && context === this.context) {
      this.resumeOnGesture(context);
    }
  }

  private handleContextStateChange(context: AudioContext): void {
    if (context !== this.context || this.status !== 'running') {
      return;
    }
    // Safari/WebKit may suspend or "interrupt" the context on device / route changes.
    const state = context.state as string;
    if (state !== 'running' && state !== 'closed') {
      void this.resumeContext(context);
    }
  }

  private resumeOnGesture(context: AudioContext): void {
    if (this.removeGestureListener || typeof window === 'undefined') {
      return;
    }
    const options: AddEventListenerOptions = { capture: true };
    const handler = (): void => {
      this.clearGestureListener();
      if (context === this.context && context.state !== 'closed') {
        context.resume().catch(() => undefined);
      }
    };
    window.addEventListener('pointerdown', handler, options);
    window.addEventListener('keydown', handler, options);
    this.removeGestureListener = () => {
      window.removeEventListener('pointerdown', handler, options);
      window.removeEventListener('keydown', handler, options);
    };
  }

  private clearGestureListener(): void {
    if (this.removeGestureListener) {
      this.removeGestureListener();
      this.removeGestureListener = null;
    }
  }

  private buildGraph(context: AudioContext, stream: MediaStream): void {
    const source = context.createMediaStreamSource(stream);
    const gain = context.createGain();
    gain.gain.value = this.settings.gain;
    const capture = createCaptureNode(context, this.settings.channel);
    const sink = context.createGain();
    sink.gain.value = 0;

    source.connect(gain);
    gain.connect(capture);
    capture.connect(sink);
    sink.connect(context.destination);

    const sampleRate = context.sampleRate;
    capture.port.onmessage = (event: MessageEvent<CaptureWorkletMessage>) => {
      this.handleWorkletMessage(capture, event.data, sampleRate);
    };

    const track = stream.getAudioTracks()[0] ?? null;
    const onTrackEnded = (): void => this.handleTrackEnded(stream);
    track?.addEventListener('ended', onTrackEnded);

    this.graph = { context, stream, source, gain, capture, sink, track, onTrackEnded };
    this.meterSumSquares = 0;
    this.meterCount = 0;
    this.meterWindow = Math.max(128, Math.round(sampleRate / LEVEL_RATE_HZ));
    this.emit({ inputChannelCount: null });
  }

  private teardownGraph(): void {
    const graph = this.graph;
    if (!graph) {
      return;
    }
    this.graph = null;
    graph.track?.removeEventListener('ended', graph.onTrackEnded);
    graph.capture.port.onmessage = null;
    try {
      const command: CaptureWorkletCommand = { type: 'stop' };
      graph.capture.port.postMessage(command);
    } catch {
      // port already closed
    }
    safeDisconnect(graph.source);
    safeDisconnect(graph.gain);
    safeDisconnect(graph.capture);
    safeDisconnect(graph.sink);
    stopStream(graph.stream);
    this.activeDeviceId = '';
    this.usingFallbackDevice = false;
    this.lastLevelDb = SILENT_DB;
    this.emit({
      mediaStream: null,
      levelDb: SILENT_DB,
      inputChannelCount: null,
      activeDeviceId: '',
      usingFallbackDevice: false,
    });
  }

  private handleWorkletMessage(
    capture: AudioWorkletNode,
    message: CaptureWorkletMessage,
    sampleRate: number
  ): void {
    if (this.graph?.capture !== capture) {
      return;
    }
    if (message.type === 'channels') {
      this.emit({ inputChannelCount: message.count > 0 ? message.count : null });
      return;
    }
    const { samples, startFrame } = message;
    this.updateLevel(samples);
    for (const listener of this.listeners) {
      try {
        listener(samples, startFrame, sampleRate);
      } catch (err) {
        console.error('Audio block listener failed', err);
      }
    }
  }

  private updateLevel(samples: Float32Array): void {
    const { sumSquares } = measureBlock(samples);
    this.meterSumSquares += sumSquares;
    this.meterCount += samples.length;
    if (this.meterCount < this.meterWindow) {
      return;
    }
    const db = Math.round(meanSquareToDb(this.meterSumSquares / this.meterCount) * 10) / 10;
    this.meterSumSquares = 0;
    this.meterCount = 0;
    if (db !== this.lastLevelDb) {
      this.lastLevelDb = db;
      this.emit({ levelDb: db });
    }
  }

  private handleTrackEnded(stream: MediaStream): void {
    // The open device disappeared (unplugged / revoked): reopen, falling back to the default.
    if (this.graph?.stream === stream && this.status === 'running') {
      void this.launch();
    }
  }

  private async handleDeviceChange(): Promise<void> {
    await this.refreshDevices();
    const preferred = this.settings.deviceId;
    if (this.status === 'error') {
      void this.launch();
      return;
    }
    if (
      this.status === 'running' &&
      this.usingFallbackDevice &&
      preferred &&
      this.devices.some((d) => d.deviceId === preferred)
    ) {
      // The preferred interface came back: switch to it.
      void this.launch();
    }
  }
}
