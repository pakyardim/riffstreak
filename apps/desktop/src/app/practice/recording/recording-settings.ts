/** localStorage: '0' when the user turned take recording off (on by default). */
export const TAKE_RECORDING_STORAGE_KEY = 'riffstreak.takeRecording.v1';

export function readTakeRecordingEnabled(): boolean {
  try {
    return window.localStorage.getItem(TAKE_RECORDING_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function writeTakeRecordingEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(TAKE_RECORDING_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Storage unavailable: the choice just isn't remembered.
  }
}
