import React from 'react';
import type { ReactNode } from 'react';
import { IconButton } from '@riffstreak/ui-shared';
import { X } from 'lucide-react';
import { cx } from './cx';

/** Full-width notice strip under the control bar (like a Finder / Xcode info bar). */
export const NoticeBar: React.FC<{
  tone: 'yellow' | 'red' | 'neutral';
  icon: ReactNode;
  children: ReactNode;
  onDismiss?: () => void;
}> = ({ tone, icon, children, onDismiss }) => (
  <div
    role={tone === 'red' ? 'alert' : 'status'}
    className={cx(
      'flex min-h-9 shrink-0 items-center gap-2 border-b border-separator px-4 py-1.5 text-callout text-label',
      tone === 'yellow' && 'bg-[color-mix(in_srgb,var(--rs-yellow)_14%,var(--rs-window))]',
      tone === 'red' && 'bg-[color-mix(in_srgb,var(--rs-red)_10%,var(--rs-window))]',
      tone === 'neutral' && 'bg-content-secondary'
    )}
  >
    <span
      className={cx(
        'shrink-0 [&_svg]:size-3.5',
        tone === 'yellow' && 'text-[color-mix(in_srgb,var(--rs-yellow)_70%,var(--rs-label))]',
        tone === 'red' && 'text-red-text',
        tone === 'neutral' && 'text-secondary'
      )}
    >
      {icon}
    </span>
    <span className="min-w-0 flex-1">{children}</span>
    {onDismiss ? (
      <IconButton size="small" label="Dismiss" icon={<X />} onClick={onDismiss} />
    ) : null}
  </div>
);
