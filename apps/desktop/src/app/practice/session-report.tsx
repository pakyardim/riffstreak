import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { MacButton, ProgressRing, Sheet } from '@riffstreak/ui-shared';
import {
  Activity,
  ChevronRight,
  CircleCheck,
  CircleX,
  Clock,
  Gauge,
  Guitar,
  Hand,
  LoaderCircle,
  Music4,
  Rabbit,
  Repeat,
  RotateCcw,
  Share,
  Timer,
  Trophy,
  Turtle,
  X,
} from 'lucide-react';
import { type CoachGifSlot, useCoachGif } from './coach-media';
import { pickCoachQuip, readCoachMuted, writeCoachMuted } from './coach-quips';
import { summarizePasses } from './pass-stats';
import {
  formatBarRange,
  formatDuration,
  formatOffsetMs,
  formatSpeed,
  tendencyText,
} from './practice-utils';
import { TakeAudioCard } from './recording/take-audio-card';
import { useReportShare } from './share/use-report-share';
import { AccuracySparkline } from './ui/sparkline';
import { heatColor, tint } from './ui/tones';
import { songsApi } from '../api/songs-api';
import { type RecordingGains, recordingSourceName } from './recording/recording-api';
import type { TakeAudio } from './recording/use-take-recording';
import type { AttemptSaveState } from './use-practice-session';
import type { AttemptDto } from '../api/songs-api';
import type {
  BarStat,
  SessionReport,
  Suggestion,
  SuggestionKind,
} from '@riffstreak/practice-engine';

export interface PracticeTarget {
  /** Inclusive score bar index range to loop. */
  barRange?: [number, number];
  speed?: number;
}

export interface SessionReportProps {
  report: SessionReport;
  /** Song to load the attempt history for (null = no history). */
  songId: string | null;
  /** Printed on the shareable report card. */
  songTitle: string;
  artist?: string | null;
  /** The take is not in the history yet: "Save" keeps it, closing throws it away. */
  unsaved?: boolean;
  attemptSaveState: AttemptSaveState;
  attemptError: string | null;
  onRetrySave: () => void;
  /** Save the take to the history and close. */
  onSave?: () => void;
  /** Throw the take away and start again from the same spot. */
  onTryAgain: () => void;
  /** Close without saving (Esc). */
  onClose: () => void;
  /** Loop sessions: show the notes of one pass on the tab (the report is hidden meanwhile). */
  onReviewPass?: (pass: number) => void;
  /** Loop a section and/or change the speed, then close the report. */
  onPractice: (target: PracticeTarget) => void;
  onCalibrate?: () => void;
  /**
   * The take's Logic Pro recording: the one just made (listen, then "Save Audio"), or a kept one
   * when the report is reopened from History (no `onSaveAudio`).
   */
  takeAudio?: TakeAudio | null;
  onSaveAudio?: (gains: RecordingGains) => void;
  /** Show the saved recording in Finder. */
  onRevealAudio?: () => void;
}

const SUGGESTION_ICONS: Record<SuggestionKind, ReactNode> = {
  'loop-section': <Repeat />,
  'slow-down': <Turtle />,
  'speed-up': <Rabbit />,
  'timing-early': <Timer />,
  'timing-late': <Clock />,
  'timing-inconsistent': <Activity />,
  pitch: <Music4 />,
  chords: <Guitar />,
  legato: <Hand />,
  'tempo-drift': <Activity />,
  calibrate: <Gauge />,
  'great-job': <Trophy />,
};

const SEVERITY_VAR: Record<Suggestion['severity'], string> = {
  warn: 'var(--rs-red)',
  tip: 'var(--rs-accent)',
  info: 'var(--rs-green)',
};

