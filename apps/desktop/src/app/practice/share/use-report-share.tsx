import React, { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { MacButton } from '@riffstreak/ui-shared';
import { CircleCheck, CircleX, Copy, Download, LoaderCircle, Share } from 'lucide-react';
import { pickCoachQuip, readCoachMuted } from '../coach-quips';
import { canShareImage, copyImage, saveImage, shareImage } from './share-actions';
import { renderShareCard } from './share-card';
import { buildShareSummary, shareFileName } from './share-summary';
import type { SessionReport } from '@riffstreak/practice-engine';

export interface ReportShareMeta {
  songTitle: string;
  artist?: string | null;
}

type Status =
  | { kind: 'idle' }
  | { kind: 'busy' }
  | { kind: 'done'; text: string }
  | { kind: 'error'; text: string };

function pasteShortcut(): string {
  const platform =
    typeof navigator === 'undefined' ? '' : navigator.platform || navigator.userAgent;
  return /Mac|iPhone|iPad/i.test(platform) ? '⌘V' : 'Ctrl+V';
}

function message(e: unknown, fallback: string): string {
  if (typeof e === 'string' && e) return e;
  return e instanceof Error && e.message ? e.message : fallback;
}

/**
 * The share step of the report sheet: renders the report card as a PNG (only while `active`)
 * and returns the preview plus the footer buttons to copy / save / share it.
 */
export function useReportShare(
  report: SessionReport,
  meta: ReportShareMeta,
  active: boolean,
  onBack: () => void
): { body: ReactNode; footer: ReactNode } {
  const [image, setImage] = useState<{ blob: Blob; url: string } | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const fileName = useMemo(
    () => shareFileName(meta.songTitle, report.startedAt),
    [meta.songTitle, report.startedAt]
  );

  useEffect(() => {
    if (!active) {
      return undefined;
    }
    let cancelled = false;
    let url: string | null = null;
    setStatus({ kind: 'idle' });
    setRenderError(null);
    const quote = readCoachMuted() ? null : pickCoachQuip(report).line;
    const summary = buildShareSummary(report, { ...meta, quote });
    renderShareCard(summary)
      .then((blob) => {
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        setImage({ blob, url });
      })
      .catch((e: unknown) => {
        if (!cancelled) setRenderError(message(e, 'Could not create the image.'));
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
      setImage(null);
    };
    // meta is an object literal at the call site; its fields are what matter.
  }, [active, report, meta.songTitle, meta.artist]);

  const run = (action: () => Promise<string | null>, failure: string): void => {
    setStatus({ kind: 'busy' });
    action()
      .then((text) => setStatus(text ? { kind: 'done', text } : { kind: 'idle' }))
      .catch((e: unknown) => {
        // The user closing the system share sheet is not an error.
        if (e instanceof DOMException && e.name === 'AbortError') {
          setStatus({ kind: 'idle' });
          return;
        }
        setStatus({ kind: 'error', text: message(e, failure) });
      });
  };

  const blob = image?.blob ?? null;
  const busy = status.kind === 'busy';
  const shareable = blob != null && canShareImage(blob, fileName);

  const onCopy = (): void => {
    if (!blob) return;
    run(async () => {
      await copyImage(blob, fileName);
      return `Copied. Open the chat in WhatsApp and paste with ${pasteShortcut()}.`;
    }, 'Could not copy the image.');
  };
  const onSave = (): void => {
    if (!blob) return;
    run(async () => {
      const path = await saveImage(blob, fileName);
      return path ? `Saved to ${path}. Drag it into the chat.` : 'Saved to your downloads.';
    }, 'Could not save the image.');
  };
  const onShare = (): void => {
    if (!blob) return;
    run(async () => {
      await shareImage(blob, fileName, `Practiced ${meta.songTitle} on Riffstreak`);
      return null;
    }, 'Could not share the image.');
  };

  let statusLine: ReactNode = (
    <p className="text-subheadline text-tertiary">
      Copy the card and paste it into a WhatsApp chat, or save it as a PNG.
    </p>
  );
  if (status.kind === 'done') {
    statusLine = (
      <p className="flex items-start gap-1.5 text-subheadline text-secondary">
        <CircleCheck className="mt-0.5 size-3.5 shrink-0 text-green" aria-hidden />
        <span className="break-all">{status.text}</span>
      </p>
    );
  } else if (status.kind === 'error') {
    statusLine = (
      <p className="flex items-start gap-1.5 text-subheadline text-label">
        <CircleX className="mt-0.5 size-3.5 shrink-0 text-red-text" aria-hidden />
        {status.text}
      </p>
    );
  }

  let preview: ReactNode = (
    <div className="grid aspect-[4/5] w-full place-items-center rounded-card bg-fill-secondary text-secondary">
      <LoaderCircle className="size-5 animate-spin" aria-hidden />
    </div>
  );
  if (renderError) {
    preview = (
      <div className="grid aspect-[4/5] w-full place-items-center rounded-card bg-fill-secondary px-6 text-center text-callout text-secondary">
        {renderError}
      </div>
    );
  } else if (image) {
    preview = (
      <img
        src={image.url}
        alt={`Report card for ${meta.songTitle}`}
        className="block w-full rounded-card border border-separator shadow-popover"
      />
    );
  }

  const body = (
    <div className="space-y-3 px-5 py-5">
      <div className="mx-auto w-full max-w-[360px]">{preview}</div>
      <div className="mx-auto max-w-[480px] text-center [&_p]:justify-center" aria-live="polite">
        {statusLine}
      </div>
    </div>
  );

  const footer = (
    <>
      <MacButton className="mr-auto" onClick={onBack} title="Back to the report (Esc)">
        Back
      </MacButton>
      {shareable ? (
        <MacButton icon={<Share />} onClick={onShare} disabled={busy}>
          Share…
        </MacButton>
      ) : null}
      <MacButton icon={<Download />} onClick={onSave} disabled={!blob || busy}>
        Save PNG
      </MacButton>
      <MacButton variant="prominent" icon={<Copy />} onClick={onCopy} disabled={!blob || busy}>
        Copy Image
      </MacButton>
    </>
  );

  return { body, footer };
}
