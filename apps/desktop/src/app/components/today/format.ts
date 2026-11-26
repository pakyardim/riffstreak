/** Presentation helpers for the Today screen (locale aware, no data logic). */

/** Parses a local calendar date key (YYYY-MM-DD) as local midnight. */
export function parseDateKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

/** Local calendar date key (YYYY-MM-DD) for an instant. */
export function dateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** "Thursday, 26 November" in the user's locale. */
export function formatLongDate(date: Date): string {
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(date);
}

/** Practice amount in minutes / hours: "0 min", "< 1 min", "24 min", "1 h 5 min". */
export function formatPracticeSeconds(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  if (s === 0) return '0 min';
  if (s < 60) return '< 1 min';
  const minutes = Math.floor(s / 60);
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** "2 days ago", "yesterday", "3 hours ago" in the user's locale. */
export function formatRelativeTime(iso: string, now: Date = new Date()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  const diffMin = Math.round((t - now.getTime()) / 60_000);
  if (Math.abs(diffMin) < 1) return 'Just now';
  if (Math.abs(diffMin) < 60) return rtf.format(diffMin, 'minute');
  const diffHours = Math.round(diffMin / 60);
  if (Math.abs(diffHours) < 24) return rtf.format(diffHours, 'hour');
  const startOf = (d: Date): number =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOf(new Date(t)) - startOf(now)) / 86_400_000);
  if (Math.abs(diffDays) < 7) return rtf.format(diffDays, 'day');
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(t);
}

/** Rounded percentage or an em dash. */
export function formatPct(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? '—' : `${Math.round(value)}%`;
}
