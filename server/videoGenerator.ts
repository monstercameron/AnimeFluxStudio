import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import type { AnimeBonesDB, VideoRenderRecord } from './db';
import { estimateVideoCostUsd } from '../src/core/videoPricing';
import { passesThatFit } from '../src/core/compiler';
import { getExportsDir } from './videoExporter';
import { listBackgroundPlates, segmentPlateImages } from './backgroundPlates';
import { currentServiceKey } from './settings';
import { addLogSecret, createLogger } from './logger';
import { startJob, updateJob, type JobPatch } from './jobs';
import type { JobService } from '../src/core/jobs';
import { scrubText } from '../src/core/logShape';
import { studioMediaPath, loopbackUrl, isHttpsHostUnder, fetchPublicHttps } from './safePaths';

const log = createLogger('video');

export interface LocalH3Paths {
  root: string;
  sdCli: string;
  diffusionModel: string;
  llm: string;
  videoVae: string;
  audioVae: string;
}

export function getLocalH3Paths(): LocalH3Paths {
  const root = path.resolve(process.cwd(), 'local-h3');
  return {
    root,
    sdCli: path.join(root, 'bin', process.platform === 'win32' ? 'sd-cli.exe' : 'sd-cli'),
    diffusionModel: path.join(root, 'models', 'minimax_h3_ref2va_pruned-Q4_K_M.gguf'),
    llm: path.join(root, 'models', 'qwen3vl_32b_minimax_h3-Q4_K_M.gguf'),
    videoVae: path.join(root, 'models', 'minimax_h3_video_vae_fp16.safetensors'),
    audioVae: path.join(root, 'models', 'minimax_h3_audio_vae_fp32.safetensors'),
  };
}

export function getLocalH3Status() {
  const p = getLocalH3Paths();
  const check = (f: string, minBytes: number) => {
    try {
      const st = fs.statSync(f);
      return { exists: true, bytes: st.size, complete: st.size >= minBytes };
    } catch {
      return { exists: false, bytes: 0, complete: false };
    }
  };
  const sdCli = check(p.sdCli, 500_000);
  const diffusion = check(p.diffusionModel, 10_000_000_000);
  const llm = check(p.llm, 16_000_000_000);
  const videoVae = check(p.videoVae, 4_000_000_000);
  const audioVae = check(p.audioVae, 100_000_000);
  const ready = sdCli.complete && diffusion.complete && llm.complete && videoVae.complete && audioVae.complete;
  return { ready, root: p.root, sdCli, diffusion, llm, videoVae, audioVae };
}

function runFfmpegSimple(args: string[]): Promise<void> {
  const output = args[args.length - 1];
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    execFile('ffmpeg', args, { windowsHide: true, maxBuffer: 20 * 1024 * 1024 }, (err, _stdout, stderr) => {
      const durationMs = Date.now() - startedAt;
      if (err) {
        log.error('ffmpeg.failed', err, { output, code: err.code, durationMs, stderrTail: String(stderr).slice(-400) });
        reject(new Error(`ffmpeg failed: ${(stderr || err.message).slice(-400)}`));
      } else {
        log.info('ffmpeg.finished', { output, durationMs });
        resolve();
      }
    });
  });
}

/** Embeds model, resolution, duration, and USD cost into the MP4 container's metadata comment tag. */
async function embedClipMetadata(
  mp4Path: string,
  meta: { backend: string; resolution: string; durationSec: number; costUsd: number; shotId: string }
): Promise<void> {
  const tmpPath = `${mp4Path}.meta.mp4`;
  const comment = `backend=${meta.backend}; resolution=${meta.resolution}; duration_sec=${meta.durationSec}; cost_usd=${meta.costUsd.toFixed(4)}; shot_id=${meta.shotId}`;
  try {
    await runFfmpegSimple([
      '-y',
      '-i', mp4Path,
      '-c', 'copy',
      '-movflags', '+faststart',
      '-metadata', `comment=${comment}`,
      tmpPath,
    ]);
    fs.renameSync(tmpPath, mp4Path);
  } catch (err) {
    // The comment tag is optional: the clip is still usable without it
    log.warn('clip.meta_tag_failed', { file: path.basename(mp4Path) }, err);
    if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true });
  }
}
export interface ResolvedShotRef {
  id: string;
  kind: 'character' | 'environment' | 'background';
  label: string;
  imageUrl: string;
  filePath: string;
  /** For a character sheet: whose. */
  actorId?: string;
}

export function getEnvironmentsAssetDir(): string {
  const dir = path.resolve(process.cwd(), 'assets', 'environments');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Returns the ordered reference images for a shot matching compiler.ts's
 * @Image1..@ImageN / <Picture 1>..<Picture N> order:
 *   1) Each actor's locked character sheet in shot.actors order
 *   2) The shot's 2D anime environment background reference (if present on disk)
 *   3) With `segment`, one background per camera angle of that pass (see src/core/backgroundPlates.ts),
 *      the painted version where there is one. When the environment has no picture of its own, the
 *      first angle's background stands in for it, so the numbering the prompt uses still holds.
 */
export function resolveShotReferenceImages(
  db: AnimeBonesDB,
  shotId: string,
  segment?: { start: number; end: number }
): ResolvedShotRef[] {
  const out: ResolvedShotRef[] = [];
  const shot = db.loadShot(shotId);
  // A character's sheet serves every shot they are in: this shot's own first, then any other
  const own = db.listCharacterSheets(shotId).filter((s) => fs.existsSync(s.filePath));
  const anywhere = db.listCharacterSheets().filter((s) => fs.existsSync(s.filePath));
  const sheetByActor = new Map<string, (typeof own)[number]>();
  for (const s of [...own, ...anywhere]) {
    if (!sheetByActor.has(s.actorId)) sheetByActor.set(s.actorId, s);
  }

  // 1) Characters in exact shot.actors order
  if (shot) {
    for (const actor of shot.actors) {
      const s = sheetByActor.get(actor.character.id);
      if (s) {
        out.push({
          id: s.id,
          kind: 'character',
          label: actor.character.name,
          imageUrl: s.imageUrl,
          filePath: s.filePath,
          actorId: actor.character.id,
        });
      }
    }
  }
  // Sheets of characters who are not in the shot are not sent: the prompt never names them

  // 2) Environment background reference in assets/environments/
  const envDir = getEnvironmentsAssetDir();
  const envName = shot?.environmentName ?? '';
  const envSlug = envName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  const shotSlug = shotId.toLowerCase().replace(/[^a-z0-9_-]+/g, '_');
  const candidates = [
    envSlug ? `${envSlug}_env` : '',
    shotSlug ? `${shotSlug}_env` : '',
  ].filter(Boolean);

  for (const base of candidates) {
    let found = false;
    for (const ext of ['jpg', 'png', 'webp', 'jpeg']) {
      const fp = path.join(envDir, `${base}.${ext}`);
      if (fs.existsSync(fp)) {
        out.push({
          id: `env-${base}`,
          kind: 'environment',
          label: envName || 'Environment background',
          imageUrl: `/assets/environments/${base}.${ext}`,
          filePath: fp,
        });
        found = true;
        break;
      }
    }
    if (found) break;
  }

  if (shot && segment) {
    const hasEnv = out.some((r) => r.kind === 'environment');
    const allPlates = listBackgroundPlates(db, shotId);
    if (!hasEnv && allPlates.length > 0) {
      const stand = allPlates.find((p) => p.paintedPath) ?? allPlates[0];
      out.push({ id: `env-plate-${stand.cutId}`, kind: 'environment', label: envName || 'Environment background', imageUrl: stand.bestUrl, filePath: stand.bestPath });
    }
    // As many backgrounds as the sheets and the setting leave room for, as the prompt counts them
    const plates = segmentPlateImages(db, shotId, shot, segment.start, segment.end, out.length);
    for (const p of plates) {
      out.push({
        id: `plate-${p.cutId}`,
        kind: 'background',
        label: `Background: ${p.actLabel} (${p.startTime.toFixed(1)}–${p.endTime.toFixed(1)}s)`,
        imageUrl: p.bestUrl,
        filePath: p.bestPath,
      });
    }
  }

  return out;
}

