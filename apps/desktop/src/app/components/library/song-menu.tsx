import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cn } from '@riffstreak/ui-shared';
import { createPortal } from 'react-dom';

export interface SongMenuItem {
  label: string;
  icon?: React.ReactNode;
  destructive?: boolean;
  onSelect: () => void;
}

export interface SongMenuProps {
  /** Viewport coordinates of the menu's top-left corner (clamped to the window). */
  anchor: { x: number; y: number } | null;
  items: SongMenuItem[];
  onClose: () => void;
  'aria-label'?: string;
}

const EDGE = 8;

/**
 * Small macOS-style menu used for the song tile context menu and the overflow button.
 * Built locally (no menu primitive in ui-shared yet): role="menu", arrow-key navigation,
 * Esc / outside click / scroll / window blur close it.
 */
export const SongMenu: React.FC<SongMenuProps> = ({ anchor, items, onClose, ...aria }) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!anchor || !menuRef.current) {
      setPosition(null);
      return;
    }
    const rect = menuRef.current.getBoundingClientRect();
    const left = Math.max(EDGE, Math.min(anchor.x, window.innerWidth - rect.width - EDGE));
    const top = Math.max(EDGE, Math.min(anchor.y, window.innerHeight - rect.height - EDGE));
    setPosition({ left, top });
  }, [anchor]);

  useEffect(() => {
    if (!anchor) {
      return undefined;
    }
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusFirst = window.setTimeout(() => {
      menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    }, 0);
    const onPointerDown = (e: MouseEvent): void => {
      if (!menuRef.current?.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        onClose();
      }
    };
    const onDismiss = (): void => onClose();
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onDismiss, true);
    window.addEventListener('resize', onDismiss);
    window.addEventListener('blur', onDismiss);
    const menu = menuRef.current;
    return () => {
      window.clearTimeout(focusFirst);
      const active = document.activeElement;
      if (trigger?.isConnected && (!active || active === document.body || menu?.contains(active))) {
        trigger.focus();
      }
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onDismiss, true);
      window.removeEventListener('resize', onDismiss);
      window.removeEventListener('blur', onDismiss);
    };
  }, [anchor, onClose]);

  if (!anchor || typeof document === 'undefined') {
    return null;
  }

  const onMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') {
      if (e.key === 'Tab') {
        e.preventDefault();
        onClose();
      }
      return;
    }
    e.preventDefault();
    const buttons = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []
    );
    if (buttons.length === 0) {
      return;
    }
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let next = 0;
    if (e.key === 'End') {
      next = buttons.length - 1;
    } else if (e.key === 'ArrowDown') {
      next = current < 0 ? 0 : (current + 1) % buttons.length;
    } else if (e.key === 'ArrowUp') {
      next = current <= 0 ? buttons.length - 1 : current - 1;
    }
    buttons[next]?.focus();
  };

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={aria['aria-label']}
      onKeyDown={onMenuKeyDown}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        left: position?.left ?? anchor.x,
        top: position?.top ?? anchor.y,
        visibility: position ? 'visible' : 'hidden',
      }}
      className="fixed z-50 min-w-[168px] rounded-menu border border-separator bg-content p-[5px] shadow-popover"
    >
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          onClick={() => {
            onClose();
            item.onSelect();
          }}
          className={cn(
            'flex h-[22px] w-full items-center gap-2 rounded-[4px] px-2 text-left text-body focus:outline-none focus-visible:shadow-none [&_svg]:size-3.5 [&_svg]:shrink-0',
            item.destructive
              ? 'text-red-text hover:bg-red hover:text-on-accent focus:bg-red focus:text-on-accent'
              : 'text-label hover:bg-accent hover:text-on-accent focus:bg-accent focus:text-on-accent'
          )}
        >
          {item.icon}
          {item.label}
        </button>
      ))}
    </div>,
    document.body
  );
};