/** Early / late segments of the distribution bar (status colours, late mixed toward red). */
const EARLY_VAR = 'var(--rs-yellow)';
const ON_TIME_VAR = 'var(--rs-green)';
const LATE_VAR = 'color-mix(in srgb, var(--rs-yellow) 45%, var(--rs-red))';

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function suggestionAction(s: Suggestion): string | null {
  if (s.barRange && s.recommendedSpeed != null) {
    const bars = formatBarRange(s.barRange);
    return `Practice ${bars} at ${formatSpeed(s.recommendedSpeed)}`;
  }
  if (s.barRange) {
    return `Loop ${formatBarRange(s.barRange)}`;
  }
  if (s.recommendedSpeed != null) {
    return `Set speed to ${formatSpeed(s.recommendedSpeed)}`;
  }
  return null;
}

const SectionTitle: React.FC<{ children: ReactNode; accessory?: ReactNode }> = ({
  children,
  accessory,
}) => (
  <div className="mb-2 flex items-baseline justify-between gap-3 px-0.5">
    <h3 className="text-headline text-label">{children}</h3>
    {accessory ? <span className="text-subheadline text-tertiary">{accessory}</span> : null}
  </div>
);

const SmallRing: React.FC<{ label: string; value: number; detail: string }> = ({
  label,
  value,
  detail,
}) => (
  <div className="flex items-center gap-2.5">
    <ProgressRing
      value={Number.isFinite(value) ? value : null}
      size={44}
      thickness={5}
      aria-label={`${label} ${Number.isFinite(value) ? Math.round(value) : 0} percent`}
    >
      <span className="tabular text-subheadline font-semibold text-label">
        {Number.isFinite(value) ? Math.round(value) : '—'}
      </span>
    </ProgressRing>
    <div className="min-w-0">
      <p className="text-callout font-medium text-label">{label}</p>
      <p className="truncate text-subheadline text-secondary">{detail}</p>
    </div>
  </div>
);

/** The band teacher from hell weighs in on the take (mutable; remembered per viewer). */
const CoachQuipCard: React.FC<{ report: SessionReport }> = ({ report }) => {
  const [muted, setMuted] = useState(readCoachMuted);
  const quip = useMemo(() => pickCoachQuip(report), [report]);
  const loud =
    quip.mood === 'dragging' ||
    quip.mood === 'rushing' ||
    quip.mood === 'both' ||
    quip.mood === 'out-of-tune';
  // Shouting works for one-liners; a long rant stays readable in bold.
  const shout = loud && quip.line.length <= 60;
  let quoteClass = 'text-headline';
  if (shout) {
    quoteClass = 'text-title-3 font-bold tracking-tight uppercase';
  } else if (loud) {
    quoteClass = 'text-headline font-bold';
  }
  let slot: CoachGifSlot | null = null;
  if (loud || quip.mood === 'rough') {
    slot = 'off-tempo';
  } else {
    slot = 'great';
  }
  const slotGif = useCoachGif(muted ? null : slot);
  // Order: GIFs turned off for this slot > the film line's own scene > a GIF the user picked
  // for the slot > a Fletcher GIF picked for this take from the mood's set.
  let gif: string | null = null;
  const slotTurnedOff = slotGif.custom && slotGif.src == null;
  if (!slotTurnedOff) {
    if (quip.sceneGif && quip.gifUrl) {
      gif = quip.gifUrl;
    } else if (slotGif.custom) {
      gif = slotGif.src;
    } else {
      gif = quip.gifUrl ?? null;
    }
  }
  const [gifFailed, setGifFailed] = useState(false);
  if (muted) {
    return null;
  }
  return (
    <figure
      className="relative overflow-hidden rounded-card border border-separator bg-content-secondary"
      aria-label="Coach"
    >
      {gif && !gifFailed ? (
        <img
          src={gif}
          alt=""
          onError={() => setGifFailed(true)}
          className="block max-h-[220px] w-full bg-black object-contain"
        />
      ) : null}
      <div className="py-3 pr-10 pl-4">
        <div className="min-w-0">
          <blockquote className={`text-label ${quoteClass}`}>
            {quip.classic ? `“${quip.line}”` : quip.line}
          </blockquote>
        </div>
      </div>
      <button
        type="button"
        onClick={() => {
          writeCoachMuted(true);
          setMuted(true);
        }}
        aria-label="Turn the coach off"
        title="Turn the coach off"
        className="absolute top-2 right-2 grid size-6 place-items-center rounded-[5px] bg-content-secondary/80 text-secondary hover:bg-fill-secondary hover:text-label"
      >
        <X className="size-3.5" aria-hidden />
      </button>
    </figure>
  );
};