const DEFAULT_ANTI_3D_NEGATIVE =
  '3D CGI, 3D render, 3D mannequin, articulated dummy, wooden mannequin, plastic doll, low poly, untextured 3D viewport, clay model, Blender viewport, smooth 3D shading';

function toMiniMaxH3Prompt(prompt: string, refImageCount: number): string {
  return prompt
    .replace(/@Image(\d+)/gi, (_m, n) => (Number(n) <= refImageCount ? `<Picture ${n}>` : 'the character design'))
    .replace(/@Video(\d+)/gi, '<Video $1>')
    .replace(/@Audio(\d+)/gi, '<Audio $1>');
}

function snapH3Frames(requested: number): number {
  const clamped = Math.max(22, Math.min(362, Math.round(requested)));
  const k = Math.max(1, Math.round((clamped - 5) / 17));
  return Math.min(362, k * 17 + 5);
}

function resolutionToH3Dims(resolution: '480p' | '720p' | '1080p', aspectRatio: string): [number, number] {
  const portrait = aspectRatio === '9:16' || aspectRatio === '3:4';
  if (resolution === '480p') return portrait ? [352, 608] : [608, 352];
  if (resolution === '1080p') return portrait ? [608, 1088] : [1088, 608];
  return portrait ? [480, 864] : [864, 480];
}

