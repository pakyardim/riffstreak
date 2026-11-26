import React from 'react';
import {
  Badge,
  type BadgeTone,
  cn,
  FormRow,
  GroupedSection,
  IconButton,
  MacButton,
  Meter,
  PopupButton,
  type PopupOption,
  SegmentedControl,
  type SegmentOption,
  Slider,
} from '@riffstreak/ui-shared';
import { Cable, Mic, Power, RefreshCw, RotateCw } from 'lucide-react';
import { SettingsNotice, SettingsValue } from './settings-section';
import { useAudioInputControls } from '../../audio/audio-input-context';
import {
  clamp,
  dbToGain,
  gainToDb,
  type InputLevelHint,
  MAX_INPUT_GAIN,
  MIN_INPUT_GAIN,
} from '../../audio/audio-utils';
import { useInputMeter } from '../../audio/use-input-meter';
import { formatLevelDb } from '../format-level-db';
import type { AudioInputStatus, InputChannel, InputSourceKind } from '../../audio/audio-types';

/** Radix Select does not allow '' as a value, so the system default gets a sentinel. */
const DEFAULT_DEVICE_VALUE = '__system-default__';
const GAIN_MIN_DB = -12;
const GAIN_MAX_DB = 18;

const SOURCE_OPTIONS: Array<SegmentOption<InputSourceKind>> = [
  { value: 'interface', label: 'Audio Interface', icon: <Cable aria-hidden /> },
  { value: 'microphone', label: 'Microphone', icon: <Mic aria-hidden /> },
];

const SOURCE_DESCRIPTIONS: Record<InputSourceKind, string> = {
  interface:
    'Guitar plugged into an audio interface or DI. Cleanest signal and the most accurate note checking.',
  microphone:
    'A microphone hears your amp or acoustic in the room. Works anywhere; note detection is less precise.',
};

const CHANNEL_OPTIONS: Array<SegmentOption<InputChannel>> = [
  { value: 'mix', label: 'Mix', title: 'Left and right mixed' },
  { value: 'left', label: 'Input 1', title: 'Left channel (input 1 on most interfaces)' },
  { value: 'right', label: 'Input 2', title: 'Right channel (input 2 on most interfaces)' },
];

const LEVEL_HINTS: Record<InputLevelHint, { label: string; detail: string; className: string }> = {
  'too-quiet': {
    label: 'Too quiet',
    detail:
      'Play a few notes. If the meter barely moves, raise the gain or the knob on your interface.',
    className: 'text-secondary',
  },
  good: {
    label: 'Good',
    detail: 'The level is right for note detection.',
    className: 'text-green-text',
  },
  clipping: {
    label: 'Clipping',
    detail: 'Lower the gain or the input knob on your interface.',
    className: 'text-red-text',
  },
};

const STATUS_BADGE: Record<AudioInputStatus, { label: string; tone: BadgeTone }> = {
  running: { label: 'Live', tone: 'green' },
  starting: { label: 'Starting…', tone: 'neutral' },
  error: { label: 'Unavailable', tone: 'red' },
  idle: { label: 'Off', tone: 'neutral' },
};

/** Logic Pro help text (DESIGN_SYSTEM.md, Copy). */
const LOGIC_PRO_HELP =
  "You can keep Logic Pro open. macOS lets both apps use your audio interface at the same time. Choose the interface input your guitar is plugged into (usually Input 1 / Left). If you change Logic's sample rate or buffer size, run Calibrate again.";

