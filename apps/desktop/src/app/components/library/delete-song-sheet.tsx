import React from 'react';
import { MacButton, Sheet } from '@riffstreak/ui-shared';
import { LoaderCircle, TriangleAlert } from 'lucide-react';
import type { SongListItemDto } from '../../api/songs-api';

export interface DeleteSongSheetProps {
  song: SongListItemDto | null;
  deleting: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

/** Confirmation sheet for removing a song and its practice history. */
export const DeleteSongSheet: React.FC<DeleteSongSheetProps> = ({
  song,
  deleting,
  error,
  onCancel,
  onConfirm,
}) => (
  <Sheet
    open={song != null}
    onClose={() => {
      if (!deleting) {
        onCancel();
      }
    }}
    width={420}
    aria-label="Delete song"
    footer={
      <>
        <MacButton onClick={onCancel} disabled={deleting}>
          Cancel
        </MacButton>
        <MacButton
          variant="destructive"
          onClick={onConfirm}
          disabled={deleting}
          icon={deleting ? <LoaderCircle className="animate-spin" /> : undefined}
        >
          Delete
        </MacButton>
      </>
    }
  >
    <div className="flex gap-3 px-5 py-4">
      <TriangleAlert className="mt-0.5 size-8 shrink-0 text-yellow" strokeWidth={1.5} aria-hidden />
      <div className="min-w-0">
        <h2 className="text-headline text-label">
          Delete “<span className="break-words">{song?.title}</span>”?
        </h2>
        <p className="mt-1 text-callout text-secondary">
          The song file and all of its practice history will be removed from your library. This
          can’t be undone.
        </p>
        {error ? (
          <p role="alert" className="mt-2 text-callout text-red-text">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  </Sheet>
);
