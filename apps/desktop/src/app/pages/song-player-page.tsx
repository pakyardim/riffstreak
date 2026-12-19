import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as alphaTab from '@coderline/alphatab';
import {
  barRangeToTickRange,
  buildReference,
  transposeReference,
  DEFAULT_MATCH_OPTIONS,
  importSongFile,
  SongImportError,
  summarizeScore,
  tickRangeToBarRange,
  tickToMs,
  warpReference,
} from '@riffstreak/practice-engine';
import { Badge, EmptyState, IconButton, MacButton, Toolbar } from '@riffstreak/ui-shared';
import {
  ChevronLeft,
  CloudOff,
  FileMusic,
  Info,
  LoaderCircle,
  PanelRight,
  RefreshCw,
  TriangleAlert,
} from 'lucide-react';
import { ApiError, songsApi } from '../api/songs-api';
import { useAudioInputControls } from '../audio/audio-input-context';
import { useNavigation } from '../navigation';
import { AlphaTabView } from '../practice/alphatab-view';
import { LiveHud } from '../practice/live-hud';
import { NoteOverlay } from '../practice/note-overlay';
import { PassReviewBar } from '../practice/pass-review-bar';
import { resultsForPass, summarizePasses } from '../practice/pass-stats';
import { PracticeToolbar } from '../practice/practice-toolbar';
import {
  allowedSettingsPatch,
  effectiveBackingSource,
  effectivePartVolume,
  effectivePlayback,
  FORMAT_LABELS,
  formatDuration,
  hasTablature,
  isEchoOfAppliedRange,
  isTypingTarget,
  orderTracksForPractice,
  recordingInactiveReason,
  resolveLoopRange,
  resolvePracticeSettings,
  sameSettings,
  toSongPracticeSettings,
  takeBackingMode,
} from '../practice/practice-utils';
import {
  type BackingPasses,
  renderBacking,
  type TakeBacking,
} from '../practice/recording/backing-render';
import {
  type RecordingInput,
  recordingInputOf,
  recordingName,
  type RecordingMix,
  takeInfoFromReport,
} from '../practice/recording/recording-api';
import { RecordingIndicator } from '../practice/recording/recording-indicator';
import { readTakeRecordingEnabled } from '../practice/recording/recording-settings';
import { type BackingRenderer, useTakeRecording } from '../practice/recording/use-take-recording';
import { resolveStartTick } from '../practice/session-helpers';
import { SessionReportPanel } from '../practice/session-report';
import {
  countInPlan,
  playCountIn,
  RECORDING_AUDIO_START,
  RECORDING_CLOCK_OPTIONS,
} from '../practice/song-audio/count-in';
import { RecordingPanel } from '../practice/song-audio/recording-panel';
import {
  recordingFileFor,
  songAudioApi,
  type SongAudioFile,
} from '../practice/song-audio/song-audio-api';
import { useRecordingBacking } from '../practice/song-audio/use-recording-backing';
import { useSongRecording } from '../practice/song-audio/use-song-recording';
import { NoticeBar } from '../practice/ui/notice-bar';
import { useAlphaTabPlayback } from '../practice/use-alphatab-playback';
import { usePracticeSession } from '../practice/use-practice-session';
import type { SongDto } from '../api/songs-api';
import type { AlphaTabApi } from '../practice/alphatab-view';
import type { LoopSelection, ResolvedPracticeSettings } from '../practice/practice-utils';
import type { PracticeTarget } from '../practice/session-report';
import type {
  ReferenceTrack,
  SongFormat,
  SongSummary,
  TickRange,
} from '@riffstreak/practice-engine';

interface LoadedSong {
  song: SongDto;
  score: alphaTab.model.Score;
  format: SongFormat;
  summary: SongSummary;
  warnings: string[];
}

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; kind: 'api' | 'import' | 'not-found'; message: string }
  | { status: 'ready'; data: LoadedSong };

const SETTINGS_SAVE_DEBOUNCE_MS = 800;

