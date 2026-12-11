import React, { memo, useEffect, useRef, useState } from 'react';
import * as alphaTab from '@coderline/alphatab';
import { cn } from '@riffstreak/ui-shared';
import { LoaderCircle, TriangleAlert, Volume2 } from 'lucide-react';
import { staveProfileForTrack } from './stave-profile';
import './alphatab.css';
import type { TickRange } from '@riffstreak/practice-engine';

export type AlphaTabApi = alphaTab.AlphaTabApi;

export interface AlphaTabViewProps {
  /** Score object to render (rendered directly — never re-parsed). */
  score: alphaTab.model.Score;
  /** The one track shown (tab + rhythm). The synth still plays every track. */
  trackIndex: number;
  /** `page`: full practice sheet. `compact`: small embedded sheet (calibration). */
  variant?: 'page' | 'compact';
  scale?: number;
  /** Click to seek, drag to select a playback range. */
  interactive?: boolean;
  className?: string;
  onApiChange?: (api: AlphaTabApi | null) => void;
  onPlayerReadyChange?: (ready: boolean) => void;
  /** MIDI was (re)generated and loaded into the synth — mute/solo states must be re-applied. */
  onMidiLoaded?: () => void;
  onRenderFinished?: () => void;
  /** alphaTab's playback range changed (user drag-selection or programmatic). */
  onPlaybackRangeChange?: (range: TickRange | null) => void;
  /** Layer drawn on top of the notation, sharing alphaTab's coordinate system. */
  overlay?: React.ReactNode;
}

interface Callbacks {
  onApiChange?: AlphaTabViewProps['onApiChange'];
  onPlayerReadyChange?: AlphaTabViewProps['onPlayerReadyChange'];
  onMidiLoaded?: AlphaTabViewProps['onMidiLoaded'];
  onRenderFinished?: AlphaTabViewProps['onRenderFinished'];
  onPlaybackRangeChange?: AlphaTabViewProps['onPlaybackRangeChange'];
}

function assetUrl(path: string): string {
  const base = import.meta.env.BASE_URL || '/';
  return `${base.endsWith('/') ? base : `${base}/`}${path}`;
}

/**
 * Continuous vertical scrolling that keeps the active system (line) in the second row: the
 * view is scrolled to the top of the previous system, so the line just played stays visible
 * above the one being played. The first system has no predecessor and stays at the top.
 */
function createSecondRowScrollHandler(api: AlphaTabApi): alphaTab.IScrollHandler {
  let lastSystem: alphaTab.rendering.StaffSystemBounds | null = null;

  const scrollTo = (beat: alphaTab.rendering.BeatBounds, force: boolean) => {
    const system = beat.barBounds.masterBarBounds.staffSystemBounds;
    if (!system || (system === lastSystem && !force)) {
      return;
    }
    lastSystem = system;
    const systems = system.boundsLookup.staffSystems;
    const anchor = system.index > 0 ? (systems[system.index - 1] ?? system) : system;
    const ui = api.uiFacade;
    const scroll = ui.getScrollContainer();
    const elementOffset = ui.getOffset(scroll, api.container);
    const y = anchor.realBounds.y + api.settings.player.scrollOffsetY;
    ui.scrollToY(scroll, elementOffset.y + y, api.settings.player.scrollSpeed);
  };

  return {
    forceScrollTo(beat) {
      scrollTo(beat, true);
      lastSystem = null;
    },
    onBeatCursorUpdating(startBeat) {
      scrollTo(startBeat, false);
    },
    [Symbol.dispose]() {
      lastSystem = null;
    },
  };
}

/**
 * React wrapper around `alphaTab.AlphaTabApi`: renders one track as tablature with rhythm
 * on a light "paper" sheet and owns the synthesizer (backing tracks, metronome, count-in,
 * speed, looping). The api is handed to the parent through `onApiChange` and destroyed on unmount.
 */
