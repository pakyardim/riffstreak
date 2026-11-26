import React, { useCallback, useMemo, useState } from 'react';
import { buildCalibrationScore, buildReference } from '@riffstreak/practice-engine';
import { cn, MacButton, Meter } from '@riffstreak/ui-shared';
import { LoaderCircle, Play, Square } from 'lucide-react';
import { AlphaTabView } from './alphatab-view';
import { CALIBRATION_MIN_HITS, calibrationStats, formatOffsetMs } from './practice-utils';
import { useAlphaTabPlayback } from './use-alphatab-playback';
import { usePracticeSession } from './use-practice-session';
import { useAudioInputControls, useAudioInputLevel } from '../audio/audio-input-context';
import { formatLevelDb } from '../components/format-level-db';
import { SettingsNotice } from '../components/settings/settings-section';
import type { AlphaTabApi } from './alphatab-view';
import type * as alphaTab from '@coderline/alphatab';
import type { MatchOptions, NoteResult, ReferenceTrack } from '@riffstreak/practice-engine';

/** Calibration ignores pitch and uses a wide window so even a large latency still matches. */
const CALIBRATION_MATCH_OPTIONS: Partial<MatchOptions> = {
  ignorePitch: true,
  hitWindowMs: 300,
};
/** Latency applied while calibrating: the measured offsets are then the full round trip. */
const CALIBRATION_LATENCY_MS = 0;
const INCONSISTENT_SPREAD_MS = 35;
const MIN_LATENCY_MS = -500;
const MAX_LATENCY_MS = 1000;

const STEPS = [
  { title: 'Check the level', detail: 'Pluck a string and make sure the meter moves.' },
  {
    title: 'Play on every click',
    detail: 'After the one-bar count-in, play the open low E string once on each click.',
  },
  { title: 'Save the result', detail: 'RiffStreak compensates for it when judging your timing.' },
] as const;

type CalibrationSetup =
  | { ok: true; score: alphaTab.model.Score; reference: ReferenceTrack }
  | { ok: false; error: string };

function createSetup(): CalibrationSetup {
  try {
    const score = buildCalibrationScore();
    return { ok: true, score, reference: buildReference(score, 0) };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : 'Could not build the calibration exercise.',
    };
  }
}

export interface CalibrationPanelProps {
  /** Called with the saved latency (ms) after the user presses Save. */
  onDone?: (latencyMs: number) => void;
  /** When set (e.g. inside a sheet), a Cancel button is shown next to Save. */
  onCancel?: () => void;
}

export const CalibrationPanel: React.FC<CalibrationPanelProps> = ({ onDone, onCancel }) => {
  const setup = useMemo(createSetup, []);
  if (!setup.ok) {
    return (
      <div className="flex flex-col">
        <div className="p-5">
          <SettingsNotice tone="error">{setup.error}</SettingsNotice>
        </div>
        {onCancel ? (
          <CalibrationFooter>
            <MacButton onClick={onCancel}>Cancel</MacButton>
          </CalibrationFooter>
        ) : null}
      </div>
    );
  }
  return (
    <Calibration
      score={setup.score}
      reference={setup.reference}
      onDone={onDone}
      onCancel={onCancel}
    />
  );
};

/** Sticky action row matching the Sheet footer (kept inside the panel because it owns the state). */
const CalibrationFooter: React.FC<{ children: React.ReactNode; leading?: React.ReactNode }> = ({
  children,
  leading,
}) => (
  <div className="sticky bottom-0 flex items-center gap-2 border-t border-separator bg-content px-5 py-3">
    <div className="min-w-0 flex-1">{leading}</div>
    {children}
  </div>
);

/** Live input level. Non-passive on purpose: it keeps the input open while calibrating. */
const CalibrationLevel: React.FC = () => {
  const levelDb = useAudioInputLevel();
  return (
    <div className="flex w-44 flex-col gap-1">
      <div className="flex items-center justify-between text-subheadline text-secondary">
        <span>Input</span>
        <span className="tabular">{formatLevelDb(levelDb)}</span>
      </div>
      <Meter aria-label="Input level" className="h-2" levelDb={levelDb} />
    </div>
  );
};

