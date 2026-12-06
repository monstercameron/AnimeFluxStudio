import type { ActorTrack, CameraCut, ShotState } from '../../core/types';

/** A camera cut as the viewer sees it: numbered, with its act and its own name split apart. */
export interface CutView {
  id: string;
  number: number; // 1-based position in the shot
  start: number;
  end: number;
  act: number | null;
  name: string;
  presetId: CameraCut['presetId'];
}

/** A run of consecutive cuts that share an act number; shown as a chapter. */
export interface ActView {
  number: number;
  title: string; // the name of the act's opening cut
  start: number;
  end: number;
}

const ACT_LABEL = /^\s*act\s+(\d+)\s*[·:—–-]\s*(.+)$/i;

export function buildCutViews(cuts: CameraCut[]): { cuts: CutView[]; acts: ActView[] } {
  const sorted = [...cuts].sort((a, b) => a.startTime - b.startTime);
  const views: CutView[] = sorted.map((c, i) => {
    const m = ACT_LABEL.exec(c.actLabel);
    return {
      id: c.id,
      number: i + 1,
      start: c.startTime,
      end: c.endTime,
      act: m ? Number(m[1]) : null,
      name: m ? m[2].trim() : c.actLabel,
      presetId: c.presetId,
    };
  });
  const acts: ActView[] = [];
  for (const v of views) {
    if (v.act === null) continue;
    const last = acts[acts.length - 1];
    if (last && last.number === v.act) last.end = v.end;
    else acts.push({ number: v.act, title: v.name, start: v.start, end: v.end });
  }
  return { cuts: views, acts };
}

/** Index of the cut playing at `t`, or -1. Cuts are contiguous, so the last one that has started wins. */
export function cutIndexAt(cuts: CutView[], t: number): number {
  let idx = -1;
  for (let i = 0; i < cuts.length; i++) {
    if (cuts[i].start <= t + 1e-6) idx = i;
    else break;
  }
  return idx;
}

/** "Twin Samurai Duel — 60s @ 15fps Action" → "Twin Samurai Duel" */
export function shotDisplayTitle(title: string): string {
  return title.split(/\s+[—–]\s+/)[0].trim() || title;
}

/** "Kuro (Crimson Ronin)" → { name: "Kuro", epithet: "Crimson Ronin" } */
export function splitActorName(full: string): { name: string; epithet: string } {
  const m = /^(.*?)\s*\((.+)\)\s*$/.exec(full);
  return m ? { name: m[1].trim(), epithet: m[2].trim() } : { name: full.trim(), epithet: '' };
}

/** The colour that identifies a character on the timesheet and in chips: their strongest costume colour. */
export function actorColor(actor: ActorTrack): string {
  const p = actor.character.palette;
  return p.accent || p.outfitPrimary;
}

export function nearestKeyframe(actor: ActorTrack, t: number, tolerance: number) {
  let best: ActorTrack['keyframes'][number] | null = null;
  for (const k of actor.keyframes) {
    const d = Math.abs(k.time - t);
    if (d <= tolerance && (!best || d < Math.abs(best.time - t))) best = k;
  }
  return best;
}

export type { ShotState };

/** The key pose before or after `t` on a character's row, for stepping between keys. */
export function neighbourKeyframe(actor: ActorTrack, t: number, dir: 1 | -1) {
  const sorted = [...actor.keyframes].sort((a, b) => a.time - b.time);
  if (dir > 0) return sorted.find((k) => k.time > t + 1e-4) ?? null;
  return [...sorted].reverse().find((k) => k.time < t - 1e-4) ?? null;
}

/** What differs between two versions of a shot, so a change made elsewhere can be pointed at. */
export interface ShotChange {
  keyIds: Set<string>;
  fxIds: Set<string>;
  cutIds: Set<string>;
  /** Earliest moment that changed, or null when only settings did. */
  firstTime: number | null;
  /** "12 key poses and 2 effects changed" */
  summary: string;
}

function changedIds<T extends { id: string }>(before: T[], after: T[]): { ids: string[]; removed: number } {
  const old = new Map(before.map((x) => [x.id, JSON.stringify(x)]));
  const ids = after.filter((x) => old.get(x.id) !== JSON.stringify(x)).map((x) => x.id);
  const kept = new Set(after.map((x) => x.id));
  return { ids, removed: before.filter((x) => !kept.has(x.id)).length };
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function diffShots(before: ShotState, after: ShotState): ShotChange {
  const keyIds = new Set<string>();
  let keysRemoved = 0;
  let firstTime: number | null = null;
  const note = (t: number) => {
    if (firstTime === null || t < firstTime) firstTime = t;
  };
  for (const actor of after.actors) {
    const prev = before.actors.find((a) => a.character.id === actor.character.id);
    const d = changedIds(prev?.keyframes ?? [], actor.keyframes);
    keysRemoved += d.removed;
    for (const id of d.ids) {
      keyIds.add(id);
      note(actor.keyframes.find((k) => k.id === id)!.time);
    }
  }
  const fx = changedIds(before.fxMacros, after.fxMacros);
  fx.ids.forEach((id) => note(after.fxMacros.find((f) => f.id === id)!.startTime));
  const cut = changedIds(before.cameraCuts, after.cameraCuts);
  cut.ids.forEach((id) => note(after.cameraCuts.find((c) => c.id === id)!.startTime));

  const parts: string[] = [];
  if (keyIds.size) parts.push(count(keyIds.size, 'key pose', 'key poses'));
  if (fx.ids.length) parts.push(count(fx.ids.length, 'effect', 'effects'));
  if (cut.ids.length) parts.push(count(cut.ids.length, 'camera cut', 'camera cuts'));
  const removed = keysRemoved + fx.removed + cut.removed;
  let summary: string;
  if (parts.length) {
    const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
    summary = `${list} changed`;
  } else if (removed) {
    summary = `${count(removed, 'item', 'items')} removed`;
  } else if (before.actors.length !== after.actors.length) {
    summary = 'The cast changed';
  } else {
    summary = 'Shot settings changed';
  }
  return { keyIds, fxIds: new Set(fx.ids), cutIds: new Set(cut.ids), firstTime, summary };
}