async function loadSong(songId: string): Promise<LoadedSong> {
  const [song, bytes] = await Promise.all([songsApi.get(songId), songsApi.getFile(songId)]);
  // Let the loading state paint before the (synchronous) import.
  await new Promise((resolve) => setTimeout(resolve, 0));
  const imported = importSongFile(bytes, song.fileName);
  const summary = summarizeScore(imported.score, imported.format);
  return {
    song,
    score: imported.score,
    format: imported.format,
    summary,
    warnings: imported.warnings,
  };
}

const INSPECTOR_STORAGE_KEY = 'riffstreak.player.inspector';

function readInspectorOpen(): boolean {
  try {
    return window.localStorage.getItem(INSPECTOR_STORAGE_KEY) !== 'closed';
  } catch {
    return true;
  }
}

function writeInspectorOpen(open: boolean): void {
  try {
    window.localStorage.setItem(INSPECTOR_STORAGE_KEY, open ? 'open' : 'closed');
  } catch {
    // Per-viewer convenience only.
  }
}

/** Full-height page column: toolbar first, then a centred state in the scroll area. */
const StatePage: React.FC<{ back: React.ReactNode; title?: string; children: React.ReactNode }> = ({
  back,
  title,
  children,
}) => (
  <div className="flex h-full min-h-0 flex-1 flex-col bg-window">
    <Toolbar leading={back} title={title} />
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-8">
      {children}
    </div>
  </div>
);

