import * as React from 'react';
import * as SelectPrimitive from '@radix-ui/react-select';
import { Check, ChevronsUpDown } from 'lucide-react';

import { cn } from '../../lib/utils';

export interface PopupOption<T extends string> {
  value: T;
  label: React.ReactNode;
  description?: React.ReactNode;
  disabled?: boolean;
}

export interface PopupButtonProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: Array<PopupOption<T>>;
  placeholder?: string;
  size?: 'small' | 'regular';
  disabled?: boolean;
  className?: string;
  'aria-label'?: string;
  /** Optional leading icon inside the button. */
  icon?: React.ReactNode;
}

/** macOS pop-up button (a Radix Select styled like AppKit's NSPopUpButton). */
export function PopupButton<T extends string>({
  value,
  onChange,
  options,
  placeholder,
  size = 'regular',
  disabled,
  className,
  icon,
  ...aria
}: PopupButtonProps<T>): React.ReactElement {
  return (
    <SelectPrimitive.Root value={value} onValueChange={(v) => onChange(v as T)} disabled={disabled}>
      <SelectPrimitive.Trigger
        aria-label={aria['aria-label']}
        className={cn(
          'inline-flex min-w-0 items-center gap-1.5 rounded-control bg-raised pl-2.5 pr-1.5 text-left text-label shadow-raised transition-colors duration-150 ease-mac hover:brightness-[0.98] disabled:opacity-40 data-[placeholder]:text-tertiary [&>span]:truncate',
          size === 'small' ? 'h-[22px] text-callout' : 'h-7 text-body',
          className
        )}
      >
        {icon && <span className="shrink-0 text-secondary [&_svg]:size-3.5">{icon}</span>}
        <span className="min-w-0 flex-1 truncate">
          <SelectPrimitive.Value placeholder={placeholder} />
        </span>
        <SelectPrimitive.Icon asChild>
          <ChevronsUpDown className="size-3.5 shrink-0 text-secondary" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={4}
          className="z-50 max-h-[min(360px,var(--radix-select-content-available-height))] min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-menu border border-separator bg-content p-1 text-body text-label shadow-popover"
        >
          <SelectPrimitive.Viewport>
            {options.map((o) => (
              <SelectPrimitive.Item
                key={o.value}
                value={o.value}
                disabled={o.disabled}
                className="relative flex cursor-default select-none items-start gap-2 rounded-[5px] py-1 pl-6 pr-3 outline-none data-[disabled]:opacity-40 data-[highlighted]:bg-accent data-[highlighted]:text-on-accent"
              >
                <SelectPrimitive.ItemIndicator className="absolute left-1.5 top-[5px]">
                  <Check className="size-3.5" strokeWidth={2.5} />
                </SelectPrimitive.ItemIndicator>
                <div className="min-w-0">
                  <SelectPrimitive.ItemText>{o.label}</SelectPrimitive.ItemText>
                  {o.description && (
                    <div className="text-subheadline opacity-70">{o.description}</div>
                  )}
                </div>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
