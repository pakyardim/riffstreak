/** Silence floor: levels at or below this read as minus infinity. */
const SILENT_THRESHOLD_DB = -99;

/**
 * Input level readout used by every meter caption (Settings, calibration, inspector): a rounded
 * dB value, or "−∞ dB" (true minus sign) for silence.
 */
export function formatLevelDb(db: number): string {
  if (!Number.isFinite(db) || db <= SILENT_THRESHOLD_DB) {
    return '−∞ dB';
  }
  return `${Math.round(db)} dB`;
}
