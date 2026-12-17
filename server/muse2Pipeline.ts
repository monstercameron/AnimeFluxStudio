import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import {
  MUSE_IMAGE_2_EDIT_COST_USD,
  estimateMuse2ShotCostUsd,
  estimateVideoCostUsd,
  ratePerSecondUsd,
} from '../src/core/videoPricing';
import { buildPrecisionMeta, roundSec, type ToolPrecisionMeta } from './audioPrecision';
import { currentServiceKey } from './settings';
import { addLogSecret, createLogger } from './logger';
import { scrubText } from '../src/core/logShape';
import { fetchPublicHttps, studioMediaPath } from './safePaths';

const log = createLogger('muse2');

export type Muse2VideoBackendId =
  | 'muse-video-2-v2v'
  | 'muse-video-2-r2v'
  | 'muse-video-2-i2v'
  | 'muse-video-2-continue';

export const MUSE2_FAL_ENDPOINTS = {
  'muse-video-2-v2v': 'meta/muse-video-2/video-to-video',
  'muse-video-2-r2v': 'meta/muse-video-2/reference-to-video',
  'muse-video-2-i2v': 'meta/muse-video-2/image-to-video',
  'muse-video-2-continue': 'meta/muse-video-2/continue-video',
  'muse-image-2-edit': 'meta/muse-image-2/edit',
} as const;

export const MUSE2_MIN_DURATION_SEC = 4;
export const MUSE2_MAX_DURATION_SEC = 30;
export const MUSE2_MAX_REFERENCE_IMAGES = 20;
export const MUSE2_MAX_REFERENCE_AUDIO = 5;

/**
 * Permanent studio audio rule for all V2V pipelines (Meta Muse Video 2, Seedance, Kling):
 * ONLY clean character dialogue voice stems enter V2V — NEVER full musical score or ambience beds.
 */
export const STRICT_V2V_AUDIO_RULE =
  'STRICT V2V AUDIO RULE: ONLY clean character dialogue voice stems (kind === "dialogue"), the 3D pre-vis video, locked 2D visual references (@Image1..N), and the shot description enter V2V — NEVER full musical score or ambience beds. Capped at 5 clean dialogue stems per Meta Muse Video 2 shot; score and ambience are mixed in post-production.';

export const DEFAULT_2D_CEL_LOCK_PROMPT =
  'flat two-tone traditional 2D hand-drawn cel anime, crisp black ink outlines, hand-painted gouache backgrounds, ZERO 3D CG plastic shading';

export interface V2vAudioStemInput {
  id?: string;
  kind: string;
  characterId?: string | null;
  label?: string;
  filePath?: string;
  audioUrl?: string;
  startTime?: number;
  durationSec?: number;
}

export interface FilteredV2vVoiceStemsResult<T extends V2vAudioStemInput = V2vAudioStemInput> {
  acceptedVoices: T[];
  excludedNonVoiceCount: number;
  excludedOverflowCount: number;
  excludedKinds: string[];
  rule: string;
}

/**
 * Enforces the studio's permanent V2V audio rule:
 * strictly rejects `music`, `sfx`, and any non-`dialogue` tracks, and caps accepted clean
 * dialogue voice stems at 5 (Meta Muse Video 2's `reference_audio_urls` limit).
 */
export function filterV2vVoiceStems<T extends V2vAudioStemInput>(
  tracks: readonly T[]
): FilteredV2vVoiceStemsResult<T> {
  const acceptedVoices: T[] = [];
  let excludedNonVoiceCount = 0;
  let excludedOverflowCount = 0;
  const excludedKindSet = new Set<string>();

  for (const track of tracks) {
    const normalizedKind = String(track?.kind ?? '').trim().toLowerCase();
    if (normalizedKind !== 'dialogue') {
      excludedNonVoiceCount += 1;
      excludedKindSet.add(normalizedKind || 'unknown');
      continue;
    }
    if (acceptedVoices.length < MUSE2_MAX_REFERENCE_AUDIO) {
      acceptedVoices.push(track);
    } else {
      excludedOverflowCount += 1;
    }
  }

  return {
    acceptedVoices,
    excludedNonVoiceCount,
    excludedOverflowCount,
    excludedKinds: [...excludedKindSet],
    rule: STRICT_V2V_AUDIO_RULE,
  };
}

