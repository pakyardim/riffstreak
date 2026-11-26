import * as React from 'react';
import { Minus, Plus, Search, X } from 'lucide-react';

import { cn } from '../../lib/utils';

// ---------------------------------------------------------------------------
// Button
// ---------------------------------------------------------------------------

export type MacButtonVariant = 'default' | 'prominent' | 'borderless' | 'destructive';
export type MacControlSize = 'small' | 'regular' | 'large';

const BUTTON_SIZE: Record<MacControlSize, string> = {
  small: 'h-[22px] px-2 text-callout gap-1',
  regular: 'h-7 px-3 text-body gap-1.5',
  large: 'h-[34px] px-4 text-body font-medium gap-2',
};

const BUTTON_VARIANT: Record<MacButtonVariant, string> = {
  default:
    'bg-fill text-label hover:bg-[color-mix(in_srgb,var(--rs-fill)_100%,var(--rs-label)_6%)] active:brightness-95',
  prominent: 'bg-accent text-on-accent font-medium hover:brightness-105 active:brightness-95',
  borderless: 'bg-transparent text-label hover:bg-fill-secondary active:bg-fill',
  destructive: 'bg-fill text-red-text hover:bg-[color-mix(in_srgb,var(--rs-red)_14%,transparent)]',
};

export interface MacButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: MacButtonVariant;
  size?: MacControlSize;
  icon?: React.ReactNode;
}

export const MacButton = React.forwardRef<HTMLButtonElement, MacButtonProps>(
  ({ variant = 'default', size = 'regular', icon, className, children, type, ...props }, ref) => (
    <button
      ref={ref}
      type={type ?? 'button'}
      className={cn(
        'inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-control transition-[background-color,filter,opacity] duration-150 ease-mac disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4 [&_svg]:shrink-0',
        BUTTON_SIZE[size],
        BUTTON_VARIANT[variant],
        className
      )}
      {...props}
    >
      {icon}
      {children}
    </button>
  )
);
MacButton.displayName = 'MacButton';

// ---------------------------------------------------------------------------
// IconButton (toolbar style, optional toggle state)
// ---------------------------------------------------------------------------

export interface IconButtonProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  /**
   * Accessible name, also the tooltip unless `tooltip` is given. Keep it stable for toggles
   * (e.g. "Inspector"): `active` already exposes the on/off state through aria-pressed.
   */
  label: string;
  /** Tooltip text when it should differ from the accessible name (e.g. "Hide inspector"). */
  tooltip?: string;
  icon: React.ReactNode;
  size?: MacControlSize;
  /** Toggle state: shows an accent tint when true. */
  active?: boolean;
}

const ICON_SIZE: Record<MacControlSize, string> = {
  small: 'size-[22px] [&_svg]:size-3.5',
  regular: 'size-7 [&_svg]:size-4',
  large: 'size-[34px] [&_svg]:size-[18px]',
};

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ label, tooltip, icon, size = 'regular', active, className, type, ...props }, ref) => (
    <button
      ref={ref}
      type={type ?? 'button'}
      aria-label={label}
      aria-pressed={active === undefined ? undefined : active}
      title={tooltip ?? label}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-control transition-colors duration-150 ease-mac disabled:pointer-events-none disabled:opacity-40',
        ICON_SIZE[size],
        active
          ? 'bg-accent-soft text-accent-text'
          : 'text-secondary hover:bg-fill-secondary hover:text-label active:bg-fill',
        className
      )}
      {...props}
    >
      {icon}
    </button>
  )
);
IconButton.displayName = 'IconButton';

// ---------------------------------------------------------------------------
// SegmentedControl
// ---------------------------------------------------------------------------

export interface SegmentOption<T extends string> {
  value: T;
  label: React.ReactNode;
  icon?: React.ReactNode;
  disabled?: boolean;
  title?: string;
}

export interface SegmentedControlProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: Array<SegmentOption<T>>;
  size?: MacControlSize;
  className?: string;
  'aria-label'?: string;
  disabled?: boolean;
}

const SEGMENT_HEIGHT: Record<MacControlSize, string> = {
  small: 'h-[22px] text-callout',
  regular: 'h-7',
  large: 'h-[34px]',
};

