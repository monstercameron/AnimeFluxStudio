import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { roundSec } from './audioPrecision';
import { createLogger } from './logger';
import { studioMediaPath } from './safePaths';
import { getExportsDir, runFfmpeg } from './videoExporter';
import { roundFps, roundMetric } from './videoScopes';

const execFileAsync = promisify(execFile);
const log = createLogger('video-qa');

export interface VideoMetadata {
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  frameCount: number;
}

export interface NormalizedCrop {
  /** Normalized left offset in [0, 1). */
  x: number;
  /** Normalized top offset in [0, 1). */
  y: number;
  /** Normalized width in (0, 1]. */
  w: number;
  /** Normalized height in (0, 1]. */
  h: number;
}

export interface PixelCrop {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ExtractVideoFrameOptions {
  path: string;
  atSec: number;
  outDir?: string;
  outName?: string;
}

export interface ExtractVideoFrameResult {
  path: string;
  absolutePath: string;
  width: number;
  height: number;
  atSec: number;
}

export interface InspectVideoFramesOptions {
  path: string;
  times?: number[];
  frameNumbers?: number[];
  count?: number;
  crop?: NormalizedCrop;
  fullRes?: boolean;
  maxWidth?: number;
}

export interface InspectedFrameMeta {
  index: number;
  atSec: number;
  frameNumber: number;
  width: number;
  height: number;
}

export interface EncodedImage {
  dataBase64: string;
  mimeType: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
  atSec?: number;
  frameNumber?: number;
}

export interface InspectVideoFramesResult {
  path: string;
  durationSec: number;
  sourceWidth: number;
  sourceHeight: number;
  fps: number;
  crop: PixelCrop | null;
  fullRes: boolean;
  width: number;
  height: number;
  columns?: number;
  rows?: number;
  cellWidth?: number;
  cellHeight?: number;
  imageBase64?: string;
  mimeType?: 'image/png' | 'image/jpeg';
  images: EncodedImage[];
  frames: InspectedFrameMeta[];
}

export interface CompareGuideAndTakeOptions {
  guidePath: string;
  takePath: string;
  times?: number[];
  count?: number;
}

export interface CompareGuideAndTakeResult {
  guidePath: string;
  takePath: string;
  guideDurationSec: number;
  takeDurationSec: number;
  commonDurationSec: number;
  guideDimensions: [number, number];
  takeDimensions: [number, number];
  width: number;
  height: number;
  cellWidth: number;
  cellHeight: number;
  layout: string;
  imageBase64: string;
  mimeType: 'image/jpeg';
  frames: Array<{ index: number; atSec: number }>;
}

export interface CheckVideoContinuityOptions {
  path: string;
  jumpThreshold?: number;
  borderThreshold?: number;
  freezeDurationSec?: number;
}

export interface ContinuityCut {
  timeSec: number;
  frameNumber: number;
  score: number;
}

export interface FrozenSpan {
  startSec: number;
  endSec: number;
  durationSec: number;
}

export interface BlackBorderReport {
  hasBlackBorders: boolean;
  allBlack: boolean;
  top: number;
  bottom: number;
  left: number;
  right: number;
  detectedCrop: PixelCrop;
}

export interface CheckVideoContinuityResult {
  path: string;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  frameCount: number;
  jumpThreshold: number;
  borderThreshold: number;
  cuts: ContinuityCut[];
  frozenSpans: FrozenSpan[];
  blackBorders: BlackBorderReport;
  warnings: string[];
  ok: boolean;
}

function roundEven(n: number): number {
  return Math.max(2, Math.round(n / 2) * 2);
}

function parseRate(raw: string | undefined): number {
  if (!raw) return 24;
  const parts = raw.split('/').map(Number);
  if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && parts[1] > 0) {
    const v = parts[0] / parts[1];
    return v > 0 && v < 1000 ? v : 24;
  }
  const single = Number(raw);
  return Number.isFinite(single) && single > 0 && single < 1000 ? single : 24;
}

function toPosixRelative(absPath: string): string {
  return path.relative(process.cwd(), absPath).split(path.sep).join('/');
}