function runProcess(bin: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { windowsHide: true, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`${bin} failed: ${(stderr || err.message).slice(-400)}`));
      } else {
        resolve({ stdout: String(stdout), stderr: String(stderr) });
      }
    });
  });
}

async function probeVideoFps(videoPath: string): Promise<number> {
  try {
    const { stdout } = await runProcess('ffprobe', [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'stream=avg_frame_rate,r_frame_rate',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      videoPath,
    ]);
    const lines = stdout.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const rate of lines) {
      if (rate.includes('/')) {
        const [num, den] = rate.split('/').map(Number);
        if (Number.isFinite(num) && Number.isFinite(den) && den > 0 && num > 0) {
          const fps = num / den;
          if (fps >= 1 && fps <= 240) return Number(fps.toFixed(3));
        }
      } else {
        const fps = Number(rate);
        if (Number.isFinite(fps) && fps >= 1 && fps <= 240) return Number(fps.toFixed(3));
      }
    }
  } catch {
    // Graceful fallback when ffprobe is unavailable or video metadata omits fps
  }
  return 24;
}

export interface ExtractedFrameResult {
  outPngPath: string;
  atSec: number;
  fps: number;
  bytes: number;
  precision: ToolPrecisionMeta;
}

/**
 * Extracts a single PNG frame from `videoPath` at `atSec` (0.1 ms precision).
 * Use `atSec = 0` for exact start-frame extraction, or a negative offset (e.g. `-0.05`)
 * to extract the final frame (`prev_end.png`) from the end of a video.
 */
export async function extractFrameFromVideo(
  videoPath: string,
  atSec: number,
  outPngPath: string
): Promise<ExtractedFrameResult> {
  if (!videoPath || !fs.existsSync(videoPath)) {
    throw new Error(`Video not found for frame extraction: ${videoPath}`);
  }
  const safeAtSec = Number.isFinite(atSec) ? roundSec(atSec) : 0;
  const resolvedOut = path.resolve(outPngPath);
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });

  const seekArgs =
    safeAtSec < 0
      ? ['-sseof', safeAtSec.toFixed(4)]
      : ['-ss', safeAtSec.toFixed(4)];

  await runProcess('ffmpeg', [
    '-y',
    ...seekArgs,
    '-i', videoPath,
    '-frames:v', '1',
    '-update', '1',
    resolvedOut,
  ]);

  if (!fs.existsSync(resolvedOut) || fs.statSync(resolvedOut).size === 0) {
    throw new Error(`FFmpeg did not produce a valid frame PNG at ${resolvedOut}.`);
  }

  const fps = await probeVideoFps(videoPath);
  const bytes = fs.statSync(resolvedOut).size;
  const frameMs = fps > 0 ? 1000 / fps : 0.1;

  return {
    outPngPath: resolvedOut,
    atSec: safeAtSec,
    fps,
    bytes,
    precision: buildPrecisionMeta({
      timeResolutionMs: Math.min(0.1, frameMs),
      fps,
      uncertaintyNote: `FFmpeg frame extraction at ${safeAtSec.toFixed(4)}s (0.1 ms seek precision; video cadence ${fps} fps, ${frameMs.toFixed(2)} ms/frame).`,
    }),
  };
}

async function uploadMediaToFalCdnV3(falKey: string, filePath: string): Promise<string> {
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
          : ext === '.wav'
            ? 'audio/wav'
            : ext === '.mp3'
              ? 'audio/mpeg'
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
  log.info('muse2.fal_uploaded', { name, bytes: buf.length, durationMs: Date.now() - startedAt });
  return file_url;
}

