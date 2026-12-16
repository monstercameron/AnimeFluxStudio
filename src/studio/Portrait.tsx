import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { trpc } from '../core/sqliteClient';
import type { CharacterConfig, HairProxyStyle } from '../core/types';
import { createClientLogger } from '../core/clientLog';
import { onRouteChange } from './router';

const log = createClientLogger('studio');

/** Each picture that fails to load is logged once, however many portraits show it. */
const reportedImages = new Set<string>();
function imageFailed(kind: 'portrait' | 'sheet', url: string) {
  if (reportedImages.has(url)) return;
  reportedImages.add(url);
  log.warn('image.failed', { kind, url });
}

/**
 * One face per character, the same everywhere a character is mentioned: the cast, their voice,
 * their lines of dialogue, their row on the timesheet.
 *
 * The picture is, in order: the character's approved "main portrait" concept; the face cut from
 * their character sheet; and, for a character nobody has drawn yet, their initials on a backdrop
 * of their own with a strip of their costume colours.
 */

export interface PortraitLook {
  skin: string;
  hair: string;
  outfit: string;
  accent: string;
  hairStyle: HairProxyStyle;
}

/** A square cut from the sheet: centre as fractions of its width and height, side as a fraction of its width. */
export interface PortraitCrop {
  x: number;
  y: number;
  size: number;
}

export interface PortraitRecord {
  id: string;
  name: string;
  portraitUrl: string | null;
  sheetUrl: string | null;
  crop: PortraitCrop | null;
  look: PortraitLook;
}

/** Where the front view's head is on the sheets this studio draws (four standing views, left to right). */
export const DEFAULT_SHEET_CROP: PortraitCrop = { x: 0.116, y: 0.185, size: 0.125 };

const DEFAULT_LOOK: PortraitLook = { skin: '#e8c9a9', hair: '#2a2622', outfit: '#4a4640', accent: '#a9cbaa', hairStyle: 'spiky' };

// ---------------------------------------------------------------- shared cache

let records: ReadonlyMap<string, PortraitRecord> = new Map();
const listeners = new Set<() => void>();
let loading: Promise<void> | null = null;
let loadedOnce = false;
/** Bumped when the window moves to another series, so an answer for the old one is thrown away. */
let generation = 0;

/** Forget every picture and fetch the cast of the series the window is in now. */
export function resetPortraits(): Promise<void> {
  generation += 1;
  records = new Map();
  loading = null;
  listeners.forEach((l) => l());
  return refreshPortraits();
}