export const SongPlayerPage: React.FC<{
  songId: string;
  /** The page is on screen. Open songs stay mounted while hidden (see app.tsx). */
  active?: boolean;
}> = ({ songId, active = true }) => {
  const { navigate, setSongTitle } = useNavigation();
  const [load, setLoad] = useState<LoadState>({ status: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoad({ status: 'loading' });
    loadSong(songId)
      .then((data) => {
        if (!cancelled) {
          setLoad({ status: 'ready', data });
          setSongTitle(songId, data.song.title);
        }
      })
      .catch((e: unknown) => {
        if (cancelled) {
          return;
        }
        if (e instanceof SongImportError) {
          setLoad({ status: 'error', kind: 'import', message: e.message });
        } else if (e instanceof ApiError && e.status === 404) {
          setLoad({ status: 'error', kind: 'not-found', message: 'This song no longer exists.' });
        } else if (e instanceof ApiError) {
          setLoad({ status: 'error', kind: 'api', message: e.message });
        } else {
          setLoad({
            status: 'error',
            kind: 'import',
            message: e instanceof Error ? e.message : 'The song could not be opened.',
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [songId, reloadKey, setSongTitle]);

  const back = (
    <IconButton
      label="Back to Library"
      icon={<ChevronLeft />}
      onClick={() => navigate({ name: 'library' })}
    />
  );

  if (load.status === 'loading') {
    return (
      <StatePage back={back} title="Opening song…">
        <EmptyState
          icon={<LoaderCircle className="animate-spin" />}
          title="Opening song…"
          message="Downloading and reading the file."
        />
      </StatePage>
    );
  }

  if (load.status === 'error') {
    return (
      <StatePage back={back}>
        <EmptyState
          icon={load.kind === 'api' ? <CloudOff /> : <TriangleAlert />}
          title={load.kind === 'import' ? 'This file could not be read' : 'Could not open the song'}
          message={load.message}
          action={
            <>
              <MacButton onClick={() => navigate({ name: 'library' })}>Back to Library</MacButton>
              {load.kind === 'api' ? (
                <MacButton
                  variant="prominent"
                  icon={<RefreshCw />}
                  onClick={() => setReloadKey((k) => k + 1)}
                >
                  Retry
                </MacButton>
              ) : null}
            </>
          }
        />
      </StatePage>
    );
  }

  return <SongPlayer key={load.data.song.id} data={load.data} back={back} active={active} />;
};

const SongPlayer: React.FC<{ data: LoadedSong; back: React.ReactNode; active: boolean }> = ({
  data,
  back,
  active,
}) => {
  const { song, score, summary, warnings } = data;
  const { navigate } = useNavigation();
  // Level-free controls: the meter reads the level itself, so this page does not re-render 10x/s.
  const audio = useAudioInputControls();

  const [settings, setSettings] = useState<ResolvedPracticeSettings>(() =>
    resolvePracticeSettings(song.settings, summary)
  );
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const updateSettings = useCallback((patch: Partial<ResolvedPracticeSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      return sameSettings(prev, next) ? prev : next;
    });
  }, []);

  // Persist per-song choices (debounced); flush on leave.
  const savedRef = useRef(settings);
  const saveTimer = useRef<number | null>(null);
  useEffect(() => {
    if (sameSettings(savedRef.current, settings)) {
      return undefined;
    }
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null;
      savedRef.current = settings;
      songsApi
        .update(song.id, { settings: toSongPracticeSettings(settings) })
        .catch((e: unknown) => {
          console.warn('[practice] could not save song settings', e);
        });
    }, SETTINGS_SAVE_DEBOUNCE_MS);
    return () => {
      if (saveTimer.current != null) {
        window.clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
    };
  }, [settings, song.id]);
  useEffect(
    () => () => {
      const latest = settingsRef.current;
      if (!sameSettings(savedRef.current, latest)) {
        songsApi
          .update(song.id, { settings: toSongPracticeSettings(latest) })
          .catch((e: unknown) => {
            console.warn('[practice] could not save song settings', e);
          });
      }
    },
    [song.id]
  );

  const playable = useMemo(() => orderTracksForPractice(summary.tracks), [summary.tracks]);

  const referenceState = useMemo((): { ref: ReferenceTrack | null; error: string | null } => {
    try {
      // The input hears the guitar's own pitch, also when Logic Pro retunes what the player hears.
      const ref = transposeReference(
        buildReference(score, settings.trackIndex),
        settings.tuningOffset
      );
      return {
        ref,
        error:
          ref.events.length === 0
            ? 'The selected track has no notes to play. Pick another part.'
            : null,
      };
    } catch (e) {
      return { ref: null, error: e instanceof Error ? e.message : 'Could not prepare this track.' };
    }
  }, [score, settings.trackIndex, settings.tuningOffset]);
  const reference = referenceState.ref;
  const referenceRef = useRef(reference);
  referenceRef.current = reference;

  // The section the user dragged across the tab, kept exactly as alphaTab made it. Bars typed in
  // the toolbar or picked from a suggestion clear it and go through the engine's bar mapping.
  const [selection, setSelection] = useState<LoopSelection | null>(null);
  const range = useMemo((): TickRange | null => {
    if (!reference) {
      return null;
    }
    try {
      return resolveLoopRange(settings.loopBars, selection, (first, last) =>
        barRangeToTickRange(reference, first, last)
      );
    } catch {
      return null;
    }
  }, [reference, settings.loopBars, selection]);
  const rangeRef = useRef(range);
  rangeRef.current = range;

  const [api, setApi] = useState<AlphaTabApi | null>(null);
  const [playerReady, setPlayerReady] = useState(false);
  const [midiVersion, setMidiVersion] = useState(0);
  const [listening, setListening] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(readInspectorOpen);
  const toggleInspector = useCallback(() => {
    setInspectorOpen((open) => {
      writeInspectorOpen(!open);
      return !open;
    });
  }, []);

  // The song's recording (Inspector > Recording) plays in place of the synth when picked: the
  // file follows the backing mode, and the reference follows the recording's timing.
  const songRecording = useSongRecording(song.id, api, score);
  const recordingInfo = songRecording.status === 'ready' ? songRecording.info : null;
  const source = effectiveBackingSource(settings, recordingInfo != null);
  const playback = effectivePlayback(settings, { listening });
  const partVolume = effectivePartVolume(settings, { listening });
  // The recording's guitar level is a file of its own (made in a moment): the slider's last value.
  const [recordingPartVolume, setRecordingPartVolume] = useState(partVolume);
  useEffect(() => {
    const timer = setTimeout(() => setRecordingPartVolume(partVolume), 250);
    return () => clearTimeout(timer);
  }, [partVolume]);
  const recordingFile =
    source === 'recording' ? recordingFileFor(playback.backing, recordingPartVolume) : null;
  const recordingPreload = useMemo(
    (): SongAudioFile[] => (source === 'recording' ? ['original'] : []),
    [source]
  );
  const recordingBacking = useRecordingBacking({
    api,
    score,
    songId: song.id,
    info: recordingInfo,
    file: recordingFile,
    preload: recordingPreload,
    volume: settings.backingVolume,
  });
  const recordingPlays = recordingBacking.active;
  const recordingPlaysRef = useRef(recordingPlays);
  recordingPlaysRef.current = recordingPlays;
  const recordingFileRef = useRef(recordingFile);
  recordingFileRef.current = recordingFile;
  const recordingSyncPoints = recordingBacking.syncPoints;
  const practiceReference = useMemo(
    () =>
      reference && recordingSyncPoints ? warpReference(reference, recordingSyncPoints) : reference,
    [reference, recordingSyncPoints]
  );
  const practiceReferenceRef = useRef(practiceReference);
  practiceReferenceRef.current = practiceReference;
  // The recording's player has no count-in: one bar of clicks at the recording's tempo.
  const recordingCountIn = useCallback((startTick: number, signal: AbortSignal) => {
    const ref = practiceReferenceRef.current;
    const plan = ref ? countInPlan(ref, startTick, settingsRef.current.speed) : null;
    return plan ? playCountIn(plan, signal) : Promise.resolve(true);
  }, []);

  // Free mode aligns one take of the section, so its click never loops.
  const looping = settings.loopEnabled && settings.mode === 'realtime';
  const session = usePracticeSession({
    songId: song.id,
    reference: practiceReference,
    api,
    playerReady,
    mode: settings.mode,
    speed: settings.speed,
    range,
    looping,
    freeModePlayback: settings.metronome,
    countIn: recordingPlays && settings.countIn ? recordingCountIn : null,
    clockOptions: recordingPlays ? RECORDING_CLOCK_OPTIONS : undefined,
    audioStart: recordingPlays ? RECORDING_AUDIO_START : undefined,
  });
  const sessionActiveRef = useRef(session.isActive);
  sessionActiveRef.current = session.isActive;

  useAlphaTabPlayback({
    api,
    score,
    playerReady,
    midiVersion,
    trackIndex: settings.trackIndex,
    backing: playback.backing,
    backingVolume: settings.backingVolume,
    partVolume,
    metronome: playback.metronome,
    countIn: settings.countIn && !listening,
    speed: settings.speed,
    range,
    looping: looping || (listening && settings.loopEnabled),
    recording: recordingPlays,
  });

  // alphaTab selection (drag across the tab) -> loop section. The selection itself is practised;
  // its bars are only shown and saved.
  const handleRangeChange = useCallback(
    (r: TickRange | null) => {
      const ref = referenceRef.current;
      if (!ref || sessionActiveRef.current) {
        return;
      }
      if (!r) {
        setSelection(null);
        if (settingsRef.current.loopBars) {
          updateSettings({ loopBars: null });
        }
        return;
      }
      // alphaTab reporting back a range this page applied (bar inputs, suggestions, MIDI reload).
      if (isEchoOfAppliedRange(r, rangeRef.current)) {
        return;
      }
      try {
        const tb = tickRangeToBarRange(ref, r);
        const bars: [number, number] = [tb[0], tb[1]];
        setSelection({ range: { startTick: r.startTick, endTick: r.endTick }, bars });
        updateSettings({ loopBars: bars });
      } catch (e) {
        console.warn('[practice] could not map selection to bars', e);
      }
    },
    [updateSettings]
  );

  // Toolbar changes: explicit bars replace a drag selection; speed is locked while a take starts.
  const sessionStatusRef = useRef(session.status);
  sessionStatusRef.current = session.status;
  const handleToolbarChange = useCallback(
    (patch: Partial<ResolvedPracticeSettings>) => {
      const allowed = allowedSettingsPatch(patch, sessionStatusRef.current);
      if ('loopBars' in allowed) {
        setSelection(null);
      }
      updateSettings(allowed);
    },
    [updateSettings]
  );

  // "Listen" = plain playback of the full mix, nothing judged.
  useEffect(() => {
    if (!api || !listening) {
      return undefined;
    }
    // The emitter fires once on subscription with the current (still paused) state: skip it.
    let registering = true;
    const off = api.playerStateChanged.on((e) => {
      if (!registering && e.state === alphaTab.synth.PlayerState.Paused) {
        setListening(false);
      }
    });
    registering = false;
    return off;
  }, [api, listening]);

  const toggleListen = useCallback(() => {
    if (!api) {
      return;
    }
    if (listening) {
      api.stop();
      setListening(false);
      return;
    }
    if (sessionActiveRef.current || !playerReady) {
      return;
    }
    setListening(true);
    // Let the mix effect unmute the tracks first.
    window.setTimeout(() => {
      if (!api.play()) {
        setListening(false);
      }
    }, 30);
  }, [api, listening, playerReady]);

  const {
    start: startTake,
    stop: stopTake,
    cancel: cancelTake,
    restart: restartTake,
    dismissReport,
    isActive,
    status: sessionStatus,
  } = session;
  const hasReport = session.report != null;
  const startSession = useCallback(() => {
    if (listening && api) {
      api.stop();
      setListening(false);
    }
    setBannerDismissed(false);
    void startTake();
  }, [api, listening, startTake]);

  // Leaving this song (another tab or page): stop the music. A running take is stopped and
  // scored; its report waits here until the song is shown again.
  useEffect(() => {
    if (active) {
      return;
    }
    if (listening && api) {
      api.stop();
      setListening(false);
    }
    if (isActive && sessionStatus !== 'finishing') {
      stopTake();
    }
  }, [active, listening, api, isActive, sessionStatus, stopTake]);

  const restartSession = useCallback(() => {
    setBannerDismissed(false);
    restartTake();
  }, [restartTake]);

  // Keyboard: Space = start/stop, R = restart (throw the take away), Esc = discard, L = loop.
  useEffect(() => {
    if (!active) {
      // Hidden song tab: its shortcuts must not act on the page on screen.
      return undefined;
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target) || hasReport) {
        return;
      }
      if (e.key === 'r' || e.key === 'R') {
        if (isActive || !listening) {
          e.preventDefault();
          restartSession();
        }
      } else if (e.key === 'Escape') {
        if (isActive) {
          e.preventDefault();
          cancelTake();
        }
      } else if (e.code === 'Space') {
        e.preventDefault();
        if (isActive) {
          if (sessionStatus !== 'finishing') {
            stopTake();
          }
        } else if (listening) {
          toggleListen();
        } else {
          startSession();
        }
      } else if (e.key === 'm' || e.key === 'M') {
        const s = settingsRef.current;
        // Same rules as the toolbar button (locked during a free take / with "Metronome Only").
        const locked =
          s.mode === 'free' ? isActive : s.backing === 'none' || recordingPlaysRef.current;
        if (!locked) {
          updateSettings({ metronome: !s.metronome });
        }
      } else if (e.key === 'l' || e.key === 'L') {
        if (!(isActive && settingsRef.current.mode === 'free')) {
          updateSettings({ loopEnabled: !settingsRef.current.loopEnabled });
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    active,
    hasReport,
    isActive,
    sessionStatus,
    listening,
    startSession,
    stopTake,
    cancelTake,
    restartSession,
    toggleListen,
    updateSettings,
  ]);

  const onPractice = useCallback(
    (target: PracticeTarget) => {
      const patch: Partial<ResolvedPracticeSettings> = {};
      if (target.barRange) {
        setSelection(null);
        patch.loopBars = [target.barRange[0], target.barRange[1]];
        patch.loopEnabled = settingsRef.current.mode === 'realtime';
      }
      if (target.speed != null) {
        patch.speed = target.speed;
      }
      updateSettings(patch);
      dismissReport();
    },
    [dismissReport, updateSettings]
  );

  const handleMidiLoaded = useCallback(() => setMidiVersion((v) => v + 1), []);
  const openSettings = useCallback(() => navigate({ name: 'settings' }), [navigate]);
  const followerBeatId =
    settings.mode === 'free' && session.isActive ? (session.followerEvent?.beatId ?? null) : null;
  const { resultsByBeat, resultsVersion } = session;

  // Each take is recorded (Settings > Take Recording): Logic Pro, or this page's audio input
  // while Logic Pro is closed. The report can keep it.
  const audioRef = useRef(audio);
  audioRef.current = audio;
  const takeInput = useCallback((): RecordingInput => recordingInputOf(audioRef.current), []);
  // The recording holds what RiffStreak played, metronome included: each take's backing is
  // rendered again without it, from what the take plays (read when the take starts). The take
  // keeps the song without its own part, even when that part played (quietly) under yours: the
  // render of what played only places the backing in the recording.
  const takeBacking = useCallback((): BackingRenderer | null => {
    const ref = practiceReferenceRef.current;
    if (!api || !ref) {
      return null;
    }
    const s = settingsRef.current;
    const played = effectivePlayback(s, { listening: false });
    const kept = takeBackingMode(played.backing);
    if (kept === 'none') {
      return () => Promise.resolve(null);
    }
    const startTick = resolveStartTick(api.tickPosition, ref, range);
    const endTick = range?.endTick ?? ref.totalTicks;
    const looped = s.loopEnabled && s.mode === 'realtime';
    const file = recordingFileRef.current;
    if (recordingPlaysRef.current && file) {
      const keptFile = recordingFileFor(kept);
      if (!keptFile) {
        return () => Promise.resolve(null);
      }
      // The recording has no metronome: only the page's count-in clicks are to be taken out.
      if (keptFile === file && !s.countIn) {
        return null;
      }
      const startMs = tickToMs(ref.tempoMap, startTick);
      const endMs = tickToMs(ref.tempoMap, endTick);
      const cut = async (which: SongAudioFile, sampleRate: number): Promise<BackingPasses> => {
        const bytes = await songAudioApi.segment(
          song.id,
          which,
          startMs,
          endMs,
          s.speed,
          sampleRate
        );
        const first = new Int16Array(bytes, 0, bytes.byteLength >> 1);
        return { first, looped: looped ? first : null };
      };
      return async (sampleRate) => {
        const backing = await cut(keptFile, sampleRate);
        return keptFile === file ? backing : { ...backing, played: await cut(file, sampleRate) };
      };
    }
    const take: TakeBacking = {
      trackIndex: s.trackIndex,
      backing: kept,
      backingVolume: s.backingVolume,
      speed: s.speed,
      startTick,
      endTick,
      looping: looped,
    };
    if (kept === played.backing) {
      return (sampleRate) => renderBacking(api, score, take, sampleRate);
    }
    const heard: TakeBacking = {
      ...take,
      backing: played.backing,
      partVolume: effectivePartVolume(s, { listening: false }),
    };
    return async (sampleRate) => {
      const backing = await renderBacking(api, score, take, sampleRate);
      return { ...backing, played: await renderBacking(api, score, heard, sampleRate) };
    };
  }, [api, score, range, song.id]);
  const takeRecording = useTakeRecording(
    session.status,
    readTakeRecordingEnabled,
    takeInput,
    takeBacking
  );
  const { keep: keepTakeAudio, live: liveRecording } = takeRecording;
  // Stable element, so the memoized toolbar only re-renders when the lamp changes.
  const recordingLamp = useMemo(() => <RecordingIndicator live={liveRecording} />, [liveRecording]);
  const artist = song.artist || summary.artist || null;

  // Loop takes: one pass of the report shown on the tab (the report is hidden meanwhile).
  const report = session.report;
  const saveTakeAudio = useCallback(
    (mix: RecordingMix) => {
      if (report) {
        keepTakeAudio(
          recordingName(song.title, report.startedAt),
          takeInfoFromReport(report, { id: song.id, title: song.title, artist }),
          mix
        );
      }
    },
    [report, keepTakeAudio, song.id, song.title, artist]
  );
  const [reviewPass, setReviewPass] = useState<number | null>(null);
  useEffect(() => setReviewPass(null), [report]);
  const reviewPasses = useMemo(
    () => (report ? summarizePasses(report.results).passes : []),
    [report]
  );
  const reviewResults = useMemo(
    () =>
      report && reviewPass != null ? report.results.filter((r) => r.pass === reviewPass) : null,
    [report, reviewPass]
  );
  const reviewByBeat = useMemo(
    () => (report && reviewPass != null ? resultsForPass(report.results, reviewPass) : null),
    [report, reviewPass]
  );
  const reviewing = reviewByBeat != null && active;
  useEffect(() => {
    if (!reviewing || reviewPass == null) {
      return undefined;
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target)) {
        return;
      }
      const at = reviewPasses.findIndex((p) => p.pass === reviewPass);
      if (e.key === 'Escape') {
        e.preventDefault();
        setReviewPass(null);
      } else if (e.key === 'ArrowLeft' && at > 0) {
        e.preventDefault();
        setReviewPass(reviewPasses[at - 1].pass);
      } else if (e.key === 'ArrowRight' && at >= 0 && at < reviewPasses.length - 1) {
        e.preventDefault();
        setReviewPass(reviewPasses[at + 1].pass);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [reviewing, reviewPass, reviewPasses]);

  const overlay = useMemo(
    () => (
      <NoteOverlay
        api={api}
        score={score}
        resultsByBeat={reviewByBeat ?? resultsByBeat}
        resultsVersion={resultsVersion}
        followerBeatId={followerBeatId}
      />
    ),
    [api, score, reviewByBeat, resultsByBeat, resultsVersion, followerBeatId]
  );

  let startBlockedReason: string | null = null;
  if (referenceState.error) {
    startBlockedReason = referenceState.error;
  } else if (!api) {
    startBlockedReason = 'Rendering the tab…';
  } else if (source === 'recording' && recordingBacking.loading) {
    startBlockedReason = 'Loading the recording…';
  } else if (!playerReady && (settings.mode === 'realtime' || settings.metronome)) {
    startBlockedReason = 'Loading sounds…';
  }

  const followerBarNumber =
    session.followerEvent && reference
      ? (reference.bars[session.followerEvent.playbackBarIndex]?.barNumber ?? null)
      : null;
  const selectedTrack = summary.tracks.find((t) => t.index === settings.trackIndex);
  const trackName = selectedTrack?.name || `Track ${settings.trackIndex + 1}`;
  const selectedHasNoTab = selectedTrack != null && !hasTablature(selectedTrack);
  const banner =
    session.error ??
    session.notice ??
    (session.attemptSaveState === 'error' && !session.report && session.attemptError
      ? `Attempt not saved: ${session.attemptError}`
      : null);

  const subtitle = [
    artist,
    FORMAT_LABELS[data.format],
    `${summary.barCount} bars`,
    formatDuration(summary.durationMs),
  ]
    .filter(Boolean)
    .join(' · ');

  if (playable.length === 0) {
    return (
      <StatePage back={back} title={song.title}>
        <EmptyState
          icon={<FileMusic />}
          title="No guitar part in this song"
          message="The file only contains drum tracks or empty tracks. Export the song again including the guitar track (MIDI or Guitar Pro)."
        />
      </StatePage>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-window">
      <Toolbar
        leading={back}
        title={song.title}
        subtitle={subtitle}
        trailing={
          <>
            {warnings.length > 0 ? (
              <span title={warnings.join('\n')}>
                <Badge tone="yellow" icon={<Info />}>
                  {warnings.length} import note{warnings.length === 1 ? '' : 's'}
                </Badge>
              </span>
            ) : null}
            <IconButton
              label="Inspector"
              tooltip={inspectorOpen ? 'Hide inspector' : 'Show inspector'}
              icon={<PanelRight />}
              active={inspectorOpen}
              onClick={toggleInspector}
            />
          </>
        }
      />

      <PracticeToolbar
        settings={settings}
        onChange={handleToolbarChange}
        tracks={summary.tracks}
        barCount={summary.barCount}
        status={session.status}
        startBlockedReason={startBlockedReason}
        onStart={startSession}
        onStop={stopTake}
        onRestart={restartSession}
        onCancel={cancelTake}
        listening={listening}
        onToggleListen={toggleListen}
        latencyMs={audio.settings.latencyOffsetMs}
        onOpenSettings={openSettings}
        api={api}
        score={score}
        liveAccuracyPct={
          settings.mode === 'realtime' && session.liveStats.judged > 0
            ? session.liveStats.accuracyPct
            : null
        }
        followerBarNumber={followerBarNumber}
        lcdAccessory={recordingLamp}
        recordingPlays={recordingPlays}
        backingLocked={
          recordingInfo != null &&
          settings.backingSource === 'recording' &&
          (session.isActive || listening)
        }
      />

      {banner && !bannerDismissed ? (
        <NoticeBar
          tone={session.error ? 'red' : 'yellow'}
          icon={<TriangleAlert />}
          onDismiss={() => setBannerDismissed(true)}
        >
          {banner}
        </NoticeBar>
      ) : null}
      {referenceState.error ? (
        <NoticeBar tone="yellow" icon={<TriangleAlert />}>
          {referenceState.error}
        </NoticeBar>
      ) : null}
      {selectedHasNoTab && !referenceState.error ? (
        <NoticeBar tone="neutral" icon={<Info />}>
          This part has no tablature in the file (no string tuning), so it is shown as standard
          notation. Your notes are still judged by pitch.
        </NoticeBar>
      ) : null}

      {reviewing && reviewPass != null && reviewResults ? (
        <PassReviewBar
          passes={reviewPasses}
          pass={reviewPass}
          results={reviewResults}
          onPassChange={setReviewPass}
          onBack={() => setReviewPass(null)}
        />
      ) : null}

      <div className="flex min-h-0 flex-1">
        <section className="relative min-h-0 min-w-0 flex-1" aria-label={`${trackName} tablature`}>
          <AlphaTabView
            score={score}
            trackIndex={settings.trackIndex}
            interactive={!session.isActive}
            onApiChange={setApi}
            onPlayerReadyChange={setPlayerReady}
            onMidiLoaded={handleMidiLoaded}
            onPlaybackRangeChange={handleRangeChange}
            overlay={overlay}
          />
        </section>
        {inspectorOpen ? (
          <aside
            aria-label="Inspector"
            className="w-[288px] shrink-0 overflow-y-auto border-l border-separator bg-window"
          >
            <LiveHud
              mode={settings.mode}
              status={session.status}
              stats={session.liveStats}
              lastResult={session.lastResult}
              pass={session.pass}
              looping={looping}
              countIn={settings.countIn}
              detectedCount={session.detectedCount}
              followerBarNumber={followerBarNumber}
              audioStatus={audio.status}
              audioError={audio.error}
              analysisActive={session.analysisActive}
              sourceKind={audio.settings.sourceKind}
              backingAudible={settings.mode === 'realtime' && playback.backing !== 'none'}
              hitWindowMs={DEFAULT_MATCH_OPTIONS.hitWindowMs}
              goodWindowMs={DEFAULT_MATCH_OPTIONS.goodWindowMs}
              onStartAudio={() => {
                audio
                  .start()
                  .catch((e: unknown) => console.warn('[practice] audio start failed', e));
              }}
            />
            <RecordingPanel
              recording={songRecording}
              song={{ title: song.title, artist, durationMs: summary.durationMs }}
              enabled={settings.backingSource === 'recording'}
              onEnabledChange={(on) => updateSettings({ backingSource: on ? 'recording' : 'tab' })}
              inactiveReason={recordingInactiveReason(settings)}
              busy={session.isActive || listening}
              canPrepare={api != null}
              loadingFile={recordingBacking.loading}
              playError={recordingBacking.error}
            />
          </aside>
        ) : null}
      </div>

      {session.report && active && !reviewing ? (
        <SessionReportPanel
          report={session.report}
          songId={song.id}
          songTitle={song.title}
          artist={artist}
          unsaved={session.reportUnsaved}
          attemptSaveState={session.attemptSaveState}
          attemptError={session.attemptError}
          onRetrySave={session.retrySaveAttempt}
          onSave={session.saveReport}
          onTryAgain={restartSession}
          onClose={dismissReport}
          onPractice={onPractice}
          onReviewPass={reviewPasses.length > 1 ? setReviewPass : undefined}
          onCalibrate={openSettings}
          takeAudio={takeRecording.lastTake}
          onSaveAudio={saveTakeAudio}
          onRevealAudio={takeRecording.reveal}
        />
      ) : null}
    </div>
  );
};
