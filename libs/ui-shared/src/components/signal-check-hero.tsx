import React, { useState, useEffect } from 'react';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { AudioVisualizer } from './audio-visualizer';
import { InputSourceSelector } from './input-source-selector';
import { Button } from './ui/button';
import { cn } from '../lib/utils';

interface SignalCheckHeroProps {
  onCalibrate?: () => void;
  className?: string;
}

export const SignalCheckHero: React.FC<SignalCheckHeroProps> = ({ onCalibrate, className }) => {
  const [audioStream, setAudioStream] = useState<MediaStream | null>(null);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [permissionStatus, setPermissionStatus] = useState<'granted' | 'denied' | 'prompt'>(
    'prompt'
  );
  const [error, setError] = useState<string>('');

  const requestAudioAccess = async (deviceId?: string) => {
    try {
      setError('');

      if (!navigator.mediaDevices?.getUserMedia) {
        setError('Microphone access is not available in this environment');
        setPermissionStatus('denied');
        return;
      }

      const constraints: MediaStreamConstraints = {
        audio: deviceId ? { deviceId: { exact: deviceId } } : true,
      };

      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      setAudioStream(stream);
      setPermissionStatus('granted');
    } catch (err) {
      console.error('Error accessing microphone:', err);
      setPermissionStatus('denied');

      if (err instanceof Error) {
        if (err.name === 'NotAllowedError') {
          setError('Microphone access denied. Please enable permissions in your browser settings.');
        } else if (err.name === 'NotFoundError') {
          setError('No microphone found. Please connect an audio input device.');
        } else {
          setError('Failed to access microphone. Please try again.');
        }
      }
    }
  };

  const handleDeviceChange = (deviceId: string) => {
    setSelectedDeviceId(deviceId);

    if (audioStream) {
      audioStream.getTracks().forEach((track) => track.stop());
    }

    void requestAudioAccess(deviceId);
  };

  useEffect(() => {
    void requestAudioAccess();

    return () => {
      if (audioStream) {
        audioStream.getTracks().forEach((track) => track.stop());
      }
    };
  }, []);

  return (
    <div className={cn('w-full max-w-4xl mx-auto space-y-6', className)}>
      <div className="text-center space-y-2">
        <h1 className="text-4xl md:text-5xl font-bold text-glow">Signal Check</h1>
        <p className="text-white/70 text-lg">
          Before we start, let's make sure we can hear you loud and clear
        </p>
      </div>

      <div className="w-full h-64 md:h-80">
        <AudioVisualizer audioStream={audioStream} />
      </div>

      <div className="flex flex-col md:flex-row items-center justify-between gap-4 glass-dark p-6 rounded-lg">
        <div className="flex items-center gap-3">
          {permissionStatus === 'granted' && <CheckCircle2 className="h-5 w-5 text-green-500" />}
          {permissionStatus === 'denied' && <AlertCircle className="h-5 w-5 text-red-500" />}
          <InputSourceSelector
            selectedDeviceId={selectedDeviceId}
            onDeviceChange={handleDeviceChange}
          />
        </div>

        <Button
          variant="default"
          size="lg"
          onClick={onCalibrate}
          disabled={permissionStatus !== 'granted'}
          className="min-w-[200px] animate-glow"
        >
          Calibrate & Start
        </Button>
      </div>

      {error && (
        <div className="glass-dark border-red-500/50 p-4 rounded-lg flex items-start gap-3">
          <AlertCircle className="h-5 w-5 text-red-500 shrink-0 mt-0.5" />
          <div>
            <p className="text-red-400 font-medium">Audio Access Error</p>
            <p className="text-white/70 text-sm mt-1">{error}</p>
          </div>
        </div>
      )}

      {permissionStatus === 'granted' && !error && (
        <div className="text-center">
          <p className="text-white/50 text-sm">
            🎸 Try playing your guitar or making some noise to test the input
          </p>
        </div>
      )}
    </div>
  );
};
