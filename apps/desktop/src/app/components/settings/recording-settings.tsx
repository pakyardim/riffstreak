import React, { useCallback, useEffect, useState } from 'react';
import { FormRow, GroupedSection, MacButton, Switch } from '@riffstreak/ui-shared';
import { SettingsNotice, SettingsValue } from './settings-section';
import {
  type RecordingSupport,
  recordingApi,
  recordingError,
} from '../../practice/recording/recording-api';
import {
  readTakeRecordingEnabled,
  writeTakeRecordingEnabled,
} from '../../practice/recording/recording-settings';

function logicState(support: RecordingSupport): string {
  if (!support.logicRunning) {
    return 'Not running';
  }
  return support.logicPlaying ? 'Playing' : 'Open';
}

/**
 * Take recording: on/off, whether Logic Pro is there to record (otherwise the audio input is
 * recorded), and the macOS "System Audio Recording" permission. Only in the desktop app.
 */
export const RecordingSettingsPanel: React.FC = () => {
  const [enabled, setEnabled] = useState(readTakeRecordingEnabled);
  const [support, setSupport] = useState<RecordingSupport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  const refresh = useCallback(() => {
    recordingApi
      .support()
      .then((s) => {
        setSupport(s);
        setError(null);
      })
      .catch((e: unknown) => setError(recordingError(e, 'Could not check recording support.')));
  }, []);

  // Logic Pro may be opened or the permission changed in System Settings while this is shown.
  useEffect(() => {
    if (!recordingApi.available()) {
      return undefined;
    }
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [refresh]);

  if (!recordingApi.available()) {
    return null;
  }

  const askPermission = (): void => {
    setAsking(true);
    recordingApi
      .requestPermission()
      .catch((e: unknown) => setError(recordingError(e, 'Could not ask for the permission.')))
      .finally(() => {
        setAsking(false);
        refresh();
      });
  };

  let permissionControl: React.ReactNode = null;
  if (support?.permission === 'authorized') {
    permissionControl = <SettingsValue>Allowed</SettingsValue>;
  } else if (support?.permission === 'denied') {
    permissionControl = (
      <MacButton
        size="small"
        onClick={() => void recordingApi.openPrivacySettings().catch(() => undefined)}
      >
        Open System Settings…
      </MacButton>
    );
  } else if (support?.permission === 'unknown') {
    permissionControl = (
      <MacButton size="small" disabled={asking} onClick={askPermission}>
        {asking ? 'Waiting…' : 'Allow…'}
      </MacButton>
    );
  }

  return (
    <GroupedSection id="settings-recording" title="Take Recording">
      <FormRow
        label="Record takes"
        description="Records your guitar while you play a take: your tone from Logic Pro when it is open, otherwise the audio input above. The backing track RiffStreak plays is recorded too. Listen back and keep it with Save Audio in the session report; takes you don't keep are deleted after 24 hours."
        control={
          <Switch
            label="Record takes"
            checked={enabled}
            disabled={support != null && !support.supported}
            onChange={(on) => {
              writeTakeRecordingEnabled(on);
              setEnabled(on);
            }}
          />
        }
      />
      {support && !support.supported ? (
        <SettingsNotice tone="info" asRow>
          Recording takes needs macOS 14.2 or later.
        </SettingsNotice>
      ) : null}
      {support?.supported ? (
        <>
          <FormRow
            label="Logic Pro"
            description={
              support.logicRunning
                ? undefined
                : 'Takes record the audio input instead. To record your tone from Logic Pro, open it before you start a take, with your guitar channel monitoring.'
            }
            control={<SettingsValue>{logicState(support)}</SettingsValue>}
          />
          <FormRow
            label="System audio permission"
            description={
              support.permission === 'denied'
                ? 'Turn on RiffStreak under Screen & System Audio Recording to record Logic Pro and the backing track.'
                : 'macOS asks once whether RiffStreak may record other apps’ sound.'
            }
            control={permissionControl}
          />
        </>
      ) : null}
      {error ? (
        <SettingsNotice tone="error" asRow>
          {error}
        </SettingsNotice>
      ) : null}
    </GroupedSection>
  );
};
