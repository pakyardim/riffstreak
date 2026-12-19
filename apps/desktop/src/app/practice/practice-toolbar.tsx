import React, { memo } from 'react';
import type { ReactNode } from 'react';
import {
  cn,
  IconButton,
  Kbd,
  MacButton,
  PopupButton,
  SegmentedControl,
  Slider,
  Stepper,
  Switch,
} from '@riffstreak/ui-shared';
import {
  Gauge,
  Guitar,
  Headphones,
  Hourglass,
  LoaderCircle,
  Play,
  RotateCcw,
  Square,
  Timer,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  BACKING_LABELS,
  BACKING_VOLUME_STEP,
  clampBackingVolume,
  clampSpeed,
  clampTuningOffset,
  hasTablature,
  isSpeedLocked,
  orderTracksForPractice,
  practiceTrackLabel,
  SPEED_MAX,
  SPEED_MIN,
  SPEED_STEP,
  TUNING_OFFSET_MAX,
} from './practice-utils';
import { cx } from './ui/cx';
import { TransportLcd } from './ui/transport-lcd';
import type { AlphaTabApi } from './alphatab-view';
import type { ResolvedPracticeSettings } from './practice-utils';
import type { PracticeSessionStatus } from './use-practice-session';
import type { BackingMode } from '../api/songs-api';
import type * as alphaTab from '@coderline/alphatab';
import type { PracticeMode, TrackSummary } from '@riffstreak/practice-engine';

export interface PracticeToolbarProps {
  settings: ResolvedPracticeSettings;
  onChange: (patch: Partial<ResolvedPracticeSettings>) => void;
  tracks: TrackSummary[];
  barCount: number;
  status: PracticeSessionStatus;
  /** Why the session cannot start right now (e.g. sounds still loading); null = ready. */
  startBlockedReason: string | null;
  onStart: () => void;
  onStop: () => void;
  /** Throw the live take away and start again from the same spot. */
  onRestart?: () => void;
  /** Throw the live take away without a report. */
  onCancel?: () => void;
  listening: boolean;
  onToggleListen: () => void;
  latencyMs: number;
  onOpenSettings: () => void;
  /** LCD: alphaTab api (playback position) and the score (tempo map). */
  api?: AlphaTabApi | null;
  score?: alphaTab.model.Score | null;
  /** LCD: live accuracy of the current take, null when nothing was judged yet. */
  liveAccuracyPct?: number | null;
  /** LCD: free-mode follower bar (1-based). */
  followerBarNumber?: number | null;
  /** Shown right of the LCD (the take recording's REC lamp). */
  lcdAccessory?: ReactNode;
  /** The song's recording plays in place of the synth: no metronome. */
  recordingPlays?: boolean;
  /** The backing cannot change now (the recording's player would have to switch files). */
  backingLocked?: boolean;
}

const MODE_HINTS: Record<PracticeMode, string> = {
  realtime: 'Play along with the song. Every note is judged live, in time with the backing.',
  free: 'Play at your own pace. Your take is matched to the tab after you stop; tempo drift is forgiven.',
};

const BACKING_ORDER: BackingMode[] = ['mute-mine', 'full', 'mine-only', 'none'];

const FieldLabel: React.FC<{ children: ReactNode }> = ({ children }) => (
  <span className="shrink-0 text-callout text-secondary">{children}</span>
);

const Divider: React.FC = () => <span aria-hidden className="h-5 w-px shrink-0 bg-separator" />;

/** "As written", "+4 st", "−2 st". */
function formatTuningOffset(v: number): string {
  if (v === 0) {
    return 'As written';
  }
  return v > 0 ? `+${v} st` : `−${-v} st`;
}

