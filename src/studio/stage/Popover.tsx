import React, { useEffect, useId, useRef, useState } from 'react';

interface PopoverProps {
  /** Content of the trigger button. */
  trigger: React.ReactNode;
  /** Accessible name when the trigger is icon-only. */
  label?: string;
  /** Tooltip shown on hover while the panel is closed. */
  tip?: string;
  /** Shortcut shown in the tooltip. */
  tipKey?: string;
  triggerClassName?: string;
  /** Which edge of the trigger the panel lines up with. */
  align?: 'start' | 'end';
  /** Open above the trigger (for controls near the bottom of the window). */
  side?: 'top' | 'bottom';
  panelClassName?: string;
  /** Controlled open state, when something else (a shortcut) can open it too. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onOpen?: () => void;
  children: React.ReactNode | ((close: () => void) => React.ReactNode);
}

/**
 * A button that opens a small panel. Focus moves into the panel when it opens; it closes on
 * outside click, Escape or when focus leaves, and focus returns to the button.
 */
export const Popover: React.FC<PopoverProps> = ({
  trigger,
  label,
  tip,
  tipKey,
  triggerClassName = 'btn',
  align = 'end',
  side = 'bottom',
  panelClassName = '',
  open: controlledOpen,
  onOpenChange,
  onOpen,
  children,
}) => {
  const [ownOpen, setOwnOpen] = useState(false);
  const open = controlledOpen ?? ownOpen;
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  const setOpen = (next: boolean) => {
    if (next && !open) onOpen?.();
    setOwnOpen(next);
    onOpenChange?.(next);
  };
  const setOpenRef = useRef(setOpen);
  setOpenRef.current = setOpen;

  useEffect(() => {
    if (!open) return;
    panelRef.current?.focus();
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpenRef.current(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpenRef.current(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };

  return (
    <div
      className="popover"
      ref={rootRef}
      onBlur={(e) => {
        // Tabbing out of the panel closes it
        if (open && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false);
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className={triggerClassName}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        data-open={open}
        data-tip={tip}
        data-key={tipKey}
        onClick={() => setOpen(!open)}
      >
        {trigger}
      </button>
      {open && (
        <div
          id={panelId}
          ref={panelRef}
          role="dialog"
          aria-label={label}
          tabIndex={-1}
          className={`popover-panel ${panelClassName}`}
          data-align={align}
          data-side={side}
        >
          {typeof children === 'function' ? children(close) : children}
        </div>
      )}
    </div>
  );
};

interface SegmentedProps<T extends string | number> {
  label: string;
  value: T;
  options: Array<{ value: T; label: string; hint?: string; hintKey?: string }>;
  onChange: (value: T) => void;
}

/**
 * A small set of mutually exclusive choices, as one control. Behaves as a radio group: one tab
 * stop, and the arrow keys move the choice.
 */
export function Segmented<T extends string | number>({ label, value, options, onChange }: SegmentedProps<T>) {
  const groupRef = useRef<HTMLDivElement>(null);

  const move = (e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    e.stopPropagation();
    const i = options.findIndex((o) => o.value === value);
    const next = options[(i + step + options.length) % options.length];
    onChange(next.value);
    requestAnimationFrame(() => groupRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus());
  };

  return (
    <div ref={groupRef} className="seg" role="radiogroup" aria-label={label} onKeyDown={move}>
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          className={o.value === value ? 'active' : ''}
          data-tip={o.hint}
          data-key={o.hintKey}
          onClick={(e) => {
            onChange(o.value);
            // A mouse click should not leave the arrow keys pointing at this control
            if (e.detail > 0 && !e.currentTarget.closest('dialog, .popover-panel')) e.currentTarget.blur();
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
