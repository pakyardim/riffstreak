import React from 'react';
import type { ReactNode } from 'react';
import { cx } from './cx';

/** Inspector pane section (Logic / Xcode inspector style): small heading, hairline below. */
export const InspectorSection: React.FC<{
  title: ReactNode;
  accessory?: ReactNode;
  children: ReactNode;
  className?: string;
}> = ({ title, accessory, children, className }) => (
  <section className={cx('border-b border-separator px-4 py-4 last:border-b-0', className)}>
    <div className="mb-3 flex min-h-[18px] items-center justify-between gap-2">
      <h2 className="section-label">{title}</h2>
      {accessory}
    </div>
    {children}
  </section>
);

/** Quiet label / value row. */
export const StatRow: React.FC<{
  label: ReactNode;
  value: ReactNode;
  icon?: ReactNode;
  valueClassName?: string;
  title?: string;
}> = ({ label, value, icon, valueClassName, title }) => (
  <div className="flex h-7 items-center justify-between gap-3" title={title}>
    <span className="flex min-w-0 items-center gap-1.5 text-body text-secondary [&_svg]:size-3.5 [&_svg]:shrink-0">
      {icon}
      <span className="truncate">{label}</span>
    </span>
    <span className={cx('tabular text-body font-medium text-label', valueClassName)}>{value}</span>
  </div>
);

/** Small inline notice inside the inspector (warnings, hints). */
export const InlineNotice: React.FC<{
  tone: 'yellow' | 'red' | 'neutral';
  icon: ReactNode;
  children: ReactNode;
  className?: string;
}> = ({ tone, icon, children, className }) => (
  <div
    className={cx(
      'flex items-start gap-2 rounded-control px-2.5 py-2 text-callout text-label',
      tone === 'yellow' && 'bg-[color-mix(in_srgb,var(--rs-yellow)_16%,transparent)]',
      tone === 'red' && 'bg-[color-mix(in_srgb,var(--rs-red)_12%,transparent)]',
      tone === 'neutral' && 'bg-fill-secondary text-secondary',
      className
    )}
  >
    <span
      className={cx(
        'mt-px shrink-0 [&_svg]:size-3.5',
        tone === 'yellow' && 'text-[color-mix(in_srgb,var(--rs-yellow)_70%,var(--rs-label))]',
        tone === 'red' && 'text-red-text',
        tone === 'neutral' && 'text-secondary'
      )}
    >
      {icon}
    </span>
    <div className="min-w-0 flex-1">{children}</div>
  </div>
);
