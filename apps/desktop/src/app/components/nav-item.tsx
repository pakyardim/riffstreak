import React from 'react';
import { cn } from '@riffstreak/ui-shared';

interface NavItemProps {
  icon: React.ReactNode;
  label: string;
  active?: boolean;
  /** Visual-only entry (feature not available yet). */
  disabled?: boolean;
  /** Icons only (labels become tooltips). */
  compact?: boolean;
  /** Keyboard shortcut shown in the tooltip, e.g. "⌘1". */
  shortcut?: string;
  onClick?: () => void;
}

function tooltipFor(
  label: string,
  compact: boolean,
  disabled: boolean,
  shortcut?: string
): string | undefined {
  if (disabled) {
    return `${label} (not available yet)`;
  }
  if (shortcut) {
    return `${label} (${shortcut})`;
  }
  return compact ? label : undefined;
}

/** macOS source-list row: 28 px, 6 px radius, accent-soft selection with an accent icon. */
export const NavItem: React.FC<NavItemProps> = ({
  icon,
  label,
  active = false,
  disabled = false,
  compact = false,
  shortcut,
  onClick,
}) => (
  <button
    type="button"
    onClick={onClick}
    disabled={disabled}
    title={tooltipFor(label, compact, disabled, shortcut)}
    aria-label={compact ? label : undefined}
    aria-current={active ? 'page' : undefined}
    className={cn(
      'group flex h-7 w-full items-center gap-2 rounded-control px-2 text-left text-body transition-colors duration-150 ease-mac',
      compact && 'justify-center px-0',
      active ? 'bg-accent-soft text-label' : 'text-label hover:bg-fill-secondary active:bg-fill',
      disabled && 'pointer-events-none opacity-40'
    )}
  >
    <span
      aria-hidden
      className={cn(
        'grid size-4 shrink-0 place-items-center [&>svg]:size-4 [&>svg]:stroke-[1.75]',
        active ? 'text-accent-text' : 'text-secondary'
      )}
    >
      {icon}
    </span>
    {!compact && <span className={cn('truncate', active && 'font-medium')}>{label}</span>}
  </button>
);
