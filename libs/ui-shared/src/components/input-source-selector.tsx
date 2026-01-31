import React, { useEffect, useState } from 'react';
import { Mic } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';

interface AudioDevice {
  deviceId: string;
  label: string;
}

interface InputSourceSelectorProps {
  onDeviceChange: (deviceId: string) => void;
  selectedDeviceId?: string;
}

export const InputSourceSelector: React.FC<InputSourceSelectorProps> = ({
  onDeviceChange,
  selectedDeviceId,
}) => {
  const [devices, setDevices] = useState<AudioDevice[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const getAudioDevices = async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          console.warn('MediaDevices API not available in this environment');
          setLoading(false);
          return;
        }

        await navigator.mediaDevices.getUserMedia({ audio: true });

        const deviceList = await navigator.mediaDevices.enumerateDevices();
        const audioInputs = deviceList
          .filter((device) => device.kind === 'audioinput')
          .map((device) => ({
            deviceId: device.deviceId,
            label: device.label || `Microphone ${device.deviceId.slice(0, 5)}`,
          }));

        setDevices(audioInputs);

        // Auto-select first device if none selected
        if (audioInputs.length > 0 && !selectedDeviceId) {
          onDeviceChange(audioInputs[0].deviceId);
        }
      } catch (error) {
        console.error('Error getting audio devices:', error);
      } finally {
        setLoading(false);
      }
    };

    void getAudioDevices();

    // Listen for device changes (only if API is available)
    if (navigator.mediaDevices) {
      const handleDeviceChange = () => {
        void getAudioDevices();
      };
      navigator.mediaDevices.addEventListener('devicechange', handleDeviceChange);
      return () => {
        navigator.mediaDevices.removeEventListener('devicechange', handleDeviceChange);
      };
    }
  }, [onDeviceChange, selectedDeviceId]);

  if (loading) {
    return (
      <div className="flex items-center gap-2 glass px-4 py-2 rounded-md">
        <Mic className="h-4 w-4 text-primary-500" />
        <span className="text-sm text-white/70">Loading devices...</span>
      </div>
    );
  }

  if (devices.length === 0) {
    return (
      <div className="flex items-center gap-2 glass px-4 py-2 rounded-md">
        <Mic className="h-4 w-4 text-red-500" />
        <span className="text-sm text-white/70">No audio devices found</span>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <Mic className="h-4 w-4 text-primary-500" />
      <Select value={selectedDeviceId} onValueChange={onDeviceChange}>
        <SelectTrigger className="w-[250px]">
          <SelectValue placeholder="Select input source" />
        </SelectTrigger>
        <SelectContent>
          {devices.map((device) => (
            <SelectItem key={device.deviceId} value={device.deviceId}>
              {device.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
};
