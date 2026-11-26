import React, { useRef, useState } from 'react';
import { FormRow, GroupedSection, MacButton, Switch } from '@riffstreak/ui-shared';
import { ImagePlus } from 'lucide-react';
import {
  type CoachGifSlot,
  MAX_COACH_GIF_BYTES,
  normalizeGifUrl,
  saveCoachGif,
  useCoachGif,
} from '../../practice/coach-media';
import { readCoachMuted, writeCoachMuted } from '../../practice/coach-quips';

const SLOT_COPY: Record<CoachGifSlot, { label: string; description: string }> = {
  'off-tempo': {
    label: 'Off-tempo GIF',
    description:
      'Rushing, dragging, out of tune or a rough take. Default: a different Fletcher GIF each take.',
  },
  great: {
    label: 'Great-take GIF',
    description: 'Clean and decent takes. Default: Fletcher, almost impressed.',
  },
};

/** Pick a reaction GIF: paste a link (Giphy page links work) or choose a file. */
const CoachGifRow: React.FC<{ slot: CoachGifSlot; disabled: boolean }> = ({ slot, disabled }) => {
  const { src, custom } = useCoachGif(slot);
  const [link, setLink] = useState('');
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const copy = SLOT_COPY[slot];

  const fail = (e: unknown): void =>
    setError(e instanceof Error ? e.message : 'Could not save the GIF.');

  const applyLink = (): void => {
    const url = normalizeGifUrl(link);
    if (!url) {
      setError('Paste a link that starts with https://');
      return;
    }
    setError(null);
    setLink('');
    saveCoachGif(slot, { kind: 'url', url }).catch(fail);
  };

  const onFile = (file: File | undefined): void => {
    if (!file) {
      return;
    }
    if (!file.type.startsWith('image/')) {
      setError('Choose an image file (GIF, PNG, WebP).');
      return;
    }
    if (file.size > MAX_COACH_GIF_BYTES) {
      setError('That file is over 15 MB. Pick a smaller GIF.');
      return;
    }
    setError(null);
    saveCoachGif(slot, { kind: 'file', name: file.name, blob: file }).catch(fail);
  };

  return (
    <FormRow
      label={copy.label}
      description={error ?? copy.description}
      control={
        <div className="flex items-center gap-2">
          {src ? (
            <img
              src={src}
              alt=""
              className="h-10 w-14 rounded-[5px] border border-separator object-cover"
            />
          ) : null}
          <label className="flex h-7 w-44 items-center rounded-control bg-fill-secondary px-2 text-body focus-within:bg-content focus-within:ring-[3px] focus-within:ring-[color-mix(in_srgb,var(--rs-accent)_40%,transparent)]">
            <input
              type="url"
              value={link}
              disabled={disabled}
              placeholder="Paste a GIF link"
              aria-label={`${copy.label} link`}
              onChange={(e) => setLink(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  applyLink();
                }
              }}
              className="min-w-0 flex-1 bg-transparent text-label placeholder:text-tertiary focus:outline-none"
            />
          </label>
          {link ? (
            <MacButton size="small" disabled={disabled} onClick={applyLink}>
              Use
            </MacButton>
          ) : (
            <MacButton
              size="small"
              icon={<ImagePlus />}
              disabled={disabled}
              onClick={() => fileInput.current?.click()}
            >
              File…
            </MacButton>
          )}
          {src ? (
            <MacButton
              size="small"
              disabled={disabled}
              onClick={() => {
                saveCoachGif(slot, { kind: 'none' }).catch(fail);
              }}
            >
              Remove
            </MacButton>
          ) : null}
          {custom ? (
            <MacButton
              size="small"
              disabled={disabled}
              title="Back to the default Fletcher GIF"
              onClick={() => {
                saveCoachGif(slot, null).catch(fail);
              }}
            >
              Default
            </MacButton>
          ) : null}
          <input
            ref={fileInput}
            type="file"
            accept="image/gif,image/webp,image/png,image/jpeg"
            className="hidden"
            onChange={(e) => {
              onFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>
      }
    />
  );
};

/** The session report's "tough love" coach: its one-liner and the user's own reaction GIFs. */
export const CoachSettingsPanel: React.FC = () => {
  const [muted, setMuted] = useState(readCoachMuted);
  return (
    <GroupedSection id="settings-coach" title="Session Report">
      <FormRow
        label="Tough-love coach"
        description="A strict band teacher comments on your timing after each take. Rushing? Dragging? You will hear about it."
        control={
          <Switch
            label="Tough-love coach"
            checked={!muted}
            onChange={(on) => {
              writeCoachMuted(!on);
              setMuted(!on);
            }}
          />
        }
      />
      <CoachGifRow slot="off-tempo" disabled={muted} />
      <CoachGifRow slot="great" disabled={muted} />
    </GroupedSection>
  );
};
