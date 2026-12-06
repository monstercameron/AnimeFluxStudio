// Background plates: one reference background per camera angle, kept beside the environment
// pictures under assets/environments/plates/<shot>/. Each plate is the set from one camera cut with
// the characters taken out (rendered in the browser and saved here). A painted version, made with
// ChatGPT Image from the plate, sits next to it as `<cut>.painted.png` and is used in its place.

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getCameraPreset } from '../src/core/cameras';
import { describeEnvironment, resolveEnvironment } from '../src/core/environments';
import { plateCutsInRange, plateFileBase, plateShotDir, segmentPlateCuts } from '../src/core/backgroundPlates';
import type { CameraPresetId, ShotState } from '../src/core/types';
import { callGptImageApi } from './characterCreator';
import type { AnimeBonesDB } from './db';
import { updateJob } from './jobs';
import { createLogger } from './logger';
import { runFfmpeg } from './videoExporter';

const log = createLogger('plates');

export interface PlateInput {
  cutId: string;
  startTime: number;
  endTime: number;
  presetId: CameraPresetId;
  targetActorId: string;
  actLabel: string;
  frameTime: number;
  dataUrl: string;
}

export interface PlateRecord {
  cutId: string;
  startTime: number;
  endTime: number;
  presetId: CameraPresetId;
  targetActorId: string;
  actLabel: string;
  frameTime: number;
  width: number;
  height: number;
  updatedAt: number;
  /** The plain plate rendered from the set. */
  plateUrl: string;
  platePath: string;
  /** The ChatGPT Image painting of it, when one has been made. */
  paintedUrl: string | null;
  paintedPath: string | null;
  /** Painted when there is one, else the plate: what goes to the video model. */
  bestPath: string;
  bestUrl: string;
  /** False when the shot's cuts have moved on since the plate was taken (time or camera changed). */
  current: boolean;
}

interface Manifest {
  shotId: string;
  environmentName: string;
  plates: Array<Omit<PlateRecord, 'plateUrl' | 'platePath' | 'paintedUrl' | 'paintedPath' | 'bestPath' | 'bestUrl' | 'current'>>;
}

function platesRoot(): string {
  return path.resolve(process.cwd(), 'assets', 'environments', 'plates');
}