export interface RepaintFrame2dCelOptions {
  /** Studio-relative or absolute path (inside assets/ or exports/) to a 3D guide frame image. */
  guideFramePath?: string;
  /** Alternative to guideFramePath: extract a frame at `atSec` from this studio video first. */
  guideVideoPath?: string;
  /** Timestamp in seconds (0.1 ms precision) when extracting from guideVideoPath. Negative seeks from EOF. Default 0. */
  atSec?: number;
  /** Optional Episode Master Style Keyframe path (inside assets/ or exports/) to lock palette & linework. */
  masterStyleKeyframePath?: string;
  /** Optional locked character reference sheet paths (inside assets/ or exports/). */
  characterSheetPaths?: string[];
  /** Optional shot description to preserve scene details during 2D repaint. */
  shotDescription?: string;
  /** Custom 2D art-direction lock prompt; defaults to DEFAULT_2D_CEL_LOCK_PROMPT. */
  stylePrompt?: string;
  /** Optional aspect ratio hint (default '16:9'). */
  aspectRatio?: string;
  /** Optional shotId used to name the saved anchor PNG under exports/muse2-anchors/. */
  shotId?: string;
  /** Optional explicit output filename stem. */
  outputName?: string;
  /** Optional fal.ai API key override (defaults to Settings / FAL_KEY). */
  falKey?: string;
}

export interface RepaintFrame2dCelResult {
  path: string;
  relativePath: string;
  url: string;
  sourceFramePath: string;
  atSec: number;
  endpoint: typeof MUSE2_FAL_ENDPOINTS['muse-image-2-edit'];
  costUsd: number;
  prompt: string;
  referenceCount: number;
  precision: ToolPrecisionMeta;
}