function resolveSafeExportDir(outDir?: string): string {
  const exportsRoot = path.resolve(process.cwd(), 'exports');
  fs.mkdirSync(exportsRoot, { recursive: true });
  const realRoot = fs.realpathSync(exportsRoot);

  if (!outDir || !outDir.trim()) {
    const def = path.join(realRoot, 'frames');
    fs.mkdirSync(def, { recursive: true });
    return def;
  }
  if (outDir.includes('\0')) {
    throw new Error('Invalid output directory.');
  }

  // Allow either "exports/..." or a subfolder name relative to exports/
  const candidate = path.isAbsolute(outDir)
    ? path.resolve(outDir)
    : outDir.replace(/\\/g, '/').startsWith('exports/') || outDir === 'exports'
      ? path.resolve(process.cwd(), outDir)
      : path.resolve(realRoot, outDir);

  const rel = path.relative(realRoot, candidate);
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    throw new Error('Output directory must stay inside the studio exports folder.');
  }
  fs.mkdirSync(candidate, { recursive: true });
  const realCandidate = fs.realpathSync(candidate);
  const relReal = path.relative(realRoot, realCandidate);
  if (relReal === '..' || relReal.startsWith('..' + path.sep) || path.isAbsolute(relReal)) {
    throw new Error('Output directory must stay inside the studio exports folder.');
  }
  return realCandidate;
}

function sanitizePngName(outName: string | undefined, sourceAbs: string, atSec: number): string {
  if (outName && outName.trim()) {
    const base = path.basename(outName.trim()).replace(/[^a-z0-9._-]+/gi, '_');
    if (!base || base === '.' || base === '..') {
      throw new Error('Invalid output filename.');
    }
    return base.toLowerCase().endsWith('.png') ? base : `${base}.png`;
  }
  const stem = path
    .basename(sourceAbs, path.extname(sourceAbs))
    .replace(/[^a-z0-9_-]+/gi, '_')
    .slice(0, 48);
  const secTag = atSec.toFixed(3).replace('.', 'p');
  const hash = crypto.randomBytes(3).toString('hex');
  return `${stem}_t${secTag}_${hash}.png`;
}

function readPngDimensions(filePath: string): { width: number; height: number } | null {
  try {
    const buf = fs.readFileSync(filePath);
    if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
  } catch {
    // fallback to probed dimensions
  }
  return null;
}

function readJpegDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = buf[i + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = buf.readUInt16BE(i + 2);
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    if (len < 2) break;
    i += 2 + len;
  }
  return null;
}

function resolvePixelCrop(crop: NormalizedCrop | undefined, width: number, height: number): PixelCrop | null {
  if (!crop) return null;
  const { x, y, w, h } = crop;
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(w) ||
    !Number.isFinite(h) ||
    x < 0 ||
    x >= 1 ||
    y < 0 ||
    y >= 1 ||
    w <= 0 ||
    w > 1 ||
    h <= 0 ||
    h > 1
  ) {
    throw new Error('crop requires normalized fractions with 0 <= x,y < 1 and 0 < w,h <= 1.');
  }
  const cw = Math.min(width, roundEven(width * Math.min(w, 1 - x)));
  const ch = Math.min(height, roundEven(height * Math.min(h, 1 - y)));
  const cx = Math.min(Math.max(0, width - cw), Math.max(0, Math.round(width * x)));
  const cy = Math.min(Math.max(0, height - ch), Math.max(0, Math.round(height * y)));
  return { x: cx, y: cy, w: cw, h: ch };
}

function evenlySpacedTimes(durationSec: number, fps: number, count: number): number[] {
  const safeCount = Math.max(1, count);
  const lastSec = Math.max(0, durationSec - 1 / Math.max(1, fps));
  if (safeCount === 1) return [roundSec(durationSec / 2)];
  const out: number[] = [];
  for (let i = 0; i < safeCount; i++) {
    const t = (lastSec * i) / (safeCount - 1);
    out.push(roundSec(t));
  }
  return out;
}

async function extractSingleFrameFile(
  absVideo: string,
  atSec: number,
  outFile: string,
  vf?: string,
  format: 'png' | 'jpg' = 'png'
): Promise<void> {
  const codecArgs = format === 'jpg' ? ['-q:v', '2'] : ['-compression_level', '4'];
  const vfArgs = vf ? ['-vf', vf] : [];
  const relPath = toPosixRelative(absVideo);
  const fastArgs = ['-y', '-v', 'error', '-nostdin', '-ss', atSec.toFixed(4), '-i', absVideo, '-frames:v', '1', ...vfArgs, ...codecArgs, outFile];
  await log.span('ffmpeg.frame', { path: relPath, atSec: roundSec(atSec), format }, () => runFfmpeg(fastArgs));
  if (fs.existsSync(outFile) && fs.statSync(outFile).size > 0) return;

  // Fallback for EOF-adjacent seeks where fast input-seeking skips the final frame
  const fallbackSec = Math.max(0, atSec - 0.08);
  log.warn('ffmpeg.frame.fallback', {
    path: relPath,
    atSec: roundSec(atSec),
    fallbackSec: roundSec(fallbackSec),
    format,
  });
  const accurateArgs = ['-y', '-v', 'error', '-nostdin', '-i', absVideo, '-ss', fallbackSec.toFixed(4), '-frames:v', '1', ...vfArgs, ...codecArgs, outFile];
  await log.span('ffmpeg.frame.accurate', { path: relPath, atSec: roundSec(fallbackSec), format }, () => runFfmpeg(accurateArgs));
  if (!fs.existsSync(outFile) || fs.statSync(outFile).size === 0) {
    throw new Error(`Could not extract video frame at ${atSec.toFixed(4)}s.`);
  }
}