function shotDir(shotId: string): string {
  const dir = path.join(platesRoot(), plateShotDir(shotId));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function urlFor(shotId: string, file: string): string {
  return `/assets/environments/plates/${plateShotDir(shotId)}/${file}`;
}

function readManifest(shotId: string): Manifest {
  const file = path.join(shotDir(shotId), 'plates.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Manifest;
    if (parsed && Array.isArray(parsed.plates)) return parsed;
  } catch {
    // no plates yet
  }
  return { shotId, environmentName: '', plates: [] };
}

function writeManifest(m: Manifest) {
  const file = path.join(shotDir(m.shotId), 'plates.json');
  const tmp = `${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(m, null, 1));
  fs.renameSync(tmp, file);
}

function paintedFile(dir: string, base: string): string | null {
  for (const ext of ['png', 'jpg', 'webp']) {
    const name = `${base}.painted.${ext}`;
    if (fs.existsSync(path.join(dir, name))) return name;
  }
  return null;
}

/** Saves plates rendered in the browser, replacing earlier plates of the same cuts. */
export function saveBackgroundPlates(db: AnimeBonesDB, shotId: string, plates: PlateInput[]): PlateRecord[] {
  const shot = db.loadShot(shotId);
  const dir = shotDir(shotId);
  const m = readManifest(shotId);
  m.environmentName = shot?.environmentName ?? m.environmentName;
  for (const p of plates) {
    const match = /^data:image\/png;base64,(.+)$/i.exec(p.dataUrl);
    if (!match) throw new Error(`The plate for cut ${p.cutId} is not a PNG picture.`);
    const buf = Buffer.from(match[1], 'base64');
    const base = plateFileBase(p.cutId);
    fs.writeFileSync(path.join(dir, `${base}.png`), buf);
    // A new plate makes an old painting of a different layout wrong
    const old = m.plates.find((x) => x.cutId === p.cutId);
    const moved = old && (Math.abs(old.frameTime - p.frameTime) > 0.05 || old.presetId !== p.presetId || old.targetActorId !== p.targetActorId);
    const painted = paintedFile(dir, base);
    if (moved && painted) fs.rmSync(path.join(dir, painted), { force: true });
    const { width, height } = pngSize(buf);
    const rec = {
      cutId: p.cutId,
      startTime: p.startTime,
      endTime: p.endTime,
      presetId: p.presetId,
      targetActorId: p.targetActorId,
      actLabel: p.actLabel,
      frameTime: p.frameTime,
      width,
      height,
      updatedAt: Date.now(),
    };
    m.plates = [...m.plates.filter((x) => x.cutId !== p.cutId), rec];
  }
  m.plates.sort((a, b) => a.startTime - b.startTime);
  writeManifest(m);
  log.info('plates.saved', { shotId, count: plates.length, total: m.plates.length });
  return listBackgroundPlates(db, shotId);
}

function pngSize(buf: Buffer): { width: number; height: number } {
  // PNG IHDR: width and height are the first two big-endian words after the 16-byte header
  if (buf.length < 24) return { width: 0, height: 0 };
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** The shot's plates, in cut order, each with its painted version when there is one. */
export function listBackgroundPlates(db: AnimeBonesDB, shotId: string): PlateRecord[] {
  const shot = db.loadShot(shotId);
  const dir = shotDir(shotId);
  const m = readManifest(shotId);
  const liveCuts = shot ? plateCutsInRange(shot, 0, shot.duration) : [];
  return m.plates
    .filter((p) => fs.existsSync(path.join(dir, `${plateFileBase(p.cutId)}.png`)))
    .map((p) => {
      const base = plateFileBase(p.cutId);
      const painted = paintedFile(dir, base);
      const live = liveCuts.find((c) => c.id === p.cutId);
      const current = Boolean(
        live && live.presetId === p.presetId && live.targetActorId === p.targetActorId && p.frameTime >= live.startTime && p.frameTime <= live.endTime
      );
      return {
        ...p,
        plateUrl: urlFor(shotId, `${base}.png`),
        platePath: path.join(dir, `${base}.png`),
        paintedUrl: painted ? urlFor(shotId, painted) : null,
        paintedPath: painted ? path.join(dir, painted) : null,
        bestPath: path.join(dir, painted ?? `${base}.png`),
        bestUrl: urlFor(shotId, painted ?? `${base}.png`),
        current,
      };
    });
}

/**
 * The background images for one Seedance pass, in the order its prompt names them (see
 * segmentPlateCuts). Cuts without a saved plate are left out.
 */
export function segmentPlateImages(db: AnimeBonesDB, shotId: string, shot: ShotState, segStart: number, segEnd: number, taken?: number) {
  const plates = listBackgroundPlates(db, shotId);
  return segmentPlateCuts(shot, segStart, segEnd, taken)
    .map((cut) => plates.find((p) => p.cutId === cut.id))
    .filter((p): p is PlateRecord => Boolean(p));
}

/** What ChatGPT Image is asked for, for one plate. */
function paintPrompt(shot: ShotState, plate: PlateRecord, matchStyle: boolean): string {
  const env = describeEnvironment(resolveEnvironment(shot).environment);
  const cam = getCameraPreset(plate.presetId);
  // A camera that looks down sees ground, not the skyline the setting's painting shows
  const lookingDown = ['high_angle_vulnerable', 'god_eye'].includes(plate.presetId)
    ? ' This camera looks steeply down from above: the picture is almost entirely the ground seen from overhead, with no skyline unless image 1 shows one.'
    : '';
  // With the setting's painting to go by, the 3D plate is only blocking: the set itself is designed from the painting
  return [
    `Paint a finished hand-drawn 2D anime background for a restrained seinen film: ${shot.environmentName}, ${env}, seen from the camera of image 1.`,
    matchStyle
      ? `Image 1 is only a rough 3D blocking layout: keep its exact camera angle (${cam.name}, ${cam.lensMm}mm), horizon line and perspective, and where its main shapes stand, but do not copy its plain blocks. Image 2 is the designed setting, seen from another camera: take from it how the place looks (its architecture, materials, lanterns, trees, ground, palette, light and weather), never its composition, so every angle reads as the same place in the same film. Paint only what this camera sees. A landmark appears only where image 1 has a shape for it: turn each shape into the matching thing from image 2 (tall posts into pillars or tree trunks, long low blocks into walls or platforms, lamp shapes into stone lanterns, green cones and stalks into trees and bamboo). Where image 1 shows only empty ground and sky, paint open ground running back to distant trees and sky, and do not put the setting's main building there.${lookingDown}`
      : `Image 1 is a flat 3D layout render: keep its exact camera angle (${cam.name}, ${cam.lensMm}mm), horizon line, perspective and the place and size of every object in it.${lookingDown}`,
    'The black bands at the top and bottom are outside the shot: continue the scene into them naturally.',
    'Painted cel-style colour areas, soft painted gradients in sky and shadow, clean ink linework on architecture, muted grounded palette, theatrical anime background art.',
    'Empty set: no people, no characters, no figures, no swords, no text, no logos, no watermark.',
  ]
    .filter(Boolean)
    .join(' ');
}

