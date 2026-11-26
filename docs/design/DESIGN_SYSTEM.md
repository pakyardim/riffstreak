# RiffStreak design system

Goal: RiffStreak should look and feel like a first-party macOS app — think Logic Pro's control bar,
Music's library, System Settings' forms — not a web dashboard. Calm, precise, content first.

Reference: Apple Human Interface Guidelines (macOS). When in doubt, do what a native AppKit/SwiftUI app does.

## Principles

1. **Native first.** System font, system colours, sidebar vibrancy, unified toolbar, sheets, popovers,
   segmented controls, switches. No glows, neon gradients, emoji, background textures or "gamer" copy.
2. **Light and dark.** Follow the system appearance (`prefers-color-scheme`). Every colour comes from a
   semantic token below; never hard-code `white/5`, `neutral-900`, hex values or Tailwind palette colours
   in components.
3. **Honest data.** Show only real numbers. No placeholder stats ("12 Day Streak", "Pro Plan", "92%").
   When data is missing, show an em dash or an empty state that says what to do.
4. **Quiet hierarchy.** One accent colour (RiffStreak orange = Apple system orange), used sparingly:
   selection, primary action, focus. Status colours only for status (hit/miss, clipping).
5. **Density like a pro app.** 13 px body text, compact controls, generous but not wasteful spacing,
   aligned to a 4 px grid.

## Tokens

Defined once in `libs/ui-shared/src/styles.css` as CSS custom properties (light values in `:root`,
dark values in `@media (prefers-color-scheme: dark)`), and exposed to Tailwind v4 through `@theme inline`
so utilities like `bg-window`, `text-label`, `text-secondary`, `border-separator`, `bg-accent`,
`text-accent` work. Components use these utilities or `var(--…)`.

### Colour (semantic)

| Token                       | Light                     | Dark                      | Use                                                        |
| --------------------------- | ------------------------- | ------------------------- | ---------------------------------------------------------- |
| `--color-window`            | `#f5f5f7`                 | `#1e1e1f`                 | Window / page background                                   |
| `--color-content`           | `#ffffff`                 | `#2a2a2c`                 | Cards, grouped sections, popovers                          |
| `--color-content-secondary` | `#f2f2f4`                 | `#323234`                 | Nested surfaces, table stripes, inset displays             |
| `--color-sidebar`           | `rgb(236 236 240 / 0.78)` | `rgb(40 40 44 / 0.72)`    | Sidebar fallback when no vibrancy (browser)                |
| `--color-label`             | `rgb(0 0 0 / 0.86)`       | `rgb(255 255 255 / 0.88)` | Primary text                                               |
| `--color-label-secondary`   | `rgb(0 0 0 / 0.55)`       | `rgb(255 255 255 / 0.56)` | Secondary text                                             |
| `--color-label-tertiary`    | `rgb(0 0 0 / 0.32)`       | `rgb(255 255 255 / 0.30)` | Placeholder, disabled                                      |
| `--color-separator`         | `rgb(0 0 0 / 0.10)`       | `rgb(255 255 255 / 0.10)` | Hairlines, borders                                         |
| `--color-fill`              | `rgb(120 120 128 / 0.16)` | `rgb(120 120 128 / 0.28)` | Control backgrounds (segmented, buttons)                   |
| `--color-fill-secondary`    | `rgb(120 120 128 / 0.10)` | `rgb(120 120 128 / 0.20)` | Hover, subtle fills                                        |
| `--color-accent`            | `#ff9500`                 | `#ff9f0a`                 | Accent (system orange)                                     |
| `--color-accent-soft`       | `rgb(255 149 0 / 0.14)`   | `rgb(255 159 10 / 0.20)`  | Selected sidebar row, accent tints                         |
| `--color-on-accent`         | `#ffffff`                 | `#1d1d1f`                 | Text on accent fill                                        |
| `--color-green`             | `#34c759`                 | `#30d158`                 | Hit / good / connected                                     |
| `--color-yellow`            | `#ffcc00`                 | `#ffd60a`                 | Partial / early-late / warning                             |
| `--color-green-text`        | `#1e7b34`                 | `#30d158`                 | Green status text (badges, "Good", verdicts)               |
| `--color-yellow-text`       | `#866200`                 | `#ffd60a`                 | Yellow status text (badges, warnings)                      |
| `--color-red`               | `#ff3b30`                 | `#ff453a`                 | Miss / wrong pitch / clipping / destructive                |
| `--color-blue`              | `#007aff`                 | `#0a84ff`                 | Links, info                                                |
| `--color-display`           | `#1c1c1e`                 | `#111113`                 | LCD-style display background (both modes dark, like Logic) |
| `--color-display-label`     | `#f5f5f7`                 | `#f5f5f7`                 | Display digits                                             |
| `--color-paper`             | `#ffffff`                 | `#ffffff`                 | Tab sheet paper (always white for legibility)              |

