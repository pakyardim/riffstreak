import React from 'react';
import { IconButton } from '@riffstreak/ui-shared';
import { FileUp, LoaderCircle, TriangleAlert, X } from 'lucide-react';

/** Inline banner shown while a dropped / picked file is read and uploaded. */
export const ImportProgressBanner: React.FC<{
  phase: 'reading' | 'uploading';
  fileName: string;
}> = ({ phase, fileName }) => (
  <div
    role="status"
    className="flex items-center gap-3 rounded-card border border-separator bg-content px-3.5 py-2.5"
  >
    <LoaderCircle className="size-4 shrink-0 animate-spin text-secondary" aria-hidden />
    <div className="min-w-0 flex-1">
      <p className="truncate text-headline text-label">
        {phase === 'reading' ? 'Reading' : 'Adding'} “{fileName}”…
      </p>
      <p className="text-callout text-secondary">
        {phase === 'reading' ? 'Checking the tracks and notes.' : 'Adding it to your library.'}
      </p>
    </div>
  </div>
);

/** Inline banner for a file that could not be added (validation, import or upload error). */
export const ImportErrorBanner: React.FC<{
  fileName: string;
  message: string;
  onDismiss: () => void;
}> = ({ fileName, message, onDismiss }) => (
  <div
    role="alert"
    className="flex items-start gap-3 rounded-card border border-separator bg-content px-3.5 py-2.5"
  >
    <TriangleAlert className="mt-px size-4 shrink-0 text-red-text" aria-hidden />
    <div className="min-w-0 flex-1">
      <p className="truncate text-headline text-label">Couldn’t add “{fileName}”</p>
      <p className="mt-0.5 text-callout text-secondary">{message}</p>
    </div>
    <IconButton size="small" label="Dismiss" icon={<X />} onClick={onDismiss} />
  </div>
);

/** Overlay over the whole content area while files are dragged over the window. */
export const DropOverlay: React.FC<{ visible: boolean }> = ({ visible }) =>
  visible ? (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-x-0 bottom-0 top-[52px] z-20 bg-[color-mix(in_srgb,var(--rs-window)_80%,transparent)] p-3"
    >
      <div className="flex h-full flex-col items-center justify-center rounded-sheet border-2 border-dashed border-accent bg-accent-soft text-center">
        <FileUp className="size-10 text-accent-text" strokeWidth={1.25} />
        <p className="mt-3 text-title-3 text-label">Drop to add to your library</p>
        <p className="mt-1 text-callout text-secondary">
          Guitar Pro, MIDI or MusicXML, up to 10 MB
        </p>
      </div>
    </div>
  ) : null;
