import type { ShareSummary } from './share-summary';

/**
 * Draws the shareable report card on a canvas (1080 px wide, height fits the content) and
 * exports it as a PNG. Drawn by hand rather than screenshotting the sheet: CSS variables,
 * color-mix and cross-origin GIFs do not survive DOM-to-image in every webview.
 */

const WIDTH = 1080;
const PAD = 72;
const INNER = WIDTH - PAD * 2;
const FONT =
  '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

const C = {
  bg: '#141416',
  panel: 'rgba(255,255,255,0.06)',
  track: 'rgba(255,255,255,0.10)',
  label: '#f5f5f7',
  secondary: 'rgba(235,235,245,0.62)',
  tertiary: 'rgba(235,235,245,0.38)',
  accent: '#ff9f0a',
  green: '#30d158',
  yellow: '#ffd60a',
  red: '#ff453a',
};

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mix(a: string, b: string, weightA: number): string {
  const ra = hexToRgb(a);
  const rb = hexToRgb(b);
  const ch = (i: number): number => Math.round(ra[i] * weightA + rb[i] * (1 - weightA));
  return `rgb(${ch(0)}, ${ch(1)}, ${ch(2)})`;
}

/** Same bands as `heatColor` in ui/tones.ts, as concrete colours a canvas can use. */
export function heatHex(pct: number): string {
  const p = Math.min(100, Math.max(0, pct));
  if (p >= 90) return C.green;
  if (p >= 75) return mix(C.green, C.yellow, 0.55);
  if (p >= 60) return C.yellow;
  if (p >= 40) return mix(C.yellow, C.red, 0.45);
  return C.red;
}

function font(size: number, weight = 400, style = ''): string {
  return `${style} ${weight} ${size}px ${FONT}`.trim();
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** Word-wraps `text` to `maxWidth`, at most `maxLines` lines (the last one ends in "…"). */
function wrap(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (let i = 0; i < words.length; i++) {
    const next = line ? `${line} ${words[i]}` : words[i];
    if (ctx.measureText(next).width <= maxWidth || !line) {
      line = next;
      continue;
    }
    lines.push(line);
    line = words[i];
    if (lines.length === maxLines) {
      line = '';
      // Put the rest on the last line, ellipsized below.
      lines[maxLines - 1] = `${lines[maxLines - 1]} ${words.slice(i).join(' ')}`;
      break;
    }
  }
  if (line) lines.push(line);
  return lines.slice(0, maxLines).map((l) => ellipsize(ctx, l, maxWidth));
}

function ellipsize(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > maxWidth) {
    t = t.slice(0, -1);
  }
  return `${t.trimEnd()}…`;
}

function drawCheck(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
  ctx.fillStyle = C.green;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = C.bg;
  ctx.lineWidth = r * 0.28;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.42, cy + r * 0.02);
  ctx.lineTo(cx - r * 0.1, cy + r * 0.34);
  ctx.lineTo(cx + r * 0.45, cy - r * 0.3);
  ctx.stroke();
}

function drawWarn(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
  ctx.fillStyle = C.accent;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = C.bg;
  ctx.lineWidth = r * 0.28;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.42, cy);
  ctx.lineTo(cx + r * 0.42, cy);
  ctx.stroke();
}

function pctText(v: number | null): string {
  return v == null ? '—' : `${Math.round(v)}%`;
}

