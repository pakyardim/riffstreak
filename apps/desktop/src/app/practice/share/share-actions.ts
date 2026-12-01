import { invoke, isTauri } from '@tauri-apps/api/core';

/**
 * Getting the report card out of the app: copy it (paste into WhatsApp with Cmd/Ctrl+V), save
 * it as a PNG (drag it into a chat), or hand it to the system share sheet where there is one.
 */

async function pngBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

/** Raw-body IPC: the bytes go as-is instead of a JSON number array. */
function invokeWithImage<T>(command: string, bytes: Uint8Array, fileName: string): Promise<T> {
  return invoke<T>(command, bytes, { headers: { 'x-file-name': fileName } });
}

/** Puts the PNG on the clipboard. Tries the web Clipboard API, then the native fallback. */
export async function copyImage(blob: Blob, fileName: string): Promise<void> {
  let webError: unknown = null;
  try {
    if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
      throw new Error('Clipboard images are not supported here.');
    }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    return;
  } catch (e) {
    webError = e;
  }
  if (isTauri()) {
    await invokeWithImage<void>('copy_share_image', await pngBytes(blob), fileName);
    return;
  }
  throw webError instanceof Error ? webError : new Error('Could not copy the image.');
}

/** Saves the PNG to Downloads (shown in Finder / Explorer). Returns where it went, if known. */
export async function saveImage(blob: Blob, fileName: string): Promise<string | null> {
  if (isTauri()) {
    return invokeWithImage<string>('save_share_image', await pngBytes(blob), fileName);
  }
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  return null;
}

/** The system share sheet with the image, when the webview offers one. */
export function canShareImage(blob: Blob, fileName: string): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.canShare !== 'function') {
    return false;
  }
  try {
    return navigator.canShare({ files: [new File([blob], fileName, { type: 'image/png' })] });
  } catch {
    return false;
  }
}

export async function shareImage(blob: Blob, fileName: string, text: string): Promise<void> {
  const file = new File([blob], fileName, { type: 'image/png' });
  await navigator.share({ files: [file], text });
}
