import * as React from 'react';
import { createPortal } from 'react-dom';

import { cn } from '../../lib/utils';

export interface TooltipProps {
  content: React.ReactNode;
  children: React.ReactNode;
  /** Delay before showing, in ms (macOS shows help tags after a short pause). Default 600. */
  delay?: number;
  /** Preferred side. Flips to the other side when there is no room. Default 'bottom'. */
  side?: 'top' | 'bottom';
  className?: string;
}

interface Position {
  left: number;
  top: number;
  side: 'top' | 'bottom';
}

const GAP = 6;

/**
 * Native-feeling delayed tooltip (help tag). Wraps its children in an inline span that listens for
 * hover and keyboard focus; the tag is rendered in a portal and described via aria-describedby.
 * For plain icon buttons the `title` attribute (IconButton's label) is often enough.
 */
export const Tooltip: React.FC<TooltipProps> = ({
  content,
  children,
  delay = 600,
  side = 'bottom',
  className,
}) => {
  const id = React.useId();
  const anchorRef = React.useRef<HTMLSpanElement>(null);
  const timerRef = React.useRef<number | undefined>(undefined);
  const [position, setPosition] = React.useState<Position | null>(null);

  const hide = React.useCallback(() => {
    window.clearTimeout(timerRef.current);
    setPosition(null);
  }, []);

  const show = React.useCallback(
    (immediate: boolean) => {
      window.clearTimeout(timerRef.current);
      const place = (): void => {
        const rect = anchorRef.current?.getBoundingClientRect();
        if (!rect) return;
        const roomBelow = window.innerHeight - rect.bottom;
        const resolved = side === 'bottom' && roomBelow < 40 ? 'top' : side;
        setPosition({
          left: rect.left + rect.width / 2,
          top: resolved === 'bottom' ? rect.bottom + GAP : rect.top - GAP,
          side: resolved,
        });
      };
      if (immediate) place();
      else timerRef.current = window.setTimeout(place, delay);
    },
    [delay, side]
  );

  React.useEffect(() => {
    if (!position) return undefined;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') hide();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', hide, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', hide, true);
    };
  }, [position, hide]);

  React.useEffect(() => () => window.clearTimeout(timerRef.current), []);

  return (
    <>
      <span
        ref={anchorRef}
        className="inline-flex"
        aria-describedby={position ? id : undefined}
        onMouseEnter={() => show(false)}
        onMouseLeave={hide}
        onMouseDown={hide}
        onFocus={(e) => {
          if (e.target instanceof HTMLElement && e.target.matches(':focus-visible')) show(true);
        }}
        onBlur={hide}
      >
        {children}
      </span>
      {position &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            id={id}
            role="tooltip"
            style={{ left: position.left, top: position.top }}
            className={cn(
              'pointer-events-none fixed z-[60] max-w-64 -translate-x-1/2 rounded-[5px] border border-separator bg-content px-2 py-1 text-callout text-label shadow-popover',
              position.side === 'top' && '-translate-y-full',
              className
            )}
          >
            {content}
          </div>,
          document.body
        )}
    </>
  );
};