const Calibration: React.FC<{
  score: alphaTab.model.Score;
  reference: ReferenceTrack;
  onDone?: (latencyMs: number) => void;
  onCancel?: () => void;
}> = ({ score, reference, onDone, onCancel }) => {
  const audio = useAudioInputControls();
  const [api, setApi] = useState<AlphaTabApi | null>(null);
  const [playerReady, setPlayerReady] = useState(false);
  const [midiVersion, setMidiVersion] = useState(0);
  const [offsets, setOffsets] = useState<number[]>([]);
  const [lastOffset, setLastOffset] = useState<number | null>(null);
  const [done, setDone] = useState(false);
  const [savedValue, setSavedValue] = useState<number | null>(null);

  const onResults = useCallback((results: NoteResult[]) => {
    const hits = results
      .filter((r) => r.verdict === 'hit' && r.timingOffsetMs != null)
      .map((r) => r.timingOffsetMs as number);
    if (hits.length > 0) {
      setOffsets((prev) => [...prev, ...hits]);
      setLastOffset(hits[hits.length - 1]);
    }
  }, []);

  const session = usePracticeSession({
    songId: null,
    reference,
    api,
    playerReady,
    mode: 'realtime',
    speed: 1,
    range: null,
    looping: false,
    freeModePlayback: false,
    matchOptions: CALIBRATION_MATCH_OPTIONS,
    latencyOffsetMs: CALIBRATION_LATENCY_MS,
    persistAttempt: false,
    buildReportOnFinish: false,
    onResults,
    onFinished: () => setDone(true),
  });

  // The exercise track stays silent: you only hear the metronome.
  useAlphaTabPlayback({
    api,
    score,
    playerReady,
    midiVersion,
    trackIndex: 0,
    backing: 'none',
    metronome: true,
    countIn: true,
    speed: 1,
    range: null,
    looping: false,
  });

  const stats = useMemo(() => calibrationStats(offsets), [offsets]);
  const suggested =
    stats.medianMs != null
      ? Math.min(
          MAX_LATENCY_MS,
          Math.max(MIN_LATENCY_MS, Math.round(CALIBRATION_LATENCY_MS + stats.medianMs))
        )
      : null;
  const running = session.isActive;
  const current = audio.settings.latencyOffsetMs;

  const start = (): void => {
    setOffsets([]);
    setLastOffset(null);
    setDone(false);
    setSavedValue(null);
    void session.start();
  };

  const save = (): void => {
    if (suggested == null) {
      return;
    }
    audio.updateSettings({ latencyOffsetMs: suggested });
    setSavedValue(suggested);
    onDone?.(suggested);
  };

  let startDisabledReason: string | null = null;
  if (!api) {
    startDisabledReason = 'Rendering…';
  } else if (!playerReady) {
    startDisabledReason = 'Loading sounds…';
  }

  const busy = session.status === 'preparing' || session.status === 'finishing';
  const hasResult = done && !running && stats.enough && suggested != null;
  let activeStep = 0;
  if (running) {
    activeStep = 1;
  } else if (done) {
    activeStep = 2;
  }
  let startIcon = <Play className="fill-current" aria-hidden />;
  if (busy) {
    startIcon = <LoaderCircle className="animate-spin" aria-hidden />;
  } else if (running) {
    startIcon = <Square className="fill-current" aria-hidden />;
  }
  let startLabel = done ? 'Run again' : 'Start';
  if (running) {
    startLabel = 'Stop';
  }

  // Big status line + one line of detail underneath.
  let headline: React.ReactNode;
  let detail: React.ReactNode;
  if (running) {
    if (session.status === 'preparing') {
      headline = 'Preparing…';
      detail = 'Opening the audio input.';
    } else if (session.status === 'count-in') {
      headline = 'Count-in…';
      detail = 'Start playing on the next bar.';
    } else if (session.status === 'finishing') {
      headline = 'Measuring…';
      detail = `${offsets.length} hits recorded.`;
    } else {
      headline = (
        <>
          {offsets.length}
          <span className="text-secondary"> / {CALIBRATION_MIN_HITS}+ hits</span>
        </>
      );
      detail = lastOffset != null ? `Last hit ${formatOffsetMs(lastOffset)}` : 'Listening…';
    }
  } else if (hasResult) {
    headline = (
      <>
        {suggested} ms
        {stats.spreadMs != null ? (
          <span className="ml-2 text-title-3 font-normal text-secondary">
            ±{Math.round(stats.spreadMs)} ms
          </span>
        ) : null}
      </>
    );
    detail = `Measured round-trip latency from ${stats.count} hits (middle 60 % used).`;
  } else if (done) {
    headline = 'Not enough hits';
    detail = `${stats.count} of at least ${CALIBRATION_MIN_HITS} detected.`;
  } else {
    headline = startDisabledReason ?? 'Ready';
    detail = `Current offset ${Math.round(current)} ms.`;
  }

  return (
    <div className="flex flex-col">
      <div className="space-y-4 p-5">
        <ol className="grid grid-cols-3 gap-3" aria-label="Calibration steps">
          {STEPS.map((step, i) => {
            const active = i === activeStep;
            const complete = i < activeStep;
            return (
              <li
                key={step.title}
                aria-current={active ? 'step' : undefined}
                className="flex items-start gap-2"
              >
                <span
                  className={cn(
                    'tabular grid size-5 shrink-0 place-items-center rounded-full text-subheadline font-semibold',
                    active && 'bg-accent text-on-accent',
                    complete && 'bg-accent-soft text-accent-text',
                    !active && !complete && 'bg-fill text-secondary'
                  )}
                >
                  {i + 1}
                </span>
                <div className="min-w-0">
                  <p className={cn('text-headline', active ? 'text-label' : 'text-secondary')}>
                    {step.title}
                  </p>
                  <p className="mt-0.5 text-callout text-secondary">{step.detail}</p>
                </div>
              </li>
            );
          })}
        </ol>

        <div className="h-40 overflow-hidden rounded-card border border-separator bg-window">
          <AlphaTabView
            score={score}
            trackIndex={0}
            variant="compact"
            interactive={false}
            onApiChange={setApi}
            onPlayerReadyChange={setPlayerReady}
            onMidiLoaded={() => setMidiVersion((v) => v + 1)}
          />
        </div>

        <div className="flex flex-wrap items-center gap-4 rounded-card bg-content-secondary px-4 py-3">
          <div className="min-w-0 flex-1" aria-live="polite">
            <p className="tabular text-title-1 text-label">{headline}</p>
            <p className="mt-0.5 text-callout text-secondary">{detail}</p>
          </div>
          <CalibrationLevel />
          <MacButton
            size="large"
            variant={running ? 'default' : 'prominent'}
            onClick={running ? session.stop : start}
            disabled={session.status === 'finishing' || (!running && startDisabledReason != null)}
            title={!running ? (startDisabledReason ?? undefined) : undefined}
            icon={startIcon}
            className="min-w-24"
          >
            {startLabel}
          </MacButton>
        </div>

        {session.error ? <SettingsNotice tone="error">{session.error}</SettingsNotice> : null}
        {audio.status === 'error' ? (
          <SettingsNotice tone="error">
            {audio.error ?? 'The audio input could not be started.'}
          </SettingsNotice>
        ) : null}
        {hasResult && stats.spreadMs != null && stats.spreadMs > INCONSISTENT_SPREAD_MS ? (
          <SettingsNotice tone="warning">
            Your hits were spread out quite a bit. Run it again, playing a short, clear note exactly
            on each click, for a more reliable value.
          </SettingsNotice>
        ) : null}
        {done && !running && !hasResult ? (
          <SettingsNotice tone="warning">
            Only {stats.count} hit{stats.count === 1 ? '' : 's'} detected — at least{' '}
            {CALIBRATION_MIN_HITS} are needed. Check that the input level meter moves when you play
            and pick a clear, single note on every click.
          </SettingsNotice>
        ) : null}
      </div>

      <CalibrationFooter
        leading={
          savedValue != null && savedValue === suggested ? (
            <SettingsNotice tone="success">Saved {savedValue} ms.</SettingsNotice>
          ) : null
        }
      >
        {onCancel ? <MacButton onClick={onCancel}>Cancel</MacButton> : null}
        <MacButton
          variant="prominent"
          onClick={save}
          disabled={!hasResult || savedValue === suggested}
        >
          {savedValue != null && savedValue === suggested ? 'Saved' : 'Save'}
        </MacButton>
      </CalibrationFooter>
    </div>
  );
};
