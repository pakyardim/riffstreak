import { summarizePasses } from '../pass-stats';
import { formatBarRange, formatDuration, formatSpeed } from '../practice-utils';
import type { SessionReport } from '@riffstreak/practice-engine';

/** What the shareable report card says: the take in a few numbers, what went well and what didn't. */
export interface ShareSummary {
  songTitle: string;
  artist: string | null;
  /** e.g. "Dec 1, 2026". */
  dateLabel: string;
  /** e.g. ["Realtime", "100% speed", "Bars 5–12", "3:24", "4 passes"]. */
  context: string[];
  accuracyPct: number;
  pitchPct: number | null;
  timingPct: number | null;
  bestStreak: number;
  notesHit: number;
  totalNotes: number;
  /** Bar accuracies in score order (heat strip); empty when the report has no bars. */
  barAccuracies: number[];
  /** Up to 3 short lines each. */
  good: string[];
  bad: string[];
  /** Optional coach line printed at the bottom. */
  quote: string | null;
}

export interface ShareMeta {
  songTitle: string;
  artist?: string | null;
  quote?: string | null;
}

const MAX_LINES = 3;

function finite(n: number | null | undefined): n is number {
  return n != null && Number.isFinite(n);
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function barList(numbers: number[]): string {
  if (numbers.length === 1) {
    return `Bar ${numbers[0]}`;
  }
  const last = numbers[numbers.length - 1];
  return `Bars ${numbers.slice(0, -1).join(', ')} & ${last}`;
}

/** A weighted line: higher weight is said first. */
interface Line {
  weight: number;
  text: string;
}

function pick(lines: Line[]): string[] {
  return [...lines]
    .sort((a, b) => b.weight - a.weight)
    .slice(0, MAX_LINES)
    .map((l) => l.text);
}

function loopTrend(report: SessionReport): number | null {
  if (report.passes < 2) {
    return null;
  }
  const { passes } = summarizePasses(report.results);
  const complete = passes.filter((p) => p.complete);
  if (complete.length < 2) {
    return null;
  }
  return Math.round(complete[complete.length - 1].accuracyPct - complete[0].accuracyPct);
}

function goodLines(report: SessionReport, trend: number | null): Line[] {
  const lines: Line[] = [];
  const played = report.totalNotes - report.missed;
  if (report.accuracyPct >= 90) {
    lines.push({ weight: 100, text: 'Nailed it: almost every note clean' });
  }
  if (played > 0 && report.pitchAccuracyPct >= 85) {
    lines.push({
      weight: 60 + report.pitchAccuracyPct / 10,
      text: `Right notes: ${Math.round(report.pitchAccuracyPct)}% of played notes in pitch`,
    });
  }
  if (report.hits > 0 && report.timingAccuracyPct >= 80) {
    lines.push({
      weight: 55 + report.timingAccuracyPct / 10,
      text: `Locked in the pocket: ${Math.round(report.timingAccuracyPct)}% of hits on time`,
    });
  }
  if (report.meanOffsetMs != null && Math.abs(report.meanOffsetMs) <= 15 && report.hits >= 8) {
    lines.push({ weight: 50, text: 'Timing centred right on the beat' });
  }
  if (trend != null && trend >= 5) {
    lines.push({ weight: 70 + trend, text: `Got better every pass: +${trend}% first to last` });
  }
  if (report.bestStreak >= 10) {
    lines.push({
      weight: 40 + Math.min(30, report.bestStreak / 2),
      text: `${report.bestStreak} notes in a row without a slip`,
    });
  }
  const clean = report.bars.filter((b) => b.notes >= 2 && b.accuracyPct >= 95).length;
  if (clean >= 2 && report.bars.length >= 3) {
    lines.push({ weight: 35 + clean, text: `${plural(clean, 'bar')} played spotless` });
  }
  if (report.speed >= 1.05) {
    lines.push({ weight: 45, text: `Pushed past full speed (${formatSpeed(report.speed)})` });
  }
  return lines;
}

function badLines(report: SessionReport, trend: number | null): Line[] {
  const lines: Line[] = [];
  const total = Math.max(1, report.totalNotes);
  const weak = report.worstBars.filter((b) => b.accuracyPct < 75);
  if (weak.length > 0) {
    const numbers = weak.map((b) => b.barNumber);
    lines.push({
      weight: 80 - weak[0].accuracyPct / 5,
      text: `${barList(numbers)} still need${numbers.length === 1 ? 's' : ''} work`,
    });
  }
  if (report.meanOffsetMs != null && report.hits >= 4) {
    const abs = Math.abs(Math.round(report.meanOffsetMs));
    if (report.meanOffsetMs < -20) {
      lines.push({ weight: 60 + abs / 5, text: `Rushing: ${abs} ms ahead of the beat on average` });
    } else if (report.meanOffsetMs > 20) {
      lines.push({ weight: 60 + abs / 5, text: `Dragging: ${abs} ms behind the beat on average` });
    }
  }
  if (report.stdOffsetMs != null && report.stdOffsetMs > 45 && report.hits >= 8) {
    lines.push({
      weight: 45,
      text: `Timing all over the place (±${Math.round(report.stdOffsetMs)} ms)`,
    });
  }
  const missedShare = report.missed / total;
  if (report.missed > 0 && missedShare >= 0.1) {
    lines.push({
      weight: 50 + missedShare * 50,
      text: `Missed ${report.missed} of ${report.totalNotes} notes`,
    });
  }
  const wrongShare = report.wrongPitch / total;
  if (report.wrongPitch > 0 && wrongShare >= 0.08) {
    lines.push({
      weight: 48 + wrongShare * 50,
      text: `${plural(report.wrongPitch, 'wrong note')} (off pitch)`,
    });
  }
  if (report.extras >= 5) {
    lines.push({
      weight: 30,
      text: `${plural(report.extras, 'extra note')} that weren't in the tab`,
    });
  }
  if (trend != null && trend <= -5) {
    lines.push({ weight: 40, text: `Ran out of steam: ${trend}% by the last pass` });
  }
  if (report.speed <= 0.75) {
    lines.push({ weight: 20, text: `Still slowed down to ${formatSpeed(report.speed)}` });
  }
  return lines;
}

function formatDate(iso: string, locale?: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return '';
  }
  return d.toLocaleDateString(locale ?? 'en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function buildShareSummary(
  report: SessionReport,
  meta: ShareMeta,
  locale?: string
): ShareSummary {
  const trend = loopTrend(report);
  const context = [
    report.mode === 'realtime' ? 'Realtime' : 'Free play',
    `${formatSpeed(report.speed)} speed`,
    report.barRange ? capitalize(formatBarRange(report.barRange)) : 'Whole song',
    formatDuration(report.durationMs),
  ];
  if (report.passes > 1) {
    context.push(`${report.passes} passes`);
  }
  const played = report.totalNotes - report.missed;

  let good = pick(goodLines(report, trend));
  let bad = pick(badLines(report, trend));
  if (good.length === 0) {
    good =
      played > 0
        ? [`Played ${played} of ${report.totalNotes} notes`]
        : ['Showed up and picked up the guitar'];
  }
  if (bad.length === 0) {
    bad = ['Nothing major. Time to speed it up'];
  }

  return {
    songTitle: meta.songTitle.trim() || 'Untitled song',
    artist: meta.artist?.trim() || null,
    dateLabel: formatDate(report.startedAt, locale),
    context,
    accuracyPct: finite(report.accuracyPct) ? report.accuracyPct : 0,
    pitchPct: played > 0 && finite(report.pitchAccuracyPct) ? report.pitchAccuracyPct : null,
    timingPct:
      report.hits > 0 && finite(report.timingAccuracyPct) ? report.timingAccuracyPct : null,
    bestStreak: report.bestStreak,
    notesHit: report.hits,
    totalNotes: report.totalNotes,
    barAccuracies: [...report.bars]
      .sort((a, b) => a.barIndex - b.barIndex)
      .map((b) => (finite(b.accuracyPct) ? b.accuracyPct : 0)),
    good,
    bad,
    quote: meta.quote?.trim() || null,
  };
}

/** "Riffstreak - Song Title - 2026-12-01.png", ASCII only (it also travels in an IPC header). */
export function shareFileName(songTitle: string, startedAt: string): string {
  const slug = songTitle
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ı/g, 'i')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  const d = new Date(startedAt);
  const date = Number.isNaN(d.getTime())
    ? ''
    : `-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `riffstreak${slug ? `-${slug}` : ''}${date}.png`;
}