/** Loop sessions: how each time through the section went, best pass highlighted. */
const LoopPasses: React.FC<{ report: SessionReport; onReviewPass?: (pass: number) => void }> = ({
  report,
  onReviewPass,
}) => {
  const { passes, best } = useMemo(() => summarizePasses(report.results), [report.results]);
  if (passes.length < 2) {
    return null;
  }
  const first = passes.find((p) => p.complete) ?? passes[0];
  const lastComplete = [...passes].reverse().find((p) => p.complete) ?? passes[passes.length - 1];
  const trend = Math.round(lastComplete.accuracyPct - first.accuracyPct);
  let trendText = 'steady from first to last pass';
  if (trend > 0) {
    trendText = `+${trend}% from first to last pass`;
  } else if (trend < 0) {
    trendText = `${trend}% from first to last pass (tired?)`;
  }
  return (
    <section>
      <SectionTitle accessory={trendText}>
        Loop passes{best ? ` · best was pass ${best.pass + 1}` : ''}
      </SectionTitle>
      <ol className="space-y-1.5 rounded-card border border-separator bg-content-secondary px-3.5 py-3">
        {passes.map((p) => {
          const isBest = best?.pass === p.pass;
          const pct = Math.round(p.accuracyPct);
          return (
            <li key={p.pass}>
              <button
                type="button"
                disabled={!onReviewPass}
                onClick={() => onReviewPass?.(p.pass)}
                title={onReviewPass ? `Show pass ${p.pass + 1} on the tab` : undefined}
                className="-mx-1.5 flex w-[calc(100%+12px)] items-center gap-3 rounded-[5px] px-1.5 py-0.5 text-left text-callout enabled:hover:bg-fill-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <span className="tabular w-14 shrink-0 text-secondary">Pass {p.pass + 1}</span>
                <span className="relative h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-fill">
                  <span
                    className="absolute inset-y-0 left-0 rounded-full"
                    style={{
                      width: `${Math.max(2, pct)}%`,
                      background: isBest ? 'var(--rs-green)' : heatColor(p.accuracyPct),
                      opacity: p.complete ? 1 : 0.45,
                    }}
                  />
                </span>
                <span className="tabular w-10 shrink-0 text-right font-medium text-label">
                  {pct}%
                </span>
                <span className="tabular w-16 shrink-0 text-right text-subheadline text-tertiary">
                  {p.meanAbsOffsetMs != null ? `±${Math.round(p.meanAbsOffsetMs)} ms` : '—'}
                </span>
                <span className="w-16 shrink-0 text-subheadline">
                  {isBest ? (
                    <span className="flex items-center gap-1 font-medium text-green">
                      <Trophy className="size-3.5" aria-hidden /> Best
                    </span>
                  ) : null}
                  {!p.complete ? <span className="text-tertiary">partial</span> : null}
                </span>
                <ChevronRight aria-hidden className="size-3.5 shrink-0 text-tertiary" />
              </button>
            </li>
          );
        })}
      </ol>
      {onReviewPass ? (
        <p className="mt-1.5 px-0.5 text-subheadline text-tertiary">
          Click a pass to see which notes you got right on the tab.
        </p>
      ) : null}
    </section>
  );
};

const LegendDot: React.FC<{ color: string; children: ReactNode }> = ({ color, children }) => (
  <span className="flex items-center gap-1.5">
    <span aria-hidden className="size-2 rounded-full" style={{ background: color }} />
    {children}
  </span>
);