const PAINT_SIZE = { width: 1536, height: 1024 } as const;

/**
 * Paints plates into anime backgrounds with ChatGPT Image (OpenAI gpt-image, the model chosen in
 * Settings unless `model` says otherwise). Costs money per picture. Plates that already have a
 * painting are skipped unless `redo`. Every painting of one environment after the first is asked to
 * match the first (or the environment's own painting, when there is one), so all angles of a place agree.
 */
export async function paintBackgroundPlates(
  db: AnimeBonesDB,
  shotId: string,
  opts: { cutIds?: string[]; redo?: boolean; model?: string; quality?: 'low' | 'medium' | 'high'; styleImagePath?: string }
): Promise<{ painted: PlateRecord[]; skipped: string[]; failed: Array<{ cutId: string; error: string }> }> {
  const shot = db.loadShot(shotId);
  if (!shot) throw new Error(`Shot ${shotId} was not found.`);
  const dir = shotDir(shotId);
  const all = listBackgroundPlates(db, shotId);
  const wanted = opts.cutIds?.length ? all.filter((p) => opts.cutIds!.includes(p.cutId)) : all;
  const painted: PlateRecord[] = [];
  const skipped: string[] = [];
  const failed: Array<{ cutId: string; error: string }> = [];

  let style = opts.styleImagePath && fs.existsSync(opts.styleImagePath) ? opts.styleImagePath : environmentStyleImage(shot);
  for (const plate of wanted) {
    if (plate.paintedPath && !opts.redo) {
      skipped.push(plate.cutId);
      style ??= plate.paintedPath;
      continue;
    }
    const base = plateFileBase(plate.cutId);
    const work = path.join(dir, `.paint-${base}-${Date.now()}`);
    fs.mkdirSync(work, { recursive: true });
    try {
      // gpt-image only makes 3:2, 1:1 and 2:3 pictures: letterbox the plate into 3:2 and cut it back after
      const padded = path.join(work, 'plate-3x2.png');
      await runFfmpeg([
        '-y', '-i', plate.platePath,
        '-vf', `scale=${PAINT_SIZE.width}:${PAINT_SIZE.height}:force_original_aspect_ratio=decrease,pad=${PAINT_SIZE.width}:${PAINT_SIZE.height}:(ow-iw)/2:(oh-ih)/2:black`,
        padded,
      ]);
      const refs = style ? [padded, style] : [padded];
      const result = await callGptImageApi({
        prompt: paintPrompt(shot, plate, Boolean(style)),
        referenceImagePaths: refs,
        model: opts.model,
        size: '1536x1024',
        quality: opts.quality ?? 'high',
        input_fidelity: 'high',
        output_format: 'png',
        label: `Background for ${shot.title}: ${plate.actLabel}`,
        shotId,
      });
      const raw = path.join(work, 'painted-3x2.png');
      fs.writeFileSync(raw, result.buffers[0]);
      // Cut the letterbox back off and return to the plate's own size
      const w = plate.width || 1680;
      const h = plate.height || 720;
      const bandH = Math.round((PAINT_SIZE.width * h) / w / 2) * 2;
      const out = path.join(dir, `${base}.painted.png`);
      await runFfmpeg(['-y', '-i', raw, '-vf', `crop=${PAINT_SIZE.width}:${bandH}:0:(ih-${bandH})/2,scale=${w}:${h}:flags=lanczos`, out]);
      updateJob(result.jobId, { outputPath: out });
      style ??= out;
      const rec = listBackgroundPlates(db, shotId).find((p) => p.cutId === plate.cutId);
      if (rec) painted.push(rec);
      log.info('plates.painted', { shotId, cutId: plate.cutId, withStyle: refs.length > 1 });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      log.error('plates.paint.failed', err, { shotId, cutId: plate.cutId });
      failed.push({ cutId: plate.cutId, error: error.slice(0, 300) });
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }
  return { painted, skipped, failed };
}

/** The environment's own painting (assets/environments/<env>_env.*), used as the style anchor. */
function environmentStyleImage(shot: ShotState): string | undefined {
  const dir = path.resolve(process.cwd(), 'assets', 'environments');
  const slug = shot.environmentName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  for (const ext of ['png', 'jpg', 'webp', 'jpeg']) {
    const fp = path.join(dir, `${slug}_env.${ext}`);
    if (slug && fs.existsSync(fp)) return fp;
  }
  return undefined;
}
