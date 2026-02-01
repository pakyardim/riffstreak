import React, {
  createContext,
  useContext,
  useState,
  useRef,
  useEffect,
  type ReactNode,
} from 'react';
import { invoke } from '@tauri-apps/api/core';
import { AUDIO_WORKLET_CODE } from '../constants/audio-worklet';

interface SessionContextType {
  status: 'initializing' | 'listening' | 'sending' | 'error' | 'stopped';
  volumeDb: number;
  totalTimeMs: number;
  dailyTotalTimeMs: number;
  mediaStream: MediaStream | null;
  sessionId: string;
  startSession: () => void;
  stopSession: () => void;
  formatTime: (ms: number) => string;
}

const SessionContext = createContext<SessionContextType | undefined>(undefined);

export const SessionProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [status, setStatus] = useState<
    'initializing' | 'listening' | 'sending' | 'error' | 'stopped'
  >('initializing');
  const [volumeDb, setVolumeDb] = useState(-100);
  const [totalTimeMs, setTotalTimeMs] = useState(0);
  const [dailyTotalTimeMs, setDailyTotalTimeMs] = useState(0);
  const [sessionId, setSessionId] = useState(() => Math.random().toString(36).substring(7));

  const audioContextRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<AudioWorkletNode | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const lastUpdateRef = useRef(0);
  const audioAccumulatorRef = useRef<number[]>([]);

  const lastGuitarConfTimeRef = useRef(0);
  const lastActiveAudioTimeRef = useRef(Date.now());
  const isSessionActiveRef = useRef(true);

  const THRESHOLD_DB = -50;
  const GUITAR_CONFIDENCE_THRESHOLD = 0.5;
  const SILENCE_TIMEOUT_MS = 15000; // 15 seconds to allow for pauses in music
  const GUITAR_COOLDOWN_MS = 15000; // Count pauses as practice time

  useEffect(() => {
    fetch('http://localhost:3000/api/practice-sessions/today')
      .then((res) => res.json())
      .then((data) => {
        if (data && typeof data.totalSeconds === 'number') {
          setDailyTotalTimeMs(data.totalSeconds * 1000);
        }
      })
      .catch((err) => console.error('Failed to fetch daily total:', err));

    void startListening();

    const timerInterval = setInterval(() => {
      if (!isSessionActiveRef.current || status === 'stopped') return;

      const now = Date.now();

      if (now - lastActiveAudioTimeRef.current > SILENCE_TIMEOUT_MS) {
        if (totalTimeMs > 0) {
          void completeAndResetSession();
        }
        return;
      }

      if (now - lastGuitarConfTimeRef.current < GUITAR_COOLDOWN_MS) {
        setTotalTimeMs((prev) => prev + 100);
      }
    }, 100);

    return () => {
      clearInterval(timerInterval);
      cleanupAudio();
    };
  }, [totalTimeMs]);

  const startListening = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      lastActiveAudioTimeRef.current = Date.now();

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const audioContext = new (window.AudioContext || (window as any).webkitAudioContext)();
      audioContextRef.current = audioContext;

      // Load AudioWorklet
      const blob = new Blob([AUDIO_WORKLET_CODE], { type: 'application/javascript' });
      const workletUrl = URL.createObjectURL(blob);
      await audioContext.audioWorklet.addModule(workletUrl);
      URL.revokeObjectURL(workletUrl);

      const source = audioContext.createMediaStreamSource(stream);
      const processor = new AudioWorkletNode(audioContext, 'audio-processor');
      processorRef.current = processor;

      processor.port.onmessage = (e) => {
        if (!isSessionActiveRef.current) return;

        const inputData = e.data as Float32Array;
        const buffer = Array.from(inputData);

        // 1. Update UI (Visual Feedback) - Responsive
        // Calculate RMS and dB for just this chunk
        let sum = 0;
        for (let i = 0; i < inputData.length; i++) {
          sum += inputData[i] * inputData[i];
        }
        const rms = Math.sqrt(sum / inputData.length);
        const db = 20 * Math.log10(rms);

        const now = Date.now();
        if (now - lastUpdateRef.current > 100) {
          setVolumeDb(Math.max(-100, Math.round(db)));
          lastUpdateRef.current = now;
        }

        // 2. Accumulate Audio for ML Analysis
        // We want ~0.5s of audio for better classification (22050 samples at 44.1kHz)
        if (!audioAccumulatorRef.current) audioAccumulatorRef.current = [];
        audioAccumulatorRef.current.push(...buffer);

        const TARGET_SAMPLES = 22050; // ~0.5 seconds at 44.1kHz

        if (audioAccumulatorRef.current.length >= TARGET_SAMPLES) {
          const accumulatedBuffer = audioAccumulatorRef.current;
          audioAccumulatorRef.current = []; // Clear immediately to start next chunk

          if (db > THRESHOLD_DB) {
            lastActiveAudioTimeRef.current = now;
            setStatus('sending');

            // Check environment
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
              invoke('stream_audio_chunk', { buffer: accumulatedBuffer, sessionId })
                .then((response: unknown) => {
                  console.log(response);
                  const res = response as { is_guitar: boolean; confidence: number };
                  if (res && res.is_guitar && res.confidence > GUITAR_CONFIDENCE_THRESHOLD) {
                    lastGuitarConfTimeRef.current = Date.now();
                  }
                })
                .catch((err) => console.error('Failed to invoke stream_audio_chunk:', err));
            } else {
              // Browser mode - just log once or suppress
              // console.warn('Tauri invoke not available');
            }
          } else {
            setStatus('listening');
          }
        }
      };

      source.connect(processor);
      processor.connect(audioContext.destination);

      setStatus('listening');
      isSessionActiveRef.current = true;
    } catch (err) {
      console.error('Error accessing microphone:', err);
      setStatus('error');
    }
  };

  const completeAndResetSession = async () => {
    // Save current session
    const currentSessionId = sessionId;

    // Check if we timed out (no guitar for > 15s)
    // If so, we rollback the 15s "grace period" we added while waiting
    const timeSinceLastGuitar = Date.now() - lastGuitarConfTimeRef.current;
    let currentDuration = totalTimeMs;

    if (timeSinceLastGuitar >= GUITAR_COOLDOWN_MS) {
      currentDuration = Math.max(0, totalTimeMs - GUITAR_COOLDOWN_MS);
    }

    // Reset state for NEXT session
    const newSessionId = Math.random().toString(36).substring(7);
    setSessionId(newSessionId);
    setTotalTimeMs(0);
    // Optimistically update daily total to prevent visual drop
    setDailyTotalTimeMs((prev) => prev + currentDuration);

    lastGuitarConfTimeRef.current = 0;
    // We keep isSessionActiveRef = true so we keep listening
    setStatus('listening');

    // Sync to NestJS in background
    fetch('http://localhost:3000/api/practice-sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: currentSessionId,
        durationSeconds: Math.round(currentDuration / 1000),
        endedAt: new Date().toISOString(),
      }),
    }).catch((err) => {
      console.error('Failed to save session:', err);
      // Optional: Rollback daily total if save fails?
      // For now, we trust it or let it sync on next reload.
    });
  };

  const handleManualStop = async () => {
    if (!isSessionActiveRef.current) return;

    // Save what we have
    if (totalTimeMs > 0) {
      await completeAndResetSession();
    }

    // Fully stop
    isSessionActiveRef.current = false;
    setStatus('stopped');
    cleanupAudio();
  };

  const startSession = () => {
    if (isSessionActiveRef.current) return;
    // Generate new session ID
    setSessionId(Math.random().toString(36).substring(7));
    setTotalTimeMs(0);
    lastGuitarConfTimeRef.current = 0;
    isSessionActiveRef.current = true;
    void startListening();
  };

  const cleanupAudio = () => {
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current.port.onmessage = null; // Clean up listener
      processorRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close().catch(console.error);
      audioContextRef.current = null;
    }
  };

  const formatTime = (ms: number) => {
    const seconds = Math.floor(ms / 1000);
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  return (
    <SessionContext.Provider
      value={{
        status,
        volumeDb,
        totalTimeMs,
        sessionId,
        dailyTotalTimeMs,
        mediaStream: mediaStreamRef.current,
        startSession,
        stopSession: () => void handleManualStop(),
        formatTime,
      }}
    >
      {children}
    </SessionContext.Provider>
  );
};

export const useSession = () => {
  const context = useContext(SessionContext);
  if (context === undefined) {
    throw new Error('useSession must be used within a SessionProvider');
  }
  return context;
};
