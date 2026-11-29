import React from 'react';
import { FormRow, GroupedSection } from '@riffstreak/ui-shared';
import { SettingsValue } from './settings-section';
import { dataBackend } from '../../api/songs-api';

/** Matches apps/desktop/src-tauri/tauri.conf.json "version". */
export const APP_VERSION = '0.1.0';

export const AboutSettingsPanel: React.FC = () => {
  const data = dataBackend().describe();
  return (
    <GroupedSection id="settings-about" title="About">
      <FormRow label="Version" control={<SettingsValue>{APP_VERSION}</SettingsValue>} />
      <FormRow
        label="Data"
        description={`${data.detail} Input settings are saved in the app.`}
        control={<SettingsValue>{data.label}</SettingsValue>}
      />
    </GroupedSection>
  );
};