export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  size = 'regular',
  className,
  disabled,
  ...rest
}: SegmentedControlProps<T>): React.ReactElement {
  const h = SEGMENT_HEIGHT[size];
  const groupRef = React.useRef<HTMLDivElement>(null);
  const enabled = options.filter((o) => !disabled && !o.disabled);
  // Roving tabindex: one Tab stop (the selected segment, or the first enabled one).
  const tabStop = enabled.some((o) => o.value === value) ? value : enabled[0]?.value;

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (enabled.length === 0) return;
    const i = Math.max(
      0,
      enabled.findIndex((o) => o.value === value)
    );
    let next: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (i + 1) % enabled.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp')
      next = (i - 1 + enabled.length) % enabled.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = enabled.length - 1;
    if (next === null) return;
    e.preventDefault();
    const target = enabled[next].value;
    if (target !== value) onChange(target);
    groupRef.current
      ?.querySelector<HTMLButtonElement>(`[data-segment-index="${options.indexOf(enabled[next])}"]`)
      ?.focus();
  };

  return (
    <div
      ref={groupRef}
      role="radiogroup"
      aria-label={rest['aria-label']}
      aria-disabled={disabled || undefined}
      onKeyDown={onKeyDown}
      className={cn(
        'inline-flex items-stretch rounded-control bg-fill p-0.5',
        h,
        disabled && 'opacity-40',
        className
      )}
    >
      {options.map((o, index) => {
        const selected = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={selected}
            data-segment-index={index}
            tabIndex={o.value === tabStop ? 0 : -1}
            title={o.title}
            disabled={disabled || o.disabled}
            onClick={() => onChange(o.value)}
            className={cn(
              'inline-flex min-w-max flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-[5px] px-3 transition-[background-color,box-shadow,color] duration-150 ease-mac [&_svg]:size-3.5',
              selected
                ? 'bg-raised text-label shadow-raised font-medium'
                : 'text-secondary hover:text-label disabled:hover:text-secondary'
            )}
          >
            {o.icon}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Switch
// ---------------------------------------------------------------------------

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  disabled?: boolean;
  size?: 'small' | 'regular';
  className?: string;
  id?: string;
}

export const Switch: React.FC<SwitchProps> = ({
  checked,
  onChange,
  label,
  disabled,
  size = 'regular',
  className,
  id,
}) => {
  const track = size === 'small' ? 'h-4 w-[26px]' : 'h-[22px] w-[38px]';
  const knob =
    size === 'small'
      ? 'size-3 data-[on=true]:translate-x-[10px]'
      : 'size-[18px] data-[on=true]:translate-x-4';
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex shrink-0 items-center rounded-full p-0.5 transition-colors duration-200 ease-mac disabled:opacity-40',
        track,
        checked ? 'bg-accent' : 'bg-fill',
        className
      )}
    >
      <span
        data-on={checked}
        className={cn(
          'block rounded-full bg-knob shadow-raised transition-transform duration-200 ease-mac',
          knob
        )}
      />
    </button>
  );
};

// ---------------------------------------------------------------------------
// Slider
// ---------------------------------------------------------------------------

export interface SliderProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  onCommit?: (value: number) => void;
  disabled?: boolean;
  className?: string;
  'aria-label'?: string;
  'aria-valuetext'?: string;
}

export const Slider: React.FC<SliderProps> = ({
  value,
  min,
  max,
  step = 1,
  onChange,
  onCommit,
  disabled,
  className,
  ...aria
}) => {
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      disabled={disabled}
      aria-label={aria['aria-label']}
      aria-valuetext={aria['aria-valuetext']}
      onChange={(e) => onChange(Number(e.target.value))}
      onPointerUp={(e) => onCommit?.(Number((e.target as HTMLInputElement).value))}
      onKeyUp={(e) => onCommit?.(Number((e.target as HTMLInputElement).value))}
      style={{ '--rs-slider-pct': `${pct}%` } as React.CSSProperties}
      className={cn('rs-slider w-full disabled:opacity-40', className)}
    />
  );
};

// ---------------------------------------------------------------------------
// SearchField
// ---------------------------------------------------------------------------

export interface SearchFieldProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value' | 'size'> {
  value: string;
  onChange: (value: string) => void;
}

