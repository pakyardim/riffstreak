import { useEffect, useState } from 'react';
import { useAudioInputControls } from './audio-input-context';
import {
  InputLevelTracker,
  type InputLevelTrackerOptions,
  type InputMeterReading,
  SILENT_METER_READING,
} from './audio-utils';

/**
 * Live input meter for setup screens: RMS, peak, peak hold and a too-quiet / good / clipping hint,
 * measured from the processed input blocks (gain + channel selection applied).
 */
export function useInputMeter(
  enabled = true,
  options?: InputLevelTrackerOptions
): InputMeterReading {
  const { subscribe, status } = useAudioInputControls();
  const [reading, setReading] = useState<InputMeterReading>(SILENT_METER_READING);
  const intervalMs = options?.intervalMs;
  const holdMs = options?.holdMs;
  const decayDbPerSec = options?.decayDbPerSec;
  const clipMemoryMs = options?.clipMemoryMs;

  const running = enabled && status === 'running';

  useEffect(() => {
    if (!running) {
      setReading(SILENT_METER_READING);
      return;
    }
    const tracker = new InputLevelTracker({ intervalMs, holdMs, decayDbPerSec, clipMemoryMs });
    let nextFrame: number | null = null;
    const unsubscribe = subscribe((block, startFrame, sampleRate) => {
      if (nextFrame !== null && startFrame !== nextFrame) {
        tracker.reset();
      }
      nextFrame = startFrame + block.length;
      const next = tracker.push(block, startFrame, sampleRate);
      if (next) {
        setReading(next);
      }
    });
    return () => {
      unsubscribe();
    };
  }, [running, subscribe, intervalMs, holdMs, decayDbPerSec, clipMemoryMs]);

  return reading;
}