/**
 * Probes video dimensions, fps, duration, and approximate frame count via ffprobe.
 */
export async function probeVideoMetadata(absPath: string): Promise<VideoMetadata> {
  const { stdout } = await log.span('video.probe', { path: toPosixRelative(absPath) }, () =>
    execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height,r_frame_rate,avg_frame_rate,nb_frames,duration:format=duration',
        '-of',
        'json',
        absPath,
      ],
      { windowsHide: true, maxBuffer: 4 * 1024 * 1024 }
    )
  );

  const parsed = JSON.parse(stdout) as {
    streams?: Array<{
      width?: number;
      height?: number;
      r_frame_rate?: string;
      avg_frame_rate?: string;
      nb_frames?: string;
      duration?: string;
    }>;
    format?: { duration?: string };
  };

  const stream = parsed.streams?.[0];
  if (!stream || !stream.width || !stream.height) {
    throw new Error('This file has no readable video stream.');
  }

  const fps = parseRate(stream.avg_frame_rate && stream.avg_frame_rate !== '0/0' ? stream.avg_frame_rate : stream.r_frame_rate);
  const durationSec = Number(stream.duration) || Number(parsed.format?.duration);
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw new Error('Could not determine video duration.');
  }
  const nbFrames = Number(stream.nb_frames);
  const frameCount = Number.isFinite(nbFrames) && nbFrames > 0 ? Math.round(nbFrames) : Math.max(1, Math.round(durationSec * fps));

  return {
    width: stream.width,
    height: stream.height,
    fps: roundFps(fps),
    durationSec: roundSec(durationSec),
    frameCount,
  };
}

/**
 * Extracts a single crisp full-resolution PNG frame at `atSec` into `exports/frames/` (default).
 */
export async function extractVideoFrame(opts: ExtractVideoFrameOptions): Promise<ExtractVideoFrameResult> {
  const done = log.time('frame.extract', {
    path: opts.path,
    atSec: typeof opts.atSec === 'number' && Number.isFinite(opts.atSec) ? roundSec(opts.atSec) : opts.atSec,
  });
  const absVideo = studioMediaPath(opts.path, 'Video');
  if (typeof opts.atSec !== 'number' || !Number.isFinite(opts.atSec) || opts.atSec < 0) {
    log.warn('frame.extract.refused', { path: toPosixRelative(absVideo), atSec: opts.atSec, reason: 'invalid atSec' });
    throw new Error('atSec must be a non-negative number.');
  }

  const meta = await probeVideoMetadata(absVideo);
  const maxSec = Math.max(0, meta.durationSec - 1 / Math.max(1, meta.fps));
  const clampedSec = roundSec(Math.min(opts.atSec, maxSec));

  const outDirAbs = resolveSafeExportDir(opts.outDir);
  const fileName = sanitizePngName(opts.outName, absVideo, clampedSec);
  const outAbs = path.join(outDirAbs, fileName);

  await extractSingleFrameFile(absVideo, clampedSec, outAbs, undefined, 'png');
  const dims = readPngDimensions(outAbs) ?? { width: meta.width, height: meta.height };
  const outRel = toPosixRelative(outAbs);

  done({
    path: toPosixRelative(absVideo),
    out: outRel,
    atSec: clampedSec,
    width: dims.width,
    height: dims.height,
    fps: meta.fps,
    durationSec: meta.durationSec,
    frameCount: meta.frameCount,
  });
  return {
    path: outRel,
    absolutePath: outAbs,
    width: dims.width,
    height: dims.height,
    atSec: clampedSec,
  };
}

/**
 * Inspects any video in `assets/` or `exports/` at chosen timestamps, frame numbers, or evenly spaced samples.
 * Supports normalized 0..1 zoom crops (e.g. 4x crop on hands, sword hilts, hips, faces), full-res PNG output
 * (up to 4 frames), or a high-res JPEG contact sheet (default 640px per cell, up to 1280px).
 */