export function getMuse2AnchorsDir(): string {
  const dir = path.resolve(process.cwd(), 'exports', 'muse2-anchors');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Repaints a 3D pre-vis guide frame (or extracted video timestamp) into a style-locked traditional
 * 2D hand-drawn cel anime keyframe anchor using `meta/muse-image-2/edit` ($0.01/img) on fal.ai,
 * saving the resulting PNG under `exports/muse2-anchors/`.
 */
export async function repaintFrame2dCel(opts: RepaintFrame2dCelOptions): Promise<RepaintFrame2dCelResult> {
  const anchorsDir = getMuse2AnchorsDir();
  const safeStem = (opts.outputName || opts.shotId || 'shot')
    .replace(/[^a-z0-9_-]+/gi, '_')
    .replace(/^_+|_+$/g, '') || 'shot';
  const stamp = Date.now();
  const atSec = typeof opts.atSec === 'number' && Number.isFinite(opts.atSec) ? roundSec(opts.atSec) : 0;

  let sourceFramePath: string;
  let fps = 24;
  let tempExtractedFrame: string | null = null;

  if (opts.guideFramePath) {
    sourceFramePath = studioMediaPath(opts.guideFramePath, 'Guide frame');
  } else if (opts.guideVideoPath) {
    const vettedVideo = studioMediaPath(opts.guideVideoPath, 'Guide video');
    tempExtractedFrame = path.join(anchorsDir, `.src_${safeStem}_${stamp}.png`);
    const extracted = await extractFrameFromVideo(vettedVideo, atSec, tempExtractedFrame);
    sourceFramePath = extracted.outPngPath;
    fps = extracted.fps;
  } else {
    throw new Error('repaintFrame2dCel requires either guideFramePath or guideVideoPath.');
  }

  const masterStylePath = opts.masterStyleKeyframePath
    ? studioMediaPath(opts.masterStyleKeyframePath, 'Master style keyframe')
    : undefined;
  const sheetPaths = (opts.characterSheetPaths ?? []).map((p) =>
    studioMediaPath(p, 'Character sheet')
  );

  const falKey = (opts.falKey || currentServiceKey('fal')).trim();
  if (!falKey) {
    if (tempExtractedFrame && fs.existsSync(tempExtractedFrame)) {
      fs.rmSync(tempExtractedFrame, { force: true });
    }
    throw new Error(
      'The studio has no fal.ai key. Add one under Settings or set FAL_KEY before calling Muse Image 2.'
    );
  }
  addLogSecret(falKey);

  const orderedLocalImages: string[] = [
    sourceFramePath,
    ...(masterStylePath ? [masterStylePath] : []),
    ...sheetPaths,
  ];

  const promptParts: string[] = [
    'Repaint the first image into a finished 2D anime keyframe, preserving exact camera framing, character poses, silhouettes, and spatial composition 1:1.',
    opts.stylePrompt?.trim() || DEFAULT_2D_CEL_LOCK_PROMPT,
  ];
  if (masterStylePath) {
    promptParts.push(
      'Match the exact 2D anime ink line weight, cel-shading palette, lighting temperature, and hand-painted gouache background style of the second reference image (Episode Master Style Keyframe).'
    );
  }
  if (sheetPaths.length > 0) {
    promptParts.push(
      'Preserve exact character faces, hair silhouettes, costumes, and color palettes from the attached character reference sheets.'
    );
  }
  if (opts.shotDescription?.trim()) {
    promptParts.push(`Scene context: ${opts.shotDescription.trim()}`);
  }
  const prompt = promptParts.join(' ');

  try {
    const uploadedImageUrls: string[] = [];
    for (const imgPath of orderedLocalImages) {
      uploadedImageUrls.push(await uploadMediaToFalCdnV3(falKey, imgPath));
    }

    const endpoint = MUSE2_FAL_ENDPOINTS['muse-image-2-edit'];
    const res = await fetch(`https://fal.run/${endpoint}`, {
      method: 'POST',
      headers: {
        Authorization: `Key ${falKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        prompt,
        image_urls: uploadedImageUrls,
        output_format: 'png',
        ...(opts.aspectRatio ? { aspect_ratio: opts.aspectRatio } : {}),
      }),
    });

    if (!res.ok) {
      const err = await res.text().catch(() => '');
      throw new Error(`fal.ai Muse Image 2 edit failed [${res.status}]: ${scrubText(err).slice(0, 320)}`);
    }

    const data = (await res.json()) as {
      images?: Array<{ url?: string }>;
      image?: { url?: string };
    };
    const remoteUrl = data.images?.[0]?.url ?? data.image?.url;
    if (!remoteUrl) {
      throw new Error('fal.ai Muse Image 2 edit returned no output image URL.');
    }

    const dl = await fetchPublicHttps(remoteUrl);
    if (!dl.ok) {
      throw new Error(`Could not download Muse Image 2 anchor PNG [${dl.status}].`);
    }
    const pngBuf = Buffer.from(await dl.arrayBuffer());
    const fileName = `${safeStem}_${stamp}_2d_cel_anchor.png`;
    const outPath = path.join(anchorsDir, fileName);
    fs.writeFileSync(outPath, pngBuf);

    const relativePath = path.relative(process.cwd(), outPath).replace(/\\/g, '/');
    const frameMs = fps > 0 ? 1000 / fps : 0.1;

    log.info('muse2.anchor_repainted', {
      outPath,
      bytes: pngBuf.length,
      costUsd: MUSE_IMAGE_2_EDIT_COST_USD,
      referenceCount: uploadedImageUrls.length,
    });

    return {
      path: outPath,
      relativePath,
      url: `/exports/muse2-anchors/${fileName}`,
      sourceFramePath,
      atSec,
      endpoint,
      costUsd: MUSE_IMAGE_2_EDIT_COST_USD,
      prompt,
      referenceCount: uploadedImageUrls.length,
      precision: buildPrecisionMeta({
        timeResolutionMs: Math.min(0.1, frameMs),
        fps,
        uncertaintyNote: `2D cel keyframe anchor extracted at ${atSec.toFixed(4)}s (0.1 ms seek precision, ${fps} fps) and repainted via ${endpoint} ($${MUSE_IMAGE_2_EDIT_COST_USD.toFixed(2)}/img).`,
      }),
    };
  } finally {
    if (tempExtractedFrame && fs.existsSync(tempExtractedFrame)) {
      try {
        fs.rmSync(tempExtractedFrame, { force: true });
      } catch {
        // Ignore Windows transient lock
      }
    }
  }
}

export interface Muse2TimedBeat {
  startSec: number;
  endSec: number;
  action: string;
  dialogue?: string;
  speaker?: string;
}

export type Muse2RefRole =
  | 'master_style'
  | 'first_frame_anchor'
  | 'prev_end_chain'
  | 'character_sheet'
  | 'environment_ref';

export interface Muse2OrderedReferenceImage {
  tag: string;
  slot: number;
  role: Muse2RefRole;
  label: string;
  path: string;
}

export interface BuildMuse2V2vPlanOptions {
  shotId?: string;
  backend?: Muse2VideoBackendId;
  /** 3D pre-vis guide video path or URL (mapped to @Video1 / video_url). */
  guideVideoPath: string;
  /** Episode Master Style Keyframe — locked as @Image1 when provided. */
  masterStyleKeyframePath?: string;
  /** 2D Cel First-Frame Anchor repainted by Muse Image 2 ($0.01) — locked as @Image2 (after master style keyframe). */
  firstFrameAnchorPath?: string;
  /** Previous shot's extracted end frame (`prev_end.png`) for shot-to-shot chaining — locked as @Image3. */
  prevEndFramePath?: string;
  /** Character turnaround / reference sheets. */
  characterSheetPaths?: Array<string | { label?: string; path: string }>;
  /** Environment / background plate reference images. */
  environmentRefPaths?: Array<string | { label?: string; path: string }>;
  /** Audio tracks to filter under the strict V2V voices-only rule (ONLY kind === 'dialogue', max 5). */
  audioTracks?: readonly V2vAudioStemInput[];
  /** Core shot action & framing description. */
  shotDescription: string;
  /** Optional timed action/dialogue beats within the shot. */
  beats?: readonly Muse2TimedBeat[];
  /** Optional extra 2D cel art direction notes. */
  artDirection?: string;
  /** Requested duration in seconds (clamped to integer 4..30s). */
  durationSec: number;
  /** Aspect ratio (default '16:9'). */
  aspectRatio?: string;
  /** Video cadence for frame precision metadata (default 24). */
  fps?: number;
  /** Include $0.01 Muse Image 2 first-frame repaint in cost estimate (default true). */
  repaintFirstFrame?: boolean;
  /** Number of expected retries for budget estimate (default 0). */
  retries?: number;
}

export interface Muse2V2vPlan {
  shotId: string | null;
  backend: Muse2VideoBackendId;
  endpoint: string;
  durationSec: number;
  requestedDurationSec: number;
  durationClamped: boolean;
  aspectRatio: string;
  resolution: '720p';
  prompt: string;
  referenceImages: Muse2OrderedReferenceImage[];
  droppedReferenceImageCount: number;
  audioPolicy: {
    rule: string;
    acceptedVoiceCount: number;
    excludedNonVoiceCount: number;
    excludedOverflowCount: number;
    excludedKinds: string[];
    acceptedVoices: Array<{
      id: string | null;
      label: string;
      characterId: string | null;
      source: string;
      startSec: number | null;
      durationSec: number | null;
    }>;
  };
  payload: Record<string, unknown>;
  costEstimate: {
    backend: Muse2VideoBackendId;
    ratePerSecUsd: number;
    videoPassUsd: number;
    repaintFirstFrame: boolean;
    repaintUsd: number;
    retries: number;
    totalUsd: number;
  };
  precision: ToolPrecisionMeta;
  warnings: string[];
}

function clampMuse2Duration(durationSec: number): number {
  const n = Number.isFinite(durationSec) ? Math.round(durationSec) : MUSE2_MIN_DURATION_SEC;
  return Math.max(MUSE2_MIN_DURATION_SEC, Math.min(MUSE2_MAX_DURATION_SEC, n));
}

function normalizeRefEntry(
  entry: string | { label?: string; path: string },
  fallbackLabel: string
): { label: string; path: string } | null {
  if (typeof entry === 'string') {
    const trimmed = entry.trim();
    return trimmed ? { label: fallbackLabel, path: trimmed } : null;
  }
  const trimmed = entry?.path?.trim() ?? '';
  if (!trimmed) return null;
  return { label: entry.label?.trim() || fallbackLabel, path: trimmed };
}

/**
 * Pure, deterministic compiler that builds and validates a complete Style-Locked Meta Muse Video 2
 * V2V payload and prompt plan BEFORE spending money:
 * - Orders `reference_image_urls`: `@Image1` Episode Master Style Keyframe, `@Image2` 2D Cel First-Frame
 *   Anchor, `@Image3` `prev_end.png` (if chained), followed by character sheets & environment refs (max 20)
 * - Strictly filters `reference_audio_urls` via `filterV2vVoiceStems` (ONLY `kind === 'dialogue'`, max 5)
 * - Clamps `duration` to integer `4..30s`
 * - Builds timed beat prompt with explicit `PRIORITY:` blocking lock to `@Video1`, zero background music
 *   instruction, and traditional 2D cel anime enforcement
 * - Computes exact USD estimate and `buildPrecisionMeta` with `frameDurationMs`
 */
export function buildMuse2V2vPlan(opts: BuildMuse2V2vPlanOptions): Muse2V2vPlan {
  const backend: Muse2VideoBackendId = opts.backend ?? 'muse-video-2-v2v';
  const endpoint = MUSE2_FAL_ENDPOINTS[backend];
  const aspectRatio = opts.aspectRatio?.trim() || '16:9';
  const fps = typeof opts.fps === 'number' && Number.isFinite(opts.fps) && opts.fps > 0 ? opts.fps : 24;
  const durationSec = clampMuse2Duration(opts.durationSec);
  const durationClamped = durationSec !== opts.durationSec;
  const warnings: string[] = [];

  // 1) Deterministic @Image1..@ImageN ordering (max 20 total)
  const rawRefs: Array<{ role: Muse2RefRole; label: string; path: string }> = [];
  if (opts.masterStyleKeyframePath?.trim()) {
    rawRefs.push({
      role: 'master_style',
      label: 'Episode Master Style Keyframe',
      path: opts.masterStyleKeyframePath.trim(),
    });
  } else {
    warnings.push('No masterStyleKeyframePath provided; @Image1 will not be locked to an Episode Master Style Keyframe.');
  }

  if (opts.firstFrameAnchorPath?.trim()) {
    rawRefs.push({
      role: 'first_frame_anchor',
      label: '2D Cel First-Frame Anchor',
      path: opts.firstFrameAnchorPath.trim(),
    });
  } else if (opts.repaintFirstFrame !== false) {
    warnings.push(
      'No firstFrameAnchorPath provided yet; run repaint_frame_2d_cel ($0.01) to lock frame 1 in 2D cel before rendering V2V.'
    );
  }

  if (opts.prevEndFramePath?.trim()) {
    rawRefs.push({
      role: 'prev_end_chain',
      label: 'Previous Shot End Frame (prev_end.png)',
      path: opts.prevEndFramePath.trim(),
    });
  }

  for (let i = 0; i < (opts.characterSheetPaths?.length ?? 0); i++) {
    const entry = normalizeRefEntry(opts.characterSheetPaths![i], `Character Sheet ${i + 1}`);
    if (entry) rawRefs.push({ role: 'character_sheet', label: entry.label, path: entry.path });
  }

  for (let i = 0; i < (opts.environmentRefPaths?.length ?? 0); i++) {
    const entry = normalizeRefEntry(opts.environmentRefPaths![i], `Environment Ref ${i + 1}`);
    if (entry) rawRefs.push({ role: 'environment_ref', label: entry.label, path: entry.path });
  }

  const droppedReferenceImageCount = Math.max(0, rawRefs.length - MUSE2_MAX_REFERENCE_IMAGES);
  if (droppedReferenceImageCount > 0) {
    warnings.push(
      `Truncated ${droppedReferenceImageCount} excess reference image(s) to enforce Meta Muse Video 2's ${MUSE2_MAX_REFERENCE_IMAGES}-image cap.`
    );
  }

  const referenceImages: Muse2OrderedReferenceImage[] = rawRefs
    .slice(0, MUSE2_MAX_REFERENCE_IMAGES)
    .map((ref, idx) => ({
      tag: `@Image${idx + 1}`,
      slot: idx + 1,
      role: ref.role,
      label: ref.label,
      path: ref.path,
    }));

  // 2) Strict V2V voices-only audio policy (ONLY kind === 'dialogue', max 5)
  const filteredAudio = filterV2vVoiceStems(opts.audioTracks ?? []);
  if (filteredAudio.excludedNonVoiceCount > 0) {
    warnings.push(
      `Excluded ${filteredAudio.excludedNonVoiceCount} non-dialogue track(s) (${filteredAudio.excludedKinds.join(', ')}) under the strict V2V voices-only rule.`
    );
  }
  if (filteredAudio.excludedOverflowCount > 0) {
    warnings.push(
      `Capped dialogue voice stems at ${MUSE2_MAX_REFERENCE_AUDIO} (${filteredAudio.excludedOverflowCount} extra dialogue stem(s) omitted).`
    );
  }

  const acceptedVoices = filteredAudio.acceptedVoices.map((v, idx) => ({
    id: v.id ?? null,
    label: v.label?.trim() || `Dialogue Voice ${idx + 1}`,
    characterId: v.characterId ?? null,
    source: (v.filePath || v.audioUrl || '').trim(),
    startSec: typeof v.startTime === 'number' && Number.isFinite(v.startTime) ? roundSec(v.startTime) : null,
    durationSec: typeof v.durationSec === 'number' && Number.isFinite(v.durationSec) ? roundSec(v.durationSec) : null,
  }));
  const referenceAudioUrls = acceptedVoices.map((v) => v.source).filter(Boolean);

  // 3) Prompt compilation with PRIORITY lock, @Image bindings, timed beats, 2D cel lock, and zero-music mandate
  const masterRef = referenceImages.find((r) => r.role === 'master_style');
  const anchorRef = referenceImages.find((r) => r.role === 'first_frame_anchor');
  const prevEndRef = referenceImages.find((r) => r.role === 'prev_end_chain');
  const charRefs = referenceImages.filter((r) => r.role === 'character_sheet');
  const envRefs = referenceImages.filter((r) => r.role === 'environment_ref');

  const lines: string[] = [];
  lines.push(
    `PRIORITY: Lock camera movement, character blocking, timing, silhouette placement, and staging 1:1 to @Video1 for the full ${durationSec}s duration. Translate 3D pre-vis geometry strictly into traditional 2D cel animation — never leave 3D viewport lighting, mannequins, or plastic CG shading.`
  );

  const styleBindings: string[] = [];
  if (masterRef) {
    styleBindings.push(`${masterRef.tag} = Episode Master Style Keyframe (lock ink line weight, two-tone cel shading, color palette, and gouache atmosphere)`);
  }
  if (anchorRef) {
    styleBindings.push(`${anchorRef.tag} = 2D Cel First-Frame Anchor (exact opening-frame visual target)`);
  }
  if (prevEndRef) {
    styleBindings.push(`${prevEndRef.tag} = Previous Shot End Frame (prev_end.png; preserve visual & lighting continuity from the preceding cut)`);
  }
  for (const c of charRefs) {
    styleBindings.push(`${c.tag} = Character sheet (${c.label})`);
  }
  for (const e of envRefs) {
    styleBindings.push(`${e.tag} = Environment/background reference (${e.label})`);
  }
  if (styleBindings.length > 0) {
    lines.push(`VISUAL REFERENCES: ${styleBindings.join('; ')}.`);
  }

  const celStyle = opts.artDirection?.trim()
    ? `${DEFAULT_2D_CEL_LOCK_PROMPT}, ${opts.artDirection.trim()}`
    : DEFAULT_2D_CEL_LOCK_PROMPT;
  lines.push(`ART DIRECTION: ${celStyle}.`);

  lines.push(`SHOT DESCRIPTION: ${opts.shotDescription.trim()}`);

  if (opts.beats && opts.beats.length > 0) {
    const formattedBeats = opts.beats.map((b) => {
      const s = roundSec(Math.max(0, Math.min(durationSec, b.startSec)));
      const e = roundSec(Math.max(s, Math.min(durationSec, b.endSec)));
      const speech = b.dialogue?.trim()
        ? ` | ${b.speaker?.trim() ? `${b.speaker.trim()}: ` : ''}"${b.dialogue.trim()}"`
        : '';
      return `[${s.toFixed(4)}s–${e.toFixed(4)}s] ${b.action.trim()}${speech}`;
    });
    lines.push(`TIMED BEATS:\n${formattedBeats.join('\n')}`);
  }

  if (acceptedVoices.length > 0) {
    const voiceSummary = acceptedVoices
      .map((v, idx) => `@Audio${idx + 1} (${v.label})`)
      .join(', ');
    lines.push(
      `AUDIO DIRECTION: Sync clean spoken dialogue and lip-flap animation to ${voiceSummary} with crisp diegetic foley only. ZERO background music, ZERO musical score, ZERO soundtrack, and ZERO ambience bed (score is mixed separately in post-production).`
    );
  } else {
    lines.push(
      'AUDIO DIRECTION: Crisp diegetic foley and clean character voices only. ZERO background music, ZERO musical score, ZERO soundtrack, and ZERO ambience bed (score is mixed separately in post-production).'
    );
  }

  const prompt = lines.join('\n\n');

  // 4) Exact Muse Video 2 payload preview
  const referenceImageUrls = referenceImages.map((r) => r.path);
  const payload: Record<string, unknown> = {
    prompt,
    ...(backend === 'muse-video-2-i2v'
      ? { image_url: anchorRef?.path ?? opts.guideVideoPath }
      : backend === 'muse-video-2-r2v'
        ? { reference_video_url: opts.guideVideoPath }
        : { video_url: opts.guideVideoPath }),
    ...(referenceImageUrls.length > 0 ? { reference_image_urls: referenceImageUrls } : {}),
    ...(referenceAudioUrls.length > 0 ? { reference_audio_urls: referenceAudioUrls } : {}),
    aspect_ratio: aspectRatio,
    duration: durationSec,
    generate_audio: true,
  };

  // 5) Exact USD cost estimate & precision metadata
  const repaintFirstFrame = opts.repaintFirstFrame ?? true;
  const retries =
    typeof opts.retries === 'number' && Number.isFinite(opts.retries)
      ? Math.max(0, Math.floor(opts.retries))
      : 0;
  const ratePerSec = ratePerSecondUsd(backend, '720p');
  const videoPassUsd = estimateVideoCostUsd(backend, '720p', durationSec);
  const repaintUsd = repaintFirstFrame ? MUSE_IMAGE_2_EDIT_COST_USD : 0;
  const totalUsd = estimateMuse2ShotCostUsd(durationSec, {
    backend,
    repaintFirstFrame,
    retries,
  });

  const precision = buildPrecisionMeta({
    timeResolutionMs: 1000 / fps,
    fps,
    uncertaintyNote: `Meta Muse Video 2 plan (${backend}) clamped to integer duration ${durationSec}s (bounds ${MUSE2_MIN_DURATION_SEC}–${MUSE2_MAX_DURATION_SEC}s) at ${fps} fps (${(1000 / fps).toFixed(2)} ms/frame); timed beats rounded to 0.1 ms.`,
  });

  return {
    shotId: opts.shotId ?? null,
    backend,
    endpoint,
    durationSec,
    requestedDurationSec: opts.durationSec,
    durationClamped,
    aspectRatio,
    resolution: '720p',
    prompt,
    referenceImages,
    droppedReferenceImageCount,
    audioPolicy: {
      rule: filteredAudio.rule,
      acceptedVoiceCount: acceptedVoices.length,
      excludedNonVoiceCount: filteredAudio.excludedNonVoiceCount,
      excludedOverflowCount: filteredAudio.excludedOverflowCount,
      excludedKinds: filteredAudio.excludedKinds,
      acceptedVoices,
    },
    payload,
    costEstimate: {
      backend,
      ratePerSecUsd: ratePerSec,
      videoPassUsd,
      repaintFirstFrame,
      repaintUsd,
      retries,
      totalUsd,
    },
    precision,
    warnings,
  };
}
