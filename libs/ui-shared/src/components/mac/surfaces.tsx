import * as React from 'react';
import { createPortal } from 'react-dom';

import { cn } from '../../lib/utils';

// ---------------------------------------------------------------------------
// Card
// ---------------------------------------------------------------------------

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  padding?: 'none' | 'small' | 'regular' | 'large';
}

const CARD_PADDING = { none: '', small: 'p-3', regular: 'p-4', large: 'p-6' } as const;

export const Card = React.forwardRef<HTMLDivElement, CardProps>(
  ({ padding = 'regular', className, ...props }, ref) => (
    <div
      ref={ref}
      className={cn(
        'rounded-card border border-separator bg-content',
        CARD_PADDING[padding],
        className
      )}
      {...props}
    />
  )
);
Card.displayName = 'Card';

// ---------------------------------------------------------------------------
// GroupedSection + FormRow (System Settings style)
// ---------------------------------------------------------------------------

export interface GroupedSectionProps {
  title?: React.ReactNode;
  description?: React.ReactNode;
  footer?: React.ReactNode;
  /** Right side of the title row (e.g. a status badge or a Retry button). */
  accessory?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  id?: string;
}

export const GroupedSection: React.FC<GroupedSectionProps> = ({
  title,
  description,
  footer,
  accessory,
  children,
  className,
  id,
}) => (
  <section
    className={cn('space-y-1.5', className)}
    id={id}
    aria-labelledby={id && title ? `${id}-title` : undefined}
  >
    {(title || accessory) && (
      <div className="flex items-end justify-between gap-3 px-2.5">
        <div>
          {title && (
            <h2 id={id ? `${id}-title` : undefined} className="text-headline text-label">
              {title}
            </h2>
          )}
          {description && <p className="mt-0.5 text-callout text-secondary">{description}</p>}
        </div>
        {accessory}
      </div>
    )}
    <div className="divide-y divide-separator overflow-hidden rounded-card border border-separator bg-content">
      {children}
    </div>
    {footer && <div className="px-2.5 text-callout text-secondary">{footer}</div>}
  </section>
);

export interface FormRowProps {
  label: React.ReactNode;
  description?: React.ReactNode;
  /** Control rendered on the right. */
  control?: React.ReactNode;
  /** Extra content rendered below the label/control line (full width). */
  children?: React.ReactNode;
  htmlFor?: string;
  className?: string;
}

export const FormRow: React.FC<FormRowProps> = ({
  label,
  description,
  control,
  children,
  htmlFor,
  className,
}) => (
  <div className={cn('px-3.5 py-2.5', className)}>
    <div className="flex min-h-7 items-center justify-between gap-4">
      <div className="min-w-0">
        <label htmlFor={htmlFor} className="block text-body text-label">
          {label}
        </label>
        {description && <p className="mt-0.5 text-callout text-secondary">{description}</p>}
      </div>
      {control && <div className="flex shrink-0 items-center gap-2">{control}</div>}
    </div>
    {children && <div className="mt-2.5">{children}</div>}
  </div>
);

// ---------------------------------------------------------------------------
// Badge
// ---------------------------------------------------------------------------

export type BadgeTone = 'neutral' | 'accent' | 'green' | 'yellow' | 'red' | 'blue';

const BADGE_TONE: Record<BadgeTone, string> = {
  neutral: 'bg-fill text-secondary',
  accent: 'bg-accent-soft text-accent-text',
  green: 'bg-[color-mix(in_srgb,var(--rs-green)_16%,transparent)] text-green-text',
  yellow: 'bg-[color-mix(in_srgb,var(--rs-yellow)_22%,transparent)] text-yellow-text',
  red: 'bg-[color-mix(in_srgb,var(--rs-red)_14%,transparent)] text-red-text',
  blue: 'bg-[color-mix(in_srgb,var(--rs-blue)_14%,transparent)] text-blue',
};

export const Badge: React.FC<{
  tone?: BadgeTone;
  children: React.ReactNode;
  className?: string;
  icon?: React.ReactNode;
}> = ({ tone = 'neutral', children, className, icon }) => (
  <span
    className={cn(
      'inline-flex h-[18px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-subheadline font-medium [&_svg]:size-3',
      BADGE_TONE[tone],
      className
    )}
  >
    {icon}
    {children}
  </span>
);

// ---------------------------------------------------------------------------
// EmptyState
// ---------------------------------------------------------------------------