/** Draws the card; returns the height it used. */
function draw(ctx: CanvasRenderingContext2D, s: ShareSummary, height: number): number {
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';

  // Background + a warm glow behind the header.
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, WIDTH, height);
  const glow = ctx.createRadialGradient(WIDTH * 0.85, 0, 0, WIDTH * 0.85, 0, 760);
  glow.addColorStop(0, 'rgba(255,159,10,0.28)');
  glow.addColorStop(1, 'rgba(255,159,10,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, WIDTH, height);

  let y = PAD;

  // Brand + date
  ctx.fillStyle = C.accent;
  ctx.beginPath();
  ctx.arc(PAD + 11, y + 18, 11, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = font(32, 700);
  ctx.fillText('Riffstreak', PAD + 34, y + 30);
  ctx.fillStyle = C.secondary;
  ctx.font = font(28, 500);
  ctx.textAlign = 'right';
  ctx.fillText(s.dateLabel, WIDTH - PAD, y + 30);
  ctx.textAlign = 'left';
  y += 100;

  // Song
  ctx.fillStyle = C.tertiary;
  ctx.font = font(24, 600);
  ctx.fillText('PRACTICE REPORT', PAD, y);
  y += 22;
  ctx.fillStyle = C.label;
  ctx.font = font(72, 800);
  for (const line of wrap(ctx, s.songTitle, INNER, 2)) {
    y += 80;
    ctx.fillText(line, PAD, y);
  }
  if (s.artist) {
    y += 62;
    ctx.fillStyle = C.secondary;
    ctx.font = font(38, 500);
    ctx.fillText(ellipsize(ctx, s.artist, INNER), PAD, y);
  }
  y += 50;
  ctx.fillStyle = C.tertiary;
  ctx.font = font(28, 500);
  ctx.fillText(ellipsize(ctx, s.context.join('  ·  '), INNER), PAD, y);
  y += 56;

  // Accuracy ring + stat tiles
  const ringR = 132;
  const ringW = 26;
  const ringCx = PAD + ringR + ringW / 2;
  const blockH = 2 * 140 + 20;
  const ringCy = y + blockH / 2;
  ctx.lineCap = 'round';
  ctx.lineWidth = ringW;
  ctx.strokeStyle = C.track;
  ctx.beginPath();
  ctx.arc(ringCx, ringCy, ringR, 0, Math.PI * 2);
  ctx.stroke();
  const acc = Math.min(100, Math.max(0, s.accuracyPct));
  if (acc > 0) {
    ctx.strokeStyle = heatHex(acc);
    ctx.beginPath();
    ctx.arc(ringCx, ringCy, ringR, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * acc) / 100);
    ctx.stroke();
  }
  ctx.textAlign = 'center';
  ctx.fillStyle = C.label;
  ctx.font = font(84, 800);
  ctx.fillText(`${Math.round(acc)}%`, ringCx, ringCy + 22);
  ctx.fillStyle = C.secondary;
  ctx.font = font(26, 600);
  ctx.fillText('accuracy', ringCx, ringCy + 64);
  ctx.textAlign = 'left';

  const tilesX = ringCx + ringR + ringW / 2 + 48;
  const tileW = (WIDTH - PAD - tilesX - 20) / 2;
  const tileH = 140;
  const tiles: Array<{ value: string; label: string; color?: string }> = [
    {
      value: pctText(s.pitchPct),
      label: 'Pitch',
      color: s.pitchPct != null ? heatHex(s.pitchPct) : undefined,
    },
    {
      value: pctText(s.timingPct),
      label: 'Timing',
      color: s.timingPct != null ? heatHex(s.timingPct) : undefined,
    },
    { value: String(s.bestStreak), label: 'Best streak' },
    { value: `${s.notesHit}/${s.totalNotes}`, label: 'Notes hit' },
  ];
  tiles.forEach((t, i) => {
    const tx = tilesX + (i % 2) * (tileW + 20);
    const ty = y + Math.floor(i / 2) * (tileH + 20);
    ctx.fillStyle = C.panel;
    roundRect(ctx, tx, ty, tileW, tileH, 24);
    ctx.fill();
    ctx.fillStyle = t.color ?? C.label;
    ctx.font = font(t.value.length > 6 ? 40 : 52, 800);
    ctx.fillText(ellipsize(ctx, t.value, tileW - 48), tx + 24, ty + 70);
    ctx.fillStyle = C.secondary;
    ctx.font = font(24, 600);
    ctx.fillText(t.label, tx + 24, ty + 112);
  });
  y += blockH + 56;

  // Bar-by-bar heat strip
  if (s.barAccuracies.length > 0) {
    ctx.fillStyle = C.tertiary;
    ctx.font = font(24, 600);
    ctx.fillText('BAR BY BAR', PAD, y);
    y += 20;
    const stripH = 44;
    const n = s.barAccuracies.length;
    let gap = 4;
    if (n > 120) gap = 0;
    else if (n > 60) gap = 2;
    const segW = (INNER - gap * (n - 1)) / n;
    ctx.save();
    roundRect(ctx, PAD, y, INNER, stripH, 12);
    ctx.clip();
    ctx.fillStyle = C.track;
    ctx.fillRect(PAD, y, INNER, stripH);
    s.barAccuracies.forEach((pct, i) => {
      ctx.fillStyle = heatHex(pct);
      ctx.fillRect(PAD + i * (segW + gap), y, Math.max(1, segW), stripH);
    });
    ctx.restore();
    y += stripH + 64;
  }

  // Went well / needs work
  const section = (title: string, lines: string[], icon: typeof drawCheck): void => {
    ctx.fillStyle = C.label;
    ctx.font = font(36, 700);
    ctx.fillText(title, PAD, y);
    y += 22;
    ctx.font = font(32, 500);
    for (const text of lines) {
      const wrapped = wrap(ctx, text, INNER - 60, 2);
      icon(ctx, PAD + 17, y + 30, 17);
      ctx.fillStyle = C.label;
      ctx.font = font(32, 500);
      wrapped.forEach((l, i) => {
        ctx.fillText(l, PAD + 60, y + 41 + i * 42);
      });
      y += 18 + wrapped.length * 42;
    }
    y += 48;
  };
  y += 10;
  section('Went well', s.good, drawCheck);
  section('Needs work', s.bad, drawWarn);

  // Coach line
  if (s.quote) {
    ctx.font = font(30, 500, 'italic');
    const lines = wrap(ctx, `“${s.quote}”`, INNER - 32, 3);
    const top = y - 6;
    lines.forEach((l, i) => {
      ctx.fillStyle = C.secondary;
      ctx.fillText(l, PAD + 32, y + 26 + i * 40);
    });
    ctx.fillStyle = C.accent;
    roundRect(ctx, PAD, top, 6, lines.length * 40 + 8, 3);
    ctx.fill();
    y += lines.length * 40 + 56;
  }

  // Footer
  y += 8;
  ctx.fillStyle = C.tertiary;
  ctx.font = font(24, 500);
  ctx.fillText('Practiced with Riffstreak', PAD, y);
  return y + PAD - 24;
}

/** Renders the card on a fresh canvas sized to its content. */
export function renderShareCanvas(s: ShareSummary): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = 2400;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas is not available.');
  }
  const used = draw(ctx, s, canvas.height);
  // Square at least, so short reports still look like a card in the chat.
  canvas.height = Math.max(WIDTH, Math.ceil(used));
  const ctx2 = canvas.getContext('2d');
  if (!ctx2) {
    throw new Error('Canvas is not available.');
  }
  draw(ctx2, s, canvas.height);
  return canvas;
}

export function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Could not create the image.'));
    }, 'image/png');
  });
}

export async function renderShareCard(s: ShareSummary): Promise<Blob> {
  return canvasToPng(renderShareCanvas(s));
}
