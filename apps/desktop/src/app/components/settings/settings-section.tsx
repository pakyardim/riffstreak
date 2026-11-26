import React, { type ReactNode } from 'react';
import { cn } from '@riffstreak/ui-shared';
import { CircleCheck, Info, TriangleAlert } from 'lucide-react';

/**
 * Small building blocks shared by the settings panels and the calibration sheet. Layout itself
 * comes from the ui-shared mac primitives (GroupedSection / FormRow); these only cover the inline
 * status notes System Settings shows inside a grouped box.
 */

export type SettingsNoticeTone = 'error' | 'warning' | 'success' | 'info';

const NOTICE_ICON: Record<SettingsNoticeTone, ReactNode> = {
  error: <TriangleAlert className="text-red-text" aria-hidden />,
  warning: <TriangleAlert className="text-yellow" aria-hidden />,
  success: <CircleCheck className="text-green" aria-hidden />,
  info: <Info className="text-secondary" aria-hidden />,
};

interface SettingsNoticeProps {
  tone: SettingsNoticeTone;
  children: ReactNode;
  /** Render as a full-width row inside a GroupedSection (adds row padding). */
  asRow?: boolean;
  className?: string;
}

/** Icon-coloured inline note: the icon carries the status colour, the text stays readable. */
export const SettingsNotice: React.FC<SettingsNoticeProps> = ({
  tone,
  children,
  asRow,
  className,
}) => (
  <div
    role={tone === 'error' ? 'alert' : 'status'}
    className={cn(
      'flex items-start gap-2 text-callout text-label [&_svg]:mt-px [&_svg]:size-3.5 [&_svg]:shrink-0',
      asRow && 'px-3.5 py-2.5',
      className
    )}
  >
    {NOTICE_ICON[tone]}
    <div className="min-w-0">{children}</div>
  </div>
);

/** Right-aligned value text (versions, dB, ms readouts). */
export const SettingsValue: React.FC<{ children: ReactNode; className?: string }> = ({
  children,
  className,
}) => <span className={cn('tabular text-body text-secondary', className)}>{children}</span>;