/** Fetch the cast's pictures again. Call it after saving a character, a sheet or a portrait. */
export function refreshPortraits(): Promise<void> {
  const asked = generation;
  loading ??= trpc.listRosterCharacters
    .query()
    .then((roster) => {
      if (asked !== generation) return;
      records = new Map(
        roster.map((r) => [
          r.id,
          {
            id: r.id,
            name: r.name,
            portraitUrl: r.portraitUrl ?? null,
            sheetUrl: r.sheetUrl,
            crop: r.portraitCrop ?? null,
            look: { skin: r.skinHex, hair: r.hairHex, outfit: r.outfitPrimaryHex, accent: r.accentHex, hairStyle: r.hairStyle },
          },
        ])
      );
      loadedOnce = true;
      listeners.forEach((l) => l());
    })
    .catch((err: unknown) => {
      // The server is away: the paper-cut busts still stand in
      log.error('roster.load.failed', err);
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!loadedOnce) void refreshPortraits();
  return () => listeners.delete(listener);
}

if (typeof window !== 'undefined') {
  // Someone may have drawn or approved a portrait elsewhere (another page, the agent)
  window.addEventListener('focus', () => void refreshPortraits());
  onRouteChange(() => void refreshPortraits());
}

/** Every character's picture record, by id. */
export function usePortraits(): ReadonlyMap<string, PortraitRecord> {
  return useSyncExternalStore(
    subscribe,
    () => records,
    () => records
  );
}

/** The look of a character as the shot has them, for one who is not in the cast list. */
export function lookFromCharacter(character: CharacterConfig): PortraitLook {
  const p = character.palette;
  return { skin: p.skin, hair: p.hair, outfit: p.outfitPrimary, accent: p.accent, hairStyle: character.hairStyle };
}

// ---------------------------------------------------------------- the picture

interface PortraitProps {
  /** The character's id; their picture is looked up from the cast. */
  id: string;
  /** Pixels across. Default 28. */
  size?: number;
  /** A colour to ring the picture with: the character's colour on the timesheet, to tie the two together. */
  ring?: string;
  /** Costume colours for the strip under the initials, when the cast list has no record (or while it loads). */
  look?: Partial<PortraitLook>;
  /** The character's name, for the initials, when the cast list has no record. */
  name?: string;
  /** Give this only where the picture stands alone, without the name beside it. */
  label?: string;
  className?: string;
}

export const Portrait: React.FC<PortraitProps> = ({ id, size = 28, ring, look, name, label, className = '' }) => {
  const record = usePortraits().get(id);
  const picture = record?.portraitUrl ?? null;
  const sheet = record?.sheetUrl ?? null;
  const [broken, setBroken] = useState<string[]>([]);
  useEffect(() => setBroken([]), [picture, sheet]);
  const markBroken = (url: string) => setBroken((prev) => (prev.includes(url) ? prev : [...prev, url]));

  const crop = record?.crop ?? DEFAULT_SHEET_CROP;
  const cropSize = crop.size > 0 && Number.isFinite(crop.size) ? crop.size : DEFAULT_SHEET_CROP.size;
  const cropX = Number.isFinite(crop.x) ? crop.x : DEFAULT_SHEET_CROP.x;
  const cropY = Number.isFinite(crop.y) ? crop.y : DEFAULT_SHEET_CROP.y;
  const style = { '--portrait-size': `${size}px`, ...(ring ? { '--portrait-ring': ring } : {}) } as React.CSSProperties;

  let content: React.ReactNode;
  if (picture && !broken.includes(picture)) {
    content = <img className="portrait-picture" src={picture} alt="" draggable={false} onError={() => { imageFailed('portrait', picture); markBroken(picture); }} />;
  } else if (sheet && !broken.includes(sheet)) {
    content = (
      <img
        className="portrait-cut"
        src={sheet}
        alt=""
        draggable={false}
        onError={() => { imageFailed('sheet', sheet); markBroken(sheet); }}
        style={{ width: `${100 / cropSize}%`, transform: `translate(${-cropX * 100}%, ${-cropY * 100}%)` }}
      />
    );
  } else {
    content = <Monogram name={record?.name ?? name ?? id} seed={id} look={{ ...DEFAULT_LOOK, ...record?.look, ...(record ? {} : look) }} />;
  }

  return (
    <span
      className={`portrait${ring ? ' portrait-ringed' : ''} ${className}`}
      style={style}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {content}
    </span>
  );
};

/** A hue that is always the same for the same character, so no two tiles look alike. */
function backdropHue(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return h % 360;
}

/** "Aino “Polecat” Karjalainen" → "AK", "Kuro (Crimson Ronin)" → "Ku", "Eli" → "El" */
export function initialsOf(name: string): string {
  const words = name
    .replace(/\(.*?\)|[“”"'‘’].*?[“”"'‘’]/g, ' ')
    .split(/\s+/)
    .filter((w) => /\p{L}/u.test(w));
  if (words.length === 0) return '?';
  const first = [...words[0]];
  if (words.length === 1) return (first[0].toUpperCase() + (first[1] ?? '').toLowerCase()).trim();
  return (first[0] + [...words[words.length - 1]][0]).toUpperCase();
}

/**
 * For a character nobody has drawn yet: their initials on a backdrop of their own, over a strip
 * of their costume colours. It claims no likeness, and no two characters share one.
 */
const Monogram: React.FC<{ name: string; seed: string; look: PortraitLook }> = ({ name, seed, look }) => {
  const hue = backdropHue(seed);
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
      <rect width="40" height="40" fill={`hsl(${hue} 22% 23%)`} />
      <text x="20" y="17.5" textAnchor="middle" dominantBaseline="central" className="portrait-initials" fill={`hsl(${hue} 30% 88%)`}>
        {initialsOf(name)}
      </text>
      <rect y="32" width="40" height="8" fill={look.outfit} />
      <rect y="32" width="14" height="8" fill={look.hair} />
      <rect x="28" y="32" width="12" height="8" fill={look.accent} />
      <rect y="31.4" width="40" height="0.8" fill="#000" opacity="0.35" />
    </svg>
  );
};
