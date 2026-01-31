import React, { useEffect, useRef, useState } from 'react';
import { cn } from '../lib/utils';

interface AudioVisualizerProps {
  audioStream: MediaStream | null;
  className?: string;
}

export const AudioVisualizer: React.FC<AudioVisualizerProps> = ({
  audioStream,
  className,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animationRef = useRef<number>(0);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const [isActive, setIsActive] = useState(false);

  useEffect(() => {
    if (!audioStream || !canvasRef.current) {
      setIsActive(false);
      return;
    }

    const audioContext = new AudioContext();
    const analyser = audioContext.createAnalyser();
    const source = audioContext.createMediaStreamSource(audioStream);

    analyser.fftSize = 256;
    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    source.connect(analyser);
    analyserRef.current = analyser;
    setIsActive(true);

    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return;
    }

    const draw = () => {
      if (!analyserRef.current) {
        return;
      }

      animationRef.current = requestAnimationFrame(draw);

      analyserRef.current.getByteFrequencyData(dataArray);

      // Set canvas size - only if valid dimensions
      const rect = canvas.getBoundingClientRect();

      // Prevent astronomical canvas sizes
      if (
        rect.width > 0 &&
        rect.height > 0 &&
        rect.width < 10000 &&
        rect.height < 10000
      ) {
        const dpr = window.devicePixelRatio || 1;

        // Only resize if dimensions changed significantly
        if (
          Math.abs(canvas.width - rect.width * dpr) > 1 ||
          Math.abs(canvas.height - rect.height * dpr) > 1
        ) {
          canvas.width = rect.width * dpr;
          canvas.height = rect.height * dpr;
          ctx.scale(dpr, dpr);
        }
      } else {
        // Use fallback dimensions
        canvas.width = 800;
        canvas.height = 300;
      }

      // Clear canvas
      ctx.fillStyle = 'rgba(10, 10, 10, 0.2)';
      ctx.fillRect(0, 0, rect.width, rect.height);

      const barWidth = (rect.width / bufferLength) * 2.5;
      let barHeight;
      let x = 0;

      for (let i = 0; i < bufferLength; i++) {
        barHeight = (dataArray[i] / 255) * rect.height * 0.8;

        // Create gradient for each bar
        const gradient = ctx.createLinearGradient(
          0,
          rect.height,
          0,
          rect.height - barHeight,
        );
        gradient.addColorStop(0, '#f97316'); // primary-500
        gradient.addColorStop(0.5, '#fb923c'); // primary-400
        gradient.addColorStop(1, '#fdba74'); // primary-300

        ctx.fillStyle = gradient;

        // Add glow effect
        ctx.shadowBlur = 10;
        ctx.shadowColor = '#f97316';

        // Draw bar with rounded top
        const radius = 2;
        ctx.beginPath();
        ctx.moveTo(x, rect.height);
        ctx.lineTo(x, rect.height - barHeight + radius);
        ctx.quadraticCurveTo(
          x,
          rect.height - barHeight,
          x + radius,
          rect.height - barHeight,
        );
        ctx.lineTo(x + barWidth - radius, rect.height - barHeight);
        ctx.quadraticCurveTo(
          x + barWidth,
          rect.height - barHeight,
          x + barWidth,
          rect.height - barHeight + radius,
        );
        ctx.lineTo(x + barWidth, rect.height);
        ctx.closePath();
        ctx.fill();

        x += barWidth + 1;
      }

      // Reset shadow
      ctx.shadowBlur = 0;
    };

    draw();

    return () => {
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
      }
      void audioContext.close();
      setIsActive(false);
    };
  }, [audioStream]);

  return (
    <div
      className={cn(
        'relative w-full h-full rounded-lg overflow-hidden glass',
        className,
      )}
    >
      <canvas
        ref={canvasRef}
        className="w-full h-full"
        style={{ display: 'block' }}
      />
      {!isActive && (
        <div className="absolute inset-0 flex items-center justify-center">
          <p className="text-white/50 text-sm">No audio input detected</p>
        </div>
      )}
    </div>
  );
};