const PracticeToolbarImpl: React.FC<PracticeToolbarProps> = ({
  settings,
  onChange,
  tracks,
  barCount,
  status,
  startBlockedReason,
  onStart,
  onStop,
  onRestart,
  onCancel,
  listening,
  onToggleListen,
  latencyMs,
  onOpenSettings,
  api = null,
  score = null,
  liveAccuracyPct = null,
  followerBarNumber = null,
  lcdAccessory = null,
  recordingPlays = false,
  backingLocked = false,
}) => {
  const active =
    status === 'preparing' ||
    status === 'count-in' ||
    status === 'running' ||
    status === 'finishing';
  const choices = orderTracksForPractice(tracks);
  const selectedMissing = !choices.some((t) => t.index === settings.trackIndex);
  const current = tracks.find((t) => t.index === settings.trackIndex);
  const trackOptions = selectedMissing && current ? [current, ...choices] : choices;
  const lastBar = Math.max(1, barCount);
  const loopFrom = settings.loopBars ? settings.loopBars[0] + 1 : 1;
  const loopTo = settings.loopBars ? settings.loopBars[1] + 1 : lastBar;
  const speedPct = Math.round(settings.speed * 100);
  // alphaTab would start the song at the wrong place if the speed changed during the count-in.
  const speedLocked = isSpeedLocked(status);
  const speedTitle = speedLocked ? 'Speed can be changed once the song has started' : undefined;
  const free = settings.mode === 'free';
  const busy = status === 'preparing' || status === 'finishing';

  let primaryLabel = 'Start';
  if (status === 'preparing') {
    primaryLabel = 'Starting…';
  } else if (status === 'finishing') {
    primaryLabel = 'Scoring…';
  } else if (active) {
    primaryLabel = 'Stop';
  }
  let primaryIcon: ReactNode = <Play className="fill-current" />;
  if (busy) {
    primaryIcon = <LoaderCircle className="animate-spin" />;
  } else if (active) {
    primaryIcon = <Square className="fill-current" />;
  }

  const setLoopBars = (from: number, to: number): void => {
    const a = Math.min(from, to) - 1;
    const b = Math.max(from, to) - 1;
    onChange({ loopBars: [a, b] });
  };

  // Metronome / count-in toggles: same enablement as before, per mode.
  const recordingClickless = recordingPlays && !free;
  let metronomeOn = free ? settings.metronome : settings.metronome || settings.backing === 'none';
  let metronomeDisabled = free ? active : settings.backing === 'none';
  let metronomeLabel = 'Metronome';
  if (free) {
    metronomeLabel = 'Metronome click (free mode never plays the song)';
  } else if (recordingClickless) {
    metronomeOn = false;
    metronomeDisabled = true;
    metronomeLabel = 'The song’s recording plays without a metronome';
  } else if (settings.backing === 'none') {
    metronomeLabel = 'Metronome (always on with “Metronome Only” backing)';
  }
  const countInDisabled = free ? active || !settings.metronome : active;

  let backingTitle: string | undefined;
  if (free) {
    backingTitle = 'Free mode never plays the song';
  } else if (backingLocked) {
    backingTitle = 'Stop playback to switch what the recording plays';
  }

  // Listening always plays the full mix, so the volume stays adjustable then.
  const backingSilent = !listening && (free || settings.backing === 'none');
  const backingVolumePct = Math.round(settings.backingVolume * 100);
  const backingVolumeTitle = backingSilent
    ? 'No song plays with this backing'
    : 'Song volume (the metronome keeps its own level)';
  const showPartVolume = !free && settings.backing === 'full';
  const partVolumePct = Math.round(settings.partVolume * 100);
  let partVolumeTitle =
    'How loud the song’s own part plays under yours: your track in the tab, the guitar in the song’s recording. Takes keep the song without it.';
  if (listening) {
    partVolumeTitle = 'Listening plays the song as it is';
  } else if (backingLocked) {
    partVolumeTitle = 'Stop playback to change the recording’s guitar level';
  }

  const speedSlider = (
    <Slider
      aria-label="Playback speed"
      aria-valuetext={`${speedPct} percent`}
      min={SPEED_MIN * 100}
      max={SPEED_MAX * 100}
      step={SPEED_STEP * 100}
      value={speedPct}
      disabled={speedLocked}
      onChange={(v) => onChange({ speed: clampSpeed(v / 100) })}
      className="w-24"
    />
  );

  return (
    // Container queries (not viewport): the content column is 232 px narrower with the sidebar
    // open. Row 1 never wraps; at narrow widths the Space hint and the Listen text are hidden
    // (both stay available through aria-keyshortcuts / aria-label and the tooltip).
    <div className="@container shrink-0 border-b border-separator bg-window">
      {/* Row 1: transport, LCD, mode */}
      <div className="flex flex-nowrap items-center gap-3 px-4 py-2.5">
        <div className="flex shrink-0 items-center gap-1.5">
          <MacButton
            variant={active ? 'default' : 'prominent'}
            size="large"
            icon={primaryIcon}
            onClick={active ? onStop : onStart}
            disabled={status === 'finishing' || (!active && startBlockedReason != null)}
            title={!active && startBlockedReason ? startBlockedReason : `${primaryLabel} (Space)`}
            aria-keyshortcuts="Space"
            className="min-w-[116px] [&_svg]:size-3.5"
          >
            {primaryLabel}
            <Kbd
              className={cn(
                'ml-1 hidden h-4 border-0 px-1 text-[10px] @[880px]:inline-flex',
                active
                  ? 'bg-content text-secondary'
                  : 'bg-[color-mix(in_srgb,var(--rs-on-accent)_22%,transparent)] text-on-accent'
              )}
            >
              Space
            </Kbd>
          </MacButton>
          {active && onRestart ? (
            <IconButton
              size="large"
              label="Restart"
              tooltip="Restart (R): throw this take away and start again from the same spot"
              aria-keyshortcuts="R"
              icon={<RotateCcw />}
              disabled={status === 'preparing'}
              onClick={onRestart}
            />
          ) : null}
          {active && onCancel ? (
            <IconButton
              size="large"
              label="Discard Take"
              tooltip="Discard (Esc): stop without a report, nothing is saved"
              aria-keyshortcuts="Escape"
              icon={<X />}
              onClick={onCancel}
            />
          ) : null}
          <MacButton
            size="large"
            icon={<Headphones />}
            onClick={onToggleListen}
            disabled={active || (startBlockedReason != null && !listening)}
            title="Listen to the full song without being judged"
            aria-label="Listen"
            aria-pressed={listening}
            className={cn(listening && 'bg-accent-soft text-accent-text hover:bg-accent-soft')}
          >
            <span className="hidden @[880px]:inline">Listen</span>
          </MacButton>
          <Divider />
          <IconButton
            size="large"
            label="Count-in"
            icon={<Hourglass />}
            active={settings.countIn}
            disabled={countInDisabled}
            onClick={() => onChange({ countIn: !settings.countIn })}
          />
          <MacButton
            size="large"
            icon={<Timer />}
            onClick={() => onChange({ metronome: !settings.metronome })}
            disabled={metronomeDisabled}
            title={`${metronomeLabel} (M)`}
            aria-label="Metronome"
            aria-keyshortcuts="M"
            aria-pressed={metronomeOn}
            className={cn(metronomeOn && 'bg-accent-soft text-accent-text hover:bg-accent-soft')}
          >
            <span className="hidden @[880px]:inline">Metronome</span>
          </MacButton>
        </div>

        <div className="flex min-w-0 flex-1 items-center justify-center gap-2">
          <TransportLcd
            api={api}
            score={score}
            speed={settings.speed}
            accuracyPct={liveAccuracyPct}
            followerBarNumber={free && active ? followerBarNumber : null}
            fallbackBarNumber={loopFrom}
          />
          {lcdAccessory}
        </div>

        <SegmentedControl<PracticeMode>
          aria-label="Practice mode"
          value={settings.mode}
          onChange={(m) => onChange({ mode: m })}
          disabled={active}
          options={[
            { value: 'realtime', label: 'Realtime', title: MODE_HINTS.realtime },
            { value: 'free', label: 'Free', title: MODE_HINTS.free },
          ]}
          className="w-[140px] shrink-0 @[880px]:w-[168px]"
        />
      </div>

      {/* Row 2: part, backing, speed, loop, latency */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-separator px-4 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <FieldLabel>Part</FieldLabel>
          <PopupButton<string>
            size="small"
            aria-label="Your part"
            icon={<Guitar />}
            value={String(settings.trackIndex)}
            disabled={active}
            onChange={(v) => onChange({ trackIndex: Number(v) })}
            options={trackOptions.map((t) => ({
              value: String(t.index),
              label: practiceTrackLabel(t),
              description: hasTablature(t) ? undefined : 'No tablature; shown as notation',
            }))}
            className="max-w-[220px]"
          />
        </div>

        <div
          className="flex items-center gap-2"
          title="How many semitones your guitar sounds above the song at the input. E.g. +4 when your guitar is in E standard and Logic Pro tunes it down to C standard: RiffStreak hears your guitar before Logic Pro."
        >
          <FieldLabel>Tuning</FieldLabel>
          <Stepper
            aria-label="Guitar tuning offset in semitones"
            value={settings.tuningOffset}
            min={-TUNING_OFFSET_MAX}
            max={TUNING_OFFSET_MAX}
            disabled={active}
            onChange={(v) => onChange({ tuningOffset: clampTuningOffset(v) })}
            format={formatTuningOffset}
            size="small"
          />
        </div>

        <div className="flex items-center gap-2" title={backingTitle}>
          <FieldLabel>Backing</FieldLabel>
          <PopupButton<BackingMode>
            size="small"
            aria-label="Backing"
            value={settings.backing}
            disabled={free || backingLocked}
            onChange={(b) => onChange({ backing: b })}
            options={BACKING_ORDER.map((b) => ({ value: b, label: BACKING_LABELS[b] }))}
            className="w-[136px]"
          />
          <span className="flex items-center gap-1.5" title={backingVolumeTitle}>
            {settings.backingVolume === 0 ? (
              <VolumeX aria-hidden className="size-3.5 shrink-0 text-secondary" />
            ) : (
              <Volume2 aria-hidden className="size-3.5 shrink-0 text-secondary" />
            )}
            <Slider
              aria-label="Backing volume"
              aria-valuetext={`${backingVolumePct} percent`}
              min={0}
              max={100}
              step={BACKING_VOLUME_STEP * 100}
              value={backingVolumePct}
              disabled={backingSilent}
              onChange={(v) => onChange({ backingVolume: clampBackingVolume(v / 100) })}
              className="w-20"
            />
            <span className="tabular w-9 text-callout text-secondary">{backingVolumePct}%</span>
          </span>
          {showPartVolume ? (
            <span className="flex items-center gap-1.5" title={partVolumeTitle}>
              <Guitar aria-hidden className="size-3.5 shrink-0 text-secondary" />
              <Slider
                aria-label="Song’s own part volume"
                aria-valuetext={`${partVolumePct} percent`}
                min={0}
                max={100}
                step={BACKING_VOLUME_STEP * 100}
                value={partVolumePct}
                disabled={listening || backingLocked}
                onChange={(v) => onChange({ partVolume: clampBackingVolume(v / 100) })}
                className="w-16"
              />
              <span className="tabular w-9 text-callout text-secondary">{partVolumePct}%</span>
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-2" title={speedTitle}>
          <FieldLabel>Speed</FieldLabel>
          {speedSlider}
          <Stepper
            aria-label="Speed"
            value={speedPct}
            min={SPEED_MIN * 100}
            max={SPEED_MAX * 100}
            step={SPEED_STEP * 100}
            disabled={speedLocked}
            onChange={(v) => onChange({ speed: clampSpeed(v / 100) })}
            format={(v) => `${v}%`}
            size="small"
          />
        </div>

        <div className="flex items-center gap-2">
          <Switch
            id="rs-loop-switch"
            size="small"
            label="Loop"
            checked={settings.loopEnabled && !free}
            disabled={free}
            onChange={() => onChange({ loopEnabled: !settings.loopEnabled })}
          />
          <label
            htmlFor="rs-loop-switch"
            className={cx('text-callout', free ? 'text-tertiary' : 'text-label')}
            title={free ? 'Free mode plays the selected bars once' : 'Loop the selected bars (L)'}
          >
            Loop
          </label>
          <FieldLabel>Bars</FieldLabel>
          <Stepper
            editable
            size="small"
            aria-label="First bar"
            value={loopFrom}
            min={1}
            max={lastBar}
            disabled={active}
            onChange={(v) => setLoopBars(v, Math.max(v, loopTo))}
          />
          <span className="text-callout text-tertiary">–</span>
          <Stepper
            editable
            size="small"
            aria-label="Last bar"
            value={loopTo}
            min={1}
            max={lastBar}
            disabled={active}
            onChange={(v) => setLoopBars(Math.min(loopFrom, v), v)}
          />
          {settings.loopBars ? (
            <IconButton
              size="small"
              label="Whole song"
              icon={<X />}
              disabled={active}
              onClick={() => onChange({ loopBars: null })}
            />
          ) : null}
        </div>

        <MacButton
          variant="borderless"
          size="small"
          icon={<Gauge className="text-secondary" />}
          onClick={onOpenSettings}
          title="Calibrate latency in Settings"
          className="ml-auto"
        >
          <span className="text-secondary">Latency</span>
          <span className="tabular">{Math.round(latencyMs)} ms</span>
        </MacButton>
      </div>
    </div>
  );
};

export const PracticeToolbar = memo(PracticeToolbarImpl);
PracticeToolbar.displayName = 'PracticeToolbar';