export async function inspectVideoFrames(opts: InspectVideoFramesOptions): Promise<InspectVideoFramesResult> {
  const done = log.time('frames.inspect', {
    path: opts.path,
    fullRes: Boolean(opts.fullRes),
    count: opts.count ?? null,
    hasCrop: Boolean(opts.crop),
  });
  const absVideo = studioMediaPath(opts.path, 'Video');
  const relPath = toPosixRelative(absVideo);
  const meta = await probeVideoMetadata(absVideo);
  const pixelCrop = resolvePixelCrop(opts.crop, meta.width, meta.height);
  const fullRes = Boolean(opts.fullRes);

  const maxSec = Math.max(0, meta.durationSec - 1 / Math.max(1, meta.fps));
  let sampleTimes: number[];

  if (opts.times && opts.times.length > 0) {
    if (opts.times.length > 16) throw new Error('Choose at most 16 timestamps per inspection.');
    for (const t of opts.times) {
      if (typeof t !== 'number' || !Number.isFinite(t) || t < 0) {
        throw new Error('All timestamps in `times` must be non-negative numbers.');
      }
    }
    sampleTimes = opts.times.map((t) => roundSec(Math.min(t, maxSec)));
  } else if (opts.frameNumbers && opts.frameNumbers.length > 0) {
    if (opts.frameNumbers.length > 16) throw new Error('Choose at most 16 frame numbers per inspection.');
    for (const f of opts.frameNumbers) {
      if (!Number.isInteger(f) || f < 0) {
        throw new Error('All entries in `frameNumbers` must be non-negative integers.');
      }
    }
    sampleTimes = opts.frameNumbers.map((f) => roundSec(Math.min(f / meta.fps, maxSec)));
  } else {
    const defaultCount = fullRes ? 4 : 6;
    const count = opts.count ?? defaultCount;
    if (!Number.isInteger(count) || count < 1 || count > 16) {
      throw new Error('count must be an integer between 1 and 16.');
    }
    sampleTimes = evenlySpacedTimes(meta.durationSec, meta.fps, count);
  }

  if (fullRes && sampleTimes.length > 4) {
    throw new Error('fullRes mode supports at most 4 frames. Pass fewer frames or set fullRes=false for a contact sheet.');
  }

  const effW = pixelCrop ? pixelCrop.w : meta.width;
  const effH = pixelCrop ? pixelCrop.h : meta.height;
  const cropFilter = pixelCrop ? `crop=${pixelCrop.w}:${pixelCrop.h}:${pixelCrop.x}:${pixelCrop.y}` : '';

  getExportsDir();
  const workDir = path.join(getExportsDir(), `.qa-inspect-${crypto.randomUUID()}`);
  await fsp.mkdir(workDir, { recursive: true });

  try {
    if (fullRes) {
      const images: EncodedImage[] = [];
      const frames: InspectedFrameMeta[] = [];

      for (let i = 0; i < sampleTimes.length; i++) {
        const atSec = sampleTimes[i];
        const frameNumber = Math.round(atSec * meta.fps);
        const outFile = path.join(workDir, `frame_${i}.png`);
        await extractSingleFrameFile(absVideo, atSec, outFile, cropFilter || undefined, 'png');
        const dims = readPngDimensions(outFile) ?? { width: effW, height: effH };
        const buf = await fsp.readFile(outFile);
        images.push({
          dataBase64: buf.toString('base64'),
          mimeType: 'image/png',
          width: dims.width,
          height: dims.height,
          atSec,
          frameNumber,
        });
        frames.push({ index: i, atSec, frameNumber, width: dims.width, height: dims.height });
      }

      const outWidth = images[0]?.width ?? effW;
      const outHeight = images[0]?.height ?? effH;
      done({
        path: relPath,
        width: meta.width,
        height: meta.height,
        fps: meta.fps,
        durationSec: meta.durationSec,
        frameCount: meta.frameCount,
        sampledFrames: frames.length,
        fullRes: true,
        outputWidth: outWidth,
        outputHeight: outHeight,
      });

      return {
        path: relPath,
        durationSec: meta.durationSec,
        sourceWidth: meta.width,
        sourceHeight: meta.height,
        fps: meta.fps,
        crop: pixelCrop,
        fullRes: true,
        width: outWidth,
        height: outHeight,
        imageBase64: images[0]?.dataBase64,
        mimeType: 'image/png',
        images,
        frames,
      };
    }

    const requestedMax = opts.maxWidth ?? 640;
    const cellWidth = Math.min(1280, Math.max(160, roundEven(requestedMax)));
    const cellHeight = roundEven((cellWidth * effH) / effW);
    const vf = [cropFilter, `scale=${cellWidth}:${cellHeight}:flags=lanczos`].filter(Boolean).join(',');

    const frames: InspectedFrameMeta[] = [];
    for (let i = 0; i < sampleTimes.length; i++) {
      const atSec = sampleTimes[i];
      const frameNumber = Math.round(atSec * meta.fps);
      const tileFile = path.join(workDir, `tile_${String(i).padStart(3, '0')}.png`);
      await extractSingleFrameFile(absVideo, atSec, tileFile, vf, 'png');
      frames.push({ index: i, atSec, frameNumber, width: cellWidth, height: cellHeight });
    }

    const n = sampleTimes.length;
    const columns = cellWidth > 640 ? Math.min(2, n) : Math.min(3, n);
    const rows = Math.ceil(n / columns);
    const sheetPath = path.join(workDir, 'sheet.jpg');

    await log.span(
      'ffmpeg.contact-sheet',
      {
        path: relPath,
        width: meta.width,
        height: meta.height,
        fps: meta.fps,
        durationSec: meta.durationSec,
        frameCount: meta.frameCount,
        columns,
        rows,
        cellWidth,
        cellHeight,
      },
      () =>
        runFfmpeg([
          '-y',
          '-v',
          'error',
          '-nostdin',
          '-framerate',
          '1',
          '-i',
          path.join(workDir, 'tile_%03d.png'),
          '-vf',
          `tile=${columns}x${rows}:padding=4:color=0x111111`,
          '-frames:v',
          '1',
          '-q:v',
          '2',
          sheetPath,
        ])
    );

    const sheetBuf = await fsp.readFile(sheetPath);
    const sheetDims = readJpegDimensions(sheetBuf) ?? {
      width: columns * cellWidth + (columns - 1) * 4,
      height: rows * cellHeight + (rows - 1) * 4,
    };
    const imageBase64 = sheetBuf.toString('base64');

    done({
      path: relPath,
      width: meta.width,
      height: meta.height,
      fps: meta.fps,
      durationSec: meta.durationSec,
      frameCount: meta.frameCount,
      sampledFrames: frames.length,
      fullRes: false,
      outputWidth: sheetDims.width,
      outputHeight: sheetDims.height,
    });

    return {
      path: relPath,
      durationSec: meta.durationSec,
      sourceWidth: meta.width,
      sourceHeight: meta.height,
      fps: meta.fps,
      crop: pixelCrop,
      fullRes: false,
      width: sheetDims.width,
      height: sheetDims.height,
      columns,
      rows,
      cellWidth,
      cellHeight,
      imageBase64,
      mimeType: 'image/jpeg',
      images: [{ dataBase64: imageBase64, mimeType: 'image/jpeg', width: sheetDims.width, height: sheetDims.height }],
      frames,
    };
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true });
  }
}