Status fills (`green`, `yellow`) are too light for text on light surfaces; use the `*-text` tokens
(`text-green-text`, `text-yellow-text`) for words and the plain tokens for fills, dots, rings and
meters. Status is never shown by colour alone: pair it with a label, icon or shape (note markers on
the tab use solid / dashed / dotted underlines plus a cross for misses).

**Tab paper scope.** The tab sheet is white in both appearances, so its wrapper carries the
`paper-scope` utility, which pins `--rs-accent`, `--rs-accent-soft`, `--rs-green`, `--rs-yellow` and
`--rs-red` to their light values (`--rs-paper-*` tokens). Anything drawn on the paper (alphaTab
cursor, selection, note markers, follower box) uses the normal tokens and gets light values there.

### Typography

System font: `-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro", "Helvetica Neue", sans-serif`.
Monospaced digits for anything that changes (timers, %, ms, bar numbers): `font-variant-numeric: tabular-nums`.
Display digits (LCD): `ui-monospace, "SF Mono", Menlo, monospace`.

| Style       | Size / line height | Weight | Tailwind utility      |
| ----------- | ------------------ | ------ | --------------------- |
| Large title | 26 / 32            | 700    | `text-large-title`    |
| Title 1     | 22 / 28            | 700    | `text-title-1`        |
| Title 2     | 17 / 22            | 600    | `text-title-2`        |
| Title 3     | 15 / 20            | 600    | `text-title-3`        |
| Headline    | 13 / 16            | 600    | `text-headline`       |
| Body        | 13 / 16            | 400    | `text-body` (default) |
| Callout     | 12 / 15            | 400    | `text-callout`        |
| Subheadline | 11 / 14            | 400    | `text-subheadline`    |
| Caption     | 10 / 13            | 500    | `text-caption`        |

**Section labels vs card titles.** Small group labels (sidebar groups, inspector sections, stat
tile labels) use the `section-label` utility: 11 px semibold, tracking 0.02em, secondary label, and
**sentence case, not uppercase** (current macOS sidebars and inspectors no longer uppercase their
headers). Card and grouped-section titles ("Practice time today", "This week", "Keep practicing")
use `text-headline text-label`, so every card on a screen shares one heading style.

### Shape, elevation, motion

- Radius: controls 6 px (`rounded-control`), menus (pop-up button menus, context menus) and the LCD 8 px (`rounded-menu`), cards / grouped sections 10 px (`rounded-card`), sheets & popovers 12 px (`rounded-sheet`), pills full. Use the tokens, not raw `rounded-[Npx]` values.
- Menus are opaque `bg-content` with `shadow-popover` (no translucency or backdrop blur).
- Borders: 1 px `--color-separator` (hairline: `0.5px` where supported on retina via `border-[0.5px]`).
- Shadows: cards none (border only); popovers/sheets `0 10px 30px rgb(0 0 0 / 0.18), 0 0 0 0.5px rgb(0 0 0 / 0.12)`.
- Motion: 150–220 ms `cubic-bezier(0.2, 0, 0, 1)`; honour `prefers-reduced-motion`.
- Focus ring: `0 0 0 3px` accent at 45 % opacity, offset 1 px; only for keyboard focus (`:focus-visible`).
  Inside a parent that clips overflow (Stepper buttons, full-width rows in an `overflow-hidden` card)
  use the `focus-ring-inset` utility instead (2 px inset accent ring at 60 %), or the ring is cut off.

### Icons

`lucide-react` (closest to SF Symbols), 16 px in controls and sidebar, 14 px inline, stroke width 1.75.
Icons are secondary-label coloured unless they carry meaning (accent when selected, status colours).

## Primitives (`libs/ui-shared/src/components/mac/`)

Exported from `@riffstreak/ui-shared`. Every page must be built from these; do not re-style raw elements per page.