export const SearchField: React.FC<SearchFieldProps> = ({
  value,
  onChange,
  className,
  placeholder = 'Search',
  ...props
}) => (
  <label
    className={cn(
      'flex h-7 w-56 items-center gap-1.5 rounded-control bg-fill-secondary px-2 text-body focus-within:bg-content focus-within:ring-[3px] focus-within:ring-[color-mix(in_srgb,var(--rs-accent)_40%,transparent)]',
      className
    )}
  >
    <Search className="size-3.5 shrink-0 text-secondary" aria-hidden />
    <input
      type="search"
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      className="min-w-0 flex-1 bg-transparent text-label placeholder:text-tertiary focus:outline-none focus-visible:shadow-none [&::-webkit-search-cancel-button]:hidden"
      {...props}
    />
    {value && (
      <button
        type="button"
        aria-label="Clear search"
        onClick={() => onChange('')}
        className="grid size-4 place-items-center rounded-full bg-tertiary text-window"
      >
        <X className="size-2.5" strokeWidth={3} />
      </button>
    )}
  </label>
);

// ---------------------------------------------------------------------------
// Stepper (number field with - / +; optionally editable, like NSTextField + NSStepper)
// ---------------------------------------------------------------------------

export interface StepperProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  /** Called with a clamped value. When `editable`, typing commits on blur / Enter. */
  onChange: (value: number) => void;
  format?: (value: number) => string;
  /** Let the user type the value (integers). The value is then shown unformatted. */
  editable?: boolean;
  size?: 'small' | 'regular';
  disabled?: boolean;
  className?: string;
  title?: string;
  'aria-label'?: string;
}

const STEPPER_SIZE = {
  small: {
    root: 'h-[22px] text-callout',
    button: 'w-5',
    icon: 'size-3',
    value: 'min-w-11',
    input: 'w-9',
  },
  regular: {
    root: 'h-7 text-body',
    button: 'w-7',
    icon: 'size-3.5',
    value: 'min-w-14',
    input: 'w-12',
  },
} as const;

export const Stepper: React.FC<StepperProps> = ({
  value,
  min,
  max,
  step = 1,
  onChange,
  format,
  editable,
  size = 'regular',
  disabled,
  className,
  title,
  ...aria
}) => {
  const [text, setText] = React.useState(String(value));
  React.useEffect(() => setText(String(value)), [value]);
  const clamp = (v: number) => Math.min(max, Math.max(min, v));
  const sz = STEPPER_SIZE[size];
  const label = aria['aria-label'];
  const nudge = (dir: 1 | -1) => {
    const next = clamp(value + dir * step);
    if (next !== value) onChange(next);
  };
  const commitText = () => {
    const n = Number.parseInt(text, 10);
    if (!Number.isFinite(n)) {
      setText(String(value));
      return;
    }
    const clamped = clamp(n);
    setText(String(clamped));
    if (clamped !== value) onChange(clamped);
  };
  const buttonClass = cn(
    'focus-ring-inset grid place-items-center text-secondary hover:text-label',
    !disabled && 'disabled:opacity-40',
    sz.button
  );
  return (
    <div
      className={cn(
        'inline-flex shrink-0 items-stretch overflow-hidden rounded-control bg-fill',
        sz.root,
        disabled && 'opacity-40',
        className
      )}
      role="group"
      aria-label={label}
      title={title}
    >
      <button
        type="button"
        aria-label={label ? `Decrease ${label.toLowerCase()}` : 'Decrease'}
        disabled={disabled || value <= min}
        onClick={() => nudge(-1)}
        className={buttonClass}
      >
        <Minus className={sz.icon} />
      </button>
      {editable ? (
        <input
          type="text"
          inputMode="numeric"
          aria-label={label}
          value={text}
          disabled={disabled}
          onChange={(e) => setText(e.target.value.replace(/[^\d]/g, ''))}
          onBlur={commitText}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.currentTarget.blur();
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              nudge(1);
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              nudge(-1);
            }
          }}
          className={cn(
            'focus-ring-inset tabular min-w-0 border-x border-separator bg-transparent text-center text-label focus:bg-content focus:outline-none',
            sz.input
          )}
        />
      ) : (
        <span
          className={cn(
            'tabular grid place-items-center border-x border-separator px-2 text-label',
            sz.value
          )}
        >
          {format ? format(value) : value}
        </span>
      )}
      <button
        type="button"
        aria-label={label ? `Increase ${label.toLowerCase()}` : 'Increase'}
        disabled={disabled || value >= max}
        onClick={() => nudge(1)}
        className={buttonClass}
      >
        <Plus className={sz.icon} />
      </button>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Kbd
// ---------------------------------------------------------------------------

export const Kbd: React.FC<{ children: React.ReactNode; className?: string }> = ({
  children,
  className,
}) => (
  <kbd
    className={cn(
      'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[4px] border border-separator bg-content px-1 font-sans text-subheadline text-secondary',
      className
    )}
  >
    {children}
  </kbd>
);
