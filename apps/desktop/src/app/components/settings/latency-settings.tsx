import React, { useCallback, useState } from 'react';
import { FormRow, GroupedSection, MacButton, Sheet, Slider, Stepper } from '@riffstreak/ui-shared';
import { SettingsNotice } from './settings-section';
import { useAudioInputControls } from '../../audio/audio-input-context';
import {
  clamp,
  LATENCY_MAX_MS,
  LATENCY_MIN_MS,
  LATENCY_SLIDER_MAX_MS,
  LATENCY_SLIDER_MIN_MS,
} from '../../audio/audio-utils';
import { CalibrationPanel } from '../../practice/calibration-panel';

function formatMs(value: number): string {
  return `${Math.round(value)} ms`;
}

function formatSignedMs(value: number): string {
  if (value === 0) {
    return '0';
  }
  return `${value > 0 ? '+' : '−'}${Math.abs(value)} ms`;
}

export const LatencySettingsPanel: React.FC = () => {
  const { settings, updateSettings } = useAudioInputControls();
  const latency = Math.round(settings.latencyOffsetMs);
  const [calibrating, setCalibrating] = useState(false);
  const [calibratedMs, setCalibratedMs] = useState<number | null>(null);

  const setLatency = (value: number): void =>
    updateSettings({ latencyOffsetMs: clamp(Math.round(value), LATENCY_MIN_MS, LATENCY_MAX_MS) });

  const closeSheet = useCallback(() => setCalibrating(false), []);
  const onCalibrated = useCallback((latencyMs: number) => {
    setCalibratedMs(Math.round(latencyMs));
    setCalibrating(false);
  }, []);

  return (
    <>
      <GroupedSection
        id="settings-latency"
        title="Latency"
        description="Sound takes time to travel from your strings through the interface into RiffStreak."
        footer="Typical values are 10–60 ms for audio interfaces and more for Bluetooth headphones. Negative values are rarely needed."
      >
        <FormRow
          label="Offset"
          description="Subtracted from every detected note so timing feedback is fair. Positive means your notes arrive late."
          control={
            <>
              <Stepper
                aria-label="Latency offset"
                value={latency}
                min={LATENCY_MIN_MS}
                max={LATENCY_MAX_MS}
                step={1}
                format={formatMs}
                onChange={setLatency}
              />
              <MacButton size="small" disabled={latency === 0} onClick={() => setLatency(0)}>
                Reset
              </MacButton>
            </>
          }
        >
          <div className="space-y-1">
            <Slider
              aria-label="Latency offset slider"
              aria-valuetext={formatMs(latency)}
              min={LATENCY_SLIDER_MIN_MS}
              max={LATENCY_SLIDER_MAX_MS}
              step={1}
              value={clamp(latency, LATENCY_SLIDER_MIN_MS, LATENCY_SLIDER_MAX_MS)}
              onChange={setLatency}
            />
            <div
              className="tabular flex justify-between text-subheadline text-tertiary"
              aria-hidden
            >
              <span>{formatSignedMs(LATENCY_SLIDER_MIN_MS)}</span>
              <span>0</span>
              <span>{formatSignedMs(LATENCY_SLIDER_MAX_MS)}</span>
            </div>
          </div>
        </FormRow>

        <FormRow
          label="Calibration"
          description="Play along with a metronome click to measure your setup. Redo it when you change the device, buffer size or sample rate."
          control={<MacButton onClick={() => setCalibrating(true)}>Calibrate…</MacButton>}
        >
          {calibratedMs !== null ? (
            <SettingsNotice tone="success">Calibration saved: {calibratedMs} ms.</SettingsNotice>
          ) : null}
        </FormRow>
      </GroupedSection>

      <Sheet open={calibrating} onClose={closeSheet} title="Calibrate latency" width={640}>
        <CalibrationPanel onDone={onCalibrated} onCancel={closeSheet} />
      </Sheet>
    </>
  );
};
