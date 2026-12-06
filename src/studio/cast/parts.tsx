import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, Loader2, Lock, Trash2, X } from 'lucide-react';
import type { HairProxyStyle } from '../../core/types';
import { Portrait, PortraitLook } from '../Portrait';

/** What the shared portrait needs to stand for one character in lists and headings. */
export interface AvatarSource {
  id: string;
  skinHex: string;
  hairHex: string;
  outfitPrimaryHex: string;
  accentHex: string;
  hairStyle: HairProxyStyle;
  locked: boolean;
}

const HEX = /^#[0-9a-f]{6}$/i;

/** The colours a character's stand-in bust is drawn in, for one the cast list does not know yet. */
export const lookOf = (c: Omit<AvatarSource, 'id' | 'locked'>): PortraitLook => ({
  skin: c.skinHex,
  hair: c.hairHex,
  outfit: c.outfitPrimaryHex,
  accent: c.accentHex,
  hairStyle: c.hairStyle,
});

/** The same face the rest of the app shows for this character, with a mark when their look is locked. */
export function Avatar({ character, large }: { character: AvatarSource; large?: boolean }) {
  return (
    <span className={`cast-avatar${large ? ' cast-avatar-large' : ''}`}>
      <Portrait id={character.id} size={large ? 56 : 36} look={lookOf(character)} />
      {character.locked && (
        <span className="cast-avatar-lock" role="img" aria-label="Locked">
          <Lock size={large ? 12 : 10} strokeWidth={2.4} />
        </span>
      )}
    </span>
  );
}

/** A labelled value. Locked characters are read, not edited, so they get plain text. */
export function ReadField({ label, value, wide }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={`field cast-read${wide ? ' cast-wide' : ''}`}>
      <span>{label}</span>
      {value.trim() ? <p>{value}</p> : <p className="cast-read-empty">Not described yet</p>}
    </div>
  );
}

export function TextField(props: {
  label: string;
  value: string;
  locked: boolean;
  placeholder?: string;
  onChange: (value: string) => void;
}) {
  if (props.locked) return <ReadField label={props.label} value={props.value} />;
  return (
    <label className="field">
      <span>{props.label}</span>
      <input
        type="text"
        value={props.value}
        placeholder={props.placeholder}
        onChange={(e) => props.onChange(e.target.value)}
      />
    </label>
  );
}

export function AreaField(props: {
  label: string;
  value: string;
  locked: boolean;
  placeholder?: string;
  onChange: (value: string) => void;
}) {
  if (props.locked) return <ReadField label={props.label} value={props.value} />;
  return (
    <label className="field">
      <span>{props.label}</span>
      <textarea
        className="cast-area"
        value={props.value}
        placeholder={props.placeholder}
        onChange={(e) => props.onChange(e.target.value)}
      />
    </label>
  );
}

