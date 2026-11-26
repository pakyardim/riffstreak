import React from 'react';
import { FormRow, GroupedSection } from '@riffstreak/ui-shared';
import { SettingsValue } from './settings-section';
import { API_BASE_URL } from '../../api/songs-api';

/** Matches apps/desktop/src-tauri/tauri.conf.json "version". */
export const APP_VERSION = '0.1.0';

function apiHost(): string {
  try {
    return new URL(API_BASE_URL).host;
  } catch {
    return API_BASE_URL;
  }
}

export const AboutSettingsPanel: React.FC = () => (
  <GroupedSection id="settings-about" title="About">
    <FormRow label="Version" control={<SettingsValue>{APP_VERSION}</SettingsValue>} />
    <FormRow
      label="Data"
      description="Songs and practice history are stored by the local api-hub service on this Mac. Input settings are saved in the app."
      control={<SettingsValue>{apiHost()}</SettingsValue>}
    />
  </GroupedSection>
);
