import React from 'react';
import { cn } from '@riffstreak/ui-shared';

/** 32-bit FNV-1a hash (deterministic across sessions and platforms). */
export function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Up to two uppercase initials from the first two words ("Back in Black" -> "BI"). */
export function songInitials(title: string): string {
  const words = title
    .normalize('NFC')
    .split(/[\s\-_/.,:;()[\]&+]+/u)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter(Boolean);
  if (words.length === 0) {
    return '♪';
  }
  return words
    .slice(0, 2)
    .map((w) => (Array.from(w)[0] ?? '').toLocaleUpperCase())
    .join('');
}

export interface SongArtworkSpec {
  initials: string;
  /** CSS background (two-stop gradient), blended toward the window colour so it suits both modes. */
  background: string;
}

/**
 * Generated monogram artwork: a soft, low-chroma two-stop gradient whose hues come from a hash
 * of the title. The stops are mixed 12 % toward `--rs-window`, so they sit slightly lighter in
 * light mode and slightly deeper in dark mode, and stay dark enough for the light initials.
 */
export function songArtwork(title: string): SongArtworkSpec {
  const key = title.trim().toLocaleLowerCase();
  const hash = hashString(key);
  const hue = hash % 360;
  const hueShift = 18 + ((hash >>> 9) % 34); // 18..51 degrees
  const angle = 120 + ((hash >>> 17) % 5) * 10; // 120..160 degrees
  const from = `oklch(0.6 0.07 ${hue})`;
  const to = `oklch(0.47 0.075 ${(hue + hueShift) % 360})`;
  const mix = (c: string) => `color-mix(in oklch, ${c} 88%, var(--rs-window))`;
  return {
    initials: songInitials(title),
    background: `linear-gradient(${angle}deg, ${mix(from)}, ${mix(to)})`,
  };
}

export const SongArtwork: React.FC<{ title: string; className?: string }> = ({
  title,
  className,
}) => {
  const art = songArtwork(title);
  return (
    <div
      aria-hidden
      style={{ background: art.background }}
      className={cn(
        '@container relative grid aspect-square w-full select-none place-items-center overflow-hidden rounded-card',
        className
      )}
    >
      <span className="text-[30cqi] font-semibold leading-none tracking-tight text-display-label opacity-95">
        {art.initials}
      </span>
      {/* Hairline edge so light artwork still reads against the window in light mode. */}
      <span className="pointer-events-none absolute inset-0 rounded-card border border-separator" />
    </div>
  );
};
