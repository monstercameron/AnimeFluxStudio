import { useEffect, useRef, useState } from 'react';

/**
 * The playhead lives outside React state. During playback it changes every display frame, and
 * re-rendering the whole studio that often is what made motion stutter. Parts that must follow
 * it exactly (the 3D picture, the timecode, the timesheet's playhead) subscribe and update the
 * DOM directly; parts that only need "roughly now" use useCoarseTime.
 */
export class Playhead {
  time = 0;
  private subs = new Set<(t: number) => void>();

  set(t: number) {
    this.time = t;
    for (const fn of this.subs) fn(t);
  }

  subscribe(fn: (t: number) => void): () => void {
    this.subs.add(fn);
    return () => {
      this.subs.delete(fn);
    };
  }
}

/** Playhead time as React state, refreshed at most every `intervalMs` (and always on the last value). */
export function useCoarseTime(playhead: Playhead, intervalMs = 120): number {
  const [time, setTime] = useState(playhead.time);
  useEffect(() => {
    let last = 0;
    let trailing = 0;
    const unsub = playhead.subscribe((t) => {
      const now = performance.now();
      window.clearTimeout(trailing);
      if (now - last >= intervalMs) {
        last = now;
        setTime(t);
      } else {
        trailing = window.setTimeout(() => {
          last = performance.now();
          setTime(playhead.time);
        }, intervalMs);
      }
    });
    setTime(playhead.time);
    return () => {
      unsub();
      window.clearTimeout(trailing);
    };
  }, [playhead, intervalMs]);
  return time;
}

/**
 * A value derived from the playhead on every frame, as React state that only changes when the
 * derived value does (compared by `key`). Keeps per-frame re-renders inside small components.
 */
export function useFrameValue<T>(playhead: Playhead, derive: (t: number) => T, key: (v: T) => string | number): T {
  const deriveRef = useRef(derive);
  deriveRef.current = derive;
  const keyRef = useRef(key);
  keyRef.current = key;
  const [value, setValue] = useState(() => derive(playhead.time));
  const lastKey = useRef<string | number>(key(value));
  useEffect(() => {
    const update = (t: number) => {
      const next = deriveRef.current(t);
      const k = keyRef.current(next);
      if (k !== lastKey.current) {
        lastKey.current = k;
        setValue(next);
      }
    };
    update(playhead.time);
    return playhead.subscribe(update);
  }, [playhead]);
  return value;
}

/**
 * Writes a timecode into one fixed-width cell per character. The display face has proportional
 * numerals, so without cells the whole readout shimmies sideways as digits change during playback.
 */
export function writeTimecode(el: HTMLElement, text: string): void {
  while (el.childElementCount < text.length) el.appendChild(document.createElement('i'));
  while (el.childElementCount > text.length) el.lastElementChild!.remove();
  for (let i = 0; i < text.length; i++) {
    const cell = el.children[i] as HTMLElement;
    if (cell.textContent !== text[i]) cell.textContent = text[i];
    cell.setAttribute('aria-hidden', 'true');
  }
  // Read out as one value, not one character at a time
  const [sec, frame] = text.split('+');
  el.setAttribute('aria-label', `${sec} ${sec === '1' ? 'second' : 'seconds'}, frame ${Number(frame)}`);
}

/** Anime timing notation: seconds + frames at the shot's frame rate, e.g. 9+06. */
export function formatTimecode(timeSec: number, fps: number): string {
  const totalFrames = Math.floor(Math.max(0, timeSec) * fps + 1e-6);
  const s = Math.floor(totalFrames / fps);
  const f = totalFrames % fps;
  return `${s}+${String(f).padStart(2, '0')}`;
}
