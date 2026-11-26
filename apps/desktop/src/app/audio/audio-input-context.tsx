import React, {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AudioInputEngine,
  type AudioInputEngineState,
  INITIAL_ENGINE_STATE,
} from './audio-input-engine';
import {
  AUDIO_SETTINGS_STORAGE_KEY,
  type AudioBlockListener,
  type AudioInputContextValue,
  type AudioInputSettings,
} from './audio-types';
import {
  loadAudioSettings,
  sanitizeAudioSettings,
  saveAudioSettings,
  settingsEqual,
} from './audio-utils';

/**
 * Value of the shared audio input layer: the AudioInputContextValue contract plus a few
 * read-only details for the settings UI.
 */
export interface AudioInputState extends AudioInputContextValue {
  /** Channels the device actually delivers (1 = mono, 2 = stereo), null until audio flows. */
  inputChannelCount: number | null;
  /** deviceId of the open input ('' when not running / unknown). */
  activeDeviceId: string;
  /** The selected device is unavailable, so the system default input is being used. */
  usingFallbackDevice: boolean;
  /**
   * Marks the input as in use so it is not stopped for being idle (it does not start it).
   * Returns an idempotent release. Block listeners (subscribe) count as in use too; anything
   * else that started the input is stopped a few seconds after the last user is gone.
   */
  acquire(): () => void;
  /** Stops the input now unless something holds or listens to it. Returns true if stopped. */
  stopIfUnused(): boolean;
}

/** Everything except the fast-changing level, so consumers that don't need it stay calm. */
export type AudioInputControls = Omit<AudioInputState, 'levelDb'>;

const AudioInputControlsContext = createContext<AudioInputControls | undefined>(undefined);
const AudioInputLevelContext = createContext<number>(INITIAL_ENGINE_STATE.levelDb);
/** Stable `acquire` for level meters (kept out of the controls so meters don't re-render on them). */
const AudioInputAcquireContext = createContext<(() => () => void) | null>(null);

function mergeState(
  prev: AudioInputEngineState,
  patch: Partial<AudioInputEngineState>
): AudioInputEngineState {
  let changed = false;
  for (const key of Object.keys(patch) as Array<keyof AudioInputEngineState>) {
    if (!Object.is(prev[key], patch[key])) {
      changed = true;
      break;
    }
  }
  return changed ? { ...prev, ...patch } : prev;
}

function definedEntries(patch: Partial<AudioInputSettings>): Partial<AudioInputSettings> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out as Partial<AudioInputSettings>;
}

export interface AudioInputProviderProps {
  children: ReactNode;
  /** Open the input as soon as the provider mounts (the practice tracker listens continuously). */
  autoStart?: boolean;
}

/**
 * Owns the app's single input AudioContext + getUserMedia stream. Both the practice-time tracker
 * and the song player consume it through useAudioInput() / useOnsetStream().
 *
 * The input stays open only while something uses it: a hold (acquire(): the tracker while it is
 * enabled, a mounted non-passive useAudioInputLevel() meter) or a block listener (subscribe():
 * onset analysis of a song take, the settings meter). See AudioInputEngine.
 */