| Component             | API sketch                                                                                                                                    | Notes                                                                                                                                                                                                                                                                                                                                          |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MacButton`           | `variant: 'default' \| 'prominent' \| 'borderless' \| 'destructive'`, `size: 'small' \| 'regular' \| 'large'`, `icon?`, standard button props | Regular height 28, small 22, large 34. Default = fill bg, prominent = accent fill.                                                                                                                                                                                                                                                             |
| `IconButton`          | `label` (aria + tooltip), `tooltip?`, `icon`, `size`, `active?`                                                                               | Toolbar-style square button; `active` shows accent tint and sets `aria-pressed`. Toggles keep a stable `label` ("Inspector"); put "Show/Hide …" in `tooltip`.                                                                                                                                                                                  |
| `SegmentedControl<T>` | `value`, `onChange`, `options: {value,label,icon?}[]`, `size`                                                                                 | macOS segmented: fill track, white/raised selected segment. One Tab stop (roving tabindex); ←/→, Home/End move the selection.                                                                                                                                                                                                                  |
| `Switch`              | `checked`, `onChange`, `label?`                                                                                                               | macOS toggle (accent when on).                                                                                                                                                                                                                                                                                                                 |
| `Slider`              | `value, min, max, step, onChange`, `ticks?`                                                                                                   | Thin track, round knob, accent fill.                                                                                                                                                                                                                                                                                                           |
| `PopupButton<T>`      | `value`, `onChange`, `options: {value,label,description?}[]`                                                                                  | macOS pop-up button (Radix Select inside), chevrons icon.                                                                                                                                                                                                                                                                                      |
| `SearchField`         | input props                                                                                                                                   | Rounded, magnifier icon, clear button.                                                                                                                                                                                                                                                                                                         |
| `Stepper`             | `value, min, max, step, onChange, format?, size?: 'small' \| 'regular', editable?`                                                            | Number field with −/+ like macOS stepper. `editable` makes the value a typed integer field (commits on blur / Enter, ↑/↓ nudge), e.g. bar numbers.                                                                                                                                                                                             |
| `GroupedSection`      | `title?`, `footer?`, children                                                                                                                 | System Settings inset grouped box; children are `FormRow`s separated by hairlines.                                                                                                                                                                                                                                                             |
| `FormRow`             | `label`, `description?`, `control` (right side), children                                                                                     | Label left, control right.                                                                                                                                                                                                                                                                                                                     |
| `Card`                | `padding`, children                                                                                                                           | Content surface with border.                                                                                                                                                                                                                                                                                                                   |
| `Badge`               | `tone: 'neutral' \| 'accent' \| 'green' \| 'yellow' \| 'red' \| 'blue'`                                                                       | Small pill, 11 px.                                                                                                                                                                                                                                                                                                                             |
| `ProgressRing`        | `value 0..100`, `size`, `tone`, `showValue?`, children (centre)                                                                               | For accuracy (Activity-ring feel, single ring). `showValue={false}` for small rings (< 48 px) that only show the fill.                                                                                                                                                                                                                         |
| `Meter`               | `levelDb`, `peakDb?`                                                                                                                          | Horizontal segmented level meter (green → yellow → red), used for input level.                                                                                                                                                                                                                                                                 |
| `EmptyState`          | `icon, title, message, action?`                                                                                                               | Centered, quiet.                                                                                                                                                                                                                                                                                                                               |
| `Sheet`               | `open, onClose, title?, children, footer`                                                                                                     | macOS sheet: slides from top of content area, dimmed backdrop, Esc closes. Modal: the app root is `inert` while open and focus returns to the opener on close. Document-style sheets pass `title` (bordered header: "Calibrate latency", "Session report"); alert-style confirmations (Delete) have no title and put the question in the body. |
| `Toolbar`             | `leading`, `title`, `subtitle?`, `trailing`, `center?`                                                                                        | Unified title bar row (52 px) — is a Tauri drag region (`data-tauri-drag-region`) except interactive children.                                                                                                                                                                                                                                 |
| `LcdDisplay`          | `segments: {label, value}[]`                                                                                                                  | Logic-style dark inset display with mono digits.                                                                                                                                                                                                                                                                                               |
| `Tooltip`             | `content`, children                                                                                                                           | Native-feeling delayed tooltip.                                                                                                                                                                                                                                                                                                                |
| `Kbd`                 | children                                                                                                                                      | Keyboard shortcut hint.                                                                                                                                                                                                                                                                                                                        |

## Window chrome (Tauri, macOS)

`apps/desktop/src-tauri/tauri.conf.json` main window: `titleBarStyle: "Overlay"`, `hiddenTitle: true`,
`trafficLightPosition: { x: 18, y: 24 }`, `transparent: true`,
`windowEffects: { effects: ["sidebar"], state: "followsWindowActiveState" }`, min size 1024×680.
The sidebar is transparent so the native vibrancy shows through; the content column is opaque
(`--color-window`). The top 52 px of sidebar + content form the unified toolbar and carry
`data-tauri-drag-region` (needs `core:window:allow-start-dragging` in `capabilities/default.json`).
In a plain browser (dev server), the sidebar falls back to `--color-sidebar` + `backdrop-filter: blur(30px) saturate(1.8)`
and the traffic-light inset is still reserved so the layout is identical.

## Layout

- **Sidebar** (232 px, collapsible to icons ≥ 1024 px wide is not required): app name row under the traffic lights,
  sections "Practice" (Today, Library) and "App" (Settings); source-list rows 28 px, 6 px radius,
  selected = `--color-accent-soft` background + accent icon. Bottom: input status row (source, device, live level dot).
- **Toolbar** per page: title (Title 3) + subtitle (Callout, secondary), trailing actions.
- **Content**: max width 1080 px for document-like pages (Today, Library, Settings: 720 px), 24–32 px gutters.
- **Breakpoints are container queries** (`@container` + `@md:` / `@4xl:` / `@[880px]:` variants), not
  viewport breakpoints: the content column changes by 232 px when the sidebar is toggled, so layouts
  must follow the column, not the window. Today's scroll column, the player control bar and the
  "Keep practicing" card are containers. The player control bar's first row never wraps; below
  880 px it hides the Space hint and the Listen text (kept in `aria-keyshortcuts` / `aria-label`).

## Screens

- **Today**: date subtitle; hero card with today's practice time (large tabular digits), live/standby state,
  start/stop, input source, level meter; "This week" bar chart from real daily totals; "Keep practicing"
  list of recent songs with last/best accuracy (from the songs API); small stat tiles (sessions this week,
  average accuracy, songs in library). No fake numbers.
- **Library**: Music-app feel. Toolbar: search field + "Add Song" (plus) button. Grid of song tiles with a
  generated monogram artwork (deterministic soft gradient from the title — tasteful, low saturation), title,
  artist, format badge, best accuracy. Drag-and-drop overlay over the whole content area while dragging.
  Empty state explaining MIDI / Guitar Pro (e.g. exported from Songsterr or Guitar Pro).
- **Song player** (Logic-inspired): toolbar with back, title/artist; a control bar with transport
  (Start/Stop prominent, Listen, count-in & metronome IconButtons), an `LcdDisplay` (Bar · Beat ·
  Tempo · Speed · Accuracy) and mode segmented control (Realtime / Free); a secondary row for part
  (track), backing, speed slider, loop range. Main area: the white tab sheet on `--color-window`.
  Right inspector (288 px, collapsible): live feedback (ProgressRing accuracy, streak, timing meter
  early ← → late, last verdict), input meter. Report opens as a `Sheet`.
- **Settings**: System Settings style, `GroupedSection`s: Input (source segmented Audio Interface /
  Microphone with explanation, device popup, channel popup, gain slider, level meter with hint),
  Latency (offset stepper + slider, "Calibrate…" opens a sheet with the calibration flow),
  "Using RiffStreak with Logic Pro" help footer (see below).

## Copy

Short and calm. Buttons and menu items in title case (HIG): "Start", "Listen", "Add Song", "Show All",
"Change Input", "Start Input", "Try Again", "Calibrate…" (ellipsis when it opens a sheet). Everything
else (body text, labels, section and card titles, sheet titles, tooltips) in sentence case.
American spelling ("practice" as noun and verb, "practiced"). No exclamation marks or emoji.

Consistent names: the input source is "Audio Interface" or "Microphone" everywhere; an input that
failed to open reads "Unavailable" ("Input unavailable" in the sidebar row). Silence on a level
readout is "−∞ dB" (true minus sign, via `formatLevelDb`). Toggle buttons keep their name and show
state through `aria-pressed` and the accent tint ("Listen", not "Stop listening").

Logic Pro help text (Settings → Input footer): "You can keep Logic Pro open. macOS lets both apps use your
audio interface at the same time. Choose the interface input your guitar is plugged into (usually Input 1 /
Left). If you change Logic's sample rate or buffer size, run Calibrate again."
