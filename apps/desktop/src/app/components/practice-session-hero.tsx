import React from 'react';
import { AudioVisualizer } from '@riffstreak/ui-shared';
import { cn } from '@riffstreak/ui-shared';
import { Mic, StopCircle, Clock, Activity, PlayCircle } from 'lucide-react';
import { useSession } from '../contexts/session-context';

export const PracticeSessionHero: React.FC<{ className?: string }> = ({ className }) => {
  const {
    mediaStream,
    status,
    totalTimeMs,
    formatTime,
    sessionId,
    stopSession,
    startSession,
    volumeDb,
  } = useSession();

  const getStatusText = () => {
    if (status === 'stopped') return 'Standby - Ready to practice';
    if (totalTimeMs > 0) return 'Practicing... Keep it up!';
    return 'Listening for your guitar...';
  };

  const isSessionActive = status !== 'stopped';

  return (
    <div className={cn('w-full space-y-6', className)}>
      {/* Header Section */}
      <div className="flex flex-col md:flex-row items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold flex items-center gap-2">
            <Mic
              className={cn(
                'w-6 h-6',
                isSessionActive ? 'text-green-500 animate-pulse' : 'text-white/50'
              )}
            />
            Practice Session
          </h2>
          <p className="text-white/50 text-sm">{getStatusText()}</p>
        </div>

        {/* Timer Display */}
        <div className="flex items-center gap-3 bg-neutral-900/80 border border-white/10 px-5 py-2 rounded-2xl">
          <Clock className="w-5 h-5 text-primary-500" />
          <span className="text-2xl font-mono font-bold tracking-wider text-white">
            {formatTime(totalTimeMs)}
          </span>
        </div>
      </div>

      {/* Visualizer Area */}
      <div className="relative w-full h-64 md:h-80 bg-neutral-900/50 rounded-3xl overflow-hidden border border-white/5">
        <AudioVisualizer audioStream={mediaStream} className="w-full h-full" />

        {/* Overlay Status */}
        <div className="absolute top-4 right-4 flex gap-2">
          <div
            className={cn(
              'px-3 py-1 rounded-full text-xs font-medium border flex items-center gap-1.5 backdrop-blur-md',
              isSessionActive
                ? 'bg-green-500/20 border-green-500/30 text-green-400'
                : 'bg-white/5 border-white/10 text-white/50'
            )}
          >
            <div
              className={cn(
                'w-1.5 h-1.5 rounded-full',
                isSessionActive ? 'bg-green-500 animate-pulse' : 'bg-white/50'
              )}
            />
            {isSessionActive ? 'Live' : 'Standby'}
          </div>

          <div className="px-3 py-1 rounded-full text-xs font-medium bg-white/5 border border-white/10 text-white/50 backdrop-blur-md">
            {volumeDb} dB
          </div>
        </div>
      </div>

      {/* Controls Bar */}
      <div className="w-full glass-dark p-4 rounded-2xl flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-white/5 flex items-center justify-center">
            <Activity className="w-5 h-5 text-primary-400" />
          </div>
          <div>
            <p className="text-sm font-medium text-white">Session Active</p>
            <p className="text-xs text-white/40 font-mono">ID: {sessionId}</p>
          </div>
        </div>

        {status === 'stopped' ? (
          <button
            onClick={() => {
              void startSession();
            }}
            className="flex items-center gap-2 px-6 py-3 bg-primary-500/10 hover:bg-primary-500/20 text-primary-400 rounded-xl transition-all border border-primary-500/20 hover:border-primary-500/50 group"
          >
            <PlayCircle className="w-5 h-5 group-hover:scale-110 transition-transform fill-current" />
            <span className="font-medium">Start Practicing</span>
          </button>
        ) : (
          <button
            onClick={() => void stopSession()}
            className="flex items-center gap-2 px-6 py-3 bg-red-500/10 hover:bg-red-500/20 text-red-500 rounded-xl transition-all border border-red-500/20 hover:border-red-500/50 group"
          >
            <StopCircle className="w-5 h-5 group-hover:scale-110 transition-transform fill-current" />
            <span className="font-medium">Stop Practicing</span>
          </button>
        )}
      </div>
    </div>
  );
};