export const EmptyState: React.FC<{
  icon?: React.ReactNode;
  title: React.ReactNode;
  message?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}> = ({ icon, title, message, action, className }) => (
  <div
    className={cn('flex flex-col items-center justify-center px-6 py-12 text-center', className)}
  >
    {icon && <div className="mb-3 text-tertiary [&_svg]:size-10 [&_svg]:stroke-[1.25]">{icon}</div>}
    <h3 className="text-title-3 text-label">{title}</h3>
    {message && <p className="mt-1 max-w-sm text-body text-secondary">{message}</p>}
    {action && <div className="mt-4 flex items-center gap-2">{action}</div>}
  </div>
);

// ---------------------------------------------------------------------------
// Sheet (macOS sheet: slides down from the top of the window content)
// ---------------------------------------------------------------------------

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  width?: number;
  /** Close when clicking the dimmed backdrop. Default false (macOS sheets are modal). */
  dismissOnBackdrop?: boolean;
  'aria-label'?: string;
}

export const Sheet: React.FC<SheetProps> = ({
  open,
  onClose,
  title,
  children,
  footer,
  width = 560,
  dismissOnBackdrop,
  ...aria
}) => {
  const panelRef = React.useRef<HTMLDivElement>(null);
  const titleId = React.useId();
  const onCloseRef = React.useRef(onClose);
  React.useLayoutEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  React.useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement as HTMLElement | null;
    // Modal: make the app behind the sheet inert so Tab cannot leave the sheet (the sheet is
    // portalled to <body>, outside #root, so it stays interactive).
    const root = document.getElementById('root');
    const wasInert = root?.hasAttribute('inert') ?? false;
    if (root && !wasInert) root.setAttribute('inert', '');
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKey, true);
    const t = window.setTimeout(() => panelRef.current?.focus(), 0);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.clearTimeout(t);
      if (root && !wasInert) root.removeAttribute('inert');
      previous?.focus?.();
    };
  }, [open]);

  if (!open || typeof document === 'undefined') return null;
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex justify-center bg-black/25"
      onMouseDown={dismissOnBackdrop ? onClose : undefined}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={aria['aria-label']}
        aria-labelledby={!aria['aria-label'] && title ? titleId : undefined}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
        style={{ width: `min(${width}px, calc(100vw - 48px))` }}
        className="rs-sheet-in mt-[52px] flex max-h-[calc(100vh-76px)] flex-col self-start overflow-hidden rounded-b-sheet border border-t-0 border-separator bg-content shadow-popover focus:outline-none focus-visible:shadow-popover"
      >
        {title && (
          <h2 id={titleId} className="border-b border-separator px-5 py-3 text-title-3 text-label">
            {title}
          </h2>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        {footer && (
          <div className="flex items-center justify-end gap-2 border-t border-separator px-5 py-3">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
};

// ---------------------------------------------------------------------------
// Toolbar (unified title bar row; drag region in Tauri)
// ---------------------------------------------------------------------------

export interface ToolbarProps {
  leading?: React.ReactNode;
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  center?: React.ReactNode;
  trailing?: React.ReactNode;
  className?: string;
}

export const Toolbar: React.FC<ToolbarProps> = ({
  leading,
  title,
  subtitle,
  center,
  trailing,
  className,
}) => (
  <header
    data-tauri-drag-region
    className={cn(
      'relative flex h-[52px] shrink-0 items-center gap-3 border-b border-separator px-4',
      className
    )}
  >
    {/*
      Leading inset: the app shell sets --rs-toolbar-inset while the sidebar is hidden so the
      leading items clear the traffic lights and the sidebar toggle. -mr-3 cancels the flex gap,
      so the spacer takes no room when the inset is 0.
    */}
    <span
      aria-hidden
      data-tauri-drag-region
      className="-mr-3 shrink-0 self-stretch transition-[width] duration-200 ease-mac"
      style={{ width: 'var(--rs-toolbar-inset, 0px)' }}
    />
    {leading}
    {(title || subtitle) && (
      <div data-tauri-drag-region className="min-w-0">
        {title && (
          <h1 data-tauri-drag-region className="truncate text-title-3 text-label">
            {title}
          </h1>
        )}
        {subtitle && (
          <p data-tauri-drag-region className="truncate text-callout text-secondary">
            {subtitle}
          </p>
        )}
      </div>
    )}
    <div data-tauri-drag-region className="flex min-w-0 flex-1 items-center justify-center">
      {center}
    </div>
    {trailing && <div className="flex shrink-0 items-center gap-2">{trailing}</div>}
  </header>
);