/**
 * Extracts matched timestamps from a 3D guide MP4 and generated anime take MP4 and stacks them
 * cleanly side-by-side (640px left = guide, 640px right = take -> 1280px rows) into a single JPEG.
 */
export async function compareGuideAndTake(opts: CompareGuideAndTakeOptions): Promise<CompareGuideAndTakeResult> {
  const done = log.time('frames.compare', {
    guidePath: opts.guidePath,
    takePath: opts.takePath,
    count: opts.count ?? null,
  });
  const absGuide = studioMediaPath(opts.guidePath, 'Guide video');
  const absTake = studioMediaPath(opts.takePath, 'Take video');
  const relGuide = toPosixRelative(absGuide);
  const relTake = toPosixRelative(absTake);

  const [guideMeta, takeMeta] = await Promise.all([probeVideoMetadata(absGuide), probeVideoMetadata(absTake)]);
  const commonDuration = roundSec(Math.min(guideMeta.durationSec, takeMeta.durationSec));
  const minFps = Math.max(1, Math.min(guideMeta.fps, takeMeta.fps));
  const maxSec = Math.max(0, commonDuration - 1 / minFps);

  let sampleTimes: number[];
  if (opts.times && opts.times.length > 0) {
    if (opts.times.length > 12) throw new Error('Choose at most 12 timestamps for guide-vs-take comparison.');
    for (const t of opts.times) {
      if (typeof t !== 'number' || !Number.isFinite(t) || t < 0) {
        throw new Error('All timestamps in `times` must be non-negative numbers.');
      }
    }
    sampleTimes = opts.times.map((t) => roundSec(Math.min(t, maxSec)));
  } else {
    const count = opts.count ?? 6;
    if (!Number.isInteger(count) || count < 1 || count > 12) {
      throw new Error('count must be an integer between 1 and 12.');
    }
    sampleTimes = evenlySpacedTimes(commonDuration, minFps, count);
  }

  const cellWidth = 640;
  const cellHeight = roundEven((cellWidth * guideMeta.height) / guideMeta.width);

  const workDir = path.join(getExportsDir(), `.qa-compare-${crypto.randomUUID()}`);
  await fsp.mkdir(workDir, { recursive: true });

  try {
    const guideVf = `scale=${cellWidth}:${cellHeight}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${cellWidth}:${cellHeight}:(ow-iw)/2:(oh-ih)/2:color=0x0b0d12`;
    const takeVf = `scale=${cellWidth}:${cellHeight}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${cellWidth}:${cellHeight}:(ow-iw)/2:(oh-ih)/2:color=0x0b0d12`;

    const frames: Array<{ index: number; atSec: number }> = [];
    for (let i = 0; i < sampleTimes.length; i++) {
      const atSec = sampleTimes[i];
      const guideTile = path.join(workDir, `g_${i}.png`);
      const takeTile = path.join(workDir, `t_${i}.png`);
      const rowTile = path.join(workDir, `row_${String(i).padStart(3, '0')}.png`);

      await Promise.all([
        extractSingleFrameFile(absGuide, atSec, guideTile, guideVf, 'png'),
        extractSingleFrameFile(absTake, atSec, takeTile, takeVf, 'png'),
      ]);

      await log.span('ffmpeg.hstack', { path: relTake, guidePath: relGuide, index: i, atSec }, () =>
        runFfmpeg([
          '-y',
          '-v',
          'error',
          '-nostdin',
          '-i',
          guideTile,
          '-i',
          takeTile,
          '-filter_complex',
          '[0:v][1:v]hstack=inputs=2',
          '-frames:v',
          '1',
          rowTile,
        ])
      );

      frames.push({ index: i, atSec });
    }

    const outPath = path.join(workDir, 'compare.jpg');
    await log.span(
      'ffmpeg.compare-sheet',
      {
        path: relTake,
        guidePath: relGuide,
        width: takeMeta.width,
        height: takeMeta.height,
        fps: takeMeta.fps,
        durationSec: takeMeta.durationSec,
        frameCount: takeMeta.frameCount,
        rows: sampleTimes.length,
      },
      () =>
        runFfmpeg([
          '-y',
          '-v',
          'error',
          '-nostdin',
          '-framerate',
          '1',
          '-i',
          path.join(workDir, 'row_%03d.png'),
          '-vf',
          `tile=1x${sampleTimes.length}:padding=4:color=0x111111`,
          '-frames:v',
          '1',
          '-q:v',
          '2',
          outPath,
        ])
    );

    const buf = await fsp.readFile(outPath);
    const dims = readJpegDimensions(buf) ?? {
      width: cellWidth * 2,
      height: cellHeight * sampleTimes.length + (sampleTimes.length - 1) * 4,
    };

    done({
      path: relTake,
      guidePath: relGuide,
      width: takeMeta.width,
      height: takeMeta.height,
      fps: takeMeta.fps,
      durationSec: takeMeta.durationSec,
      frameCount: takeMeta.frameCount,
      commonDurationSec: commonDuration,
      sampledFrames: frames.length,
      outputWidth: dims.width,
      outputHeight: dims.height,
    });

    return {
      guidePath: relGuide,
      takePath: relTake,
      guideDurationSec: guideMeta.durationSec,
      takeDurationSec: takeMeta.durationSec,
      commonDurationSec: commonDuration,
      guideDimensions: [guideMeta.width, guideMeta.height],
      takeDimensions: [takeMeta.width, takeMeta.height],
      width: dims.width,
      height: dims.height,
      cellWidth,
      cellHeight,
      layout: 'left=guide (640px), right=take (640px), top-to-bottom=chronological timestamps',
      imageBase64: buf.toString('base64'),
      mimeType: 'image/jpeg',
      frames,
    };
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true });
  }
}