export function SelectField<T extends string>(props: {
  label: string;
  value: T;
  locked?: boolean;
  wide?: boolean;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  if (props.locked) {
    const current = props.options.find((o) => o.value === props.value);
    return <ReadField label={props.label} value={current?.label ?? props.value} wide={props.wide} />;
  }
  return (
    <label className={`field${props.wide ? ' cast-wide' : ''}`}>
      <span>{props.label}</span>
      <select value={props.value} onChange={(e) => props.onChange(e.target.value as T)}>
        {props.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** One palette colour: the chip is the control, the system picker opens from it. */
export function Swatch(props: { label: string; value: string; locked: boolean; onChange: (hex: string) => void }) {
  const chip = (
    <span className="cast-swatch-chip" style={{ background: props.value }}>
      {!props.locked && (
        <input
          type="color"
          aria-label={`${props.label} colour`}
          value={HEX.test(props.value) ? props.value : '#000000'}
          onChange={(e) => props.onChange(e.target.value)}
        />
      )}
    </span>
  );
  return props.locked ? (
    <div className="cast-swatch">
      {chip}
      <span>{props.label}</span>
    </div>
  ) : (
    <label className="cast-swatch">
      {chip}
      <span>{props.label}</span>
    </label>
  );
}

/** Progress, result or failure of the last action, shown beside the controls that caused it. */
export function StatusLine(props: { busy: boolean; message: string | null; error: string | null; onDismiss: () => void }) {
  if (props.error) {
    return (
      <div className="cast-alert" role="alert">
        <p>{props.error}</p>
        <button type="button" className="icon-btn" aria-label="Dismiss this message" onClick={props.onDismiss}>
          <X size={15} />
        </button>
      </div>
    );
  }
  return (
    <p className="cast-status" role="status" data-shown={props.message ? 'true' : undefined}>
      {props.message && (props.busy ? <Loader2 size={15} className="cast-spin" /> : <Check size={15} />)}
      {props.message && <span>{props.message}</span>}
    </p>
  );
}

/** Secondary tooling: there when wanted, folded away otherwise. */
export function Fold(props: {
  summary: React.ReactNode;
  open?: boolean;
  onToggle?: (open: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <details
      className="cast-fold"
      open={props.open}
      onToggle={props.onToggle ? (e) => props.onToggle?.(e.currentTarget.open) : undefined}
    >
      <summary>
        <ChevronRight size={15} className="cast-fold-mark" aria-hidden="true" />
        {props.summary}
      </summary>
      <div className="cast-fold-body">{props.children}</div>
    </details>
  );
}

/** Tracks a file being dragged over an area, and hands over the first file dropped on it. */
export function useFileDrop(onFile: (file: File) => void) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const bind = {
    onDragEnter: (e: React.DragEvent) => {
      if (!Array.from(e.dataTransfer.types).includes('Files')) return;
      depth.current += 1;
      setOver(true);
    },
    onDragOver: (e: React.DragEvent) => e.preventDefault(),
    onDragLeave: () => {
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setOver(false);
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      depth.current = 0;
      setOver(false);
      const file = e.dataTransfer.files?.[0];
      if (file) onFile(file);
    },
  };
  return { over, bind };
}

/**
 * A bin button that asks before it acts. The question and its two answers replace the button in
 * place; Escape or a click elsewhere keeps the thing.
 */
export function useConfirm() {
  const [askingId, setAskingId] = useState<string | null>(null);
  const [workingId, setWorkingId] = useState<string | null>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<string | null>(null);

  useEffect(() => {
    if (!askingId) {
      // Hand focus back to the bin that opened the question, if it is still there
      if (returnTo.current) {
        document.querySelector<HTMLElement>(`[data-confirm-opener="${CSS.escape(returnTo.current)}"]`)?.focus();
        returnTo.current = null;
      }
      return;
    }
    keepRef.current?.focus();
    const onDown = (e: PointerEvent) => {
      if (groupRef.current && !groupRef.current.contains(e.target as Node)) setAskingId(null);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [askingId]);

  return {
    askingId,
    workingId,
    groupRef,
    keepRef,
    ask: (id: string) => setAskingId(id),
    keep: (id: string) => {
      returnTo.current = id;
      setAskingId(null);
    },
    confirm: async (id: string, act: () => Promise<void>) => {
      setWorkingId(id);
      try {
        await act();
      } finally {
        setWorkingId(null);
        setAskingId(null);
      }
    },
  };
}

export function ConfirmQuestion(props: {
  confirm: ReturnType<typeof useConfirm>;
  id: string;
  question: string;
  yes: string;
  busyLabel: string;
  onConfirm: () => Promise<void>;
  className?: string;
}) {
  const { confirm, id } = props;
  const working = confirm.workingId === id;
  return (
    <div
      ref={confirm.groupRef}
      className={`cast-confirm ${props.className ?? ''}`}
      role="group"
      aria-label={props.question}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !working) {
          e.stopPropagation();
          confirm.keep(id);
        }
      }}
    >
      <p>{props.question}</p>
      <div className="cast-confirm-answers">
        <button
          type="button"
          className="btn danger"
          disabled={working}
          onClick={() => void confirm.confirm(id, props.onConfirm)}
        >
          {working ? <Loader2 size={14} className="cast-spin" /> : <Trash2 size={14} />}
          {working ? props.busyLabel : props.yes}
        </button>
        <button ref={confirm.keepRef} type="button" className="btn" disabled={working} onClick={() => confirm.keep(id)}>
          Keep
        </button>
      </div>
    </div>
  );
}
