// One background reference per camera angle. Each camera cut of a shot gets a "plate": the set
// seen from that cut's camera with the characters taken out. Seedance gets the plate of every cut in
// the pass it paints, so each angle's background matches the layout the guide video moves through.
// A painted version (`<cut>.painted.png`) replaces the plain plate once someone makes one.

import type { CameraCut, ShotState } from './types';

/** fal's reference-to-video endpoints take at most this many images. */
export const MAX_REFERENCE_IMAGES = 9;

/** The cut that stands for a shot with no camera cuts: its one camera, for the whole shot. */
export function wholeShotCut(shot: ShotState): CameraCut {
  return {
    id: 'main-camera',
    startTime: 0,
    endTime: shot.duration,
    presetId: shot.cameraPresetId,
    targetActorId: 'midpoint',
    actLabel: 'Whole shot',
  };
}

/** Every camera angle in a time range, in order. A shot without cuts has one, its main camera. */
export function plateCutsInRange(shot: ShotState, start: number, end: number): CameraCut[] {
  if (!shot.useAutoCameraCuts || shot.cameraCuts.length === 0) return [wholeShotCut(shot)];
  // A cut that only touches the range at its edge does not play in it
  const eps = Math.min(0.01, Math.max(0, end - start) / 4);
  return [...shot.cameraCuts]
    .filter((c) => c.endTime > start + eps && c.startTime < end - eps)
    .sort((a, b) => a.startTime - b.startTime);
}

/**
 * The angles of one Seedance pass that get a background image, in the order they are attached:
 * after the character sheets and the environment painting, as many as the image limit leaves room for.
 */
export function segmentPlateCuts(shot: ShotState, segStart: number, segEnd: number, taken = shot.actors.length + 1): CameraCut[] {
  // `taken`: pictures already attached before the backgrounds (character sheets and the setting)
  const room = Math.max(0, MAX_REFERENCE_IMAGES - taken);
  // Cuts that look at the same thing the same way share one picture, so a pass with many cuts still fits
  const seen = new Set<string>();
  const out: CameraCut[] = [];
  for (const cut of plateCutsInRange(shot, segStart, segEnd)) {
    if (cutNeedsNoPlate(cut, shot) || seen.has(angleKey(cut))) continue;
    seen.add(angleKey(cut));
    out.push(cut);
  }
  return out.slice(0, room);
}

/** Camera presets whose frame shows almost no background, so they take no background picture. */
const NO_PLATE_PRESETS = new Set<string>(['eye_strip_ecu']);

/** Two cuts with the same key look at the same subject through the same camera. */
const angleKey = (cut: CameraCut) => `${cut.presetId}|${cut.targetActorId}`;

/** True when a cut sends no background picture: it is framed too tightly to need one, or the shot switches its picture off. */
export function cutNeedsNoPlate(cut: CameraCut, shot?: ShotState): boolean {
  return NO_PLATE_PRESETS.has(cut.presetId) || Boolean(shot?.noPlateCuts?.includes(cut.id));
}

/** The attached cut whose background picture a cut uses: its own, or the first one in the pass with the same angle. */
export function plateCutFor(cut: CameraCut, attached: CameraCut[]): CameraCut | undefined {
  return attached.find((a) => a.id === cut.id) ?? attached.find((a) => angleKey(a) === angleKey(cut));
}

/** The moment a plate is taken: the middle of the cut, where its camera has settled. */
export function plateFrameTime(cut: CameraCut, duration: number): number {
  const t = (cut.startTime + Math.min(cut.endTime, duration)) / 2;
  return Math.max(0, Math.min(Math.max(0, duration - 0.001), t));
}

/** File name (without extension) of a cut's plate. */
export function plateFileBase(cutId: string): string {
  return cutId.replace(/[^a-z0-9_-]+/gi, '_');
}

/** Folder name for a shot's plates, under assets/environments/plates/. */
export function plateShotDir(shotId: string): string {
  return shotId.replace(/[^a-z0-9_-]+/gi, '_');
}
