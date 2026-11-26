import React, { useEffect, useRef, useState } from 'react';
import { DEFAULT_MATCH_OPTIONS } from '@riffstreak/practice-engine';
import { Badge, MacButton, ProgressRing } from '@riffstreak/ui-shared';
import { Headphones, MicOff, TriangleAlert } from 'lucide-react';
import { InputLevelMeter } from './input-level-meter';
import { resultTone, verdictLabel } from './practice-utils';
import { cx } from './ui/cx';
import { InlineNotice, InspectorSection, StatRow } from './ui/inspector';
import { TimingMeter } from './ui/timing-meter';
import { GRADE_TEXT_VAR, RESULT_TONE_GRADE, RESULT_TONE_VAR } from './ui/tones';
import { useAudioInputLevel } from '../audio/audio-input-context';
import type { PracticeSessionStatus } from './use-practice-session';
import type { AudioInputStatus, InputSourceKind } from '../audio/audio-types';
import type { LiveStats, NoteResult, PracticeMode } from '@riffstreak/practice-engine';

export interface LiveHudProps {
  mode: PracticeMode;
  status: PracticeSessionStatus;
  stats: LiveStats;
  lastResult: NoteResult | null;
  pass: number;
  looping: boolean;
  countIn: boolean;
  /** Free mode: detections recorded so far. */
  detectedCount: number;
  /** Free mode: 1-based bar number the score follower is at. */
  followerBarNumber: number | null;
  audioStatus: AudioInputStatus;
  audioError: string | null;
  analysisActive: boolean;
  sourceKind: InputSourceKind;
  /** The synth plays other instruments (bleeds into a microphone). */
  backingAudible: boolean;
  hitWindowMs: number;
  /** Offsets within ±this count as on time (green zone of the timing meter). */
  goodWindowMs?: number;
  onStartAudio: () => void;
  className?: string;
}

const SIGNAL_THRESHOLD_DB = -55;
const NO_SIGNAL_AFTER_MS = 4000;

const STATUS_LABELS: Record<PracticeSessionStatus, string> = {
  idle: 'Ready',
  preparing: 'Starting audio…',
  'count-in': 'Get ready…',
  running: 'Live',
  finishing: 'Scoring…',
  finished: 'Done',
};

/**
 * Right inspector of the song player: live feedback (accuracy ring, streaks, timing meter, last
 * verdict) and the input section (level meter + warnings).
 */
