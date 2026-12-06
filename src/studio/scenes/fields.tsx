import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * A text that is edited where it is read. The draft is kept here; it is saved when the field is
 * left, and after a short pause in typing when `delay` is given. While it has focus, what the
 * server sends back never overwrites what is being typed.
 */
export function useDraft(value: string, save: (next: string) => void, opts: { delay?: number; allowEmpty?: boolean } = {}) {
  const { delay = 0, allowEmpty = false } = opts;
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  const saved = useRef(value);
  const timer = useRef(0);
  const saveRef = useRef(save);
  saveRef.current = save;

  useEffect(() => {
    saved.current = value;
    if (!focused.current) setDraft(value);
  }, [value]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const commit = (text: string) => {
    window.clearTimeout(timer.current);
    const next = text.trim();
    if (!next && !allowEmpty) {
      // A blank is not a change: put back what was there
      setDraft(saved.current);
      return;
    }
    if (next === saved.current) return;
    saved.current = next;
    saveRef.current(next);
  };

  return {
    draft,
    revert: () => setDraft(saved.current),
    bind: {
      value: draft,
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        const text = e.target.value;
        setDraft(text);
        if (delay) {
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => commit(text), delay);
        }
      },
      onFocus: () => {
        focused.current = true;
      },
      onBlur: () => {
        focused.current = false;
        commit(draft);
      },
    },
  };
}

/** A text box that grows with what is in it, so a line reads as text and not as a form. */
export const AutoText: React.FC<
  Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'onChange' | 'value'> & {
    value: string;
    onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => void;
    /** Enter leaves the field (and so saves it); Shift+Enter makes a new line. */
    enterCommits?: boolean;
  }
> = ({ value, onChange, enterCommits = true, onKeyDown, ...rest }) => {
  const ref = useRef<HTMLTextAreaElement>(null);
  const fit = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  };
  useLayoutEffect(fit, [value]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <textarea
      {...rest}
      ref={ref}
      rows={1}
      value={value}
      onChange={onChange}
      onKeyDown={(e) => {
        onKeyDown?.(e);
        if (e.defaultPrevented) return;
        if (enterCommits && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
    />
  );
};