function formatDb(db: number): string {
  const rounded = Math.round(db * 10) / 10;
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(1)} dB`;
}

export const AudioInputSettingsPanel: React.FC = () => {
  const {
    status,
    error,
    devices,
    settings,
    updateSettings,
    refreshDevices,
    start,
    sampleRate,
    inputChannelCount,
    usingFallbackDevice,
  } = useAudioInputControls();
  const meter = useInputMeter();

  const isMono = inputChannelCount === 1;
  const running = status === 'running';
  const selectedDeviceMissing =
    settings.deviceId !== '' && !devices.some((d) => d.deviceId === settings.deviceId);
  const gainDb = clamp(gainToDb(settings.gain), GAIN_MIN_DB, GAIN_MAX_DB);
  const hint = LEVEL_HINTS[meter.hint];
  const badge = STATUS_BADGE[status] ?? STATUS_BADGE.idle;

  const deviceOptions: Array<PopupOption<string>> = [
    { value: DEFAULT_DEVICE_VALUE, label: 'System Default' },
    ...devices.map((device) => ({ value: device.deviceId, label: device.label })),
    ...(selectedDeviceMissing
      ? [{ value: settings.deviceId, label: 'Selected device (not connected)' }]
      : []),
  ];

  const accessory = (
    <div className="flex items-center gap-2">
      <Badge tone={badge.tone}>{badge.label}</Badge>
      {status === 'error' ? (
        <MacButton size="small" icon={<RotateCw aria-hidden />} onClick={() => void start()}>
          Retry
        </MacButton>
      ) : null}
      {status === 'idle' ? (
        <MacButton size="small" icon={<Power aria-hidden />} onClick={() => void start()}>
          Start Input
        </MacButton>
      ) : null}
    </div>
  );

  return (
    <GroupedSection
      id="settings-input"
      title="Input"
      description="One input feeds both the practice tracker and the song player."
      accessory={accessory}
      footer={
        <div className="space-y-0.5">
          <p className="font-medium text-label">Using RiffStreak with Logic Pro</p>
          <p>{LOGIC_PRO_HELP}</p>
        </div>
      }
    >
      {error ? (
        <SettingsNotice tone="error" asRow>
          {error}
        </SettingsNotice>
      ) : null}
      {usingFallbackDevice ? (
        <SettingsNotice tone="warning" asRow>
          The selected device is not connected, so the system default input is used. RiffStreak
          switches back when it is plugged in again.
        </SettingsNotice>
      ) : null}

      <FormRow
        label="Source"
        description={SOURCE_DESCRIPTIONS[settings.sourceKind]}
        control={
          <SegmentedControl
            aria-label="Input source"
            value={settings.sourceKind}
            onChange={(sourceKind) => updateSettings({ sourceKind })}
            options={SOURCE_OPTIONS}
          />
        }
      />

      <FormRow
        label="Device"
        description={
          devices.length === 0
            ? 'Device names appear after microphone access is granted.'
            : undefined
        }
        control={
          <>
            <PopupButton
              aria-label="Input device"
              className="w-60"
              value={settings.deviceId || DEFAULT_DEVICE_VALUE}
              onChange={(value) =>
                updateSettings({ deviceId: value === DEFAULT_DEVICE_VALUE ? '' : value })
              }
              options={deviceOptions}
            />
            <IconButton
              label="Refresh device list"
              icon={<RefreshCw aria-hidden />}
              onClick={() => void refreshDevices()}
            />
          </>
        }
      />

      <FormRow
        label="Channel"
        description={
          isMono
            ? 'This device is mono, so every option uses the same signal.'
            : 'Interfaces usually carry input 1 on the left channel. Use Mix if unsure.'
        }
        control={
          <SegmentedControl
            aria-label="Guitar channel"
            value={settings.channel}
            onChange={(channel) => updateSettings({ channel })}
            options={CHANNEL_OPTIONS}
            disabled={isMono}
          />
        }
      />

      <FormRow
        label="Gain"
        description="Digital gain before analysis. Set the level on your interface first."
        control={
          <>
            <Slider
              aria-label="Input gain"
              aria-valuetext={formatDb(gainDb)}
              className="w-44"
              min={GAIN_MIN_DB}
              max={GAIN_MAX_DB}
              step={0.5}
              value={gainDb}
              onChange={(db) =>
                updateSettings({
                  gain: clamp(dbToGain(db), MIN_INPUT_GAIN, MAX_INPUT_GAIN),
                })
              }
            />
            <SettingsValue className="w-16 text-right">{formatDb(gainDb)}</SettingsValue>
            <MacButton
              size="small"
              disabled={settings.gain === 1}
              onClick={() => updateSettings({ gain: 1 })}
            >
              Reset
            </MacButton>
          </>
        }
      />

      <FormRow
        label="Level"
        description={
          running ? (
            <span>
              <span className={cn('font-medium', hint.className)}>{hint.label}</span>
              <span> — {hint.detail}</span>
            </span>
          ) : (
            'Input is off. Start the input to see the level.'
          )
        }
        control={
          <div className="flex w-60 flex-col items-stretch gap-1">
            <Meter
              aria-label="Input level"
              className="h-2"
              levelDb={meter.rmsDb}
              peakDb={running ? meter.peakHoldDb : undefined}
            />
            <span className="tabular text-right text-subheadline text-tertiary">
              {running
                ? `RMS ${formatLevelDb(meter.rmsDb)} · peak ${formatLevelDb(meter.peakHoldDb)}`
                : '—'}
              {sampleRate ? ` · ${(sampleRate / 1000).toFixed(1)} kHz` : ''}
            </span>
          </div>
        }
      />
    </GroupedSection>
  );
};