export const LiveHud: React.FC<LiveHudProps> = ({
  mode,
  status,
  stats,
  lastResult,
  pass,
  looping,
  countIn,
  detectedCount,
  followerBarNumber,
  audioStatus,
  audioError,
  analysisActive,
  sourceKind,
  backingAudible,
  hitWindowMs,
  goodWindowMs = DEFAULT_MATCH_OPTIONS.goodWindowMs,
  onStartAudio,
  className,
}) => {
  const levelDb = useAudioInputLevel();
  const running = status === 'running' || status === 'count-in';
  const lastSignalAt = useRef<number>(performance.now());
  const [silent, setSilent] = useState(false);

  useEffect(() => {
    if (levelDb > SIGNAL_THRESHOLD_DB) {
      lastSignalAt.current = performance.now();
      setSilent(false);
    }
  }, [levelDb]);

  useEffect(() => {
    if (!running) {
      setSilent(false);
      return undefined;
    }
    lastSignalAt.current = performance.now();
    const timer = window.setInterval(() => {
      setSilent(performance.now() - lastSignalAt.current > NO_SIGNAL_AFTER_MS);
    }, 500);
    return () => window.clearInterval(timer);
  }, [running]);

  const tone = lastResult ? resultTone(lastResult) : null;

  let statusText = STATUS_LABELS[status];
  if (status === 'count-in' && countIn) {
    statusText = 'Count-in…';
  }
  if (status === 'running' && mode === 'free') {
    statusText = 'Recording';
  }
  const statusBadge = (
    <Badge
      tone={status === 'running' ? 'green' : 'neutral'}
      icon={
        <span
          aria-hidden
          className={cx(
            'block size-1.5 rounded-full',
            status === 'running' ? 'bg-green' : 'bg-tertiary'
          )}
        />
      }
    >
      {statusText}
    </Badge>
  );

  return (
    <div className={cx('flex flex-col', className)}>
      <InspectorSection title={mode === 'realtime' ? 'Live' : 'Free play'} accessory={statusBadge}>
        {mode === 'realtime' ? (
          <>
            <div className="flex flex-col items-center pb-1">
              <ProgressRing
                value={stats.judged > 0 ? stats.accuracyPct : null}
                size={112}
                thickness={10}
                aria-label={
                  stats.judged > 0
                    ? `Accuracy ${Math.round(stats.accuracyPct)} percent`
                    : 'Accuracy: no notes judged yet'
                }
              />
              <p className="mt-2 text-callout text-secondary">
                Accuracy
                {looping && pass > 1 ? <span className="tabular"> · Pass {pass}</span> : null}
              </p>
            </div>

            <div className="mt-3">
              <StatRow label="Streak" value={stats.streak} />
              <StatRow label="Best streak" value={stats.bestStreak} />
              <StatRow label="Notes judged" value={stats.judged} />
              <StatRow
                label="Avg. deviation"
                value={
                  stats.meanAbsOffsetMs == null ? '—' : `${Math.round(stats.meanAbsOffsetMs)} ms`
                }
              />
            </div>

            <div className="mt-4">
              <TimingMeter
                offsetMs={stats.lastOffsetMs}
                rangeMs={hitWindowMs}
                goodWindowMs={goodWindowMs}
                color={tone ? RESULT_TONE_VAR[tone] : undefined}
              />
            </div>

            <div
              className="mt-4 flex h-9 items-center justify-center rounded-control bg-fill-secondary"
              aria-live="polite"
            >
              {lastResult && tone ? (
                <span
                  key={`${lastResult.eventId}-${lastResult.pass}`}
                  className="rs-verdict-pop text-headline"
                  style={{ color: GRADE_TEXT_VAR[RESULT_TONE_GRADE[tone]] }}
                >
                  {verdictLabel(lastResult)}
                </span>
              ) : (
                <span className="text-callout text-tertiary">
                  {running ? 'Play the highlighted notes' : 'Press Start or Space'}
                </span>
              )}
            </div>
            {!running && !lastResult ? (
              <p className="mt-2 text-subheadline text-tertiary">
                Drag across the tab to choose the bars to practice.
              </p>
            ) : null}
          </>
        ) : (
          <>
            <StatRow label="Notes detected" value={detectedCount} />
            <StatRow
              label="Following"
              value={followerBarNumber != null ? `Bar ${followerBarNumber}` : '—'}
            />
            <p className="mt-3 text-callout text-secondary">
              Play the part at your own tempo. The orange box follows you through the tab; accuracy
              and timing are worked out when you press Stop (or a few seconds after the last note).
            </p>
          </>
        )}
      </InspectorSection>

      <InspectorSection title="Input">
        <InputLevelMeter label="Level" showValue />
        <div className="mt-3 flex flex-col gap-2">
          {audioStatus !== 'running' ? (
            <InlineNotice tone="yellow" icon={<MicOff />}>
              <p>
                {audioStatus === 'error'
                  ? (audioError ?? 'The audio input failed to start.')
                  : 'Audio input is not running.'}
              </p>
              {audioStatus !== 'starting' ? (
                <MacButton size="small" className="mt-2" onClick={onStartAudio}>
                  Start Input
                </MacButton>
              ) : null}
            </InlineNotice>
          ) : null}
          {audioStatus === 'running' && running && silent ? (
            <InlineNotice tone="red" icon={<TriangleAlert />}>
              No signal from your guitar. Check the cable, the input channel and the gain in
              Settings.
            </InlineNotice>
          ) : null}
          {running && !analysisActive ? (
            <InlineNotice tone="yellow" icon={<TriangleAlert />}>
              Note detection is not running.
            </InlineNotice>
          ) : null}
          {sourceKind === 'microphone' && backingAudible ? (
            <p className="flex items-start gap-1.5 text-subheadline text-secondary">
              <Headphones className="mt-px size-3.5 shrink-0" aria-hidden />
              Using a microphone? Wear headphones so the backing track does not leak into the mic.
            </p>
          ) : null}
          {audioStatus === 'running' && !running ? (
            <p className="text-subheadline text-tertiary">
              Play a note: the meter should move into the green.
            </p>
          ) : null}
        </div>
      </InspectorSection>
    </div>
  );
};