async function runLocalMiniMaxH3SdCli(opts: {
  renderId: string;
  shotDir: string;
  prompt: string;
  guidePath: string;
  refImagePaths: string[];
  aspectRatio: string;
  resolution: '480p' | '720p' | '1080p';
  videoFrames: number;
  steps: number;
  cfgScale?: number;
  negativePrompt?: string;
  /** Called with how far the sampling steps are (0 to 1), when sd-cli prints its step counter. */
  onProgress?: (fraction: number) => void;
}): Promise<{ outMp4Path: string; logPath: string }> {
  const paths = getLocalH3Paths();
  const [width, height] = resolutionToH3Dims(opts.resolution, opts.aspectRatio);
  const frames = snapH3Frames(opts.videoFrames);
  const steps = Math.max(4, Math.min(30, Math.round(opts.steps)));

  // Extract reference video frames from guide.mp4 (sd-cli --ref-video takes a folder of sorted frames)
  const refFramesDir = path.join(opts.shotDir, `.ref-frames-${opts.renderId}`);
  fs.mkdirSync(refFramesDir, { recursive: true });
  const refFrameCap = Math.min(362, frames);
  await runFfmpegSimple([
    '-y',
    '-i', opts.guidePath,
    '-vf', `fps=24,scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`,
    '-frames:v', String(refFrameCap),
    '-q:v', '3',
    path.join(refFramesDir, 'frame_%04d.jpg'),
  ]);

  const rawAviPath = path.join(opts.shotDir, `${opts.renderId}_raw.avi`);
  const outMp4Path = path.join(opts.shotDir, `${opts.renderId}.mp4`);
  const logPath = path.join(opts.shotDir, `${opts.renderId}_sdcli.log`);

  const args: string[] = [
    '-M', 'vid_gen',
    '--diffusion-model', paths.diffusionModel,
    '--vae', paths.videoVae,
    '--audio-vae', paths.audioVae,
    '--llm', paths.llm,
    '-p', toMiniMaxH3Prompt(opts.prompt, opts.refImagePaths.length),
    '-n', opts.negativePrompt?.trim() || DEFAULT_ANTI_3D_NEGATIVE,
    '--ref-video', refFramesDir,
    '--cfg-scale', String(opts.cfgScale ?? 3.5),
    '--batched-cfg', 'off',
    '-W', String(width),
    '-H', String(height),
    '--fps', '24',
    '--video-frames', String(frames),
    '--steps', String(steps),
    '--rng', 'cpu',
    '--params-backend', 'disk',
    '--max-vram', '32',
    '--mmap',
    '--flash-attn', 'on',
    '--model-args', 'minimax_h3_attn_chunk_budget=0.5',
    '--vae-tiling',
    '--temporal-tiling',
    '--offload-to-cpu',
    '-o', rawAviPath,
    '-v',
  ];

  for (const imgPath of opts.refImagePaths.slice(0, 9)) {
    args.push('--ref-image', imgPath);
  }

  const logStream = fs.createWriteStream(logPath, { flags: 'w' });
  logStream.write(`CMD: ${paths.sdCli} ${args.join(' ')}\n\n`);

  try {
    const sdStartedAt = Date.now();
    await new Promise<void>((resolve, reject) => {
      const child = spawn(paths.sdCli, args, {
        cwd: path.dirname(paths.sdCli),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let tail = '';
      const onChunk = (buf: Buffer) => {
        const s = buf.toString('utf8');
        logStream.write(s);
        tail = (tail + s).slice(-2500);
        if (opts.onProgress) {
          const steps = [...s.matchAll(/\|\s*(\d+)\/(\d+)\s+-\s+[\d.]+\s*(?:s\/it|it\/s)/g)];
          const last = steps[steps.length - 1];
          if (last && Number(last[2]) > 0) opts.onProgress(Number(last[1]) / Number(last[2]));
        }
      };
      child.stdout.on('data', onChunk);
      child.stderr.on('data', onChunk);
      log.info('sdcli.started', {
        renderId: opts.renderId,
        pid: child.pid,
        width,
        height,
        frames,
        steps,
        refImages: opts.refImagePaths.slice(0, 9).length,
        sdCliLog: logPath,
      });
      child.on('error', (err) => {
        log.error('sdcli.spawn_failed', err, { renderId: opts.renderId });
        reject(err);
      });
      child.on('close', (code) => {
        const durationMs = Date.now() - sdStartedAt;
        if (code === 0) {
          log.info('sdcli.exited', { renderId: opts.renderId, code, durationMs });
          resolve();
        } else {
          log.warn('sdcli.exited', { renderId: opts.renderId, code, durationMs, stderrTail: tail.slice(-400) });
          reject(new Error(`sd-cli exited with code ${code}: ${tail.slice(-600)}`));
        }
      });
    });

    if (!fs.existsSync(rawAviPath)) {
      throw new Error(`sd-cli completed but did not write ${rawAviPath}. Check ${logPath}`);
    }

    // Transcode raw AVI from sd-cli to browser-playable H.264 + AAC MP4
    await runFfmpegSimple([
      '-y',
      '-i', rawAviPath,
      '-c:v', 'libx264',
      '-preset', 'fast',
      '-crf', '18',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-movflags', '+faststart',
      outMp4Path,
    ]);
  } finally {
    logStream.end();
    fs.rmSync(refFramesDir, { recursive: true, force: true });
    if (fs.existsSync(rawAviPath)) fs.rmSync(rawAviPath, { force: true });
  }

  return { outMp4Path, logPath };
}

export type VideoBackendId =
  | 'minimax-h3-local'
  | 'seedance-2.0'
  | 'seedance-2.0-fast'
  | 'seedance-2.5-us'
  | 'seedance-2.5-flash';

const FAL_ENDPOINTS: Record<Exclude<VideoBackendId, 'minimax-h3-local'>, string> = {
  'seedance-2.0': 'bytedance/seedance-2.0/reference-to-video',
  'seedance-2.0-fast': 'bytedance/seedance-2.0/fast/reference-to-video',
  'seedance-2.5-us': 'bytedance/seedance-2.5/us/reference-to-video',
  'seedance-2.5-flash': 'bytedance/seedance-2.5/flash/reference-to-video',
};

/**
 * Builds a ComfyUI-compatible MiniMax H3 Ref2VA V2V workflow JSON using the
 * un-accelerated base Q4 GGUF weights (20 steps, no 4-step turbo LoRA so V2V
 * 3D layout adherence stays tight).
 */
export function buildMiniMaxH3Workflow(opts: {
  prompt: string;
  guideVideoName: string;
  referenceImageNames: string[];
  width?: number;
  height?: number;
  fps?: number;
  steps?: number;
  seed?: number;
}): Record<string, unknown> {
  return {
    meta: {
      generator: 'anime-bones-studio',
      model: 'MiniMax-H3-Ref2VA-Q4_K_M',
      note: 'Base Q4 GGUF workflow (no turbo LoRA) for strict 3D-dummy V2V motion adherence',
    },
    '1': {
      class_type: 'UnetLoaderGGUF',
      inputs: { unet_name: 'minimax_h3_ref2va_pruned-Q4_K_M.gguf' },
    },
    '2': {
      class_type: 'CLIPLoaderGGUF',
      inputs: { clip_name: 'qwen3vl_32b_minimax_h3-Q4_K_M.gguf', type: 'minimax_h3' },
    },
    '3': {
      class_type: 'VHS_LoadVideo',
      inputs: {
        video: opts.guideVideoName,
        force_rate: opts.fps ?? 24,
        frame_load_cap: 0,
      },
    },
    '4': {
      class_type: 'LoadImage',
      inputs: { image: opts.referenceImageNames[0] ?? 'kuro_sheet.jpg' },
    },
    '5': {
      class_type: 'MiniMaxH3Ref2VAConditioning',
      inputs: {
        clip: ['2', 0],
        prompt: opts.prompt,
        reference_video: ['3', 0],
        subject_1: ['4', 0],
        extra_subjects: opts.referenceImageNames.slice(1),
      },
    },
    '6': {
      class_type: 'KSampler',
      inputs: {
        model: ['1', 0],
        positive: ['5', 0],
        negative: ['5', 1],
        seed: opts.seed ?? Math.floor(Math.random() * 1e9),
        steps: opts.steps ?? 20,
        cfg: 5.5,
        sampler_name: 'euler',
        scheduler: 'simple',
      },
    },
    '7': {
      class_type: 'VHS_VideoCombine',
      inputs: {
        images: ['6', 0],
        frame_rate: opts.fps ?? 24,
        format: 'video/h264-mp4',
        filename_prefix: 'anime_bones_h3',
      },
    },
  };
}

async function uploadFileToComfy(comfyUrl: string, filePath: string): Promise<string> {
  const startedAt = Date.now();
  const buf = fs.readFileSync(filePath);
  const name = path.basename(filePath);
  const form = new FormData();
  form.append('image', new Blob([buf]), name);
  form.append('overwrite', 'true');
  const res = await fetch(`${comfyUrl}/upload/image`, { method: 'POST', body: form });
  if (!res.ok) {
    throw new Error(`ComfyUI upload failed [${res.status}] for ${name}`);
  }
  const json = (await res.json()) as { name?: string };
  log.info('comfy.uploaded', { name, bytes: buf.length, durationMs: Date.now() - startedAt });
  return json.name || name;
}

async function uploadFileToFalStorage(falKey: string, filePath: string): Promise<string> {
  const startedAt = Date.now();
  const buf = fs.readFileSync(filePath);
  const name = path.basename(filePath);
  const ext = path.extname(name).toLowerCase();
  const contentType =
    ext === '.mp4'
      ? 'video/mp4'
      : ext === '.webp'
        ? 'image/webp'
        : ext === '.jpg' || ext === '.jpeg'
          ? 'image/jpeg'
          : 'image/png';

  const initRes = await fetch('https://rest.alpha.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3', {
    method: 'POST',
    headers: {
      Authorization: `Key ${falKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ file_name: name, content_type: contentType }),
  });
  if (!initRes.ok) {
    const err = await initRes.text().catch(() => '');
    throw new Error(`fal.ai storage initiate failed [${initRes.status}]: ${scrubText(err).slice(0, 220)}`);
  }
  const { upload_url, file_url } = (await initRes.json()) as { upload_url: string; file_url: string };
  const putRes = await fetch(upload_url, {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    body: buf,
  });
  if (!putRes.ok) {
    throw new Error(`fal.ai storage PUT failed [${putRes.status}] for ${name}`);
  }
  log.info('fal.uploaded', { name, bytes: buf.length, durationMs: Date.now() - startedAt });
  return file_url;
}

/**
 * The render queue's record of one video render. Work that ends inside the call is finished by the
 * wrapper; once a background task or a branch takes over it sets `handedOver` and finishes the job itself.
 */
interface VideoQueue {
  id: string;
  handedOver: boolean;
}

function finishQueue(queue: VideoQueue, patch: JobPatch) {
  queue.handedOver = true;
  updateJob(queue.id, patch);
}

/** One plain line from an error, for the queue. */
function reasonOf(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).split('\n')[0];
}

async function runAnimeVideoJob(
  db: AnimeBonesDB,
  opts: {
    shotId: string;
    backend: VideoBackendId;
    prompt: string;
    guidePath: string;
    guideUrl: string;
    depthPath?: string;
    maskPath?: string;
    aspectRatio: string;
    durationSec: number;
    resolution?: '480p' | '720p' | '1080p';
    videoFrames?: number;
    steps?: number;
    cfgScale?: number;
    negativePrompt?: string;
    generateAudio?: boolean;
    extraRefImages?: Array<{ name: string; dataUrl: string }>;
    extraRefImagePaths?: string[];
    /** The part of the shot this pass paints, for its camera angles' backgrounds. Default: from 0 for durationSec. */
    segmentStart?: number;
    segmentEnd?: number;
    falKey?: string;
    comfyUrl?: string;
  },
  queue: VideoQueue
): Promise<VideoRenderRecord> {
  if (!fs.existsSync(opts.guidePath)) {
    throw new Error(`Exported screening video not found at ${opts.guidePath}. Export the screening MP4 first.`);
  }

  const shotDir = getExportsDir(opts.shotId);
  const safeShot = opts.shotId.replace(/[^a-z0-9_-]+/gi, '_');
  const renderId = `render-${opts.backend}-${Date.now()}`;
  updateJob(queue.id, { refId: renderId });
  const autoRefs = resolveShotReferenceImages(db, opts.shotId, {
    start: opts.segmentStart ?? 0,
    end: opts.segmentEnd ?? (opts.segmentStart ?? 0) + opts.durationSec,
  });
  const refPaths = autoRefs.map((r) => r.filePath);
  log.info('render.started', {
    renderId,
    shotId: opts.shotId,
    backend: opts.backend,
    model: opts.backend === 'minimax-h3-local' ? 'MiniMax-H3-Ref2VA-Q4_K_M' : FAL_ENDPOINTS[opts.backend],
    resolution: opts.resolution ?? null,
    durationSec: opts.durationSec,
    refImages: refPaths.length,
    extraRefImages: opts.extraRefImages?.length ?? 0,
  });

  // Persist any user-added extra reference images (style frames, backgrounds, extra characters)
  if (opts.extraRefImages && opts.extraRefImages.length > 0) {
    const refsDir = path.join(shotDir, 'refs');
    fs.mkdirSync(refsDir, { recursive: true });
    for (let i = 0; i < opts.extraRefImages.length && refPaths.length < 9; i++) {
      const item = opts.extraRefImages[i];
      const match = /^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i.exec(item.dataUrl);
      if (!match) continue;
      const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
      const base = item.name.replace(/[^a-z0-9_-]+/gi, '_').slice(0, 40) || `ref_${i + 1}`;
      const outPath = path.join(refsDir, `${renderId}_${i + 1}_${base}.${ext}`);
      fs.writeFileSync(outPath, Buffer.from(match[2], 'base64'));
      refPaths.push(outPath);
    }
  }
  if (opts.extraRefImagePaths && opts.extraRefImagePaths.length > 0) {
    for (const p of opts.extraRefImagePaths) {
      if (refPaths.length >= 9) break;
      if (p && fs.existsSync(p)) refPaths.push(path.resolve(p));
    }
  }

  // --- PATH A: Local MiniMax H3 Ref2VA (Direct sd-cli.exe GPU inference, or ComfyUI fallback) ---
  if (opts.backend === 'minimax-h3-local') {
    const localStatus = getLocalH3Status();
    if (localStatus.ready) {
      const resolution = opts.resolution ?? '480p';
      const videoFrames = snapH3Frames(opts.videoFrames ?? 362);
      const steps = opts.steps ?? 8;
      const logPath = path.join(shotDir, `${renderId}_sdcli.log`);
      const initialRec: VideoRenderRecord = {
        id: renderId,
        shotId: opts.shotId,
        backend: opts.backend,
        status: 'running',
        prompt: opts.prompt,
        guideUrl: opts.guideUrl,
        guidePath: opts.guidePath,
        outputUrl: null,
        outputPath: null,
        workflowPath: logPath,
        draftId: null,
        resolution,
        durationSec: Number((videoFrames / 24).toFixed(2)),
        estimatedCostUsd: 0,
        actualCostUsd: 0,
        createdAt: Date.now(),
        segmentStart: opts.segmentStart ?? null,
      };
      db.saveVideoRender(initialRec);

      // Run sd-cli.exe asynchronously so HTTP/tRPC never times out during GPU inference
      const localStartedAt = Date.now();
      void runLocalMiniMaxH3SdCli({
        renderId,
        shotDir,
        prompt: opts.prompt,
        guidePath: opts.guidePath,
        refImagePaths: refPaths,
        aspectRatio: opts.aspectRatio,
        resolution,
        videoFrames,
        steps,
        cfgScale: opts.cfgScale,
        negativePrompt: opts.negativePrompt,
        onProgress: ((): ((fraction: number) => void) => {
          let last = 0;
          return (fraction) => {
            if (Date.now() - last < 500) return;
            last = Date.now();
            updateJob(queue.id, { progress: Math.min(0.95, fraction), detail: 'Rendering on this computer' });
          };
        })(),
      })
        .then(({ outMp4Path, logPath: lp }) => {
          log.info('render.saved', {
            renderId,
            shotId: opts.shotId,
            outputPath: outMp4Path,
            durationMs: Date.now() - localStartedAt,
          });
          db.saveVideoRender({
            ...initialRec,
            status: 'completed',
            outputUrl: `/exports/${safeShot}/${path.basename(outMp4Path)}`,
            outputPath: outMp4Path,
            workflowPath: lp,
          });
          updateJob(queue.id, { status: 'done', outputPath: outMp4Path, refId: renderId, detail: '' });
        })
        .catch((err) => {
          log.error('render.failed', err, {
            renderId,
            shotId: opts.shotId,
            backend: opts.backend,
            durationMs: Date.now() - localStartedAt,
            sdCliLog: logPath,
          });
          db.saveVideoRender({
            ...initialRec,
            status: 'failed',
          });
          updateJob(queue.id, { status: 'failed', error: reasonOf(err), detail: '' });
        });

      // Render queue: the local render goes on in the background and finishes the job above
      queue.handedOver = true;
      return initialRec;
    }

    log.warn('render.fallback', {
      renderId,
      from: 'sd-cli',
      to: 'comfyui',
      reason: 'local MiniMax H3 model files are not all present',
      localFiles: {
        sdCli: localStatus.sdCli.complete,
        diffusion: localStatus.diffusion.complete,
        llm: localStatus.llm.complete,
        videoVae: localStatus.videoVae.complete,
        audioVae: localStatus.audioVae.complete,
      },
    });
    const comfyUrl = (opts.comfyUrl || process.env.H3_COMFY_URL || 'http://127.0.0.1:8188').replace(/\/+$/, '');
    const workflow = buildMiniMaxH3Workflow({
      prompt: opts.prompt,
      guideVideoName: path.basename(opts.guidePath),
      referenceImageNames: refPaths.map((p) => path.basename(p)),
    });
    const wfFileName = `${renderId}_minimax_h3_workflow.json`;
    const wfPath = path.join(shotDir, wfFileName);
    fs.writeFileSync(wfPath, JSON.stringify(workflow, null, 2));

    // Check if local ComfyUI / H3 server is reachable
    let comfyOnline = false;
    try {
      const ping = await fetch(`${comfyUrl}/system_stats`, { signal: AbortSignal.timeout(2500) });
      comfyOnline = ping.ok;
    } catch (err) {
      log.warn('comfy.unreachable', { renderId, comfyUrl }, err);
      comfyOnline = false;
    }

    if (!comfyOnline) {
      const rec: VideoRenderRecord = {
        id: renderId,
        shotId: opts.shotId,
        backend: opts.backend,
        status: 'exported',
        prompt: opts.prompt,
        guideUrl: opts.guideUrl,
        guidePath: opts.guidePath,
        outputUrl: null,
        outputPath: null,
        workflowPath: wfPath,
        draftId: null,
        resolution: opts.resolution ?? '720p',
        durationSec: opts.durationSec,
        estimatedCostUsd: 0,
        actualCostUsd: 0,
        createdAt: Date.now(),
      };
      db.saveVideoRender(rec);
      log.warn('render.exported', {
        renderId,
        reason: 'ComfyUI not reachable',
        comfyUrl,
        workflowPath: wfPath,
        guidePath: opts.guidePath,
      });
      // Render queue: nothing will run, but the workflow is saved and ready, so this counts as done
      finishQueue(queue, {
        status: 'done',
        detail: 'ComfyUI was not running, so the workflow was saved to run later',
        outputPath: wfPath,
        refId: renderId,
      });
      throw new Error(
        `Local ComfyUI / MiniMax H3 server not reachable at ${comfyUrl}. Saved ready-to-run workflow JSON to ${wfPath} and screening MP4 at ${opts.guidePath}. Start ComfyUI with MiniMax H3 Ref2VA weights (or switch to Seedance 2.5 fal.ai) and retry.`
      );
    }

    // Upload guide.mp4 + character reference sheets to ComfyUI & queue prompt
    updateJob(queue.id, { detail: 'Sending the guide to ComfyUI' });
    const uploadedGuide = await uploadFileToComfy(comfyUrl, opts.guidePath);
    const uploadedRefs: string[] = [];
    for (const rp of refPaths) {
      uploadedRefs.push(await uploadFileToComfy(comfyUrl, rp));
    }
    const liveWf = buildMiniMaxH3Workflow({
      prompt: opts.prompt,
      guideVideoName: uploadedGuide,
      referenceImageNames: uploadedRefs,
    });
    const queueRes = await fetch(`${comfyUrl}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: liveWf }),
    });
    if (!queueRes.ok) {
      const err = await queueRes.text().catch(() => '');
      throw new Error(`ComfyUI /prompt rejected MiniMax H3 workflow [${queueRes.status}]: ${scrubText(err).slice(0, 280)}`);
    }
    const { prompt_id } = (await queueRes.json()) as { prompt_id: string };
    log.info('comfy.queued', { renderId, promptId: prompt_id, uploads: uploadedRefs.length + 1 });

    // Poll ComfyUI history up to 5 minutes
    let outputFile: { filename: string; subfolder?: string; type?: string } | null = null;
    const deadline = Date.now() + 300_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2500));
      const hRes = await fetch(`${comfyUrl}/history/${prompt_id}`);
      if (!hRes.ok) continue;
      const hist = (await hRes.json()) as Record<string, { outputs?: Record<string, { gifs?: Array<{ filename: string; subfolder?: string; type?: string }>; videos?: Array<{ filename: string; subfolder?: string; type?: string }> }> }>;
      const entry = hist[prompt_id];
      if (!entry?.outputs) {
        // Render queue: waiting in ComfyUI's own queue, or being worked on
        try {
          const qRes = await fetch(`${comfyUrl}/queue`, { signal: AbortSignal.timeout(2500) });
          if (qRes.ok) {
            const q = (await qRes.json()) as { queue_pending?: unknown[][] };
            const place = (q.queue_pending ?? []).findIndex((item) => item[1] === prompt_id);
            if (place >= 0) updateJob(queue.id, { status: 'queued', detail: `Number ${place + 1} in line at ComfyUI` });
            else updateJob(queue.id, { status: 'running', detail: 'ComfyUI is rendering' });
          }
        } catch {
          // The queue view is only a courtesy
        }
        continue;
      }
      for (const nodeOut of Object.values(entry.outputs)) {
        const vid = nodeOut.videos?.[0] ?? nodeOut.gifs?.[0];
        if (vid) {
          outputFile = vid;
          break;
        }
      }
      if (outputFile) break;
    }

    if (!outputFile) {
      throw new Error(`Timed out waiting for ComfyUI MiniMax H3 job ${prompt_id}.`);
    }

    const dlUrl = `${comfyUrl}/view?filename=${encodeURIComponent(outputFile.filename)}&subfolder=${encodeURIComponent(outputFile.subfolder ?? '')}&type=${encodeURIComponent(outputFile.type ?? 'output')}`;
    const vidRes = await fetch(dlUrl);
    const outName = `${renderId}.mp4`;
    const outPath = path.join(shotDir, outName);
    fs.writeFileSync(outPath, Buffer.from(await vidRes.arrayBuffer()));
    log.info('render.saved', { renderId, shotId: opts.shotId, outputPath: outPath, backend: opts.backend });

    const rec: VideoRenderRecord = {
      id: renderId,
      shotId: opts.shotId,
      backend: opts.backend,
      status: 'completed',
      prompt: opts.prompt,
      guideUrl: opts.guideUrl,
      guidePath: opts.guidePath,
      outputUrl: `/exports/${safeShot}/${outName}`,
      outputPath: outPath,
      workflowPath: wfPath,
      draftId: prompt_id,
      resolution: opts.resolution ?? '720p',
      durationSec: opts.durationSec,
      estimatedCostUsd: 0,
      actualCostUsd: 0,
      createdAt: Date.now(),
    };
    db.saveVideoRender(rec);
    finishQueue(queue, { status: 'done', outputPath: outPath, refId: renderId, detail: '' });
    return rec;
  }

  // --- PATH B: Seedance 2.0 / 2.5 via fal.ai ---
  // The key comes from Settings (environment, typed key or keys file) unless a call names its own
  const falKey = (opts.falKey || currentServiceKey('fal')).trim();
  if (!falKey) {
    throw new Error(
      'The studio has no fal.ai key. Add one under Settings, or paste a FAL_KEY in the Export dialog.'
    );
  }
  addLogSecret(falKey);

  const endpoint = FAL_ENDPOINTS[opts.backend];
  const isSeedance20 = opts.backend === 'seedance-2.0' || opts.backend === 'seedance-2.0-fast';
  const maxDur = isSeedance20 ? 15 : 30;
  const targetDur = Math.max(4, Math.min(maxDur, Math.round(opts.durationSec)));
  const requestedRes = opts.resolution ?? '480p';
  const targetRes: '480p' | '720p' | '1080p' = isSeedance20 && requestedRes === '1080p' ? '720p' : requestedRes;

  // Trim guide video to <= maxDur seconds so fal.ai Seedance never rejects a 30s guide on a 15s cap
  let guideToUpload = opts.guidePath;
  let trimmedTemp: string | null = null;
  if (isSeedance20) {
    trimmedTemp = path.join(shotDir, `.fal-guide-${renderId}.mp4`);
    await runFfmpegSimple([
      '-y',
      '-i', opts.guidePath,
      '-t', String(targetDur),
      '-c:v', 'libx264',
      '-preset', 'fast',
      '-crf', '20',
      '-pix_fmt', 'yuv420p',
      '-an',
      trimmedTemp,
    ]);
    guideToUpload = trimmedTemp;
  }

  let uploadedVideos: string[];
  const uploadedImages: string[] = [];
  updateJob(queue.id, { detail: 'Sending the guide and pictures to fal.ai' });
  try {
    uploadedVideos = [await uploadFileToFalStorage(falKey, guideToUpload)];
    // fal refuses a request whose videos add up to more than the model's limit; the prompt names only those that fit
    const fits = passesThatFit(
      opts.durationSec,
      maxDur,
      Boolean(opts.depthPath && fs.existsSync(opts.depthPath)),
      Boolean(opts.maskPath && fs.existsSync(opts.maskPath))
    );
    if (fits.depth) uploadedVideos.push(await uploadFileToFalStorage(falKey, opts.depthPath!));
    if (fits.mask) uploadedVideos.push(await uploadFileToFalStorage(falKey, opts.maskPath!));
    for (const rp of refPaths.slice(0, 9)) {
      uploadedImages.push(await uploadFileToFalStorage(falKey, rp));
    }
  } finally {
    if (trimmedTemp && fs.existsSync(trimmedTemp)) {
      fs.rmSync(trimmedTemp, { force: true });
    }
  }

  const submitRes = await fetch(`https://queue.fal.run/${endpoint}`, {
    method: 'POST',
    headers: {
      Authorization: `Key ${falKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      prompt: opts.prompt,
      video_urls: uploadedVideos,
      ...(uploadedImages.length > 0 ? { image_urls: uploadedImages } : {}),
      aspect_ratio: opts.aspectRatio,
      resolution: targetRes,
      duration: String(targetDur),
      generate_audio: opts.generateAudio ?? true,
    }),
  });

  if (!submitRes.ok) {
    const err = await submitRes.text().catch(() => '');
    throw new Error(`fal.ai Seedance submit failed [${submitRes.status}]: ${scrubText(err).slice(0, 320)}`);
  }

  const queued = (await submitRes.json()) as {
    request_id: string;
    status_url: string;
    response_url: string;
  };

  const jobLogPath = path.join(shotDir, `${renderId}_job.json`);
  const outName = `${renderId}.mp4`;
  const expectedOutPath = path.join(shotDir, outName);
  const expectedOutUrl = `/exports/${safeShot}/${outName}`;

  interface FalJobManifest {
    renderId: string;
    shotId: string;
    backend: VideoBackendId;
    endpoint: string;
    requestId: string;
    statusUrl: string;
    responseUrl: string;
    remoteVideoUrl: string | null;
    localOutputPath: string;
    localOutputUrl: string;
    resolution: string;
    durationSec: number;
    status: string;
    events: Array<{ at: string; event: string; detail?: string }>;
  }

  const manifest: FalJobManifest = {
    renderId,
    shotId: opts.shotId,
    backend: opts.backend,
    endpoint,
    requestId: queued.request_id,
    statusUrl: queued.status_url,
    responseUrl: queued.response_url,
    remoteVideoUrl: null,
    localOutputPath: expectedOutPath,
    localOutputUrl: expectedOutUrl,
    resolution: targetRes,
    durationSec: targetDur,
    status: 'running',
    events: [
      {
        at: new Date().toISOString(),
        event: 'submitted',
        detail: `Uploaded ${uploadedVideos.length} video(s) + ${uploadedImages.length} image(s) to fal.ai ${endpoint}`,
      },
    ],
  };
  const writeManifest = () => {
    try {
      fs.writeFileSync(jobLogPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    } catch {
      // ignore disk log errors
    }
  };
  writeManifest();

  log.info('fal.submitted', {
    renderId,
    endpoint,
    requestId: queued.request_id,
    uploads: uploadedVideos.length + uploadedImages.length,
    resolution: targetRes,
    durationSec: targetDur,
    jobLogPath,
  });

  // Render queue: submitted, so it now waits its turn at fal.ai until the status says otherwise
  updateJob(queue.id, { status: 'queued', detail: 'Waiting for a place at fal.ai' });
  const initialRec: VideoRenderRecord = {
    id: renderId,
    shotId: opts.shotId,
    backend: opts.backend,
    status: 'running',
    prompt: opts.prompt,
    guideUrl: opts.guideUrl,
    guidePath: opts.guidePath,
    outputUrl: null,
    outputPath: null,
    workflowPath: jobLogPath,
    draftId: queued.request_id,
    resolution: targetRes,
    durationSec: targetDur,
    estimatedCostUsd: estimateVideoCostUsd(opts.backend, targetRes, targetDur),
    actualCostUsd: null,
    createdAt: Date.now(),
    segmentStart: opts.segmentStart ?? null,
  };
  db.saveVideoRender(initialRec);

  // Poll fal.ai queue asynchronously so HTTP/tRPC never times out while Seedance renders
  // Render queue: this background task finishes the job
  queue.handedOver = true;
  void (async () => {
    try {
      // The fal key goes in these requests' headers, so they must stay on fal.run
      if (!isHttpsHostUnder(queued.status_url, ['fal.run']) || !isHttpsHostUnder(queued.response_url, ['fal.run'])) {
        throw new Error('Refusing to send the fal.ai key to an address outside fal.run.');
      }
      let lastStatus = 'UNKNOWN';
      let lastQueueNote = '';
      const deadline = Date.now() + 600_000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 4000));
        const stRes = await fetch(queued.status_url, {
          headers: { Authorization: `Key ${falKey}` },
        });
        if (!stRes.ok) continue;
        const st = (await stRes.json()) as { status: string; queue_position?: number };
        if (st.status !== lastStatus) {
          manifest.events.push({ at: new Date().toISOString(), event: 'status', detail: st.status });
          writeManifest();
        }
        lastStatus = st.status;
        // fal's queue_position counts from 0 for the next in line
        const note =
          st.status === 'IN_QUEUE'
            ? typeof st.queue_position === 'number'
              ? `Number ${st.queue_position + 1} in line at fal.ai`
              : 'Waiting in line at fal.ai'
            : st.status === 'IN_PROGRESS'
              ? 'fal.ai is rendering'
              : '';
        if (note && note !== lastQueueNote) {
          lastQueueNote = note;
          if (st.status === 'IN_QUEUE') updateJob(queue.id, { status: 'queued', detail: note });
          else updateJob(queue.id, { status: 'running', detail: note });
        }
        if (st.status === 'COMPLETED') break;
        if (st.status === 'FAILED') throw new Error(`fal.ai Seedance job ${queued.request_id} failed.`);
      }
      if (lastStatus !== 'COMPLETED') {
        throw new Error(`fal.ai Seedance job ${queued.request_id} timed out (${lastStatus}).`);
      }

      updateJob(queue.id, { status: 'running', detail: 'Downloading the finished video' });
      const finalRes = await fetch(queued.response_url, {
        headers: { Authorization: `Key ${falKey}` },
      });
      if (!finalRes.ok) {
        // fal puts the reason a request was refused in the result body; it never holds the key
        const why = await finalRes.text().catch(() => '');
        throw new Error(`Failed to fetch fal.ai result [${finalRes.status}]${why ? `: ${scrubText(why).slice(0, 400)}` : ''}`);
      }
      const resultJson = (await finalRes.json()) as {
        video?: { url?: string };
        draft_id?: string;
      };
      const remoteVideoUrl = resultJson.video?.url;
      if (!remoteVideoUrl) {
        throw new Error('fal.ai returned no output video URL.');
      }

      manifest.remoteVideoUrl = remoteVideoUrl;
      manifest.events.push({ at: new Date().toISOString(), event: 'downloading', detail: remoteVideoUrl });
      writeManifest();

      // Resolves the host and checks every redirect: the finished video must come from the public internet
      const dl = await fetchPublicHttps(remoteVideoUrl);
      if (!dl.ok) throw new Error(`Could not download the finished video [${dl.status}].`);
      const buf = Buffer.from(await dl.arrayBuffer());
      fs.writeFileSync(expectedOutPath, buf);
      await embedClipMetadata(expectedOutPath, {
        backend: opts.backend,
        resolution: targetRes,
        durationSec: targetDur,
        costUsd: initialRec.estimatedCostUsd,
        shotId: opts.shotId,
      });
      manifest.status = 'completed';
      manifest.events.push({
        at: new Date().toISOString(),
        event: 'cached_locally',
        detail: `${expectedOutPath} (${buf.length} bytes)`,
      });
      writeManifest();
      log.info('render.saved', { renderId, shotId: opts.shotId, outputPath: expectedOutPath, backend: opts.backend, bytes: buf.length });

      db.saveVideoRender({
        ...initialRec,
        status: 'completed',
        outputUrl: expectedOutUrl,
        outputPath: expectedOutPath,
        workflowPath: jobLogPath,
        draftId: resultJson.draft_id ?? queued.request_id,
      });
      updateJob(queue.id, { status: 'done', outputPath: expectedOutPath, refId: renderId, detail: '' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      updateJob(queue.id, { status: 'failed', error: reasonOf(err), detail: '' });
      manifest.status = 'failed';
      manifest.events.push({ at: new Date().toISOString(), event: 'failed', detail: msg });
      writeManifest();
      log.error('render.failed', err, { renderId, shotId: opts.shotId, backend: opts.backend, jobLogPath });
      db.saveVideoRender({
        ...initialRec,
        status: 'failed',
        workflowPath: jobLogPath,
      });
    }
  })();

  return initialRec;
}

/**
 * Inspects a render's persisted job log (`_job.json`), checks fal.ai if still running or uncached,
 * downloads & caches the finished MP4 locally if ready, and updates SQLite. Safe across restarts.
 */
export async function syncVideoRender(
  db: AnimeBonesDB,
  opts: { shotId: string; renderId: string; falKey?: string }
): Promise<{ render: VideoRenderRecord; jobLog: Record<string, unknown> | null; cached: boolean }> {
  const renders = db.listVideoRenders(opts.shotId);
  const rec = renders.find((r) => r.id === opts.renderId);
  if (!rec) throw new Error(`Video render ${opts.renderId} not found for shot ${opts.shotId}.`);

  const jobLogPath = rec.workflowPath;
  let jobLog: Record<string, unknown> | null = null;
  if (jobLogPath && jobLogPath.endsWith('.json') && fs.existsSync(jobLogPath)) {
    try {
      jobLog = JSON.parse(fs.readFileSync(jobLogPath, 'utf8')) as Record<string, unknown>;
    } catch {
      jobLog = null;
    }
  }

  // Already cached locally?
  if (rec.outputPath && fs.existsSync(rec.outputPath)) {
    return { render: rec, jobLog, cached: true };
  }

  // If this is a fal.ai render with a persisted responseUrl/requestId, check and download/cache now
  if (rec.backend !== 'minimax-h3-local') {
    const falKey = (opts.falKey || currentServiceKey('fal')).trim();
    addLogSecret(falKey);
    const endpoint = FAL_ENDPOINTS[rec.backend as Exclude<VideoBackendId, 'minimax-h3-local'>];
    const reqId = (jobLog?.requestId as string | undefined) ?? rec.draftId;
    const statusUrl =
      (jobLog?.statusUrl as string | undefined) ??
      (reqId && endpoint ? `https://queue.fal.run/${endpoint}/requests/${reqId}/status` : null);
    const responseUrl =
      (jobLog?.responseUrl as string | undefined) ??
      (reqId && endpoint ? `https://queue.fal.run/${endpoint}/requests/${reqId}` : null);

    // The job file is on disk and can be edited: a status or result address off fal.run is never sent the key
    const addressesTrusted =
      !!statusUrl && !!responseUrl && isHttpsHostUnder(statusUrl, ['fal.run']) && isHttpsHostUnder(responseUrl, ['fal.run']);
    if (falKey && statusUrl && responseUrl && !addressesTrusted) {
      log.warn('render.sync_skipped', { renderId: rec.id, reason: 'status or result address is not under fal.run' });
    }
    if (falKey && statusUrl && responseUrl && addressesTrusted) {
      const stRes = await fetch(statusUrl, { headers: { Authorization: `Key ${falKey}` } });
      if (stRes.ok) {
        const st = (await stRes.json()) as { status: string };
        if (st.status === 'COMPLETED') {
          const finalRes = await fetch(responseUrl, { headers: { Authorization: `Key ${falKey}` } });
          if (finalRes.ok) {
            const resultJson = (await finalRes.json()) as { video?: { url?: string }; draft_id?: string };
            const remoteUrl = resultJson.video?.url;
            if (remoteUrl) {
              const shotDir = getExportsDir(rec.shotId);
              const safeShot = rec.shotId.replace(/[^a-z0-9_-]+/gi, '_');
              const outName = `${rec.id}.mp4`;
              const outPath = path.join(shotDir, outName);
              const outUrl = `/exports/${safeShot}/${outName}`;
              const dl = await fetchPublicHttps(remoteUrl);
              if (!dl.ok) throw new Error(`Could not download the finished video [${dl.status}].`);
              const buf = Buffer.from(await dl.arrayBuffer());
              fs.writeFileSync(outPath, buf);
              const updated: VideoRenderRecord = {
                ...rec,
                status: 'completed',
                outputUrl: outUrl,
                outputPath: outPath,
                draftId: resultJson.draft_id ?? rec.draftId,
              };
              db.saveVideoRender(updated);
              if (jobLog && jobLogPath) {
                jobLog.status = 'completed';
                jobLog.remoteVideoUrl = remoteUrl;
                jobLog.localOutputPath = outPath;
                jobLog.localOutputUrl = outUrl;
                fs.writeFileSync(jobLogPath, `${JSON.stringify(jobLog, null, 2)}\n`, 'utf8');
              }
              log.info('render.synced_and_cached', { renderId: rec.id, outPath, bytes: buf.length });
              return { render: updated, jobLog, cached: true };
            }
          }
        }
      }
    }
  }

  return { render: rec, jobLog, cached: false };
}

/**
 * Starts one video job for a shot (local sd-cli, ComfyUI or fal.ai). The span logs the job's
 * duration, or the error that stopped it. The local sd-cli path returns before the GPU job ends;
 * its own finish or failure is logged in the background.
 */
type VideoJobOpts = Parameters<typeof runAnimeVideoJob>[1];

/**
 * Checks what the caller names before anything reads or uploads it. Each file must be inside the
 * studio's assets or exports folder; each address must be this computer. Returns a copy with the real paths.
 * A missing reference image, depth or mask file is skipped, as before; a missing guide is a friendly error.
 */
function vetCallerInputs(opts: VideoJobOpts): VideoJobOpts {
  if (!opts.guidePath || !fs.existsSync(opts.guidePath)) {
    throw new Error(`Exported screening video not found at ${opts.guidePath}. Export the screening MP4 first.`);
  }
  const guidePath = studioMediaPath(opts.guidePath, 'Guide video');
  const present = (p: string | undefined, what: string) => (p && fs.existsSync(p) ? studioMediaPath(p, what) : undefined);
  const depthPath = present(opts.depthPath, 'Depth video');
  const maskPath = present(opts.maskPath, 'Mask video');
  const extraRefImagePaths = opts.extraRefImagePaths?.flatMap((p) => {
    const real = present(p, 'Reference image');
    return real ? [real] : [];
  });
  const comfyUrl = opts.comfyUrl ? loopbackUrl(opts.comfyUrl, 'ComfyUI address') : undefined;
  return { ...opts, guidePath, depthPath, maskPath, extraRefImagePaths, comfyUrl };
}

export async function generateAnimeVideo(db: AnimeBonesDB, opts: VideoJobOpts): Promise<VideoRenderRecord> {
  const vetted = vetCallerInputs(opts);
  return log.span(
    'render',
    { shotId: vetted.shotId, backend: vetted.backend, resolution: vetted.resolution ?? null },
    () => queuedVideoJob(db, vetted)
  );
}

const MODEL_NAMES: Record<VideoBackendId, string> = {
  'minimax-h3-local': 'MiniMax H3',
  'seedance-2.0': 'Seedance 2.0',
  'seedance-2.0-fast': 'Seedance 2.0 Fast',
  'seedance-2.5-us': 'Seedance 2.5',
  'seedance-2.5-flash': 'Seedance 2.5 Flash',
};

/**
 * Puts the render in the queue and runs it. Work that ends in this call is finished here; the local
 * graphics card and fal.ai renders go on in the background and finish their own job.
 */
async function queuedVideoJob(db: AnimeBonesDB, opts: Parameters<typeof runAnimeVideoJob>[1]): Promise<VideoRenderRecord> {
  const localReady = opts.backend === 'minimax-h3-local' && getLocalH3Status().ready;
  const service: JobService = opts.backend !== 'minimax-h3-local' ? 'fal' : localReady ? 'local-gpu' : 'comfyui';
  let resolution = opts.resolution ?? (opts.backend === 'minimax-h3-local' ? (localReady ? '480p' : '720p') : '480p');
  // Seedance 2.0 has no 1080p; it renders 720p instead
  if (resolution === '1080p' && (opts.backend === 'seedance-2.0' || opts.backend === 'seedance-2.0-fast')) resolution = '720p';
  let title = opts.shotId;
  try {
    title = db.loadShot(opts.shotId)?.title || opts.shotId;
  } catch {
    // The id will do
  }
  const queue: VideoQueue = {
    id: startJob({ service, kind: 'video', label: `Shot ${title}, ${MODEL_NAMES[opts.backend]} ${resolution}`, shotId: opts.shotId, detail: 'Getting the guide ready' }),
    handedOver: false,
  };
  try {
    const rec = await runAnimeVideoJob(db, opts, queue);
    if (!queue.handedOver) updateJob(queue.id, { status: 'done', outputPath: rec.outputPath, refId: rec.id, detail: '' });
    return rec;
  } catch (err) {
    if (!queue.handedOver) updateJob(queue.id, { status: 'failed', error: reasonOf(err), detail: '' });
    throw err;
  }
}
