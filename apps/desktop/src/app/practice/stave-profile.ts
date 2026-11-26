import * as alphaTab from '@coderline/alphatab';
import { sheetNotationFor } from './practice-utils';

/**
 * alphaTab stave profile for the practised track (its first staff is the reference staff):
 * tablature when the staff has strings, otherwise the staves as the file defines them
 * (`Default` draws standard notation where the staff enables it). The Tab profile alone would
 * draw nothing at all for a staff without tuning.
 */
export function staveProfileForTrack(
  track: alphaTab.model.Track | null | undefined
): alphaTab.StaveProfile {
  return sheetNotationFor(track?.staves[0]) === 'tab'
    ? alphaTab.StaveProfile.Tab
    : alphaTab.StaveProfile.Default;
}
