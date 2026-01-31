import React from 'react';
import { SignalCheckHero } from '@riffstreak/ui-shared';

export const HomePage: React.FC = () => {
  const handleCalibrate = () => {
    console.log('Calibration started!');
    // TODO: Implement calibration logic
  };

  return (
    <div className="min-h-screen bg-background relative overflow-hidden">
      {/* Background gradient effects */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className="absolute top-0 left-1/4 w-96 h-96 bg-primary-500/20 rounded-full blur-3xl animate-pulse-slow" />
        <div className="absolute bottom-0 right-1/4 w-96 h-96 bg-primary-600/20 rounded-full blur-3xl animate-pulse-slow delay-1000" />
      </div>

      {/* Electric guitar themed decorative elements */}
      <div className="absolute top-10 right-10 text-primary-500/10 text-9xl font-bold select-none pointer-events-none">
        🎸
      </div>
      <div className="absolute bottom-10 left-10 text-primary-500/10 text-9xl font-bold select-none pointer-events-none">
        ⚡
      </div>

      {/* Main content */}
      <div className="relative z-10 container mx-auto px-4 py-12 flex items-center justify-center min-h-screen">
        <SignalCheckHero onCalibrate={handleCalibrate} />
      </div>
    </div>
  );
};
