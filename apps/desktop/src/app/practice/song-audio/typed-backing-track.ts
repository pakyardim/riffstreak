import type { AlphaTabApi } from '../alphatab-view';
import type * as alphaTab from '@coderline/alphatab';

/** MIME type of an audio file from its first bytes; null when unknown. */
export function audioMimeType(bytes: Uint8Array): string | null {
  const ascii = (at: number, text: string): boolean =>
    bytes.length >= at + text.length &&
    Array.from(text).every((c, i) => bytes[at + i] === c.charCodeAt(0));
  if (ascii(0, 'fLaC')) {
    return 'audio/flac';
  }
  if (ascii(0, 'RIFF') && ascii(8, 'WAVE')) {
    return 'audio/wav';
  }
  if (ascii(0, 'OggS')) {
    return 'audio/ogg';
  }
  if (ascii(4, 'ftyp')) {
    return 'audio/mp4';
  }
  if (ascii(0, 'ID3') || (bytes.length > 1 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) {
    return 'audio/mpeg';
  }
  return null;
}

type BackingTrackOutput = alphaTab.synth.IAudioElementBackingTrackSynthOutput;

/**
 * alphaTab's backing-track player hands its audio element an untyped Blob, and WebKit plays an
 * untyped Blob only for WAV and MP3: FLAC and AAC fail (MEDIA_ERR_SRC_NOT_SUPPORTED, checked in a
 * WKWebView on macOS 26). The players `api` creates from now on load a typed Blob instead, and
 * free it when they are destroyed. Returns the undo.
 */
export function typeBackingTrackBlobs(api: AlphaTabApi): () => void {
  const facade = api.uiFacade;
  const create = facade.createBackingTrackPlayer;
  facade.createBackingTrackPlayer = function createTypedBackingTrackPlayer() {
    const player = create.call(facade);
    const output = player?.output as Partial<BackingTrackOutput> | undefined;
    const load = output?.loadBackingTrack;
    const destroy = output?.destroy;
    if (!output || typeof load !== 'function' || typeof destroy !== 'function') {
      return player;
    }
    output.loadBackingTrack = (track: alphaTab.model.BackingTrack) => {
      const element = output.audioElement;
      const bytes = track.rawAudioFile;
      const type = bytes ? audioMimeType(bytes) : null;
      if (!element || !bytes || !type) {
        load.call(output, track);
        return;
      }
      if (element.src) {
        URL.revokeObjectURL(element.src);
      }
      const rate = element.playbackRate;
      element.src = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
      element.playbackRate = rate;
    };
    output.destroy = () => {
      const src = output.audioElement?.src;
      if (src?.startsWith('blob:')) {
        URL.revokeObjectURL(src);
      }
      destroy.call(output);
    };
    return player;
  };
  return () => {
    facade.createBackingTrackPlayer = create;
  };
}