const AlphaTabViewImpl: React.FC<AlphaTabViewProps> = ({
  score,
  trackIndex,
  variant = 'page',
  scale,
  interactive = true,
  className,
  onApiChange,
  onPlayerReadyChange,
  onMidiLoaded,
  onRenderFinished,
  onPlaybackRangeChange,
  overlay,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const callbacks = useRef<Callbacks>({});
  callbacks.current = {
    onApiChange,
    onPlayerReadyChange,
    onMidiLoaded,
    onRenderFinished,
    onPlaybackRangeChange,
  };

  const [api, setApi] = useState<AlphaTabApi | null>(null);
  const [rendering, setRendering] = useState(true);
  const [hasRendered, setHasRendered] = useState(false);
  const [soundProgress, setSoundProgress] = useState<number | null>(null);
  const [soundLoaded, setSoundLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const initialScale = scale ?? (variant === 'compact' ? 0.9 : 1);
  const initialInteractive = useRef(interactive);

  useEffect(() => {
    const host = hostRef.current;
    const scroller = scrollRef.current;
    if (!host || !scroller) {
      return undefined;
    }
    const allowInteraction = initialInteractive.current;
    const instance = new alphaTab.AlphaTabApi(host, {
      core: {
        fontDirectory: assetUrl('font/'),
        logLevel: alphaTab.LogLevel.Warning,
      },
      display: {
        // Chosen per track before every render (see the renderScore effect).
        staveProfile: alphaTab.StaveProfile.Tab,
        layoutMode: alphaTab.LayoutMode.Page,
        scale: initialScale,
      },
      notation: {
        rhythmMode: alphaTab.TabRhythmMode.ShowWithBars,
      },
      player: {
        // The synth, or the song's recording once the page gives the score a backing track.
        playerMode: alphaTab.PlayerMode.EnabledAutomatic,
        soundFont: assetUrl('soundfont/sonivox.sf2'),
        enableCursor: true,
        enableAnimatedBeatCursor: true,
        enableSeekToClick: allowInteraction,
        enablePlaybackRangeSelection: allowInteraction,
        resetPlaybackRangeOnClick: allowInteraction,
        scrollElement: scroller,
        scrollMode: alphaTab.ScrollMode.Continuous,
        scrollOffsetY: -32,
      },
    });
    if (variant === 'page') {
      instance.customScrollHandler = createSecondRowScrollHandler(instance);
    }

    const unsubscribe: Array<() => void> = [
      instance.renderStarted.on(() => setRendering(true)),
      instance.renderFinished.on(() => {
        setRendering(false);
        setHasRendered(true);
        callbacks.current.onRenderFinished?.();
      }),
      instance.soundFontLoad.on((e) => {
        setSoundProgress(e.total > 0 ? Math.min(1, e.loaded / e.total) : null);
      }),
      instance.soundFontLoaded.on(() => setSoundLoaded(true)),
      instance.playerReady.on(() => callbacks.current.onPlayerReadyChange?.(true)),
      instance.midiLoad.on(() =>
        callbacks.current.onPlayerReadyChange?.(instance.isReadyForPlayback)
      ),
      instance.midiLoaded.on(() => {
        callbacks.current.onMidiLoaded?.();
        callbacks.current.onPlayerReadyChange?.(instance.isReadyForPlayback);
      }),
      instance.playbackRangeChanged.on((e) => {
        const r = e.playbackRange;
        callbacks.current.onPlaybackRangeChange?.(
          r ? { startTick: r.startTick, endTick: r.endTick } : null
        );
      }),
      instance.error.on((e) => {
        setError(e.message || 'alphaTab failed to render or play this song.');
      }),
    ];

    setApi(instance);
    callbacks.current.onApiChange?.(instance);

    return () => {
      for (const off of unsubscribe) {
        off();
      }
      callbacks.current.onPlayerReadyChange?.(false);
      callbacks.current.onApiChange?.(null);
      setApi(null);
      instance.destroy();
    };
    // The api lives for the lifetime of the component; score/track/scale changes are applied
    // by the effects below instead of re-creating it.
  }, []);

  useEffect(() => {
    if (!api) {
      return;
    }
    setError(null);
    setRendering(true);
    // Tab for stringed staves; a part without strings would be a blank sheet in the Tab profile.
    const profile = staveProfileForTrack(score.tracks[trackIndex]);
    if (api.settings.display.staveProfile !== profile) {
      api.settings.display.staveProfile = profile;
      api.updateSettings();
    }
    api.renderScore(score, [trackIndex]);
  }, [api, score, trackIndex]);

  useEffect(() => {
    if (!api || scale == null || api.settings.display.scale === scale) {
      return;
    }
    api.settings.display.scale = scale;
    api.updateSettings();
    api.render();
  }, [api, scale]);

  useEffect(() => {
    if (!api) {
      return;
    }
    // Read live by alphaTab's mouse handlers, no re-render needed.
    api.settings.player.enableSeekToClick = interactive;
    api.settings.player.enablePlaybackRangeSelection = interactive;
    api.settings.player.resetPlaybackRangeOnClick = interactive;
  }, [api, interactive]);

  const compact = variant === 'compact';
  const soundLabel =
    soundProgress != null
      ? `Loading sounds… ${Math.round(soundProgress * 100)}%`
      : 'Loading sounds…';

  const pill =
    'flex items-center gap-1.5 rounded-full border border-separator bg-content px-3 py-1 text-callout text-secondary shadow-popover';

  return (
    <div className={cn('relative h-full min-h-0', className)}>
      <div
        ref={scrollRef}
        className="rs-alphatab absolute inset-0 overflow-auto overscroll-contain"
      >
        <div className={compact ? 'mx-auto p-2' : 'mx-auto max-w-[1180px] px-8 py-6'}>
          <div
            className={
              compact
                ? 'paper-scope rounded-control bg-paper px-2 py-3 shadow-raised'
                : 'paper-scope min-h-[60vh] rounded-card bg-paper px-6 py-6 shadow-raised'
            }
          >
            <div className="relative">
              <div ref={hostRef} />
              {overlay}
            </div>
          </div>
        </div>
      </div>

      {!hasRendered && !error ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className={pill} role="status">
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden />
            Rendering tab…
          </div>
        </div>
      ) : null}

      <div className="pointer-events-none absolute right-3 top-3 z-10 flex flex-col items-end gap-2">
        {!soundLoaded && !error ? (
          <div className={pill} role="status">
            <Volume2 className="size-3.5" aria-hidden />
            <span className="tabular">{soundLabel}</span>
          </div>
        ) : null}
        {rendering && hasRendered ? (
          <div className={pill} role="status">
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden />
            Updating…
          </div>
        ) : null}
        {error ? (
          <div
            role="alert"
            className="pointer-events-auto flex max-w-sm items-start gap-2 rounded-card border border-separator bg-content px-3 py-2 text-callout text-label shadow-popover"
          >
            <TriangleAlert className="mt-px size-3.5 shrink-0 text-red-text" aria-hidden />
            <span>{error}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
};

export const AlphaTabView = memo(AlphaTabViewImpl);
AlphaTabView.displayName = 'AlphaTabView';
