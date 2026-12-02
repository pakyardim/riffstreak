import React from 'react';
import { Toolbar } from '@riffstreak/ui-shared';
import { AboutSettingsPanel } from '../components/settings/about-settings';
import { AudioInputSettingsPanel } from '../components/settings/audio-input-settings';
import { CoachSettingsPanel } from '../components/settings/coach-settings';
import { LatencySettingsPanel } from '../components/settings/latency-settings';
import { RecordingSettingsPanel } from '../components/settings/recording-settings';

/** System Settings style page: toolbar, then one scroll column of grouped sections. */
export const SettingsPage: React.FC = () => (
  <div className="flex h-full min-h-0 flex-col">
    <Toolbar title="Settings" />
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[720px] space-y-7 px-8 py-6">
        <AudioInputSettingsPanel />
        <LatencySettingsPanel />
        <RecordingSettingsPanel />
        <CoachSettingsPanel />
        <AboutSettingsPanel />
      </div>
    </div>
  </div>
);