export const AudioInputProvider: React.FC<AudioInputProviderProps> = ({
  children,
  autoStart = true,
}) => {
  const [settings, setSettings] = useState<AudioInputSettings>(() =>
    loadAudioSettings(AUDIO_SETTINGS_STORAGE_KEY)
  );
  const [engineState, setEngineState] = useState<AudioInputEngineState>(INITIAL_ENGINE_STATE);
  const settingsRef = useRef(settings);

  const engineRef = useRef<AudioInputEngine | null>(null);
  if (engineRef.current === null) {
    // Constructed during render so children can subscribe from their own (earlier) effects.
    // The constructor has no side effects; attach()/detach() run in the effect below.
    engineRef.current = new AudioInputEngine(settings, (patch) =>
      setEngineState((prev) => mergeState(prev, patch))
    );
  }
  const engine = engineRef.current;

  useEffect(() => {
    engine.attach(autoStart);
    return () => engine.detach();
  }, [engine, autoStart]);

  const updateSettings = useCallback(
    (patch: Partial<AudioInputSettings>) => {
      const next = sanitizeAudioSettings({ ...settingsRef.current, ...definedEntries(patch) });
      if (settingsEqual(next, settingsRef.current)) {
        return;
      }
      settingsRef.current = next;
      setSettings(next);
      saveAudioSettings(AUDIO_SETTINGS_STORAGE_KEY, next);
      engine.applySettings(next);
    },
    [engine]
  );

  const refreshDevices = useCallback(() => engine.refreshDevices(), [engine]);
  const start = useCallback(() => engine.start(), [engine]);
  const stop = useCallback(() => engine.stop(), [engine]);
  const subscribe = useCallback(
    (listener: AudioBlockListener) => engine.subscribe(listener),
    [engine]
  );
  const now = useCallback(() => engine.now(), [engine]);
  const acquire = useCallback(() => engine.acquire(), [engine]);
  const stopIfUnused = useCallback(() => engine.stopIfUnused(), [engine]);

  const controls = useMemo<AudioInputControls>(
    () => ({
      status: engineState.status,
      error: engineState.error,
      devices: engineState.devices,
      settings,
      updateSettings,
      refreshDevices,
      start,
      stop,
      audioContext: engineState.audioContext,
      mediaStream: engineState.mediaStream,
      sampleRate: engineState.sampleRate,
      subscribe,
      now,
      inputChannelCount: engineState.inputChannelCount,
      activeDeviceId: engineState.activeDeviceId,
      usingFallbackDevice: engineState.usingFallbackDevice,
      acquire,
      stopIfUnused,
    }),
    [
      engineState.status,
      engineState.error,
      engineState.devices,
      engineState.audioContext,
      engineState.mediaStream,
      engineState.sampleRate,
      engineState.inputChannelCount,
      engineState.activeDeviceId,
      engineState.usingFallbackDevice,
      settings,
      updateSettings,
      refreshDevices,
      start,
      stop,
      subscribe,
      now,
      acquire,
      stopIfUnused,
    ]
  );

  return (
    <AudioInputControlsContext.Provider value={controls}>
      <AudioInputAcquireContext.Provider value={acquire}>
        <AudioInputLevelContext.Provider value={engineState.levelDb}>
          {children}
        </AudioInputLevelContext.Provider>
      </AudioInputAcquireContext.Provider>
    </AudioInputControlsContext.Provider>
  );
};

/**
 * Shared audio input without `levelDb` — does not re-render on level changes. Prefer this in
 * heavy components (e.g. the song player) and read the level where it is displayed.
 */
export function useAudioInputControls(): AudioInputControls {
  const ctx = useContext(AudioInputControlsContext);
  if (!ctx) {
    throw new Error('useAudioInput must be used within an AudioInputProvider');
  }
  return ctx;
}

export interface UseAudioInputLevelOptions {
  /**
   * Only observe the level. By default a mounted level display counts as using the input
   * (acquire()), so an input started from a screen with a live meter stays open while the
   * meter is visible. Pass `passive` where the level is merely shown, e.g. the dashboard while
   * the tracker is stopped, so the display alone never keeps the microphone open.
   */
  passive?: boolean;
}

/** Throttled (~10 Hz) input level in dBFS. */
export function useAudioInputLevel(options?: UseAudioInputLevelOptions): number {
  const level = useContext(AudioInputLevelContext);
  const acquire = useContext(AudioInputAcquireContext);
  const keepOpen = !options?.passive;
  useEffect(() => {
    if (!keepOpen || !acquire) {
      return undefined;
    }
    return acquire();
  }, [keepOpen, acquire]);
  return level;
}

/**
 * Shared audio input (AudioInputContextValue contract). Re-renders ~10x/s because of levelDb.
 * Observes the level passively (it never keeps the input open by itself).
 */
export function useAudioInput(): AudioInputState {
  const controls = useAudioInputControls();
  const levelDb = useAudioInputLevel({ passive: true });
  return useMemo(() => ({ ...controls, levelDb }), [controls, levelDb]);
}