export const SessionReportPanel: React.FC<SessionReportProps> = ({
  report,
  songId,
  songTitle,
  artist = null,
  unsaved = false,
  attemptSaveState,
  attemptError,
  onRetrySave,
  onSave,
  onTryAgain,
  onClose,
  onPractice,
  onReviewPass,
  onCalibrate,
  takeAudio = null,
  onSaveAudio,
  onRevealAudio,
}) => {
  const [history, setHistory] = useState<AttemptDto[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const canSave = unsaved && onSave != null;
  const [sharing, setSharing] = useState(false);
  const share = useReportShare(report, { songTitle, artist }, sharing, () => setSharing(false));

  // Return saves the take (unless a focused button handles the key itself).
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  useEffect(() => {
    if (!canSave || sharing) {
      return undefined;
    }
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement | null;
      if (e.key !== 'Enter' || e.repeat || target?.closest('button, a, input, textarea, select')) {
        return;
      }
      e.preventDefault();
      onSaveRef.current?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canSave, sharing]);

  useEffect(() => {
    if (!songId || attemptSaveState === 'saving') {
      return undefined;
    }
    let cancelled = false;
    songsApi
      .listAttempts(songId, { limit: 20 })
      .then((list) => {
        if (!cancelled) {
          setHistory(list);
          setHistoryError(null);
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setHistoryError(e instanceof Error ? e.message : 'Could not load history.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [songId, attemptSaveState]);

  const bars = useMemo(
    () => [...report.bars].sort((a, b) => a.barIndex - b.barIndex),
    [report.bars]
  );
  const onTimePct = Math.max(0, 100 - report.earlyPct - report.latePct);
  const played = report.totalNotes - report.missed;
  const best =
    history && history.length > 0 ? Math.max(...history.map((a) => a.accuracyPct)) : null;

  const practiceBar = (b: BarStat): void => onPractice({ barRange: [b.barIndex, b.barIndex] });

  const contextBits = [
    report.mode === 'realtime' ? 'Realtime' : 'Free play',
    formatSpeed(report.speed),
    report.barRange ? capitalize(formatBarRange(report.barRange)) : 'Whole song',
    formatDuration(report.durationMs),
  ];
  if (report.passes > 1) {
    contextBits.push(`${report.passes} passes`);
  }

  const counts = [
    `${report.hits} hit${report.hits === 1 ? '' : 's'}`,
    report.partialChords > 0 ? `${report.partialChords} partial chords` : null,
    `${report.wrongPitch} wrong`,
    `${report.missed} missed`,
    report.extras > 0 ? `${report.extras} extra` : null,
  ].filter(Boolean);

  if (sharing) {
    return (
      <Sheet
        open
        onClose={() => setSharing(false)}
        width={640}
        title="Share report"
        footer={share.footer}
      >
        {share.body}
      </Sheet>
    );
  }

  // Share sits on the left; the take's own buttons on the right.
  const shareButton = (
    <MacButton
      className="mr-auto"
      icon={<Share />}
      onClick={() => setSharing(true)}
      title="Make an image of this report to send to friends"
    >
      Share
    </MacButton>
  );

  return (
    <Sheet
      open
      onClose={onClose}
      width={640}
      title="Session report"
      footer={
        canSave ? (
          <>
            <MacButton onClick={onClose} title="Close without saving (Esc)">
              Discard
            </MacButton>
            {shareButton}
            <MacButton
              icon={<RotateCcw />}
              onClick={onTryAgain}
              title="Discard this take and start again from the same spot"
            >
              Try Again
            </MacButton>
            <MacButton variant="prominent" onClick={onSave} title="Save to your history (Return)">
              Save
            </MacButton>
          </>
        ) : (
          <>
            {shareButton}
            <MacButton onClick={onClose}>Done</MacButton>
            <MacButton variant="prominent" icon={<RotateCcw />} onClick={onTryAgain}>
              Try Again
            </MacButton>
          </>
        )
      }
    >
      <div className="space-y-6 px-5 py-5">
        <CoachQuipCard report={report} />
        {/* Header: headline accuracy + pitch / timing */}
        <div className="flex items-center gap-5">
          <ProgressRing
            value={report.accuracyPct}
            size={104}
            thickness={10}
            aria-label={`Accuracy ${Math.round(report.accuracyPct)} percent`}
          />
          <div className="min-w-0 flex-1">
            <p className="text-headline text-label">{contextBits.join(' · ')}</p>
            <p className="tabular mt-1 text-callout text-secondary">
              {report.totalNotes} notes · {counts.join(' · ')} · best streak {report.bestStreak}
            </p>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <SmallRing
                label="Pitch"
                value={report.pitchAccuracyPct}
                detail={`of ${played} notes played`}
              />
              <SmallRing
                label="Timing"
                value={report.timingAccuracyPct}
                detail="hits in the good window"
              />
            </div>
          </div>
        </div>

        {takeAudio ? (
          <section>
            <SectionTitle
              accessory={
                takeAudio.source ? `From ${recordingSourceName(takeAudio.source)}` : undefined
              }
            >
              Recording
            </SectionTitle>
            <TakeAudioCard
              audio={takeAudio}
              onSave={onSaveAudio}
              onReveal={() => onRevealAudio?.()}
            />
          </section>
        ) : null}

        <LoopPasses report={report} onReviewPass={onReviewPass} />

        {/* Timing */}
        <section>
          <SectionTitle
            accessory={
              report.meanOffsetMs != null
                ? `Mean ${formatOffsetMs(report.meanOffsetMs)}${
                    report.stdOffsetMs != null
                      ? ` · spread ±${Math.round(report.stdOffsetMs)} ms`
                      : ''
                  }`
                : undefined
            }
          >
            Timing
          </SectionTitle>
          <div className="rounded-card border border-separator bg-content-secondary px-3.5 py-3">
            <p className="text-body text-label">
              {tendencyText(report.meanOffsetMs)}
              {report.tempoRatio != null
                ? ` You played at ${Math.round(report.tempoRatio * 100)}% of the song tempo.`
                : ''}
            </p>
            <div
              className="mt-3 flex h-2 overflow-hidden rounded-full bg-fill"
              role="img"
              aria-label={`Early ${Math.round(report.earlyPct)} percent, on time ${Math.round(onTimePct)} percent, late ${Math.round(report.latePct)} percent`}
            >
              <div style={{ width: `${report.earlyPct}%`, background: EARLY_VAR }} />
              <div style={{ width: `${onTimePct}%`, background: ON_TIME_VAR }} />
              <div style={{ width: `${report.latePct}%`, background: LATE_VAR }} />
            </div>
            <div className="tabular mt-2 flex justify-between text-subheadline text-secondary">
              <LegendDot color={EARLY_VAR}>Early {Math.round(report.earlyPct)}%</LegendDot>
              <LegendDot color={ON_TIME_VAR}>On time {Math.round(onTimePct)}%</LegendDot>
              <LegendDot color={LATE_VAR}>Late {Math.round(report.latePct)}%</LegendDot>
            </div>
          </div>
        </section>

        {/* Bar by bar */}
        {bars.length > 0 ? (
          <section>
            <SectionTitle accessory="Click a bar to loop it">Bar by bar</SectionTitle>
            <div className="flex h-8 gap-[2px] overflow-x-auto rounded-control bg-fill-secondary p-1">
              {bars.map((b) => (
                <button
                  key={b.barIndex}
                  type="button"
                  onClick={() => practiceBar(b)}
                  title={`Bar ${b.barNumber}: ${Math.round(b.accuracyPct)}% (${b.notes} notes)`}
                  aria-label={`Bar ${b.barNumber}, ${Math.round(b.accuracyPct)} percent. Loop this bar`}
                  className="min-w-[6px] flex-1 rounded-[2px] transition-opacity duration-150 ease-mac hover:opacity-75"
                  style={{ background: heatColor(b.accuracyPct) }}
                />
              ))}
            </div>
            <div className="tabular mt-1 flex justify-between text-caption text-tertiary">
              <span>Bar {bars[0].barNumber}</span>
              <span>Bar {bars[bars.length - 1].barNumber}</span>
            </div>
            {report.worstBars.length > 0 ? (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="text-callout text-secondary">Weakest</span>
                {report.worstBars.map((b) => (
                  <MacButton
                    key={b.barIndex}
                    size="small"
                    onClick={() => practiceBar(b)}
                    icon={
                      <span
                        aria-hidden
                        className="size-2 rounded-full"
                        style={{ background: heatColor(b.accuracyPct) }}
                      />
                    }
                  >
                    <span className="tabular">
                      Bar {b.barNumber} · {Math.round(b.accuracyPct)}%
                    </span>
                    {b.tendency && b.tendency !== 'steady' ? (
                      <span className="text-secondary">{b.tendency}</span>
                    ) : null}
                  </MacButton>
                ))}
              </div>
            ) : null}
          </section>
        ) : null}

        {/* Suggestions */}
        {report.suggestions.length > 0 ? (
          <section>
            <SectionTitle>What to work on</SectionTitle>
            <ul className="divide-y divide-separator overflow-hidden rounded-card border border-separator bg-content">
              {report.suggestions.map((s, i) => {
                const action = suggestionAction(s);
                const color = SEVERITY_VAR[s.severity];
                return (
                  <li key={`${s.kind}-${i}`} className="flex gap-3 px-3.5 py-3">
                    <span
                      aria-hidden
                      className="grid size-7 shrink-0 place-items-center rounded-control [&_svg]:size-4"
                      style={{ background: tint(color, 14), color }}
                    >
                      {SUGGESTION_ICONS[s.kind]}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-headline text-label">{s.title}</p>
                      <p className="mt-0.5 text-callout text-secondary">{s.detail}</p>
                      {action || (s.kind === 'calibrate' && onCalibrate) ? (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {action ? (
                            <MacButton
                              size="small"
                              onClick={() =>
                                onPractice({ barRange: s.barRange, speed: s.recommendedSpeed })
                              }
                            >
                              {action}
                            </MacButton>
                          ) : null}
                          {s.kind === 'calibrate' && onCalibrate ? (
                            <MacButton size="small" onClick={onCalibrate}>
                              Calibrate latency…
                            </MacButton>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        {/* History */}
        {songId ? (
          <section>
            <SectionTitle
              accessory={
                history && history.length > 0
                  ? `${history.length} attempt${history.length === 1 ? '' : 's'}${
                      best != null ? ` · best ${Math.round(best)}%` : ''
                    }`
                  : undefined
              }
            >
              Progress on this song
            </SectionTitle>
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-card border border-separator bg-content-secondary px-3.5 py-3">
              <div className="min-w-0 text-callout">
                {historyError ? <p className="text-secondary">{historyError}</p> : null}
                {attemptSaveState === 'saving' ? (
                  <p className="flex items-center gap-1.5 text-secondary">
                    <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> Saving attempt…
                  </p>
                ) : null}
                {attemptSaveState === 'saved' ? (
                  <p className="flex items-center gap-1.5 text-secondary">
                    <CircleCheck className="size-3.5 text-green" aria-hidden /> Saved to your
                    history
                  </p>
                ) : null}
                {attemptSaveState === 'error' ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="flex items-center gap-1.5 text-label">
                      <CircleX className="size-3.5 shrink-0 text-red-text" aria-hidden />
                      Not saved{attemptError ? `: ${attemptError}` : ''}
                    </p>
                    <MacButton size="small" onClick={onRetrySave}>
                      Retry
                    </MacButton>
                  </div>
                ) : null}
                {canSave ? (
                  <p className="text-secondary">
                    Not saved yet. Press Save to add this take to your history.
                  </p>
                ) : null}
                {!canSave && attemptSaveState === 'idle' && !historyError && !history ? (
                  <p className="text-secondary">Loading history…</p>
                ) : null}
              </div>
              {history ? <AccuracySparkline attempts={history} /> : null}
            </div>
          </section>
        ) : null}
      </div>
    </Sheet>
  );
};