/**
 * Runs automated machine continuity checks (from docs/production-lessons.md):
 *  1. `scdet` scene-change detection for unexpected hard cuts / visual jumps
 *  2. `freezedetect` for unintended frozen/held frames
 *  3. `cropdetect` border luma scan for black letterbox/pillarbox edges
 */
export async function checkVideoContinuity(opts: CheckVideoContinuityOptions): Promise<CheckVideoContinuityResult> {
  const jumpThreshold = opts.jumpThreshold ?? 10;
  const borderThreshold = opts.borderThreshold ?? 16;
  const freezeDurationSec = opts.freezeDurationSec ?? 0.4;

  const done = log.time('continuity.check', {
    path: opts.path,
    jumpThreshold: Number.isFinite(jumpThreshold) ? roundMetric(jumpThreshold) : jumpThreshold,
    borderThreshold,
    freezeDurationSec: Number.isFinite(freezeDurationSec) ? roundSec(freezeDurationSec) : freezeDurationSec,
  });

  const absVideo = studioMediaPath(opts.path, 'Video');
  const relPath = toPosixRelative(absVideo);
  const meta = await probeVideoMetadata(absVideo);

  if (!Number.isFinite(jumpThreshold) || jumpThreshold <= 0 || jumpThreshold > 100) {
    throw new Error('jumpThreshold must be between 0 and 100.');
  }
  if (!Number.isFinite(borderThreshold) || borderThreshold < 0 || borderThreshold > 255) {
    throw new Error('borderThreshold must be between 0 and 255.');
  }
  if (!Number.isFinite(freezeDurationSec) || freezeDurationSec <= 0) {
    throw new Error('freezeDurationSec must be positive.');
  }

  const filterGraph = `scdet=t=${jumpThreshold},freezedetect=n=-60dB:d=${freezeDurationSec},cropdetect=limit=${borderThreshold}:round=2:reset=0`;
  const { stderr } = await log.span(
    'ffmpeg.continuity',
    {
      path: relPath,
      width: meta.width,
      height: meta.height,
      fps: meta.fps,
      durationSec: meta.durationSec,
      frameCount: meta.frameCount,
      jumpThreshold: roundMetric(jumpThreshold),
      borderThreshold,
      freezeDurationSec: roundSec(freezeDurationSec),
    },
    () =>
      execFileAsync(
        'ffmpeg',
        ['-v', 'info', '-nostdin', '-i', absVideo, '-vf', filterGraph, '-f', 'null', '-'],
        { windowsHide: true, maxBuffer: 32 * 1024 * 1024 }
      )
  );

  const cuts: ContinuityCut[] = [];
  const frozenSpans: FrozenSpan[] = [];
  let pendingFreezeStart: number | null = null;

  let minX1 = meta.width;
  let maxX2 = -1;
  let minY1 = meta.height;
  let maxY2 = -1;
  let nonBlackFrames = 0;

  for (const rawLine of stderr.split(/\r?\n/)) {
    const scdMatch = /lavfi\.scd\.score:\s*([\d.]+),\s*lavfi\.scd\.time:\s*([\d.]+)/.exec(rawLine);
    if (scdMatch) {
      const score = Number(scdMatch[1]);
      const timeSec = Number(scdMatch[2]);
      if (Number.isFinite(score) && Number.isFinite(timeSec) && timeSec > 0) {
        cuts.push({
          timeSec: roundSec(timeSec),
          frameNumber: Math.round(timeSec * meta.fps),
          score: roundMetric(score),
        });
      }
      continue;
    }

    const freezeStartMatch = /lavfi\.freezedetect\.freeze_start:\s*([\d.]+)/.exec(rawLine);
    if (freezeStartMatch) {
      const startSec = Number(freezeStartMatch[1]);
      if (Number.isFinite(startSec)) pendingFreezeStart = startSec;
      continue;
    }

    const freezeEndMatch = /lavfi\.freezedetect\.freeze_end:\s*([\d.]+)/.exec(rawLine);
    if (freezeEndMatch) {
      const endSec = Number(freezeEndMatch[1]);
      if (Number.isFinite(endSec) && pendingFreezeStart !== null) {
        const dur = Math.max(0, endSec - pendingFreezeStart);
        frozenSpans.push({
          startSec: roundSec(pendingFreezeStart),
          endSec: roundSec(endSec),
          durationSec: roundSec(dur),
        });
        pendingFreezeStart = null;
      }
      continue;
    }

    const cropMatch = /x1:(\d+)\s+x2:(\d+)\s+y1:(\d+)\s+y2:(\d+)\s+w:(-?\d+)\s+h:(-?\d+)\s+x:(-?\d+)\s+y:(-?\d+)/.exec(rawLine);
    if (cropMatch) {
      const x1 = Number(cropMatch[1]);
      const x2 = Number(cropMatch[2]);
      const y1 = Number(cropMatch[3]);
      const y2 = Number(cropMatch[4]);
      const cw = Number(cropMatch[5]);
      const ch = Number(cropMatch[6]);
      if (cw > 0 && ch > 0 && x2 >= x1 && y2 >= y1) {
        nonBlackFrames++;
        if (x1 < minX1) minX1 = x1;
        if (x2 > maxX2) maxX2 = x2;
        if (y1 < minY1) minY1 = y1;
        if (y2 > maxY2) maxY2 = y2;
      }
    }
  }

  // Close a trailing freeze that lasted until EOF
  if (pendingFreezeStart !== null) {
    const dur = Math.max(0, meta.durationSec - pendingFreezeStart);
    if (dur >= freezeDurationSec - 0.02) {
      frozenSpans.push({
        startSec: roundSec(pendingFreezeStart),
        endSec: roundSec(meta.durationSec),
        durationSec: roundSec(dur),
      });
    }
  }

  const allBlack = nonBlackFrames === 0;
  let blackBorders: BlackBorderReport;
  if (allBlack) {
    blackBorders = {
      hasBlackBorders: true,
      allBlack: true,
      top: meta.height,
      bottom: 0,
      left: meta.width,
      right: 0,
      detectedCrop: { x: 0, y: 0, w: 0, h: 0 },
    };
  } else {
    const left = Math.max(0, minX1);
    const right = Math.max(0, meta.width - 1 - maxX2);
    const top = Math.max(0, minY1);
    const bottom = Math.max(0, meta.height - 1 - maxY2);
    const detectedCrop: PixelCrop = {
      x: left,
      y: top,
      w: Math.max(0, meta.width - left - right),
      h: Math.max(0, meta.height - top - bottom),
    };
    const minBarPx = 4;
    blackBorders = {
      hasBlackBorders: top >= minBarPx || bottom >= minBarPx || left >= minBarPx || right >= minBarPx,
      allBlack: false,
      top,
      bottom,
      left,
      right,
      detectedCrop,
    };
  }

  const warnings: string[] = [];
  if (cuts.length > 0) {
    const list = cuts
      .slice(0, 8)
      .map((c) => `${c.timeSec.toFixed(2)}s (score ${c.score})`)
      .join(', ');
    warnings.push(`Detected ${cuts.length} scene jump/hard cut(s): ${list}${cuts.length > 8 ? '…' : ''}`);
  }
  if (frozenSpans.length > 0) {
    const list = frozenSpans
      .slice(0, 8)
      .map((f) => `${f.startSec.toFixed(2)}s–${f.endSec.toFixed(2)}s (${f.durationSec.toFixed(2)}s)`)
      .join(', ');
    warnings.push(`Detected ${frozenSpans.length} frozen/held span(s) >= ${freezeDurationSec}s: ${list}${frozenSpans.length > 8 ? '…' : ''}`);
  }
  if (blackBorders.allBlack) {
    warnings.push('Video appears completely black (all frames below luma border threshold).');
  } else if (blackBorders.hasBlackBorders) {
    const edges: string[] = [];
    if (blackBorders.top >= 4) edges.push(`top=${blackBorders.top}px`);
    if (blackBorders.bottom >= 4) edges.push(`bottom=${blackBorders.bottom}px`);
    if (blackBorders.left >= 4) edges.push(`left=${blackBorders.left}px`);
    if (blackBorders.right >= 4) edges.push(`right=${blackBorders.right}px`);
    warnings.push(`Detected black border/letterbox/pillarbox edges: ${edges.join(', ')}.`);
  }

  if (warnings.length > 0) {
    log.warn('continuity.warnings', {
      path: relPath,
      width: meta.width,
      height: meta.height,
      fps: meta.fps,
      durationSec: meta.durationSec,
      frameCount: meta.frameCount,
      cutCount: cuts.length,
      frozenSpanCount: frozenSpans.length,
      hasBlackBorders: blackBorders.hasBlackBorders,
      warningCount: warnings.length,
    });
  }

  const ok = warnings.length === 0;
  done({
    path: relPath,
    width: meta.width,
    height: meta.height,
    fps: meta.fps,
    durationSec: meta.durationSec,
    frameCount: meta.frameCount,
    cutCount: cuts.length,
    frozenSpanCount: frozenSpans.length,
    hasBlackBorders: blackBorders.hasBlackBorders,
    ok,
  });

  return {
    path: relPath,
    durationSec: meta.durationSec,
    width: meta.width,
    height: meta.height,
    fps: meta.fps,
    frameCount: meta.frameCount,
    jumpThreshold: roundMetric(jumpThreshold),
    borderThreshold,
    cuts,
    frozenSpans,
    blackBorders,
    warnings,
    ok,
  };
}
