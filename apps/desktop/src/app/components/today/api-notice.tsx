import React from 'react';
import { MacButton } from '@riffstreak/ui-shared';
import { CloudOff } from 'lucide-react';

/** One quiet inline notice for when the RiffStreak API can't be reached. */
export const ApiNotice: React.FC<{ onRetry: () => void; retrying: boolean }> = ({
  onRetry,
  retrying,
}) => (
  <div
    role="status"
    className="flex items-center gap-2.5 rounded-card border border-separator bg-content px-3.5 py-2"
  >
    <CloudOff aria-hidden className="size-4 shrink-0 text-secondary" strokeWidth={1.75} />
    <p className="min-w-0 flex-1 text-callout text-secondary">
      Song stats are unavailable. Is the RiffStreak API running?
    </p>
    <MacButton size="small" onClick={onRetry} disabled={retrying}>
      {retrying ? 'Retrying…' : 'Retry'}
    </MacButton>
  </div>
);
