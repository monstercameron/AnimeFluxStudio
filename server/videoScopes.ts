import { execFile } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { roundDb, roundSec, roundUnit } from './audioPrecision';
import { createLogger } from './logger';
import { studioMediaPath } from './safePaths';

const execFileAsync = promisify(execFile);
const log = createLogger('video-scopes');

export { roundDb, roundSec, roundUnit };

/** Round visual telemetry values (luma, IRE, saturation, percentages, cut scores) to 2 decimal places. */
export const roundMetric = (value: number): number => Number(value.toFixed(2));

/** Round frame-rate readings to 3 decimal places (e.g. 23.976, 24, 29.97). */
export const roundFps = (value: number): number => Number(value.toFixed(3));

/**
 * Converts 8-bit Y luma (0..255) to broadcast IRE using ITU-R BT.709 / BT.601 studio-swing
 * reference levels (16 = 0 IRE black, 235 = 100 IRE reference white, 236..255 = superwhite
 * up to 109 IRE), clamped strictly to [0, 109] and rounded to 2 decimal places.
 */
export function lumaToIre(y: number): number {
  const ire = ((y - 16) / (235 - 16)) * 100;
  return roundMetric(Math.max(0, Math.min(109, ire)));
}

const SCOPE_HEIGHT = 360;
const MAX_FILMSTRIP_CACHE = 128;

export const videoScopesInput = z.object({
  path: z.string().min(1).describe('Video path inside assets/ or exports/.'),
  atSec: z.number().nonnegative().optional().describe('Target timestamp in seconds (defaults to midpoint).'),
  frameNumber: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Optional zero-based frame number (takes precedence over atSec).'),
  width: z
    .number()
    .int()
    .min(640)
    .max(1920)
    .default(1280)
    .describe('Composite broadcast scope PNG width in pixels (640..1920, default 1280).'),
});

export interface VideoLumaTelemetry {
  min: number;
  avg: number;
  max: number;
  low10: number;
  high90: number;
  minIre: number;
  avgIre: number;
  maxIre: number;
  clippedWhitePct: number;
  crushedBlackPct: number;
}

export interface VideoSaturationTelemetry {
  min: number;
  avg: number;
  max: number;
}

export interface VideoChromaTelemetry {
  uAvg: number;
  vAvg: number;
}

export interface VideoScopesResult {
  path: string;
  atSec: number;
  frameNumber: number;
  width: number;
  height: number;
  fps: number;
  durationSeconds: number;
  frameCount: number;
  pixelFormat: string;
  colorSpace: string;
  scopeWidth: number;
  scopeHeight: number;
  luma: VideoLumaTelemetry;
  saturation: VideoSaturationTelemetry;
  chroma: VideoChromaTelemetry;
  warnings: string[];
  imageBase64: string;
  mimeType: 'image/png';
}

export const videoCutsInput = z.object({
  path: z.string().min(1).describe('Video path inside assets/ or exports/.'),
  sceneThreshold: z
    .number()
    .gt(0)
    .max(100)
    .default(12)
    .describe('FFmpeg scdet threshold (0..100, default 12; lower = more sensitive).'),
  blackMinSec: z
    .number()
    .positive()
    .max(30)
    .default(0.1)
    .describe('Minimum contiguous black span duration in seconds (default 0.1).'),
  blackPixelThresh: z
    .number()
    .min(0)
    .max(1)
    .default(0.1)
    .describe('FFmpeg blackdetect per-pixel luma threshold in [0, 1] (default 0.1).'),
  freezeMinSec: z
    .number()
    .positive()
    .max(30)
    .default(0.4)
    .describe('Minimum static/frozen span duration in seconds (default 0.4).'),
  freezeNoiseDb: z
    .number()
    .min(-90)
    .max(-10)
    .default(-60)
    .describe('FFmpeg freezedetect noise floor in dB (-90..-10, default -60).'),
});

export interface DetectedVideoCut {
  timeSeconds: number;
  frame: number;
  score: number;
}

export interface DetectedVideoSpan {
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  startFrame: number;
  endFrame: number;
}

export interface DetectedShotSegment {
  index: number;
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  startFrame: number;
  endFrame: number;
  frameCount: number;
}

export interface VideoCutsResult {
  path: string;
  width: number;
  height: number;
  fps: number;
  durationSeconds: number;
  frameCount: number;
  sceneThreshold: number;
  cuts: DetectedVideoCut[];
  blackSpans: DetectedVideoSpan[];
  freezeSpans: DetectedVideoSpan[];
  shots: DetectedShotSegment[];
}

export const videoFilmstripInput = z.object({
  path: z.string().min(1).describe('Video path inside assets/ or exports/.'),
  count: z.number().int().min(1).max(24).default(8).describe('Number of evenly spaced thumbnails (1..24, default 8).'),
  startSeconds: z.number().nonnegative().default(0).describe('Range start offset in seconds (default 0).'),
  endSeconds: z.number().positive().optional().describe('Optional range end offset in seconds (defaults to full duration).'),
  cellWidth: z
    .number()
    .int()
    .min(80)
    .max(480)
    .default(160)
    .describe('Thumbnail width in pixels (80..480, default 160).'),
});

export interface FilmstripThumbnail {
  index: number;
  atSec: number;
  frameNumber: number;
  width: number;
  height: number;
  dataBase64: string;
  mimeType: 'image/jpeg';
}

export interface VideoFilmstripResult {
  path: string;
  width: number;
  height: number;
  fps: number;
  durationSeconds: number;
  frameCount: number;
  startSeconds: number;
  endSeconds: number;
  thumbnails: FilmstripThumbnail[];
}

interface DetailedVideoMeta {
  width: number;
  height: number;
  fps: number;
  durationSeconds: number;
  frameCount: number;
  pixelFormat: string;
  colorSpace: string;
}

function roundEven(n: number): number {
  return Math.max(2, Math.round(n / 2) * 2);
}

function toPosixRelative(absPath: string): string {
  return path.relative(process.cwd(), absPath).split(path.sep).join('/');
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

function readPngDimensionsFromBuffer(buf: Buffer): { width: number; height: number } | null {
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  return null;
}

function readJpegDimensionsFromBuffer(buf: Buffer): { width: number; height: number } | null {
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

async function execFfmpegBuffer(args: string[], maxBuffer = 16 * 1024 * 1024): Promise<Buffer> {
  const { stdout } = await execFileAsync('ffmpeg', args, {
    windowsHide: true,
    encoding: 'buffer',
    maxBuffer,
  });
  return Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
}

async function probeDetailedVideoMetadata(absPath: string, pathLabel: string): Promise<DetailedVideoMeta> {
  const { stdout } = await log.span('video.probe', { path: pathLabel }, () =>
    execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height,r_frame_rate,avg_frame_rate,nb_frames,duration,pix_fmt,color_space:format=duration',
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
      pix_fmt?: string;
      color_space?: string;
    }>;
    format?: { duration?: string };
  };

  const stream = parsed.streams?.[0];
  if (!stream || !stream.width || !stream.height) {
    throw new Error('This file has no readable video stream.');
  }

  const rawFps = parseRate(
    stream.avg_frame_rate && stream.avg_frame_rate !== '0/0' ? stream.avg_frame_rate : stream.r_frame_rate
  );
  const rawDuration = Number(stream.duration) || Number(parsed.format?.duration);
  if (!Number.isFinite(rawDuration) || rawDuration <= 0) {
    throw new Error('Could not determine video duration.');
  }
  const nbFrames = Number(stream.nb_frames);
  const frameCount =
    Number.isFinite(nbFrames) && nbFrames > 0 ? Math.round(nbFrames) : Math.max(1, Math.round(rawDuration * rawFps));

  return {
    width: stream.width,
    height: stream.height,
    fps: roundFps(rawFps),
    durationSeconds: roundSec(rawDuration),
    frameCount,
    pixelFormat: stream.pix_fmt || 'unknown',
    colorSpace: stream.color_space || 'unknown',
  };
}

function parseSignalstatsOutput(text: string): Record<string, number> {
  const stats: Record<string, number> = {};
  let sawFrame = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('frame:')) {
      if (sawFrame && Object.keys(stats).length > 0) break;
      sawFrame = true;
      continue;
    }
    const match = /^lavfi\.signalstats\.([A-Z0-9]+)=([-\d.]+)$/.exec(line);
    if (match) {
      const value = Number(match[2]);
      if (Number.isFinite(value)) {
        stats[match[1]] = value;
      }
    }
  }
  return stats;
}

async function runSingleFrameSignalstats(absVideo: string, atSec: number): Promise<Record<string, number>> {
  const fastArgs = [
    '-hide_banner',
    '-v',
    'error',
    '-nostdin',
    '-ss',
    atSec.toFixed(4),
    '-i',
    absVideo,
    '-frames:v',
    '1',
    '-vf',
    'format=yuv444p,signalstats,metadata=print:file=-',
    '-f',
    'null',
    '-',
  ];
  const fastOut = await execFileAsync('ffmpeg', fastArgs, { windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  const fastParsed = parseSignalstatsOutput(fastOut.stdout);
  if (fastParsed.YAVG !== undefined) return fastParsed;

  const fallbackSec = Math.max(0, atSec - 0.08);
  log.warn('scopes.signalstats.fallback', { atSec: roundSec(atSec), fallbackSec: roundSec(fallbackSec) });
  const accurateArgs = [
    '-hide_banner',
    '-v',
    'error',
    '-nostdin',
    '-i',
    absVideo,
    '-ss',
    fallbackSec.toFixed(4),
    '-frames:v',
    '1',
    '-vf',
    'format=yuv444p,signalstats,metadata=print:file=-',
    '-f',
    'null',
    '-',
  ];
  const accOut = await execFileAsync('ffmpeg', accurateArgs, { windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  const accParsed = parseSignalstatsOutput(accOut.stdout);
  if (accParsed.YAVG === undefined) {
    throw new Error(`Could not measure signalstats telemetry at ${atSec.toFixed(4)}s.`);
  }
  return accParsed;
}

async function measureGrayLumaExtrema(
  absVideo: string,
  atSec: number
): Promise<{ clippedWhitePct: number; crushedBlackPct: number }> {
  const fastArgs = [
    '-hide_banner',
    '-v',
    'error',
    '-nostdin',
    '-ss',
    atSec.toFixed(4),
    '-i',
    absVideo,
    '-frames:v',
    '1',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'gray',
    'pipe:1',
  ];
  let buf = await execFfmpegBuffer(fastArgs, 32 * 1024 * 1024);
  if (buf.length === 0) {
    const fallbackSec = Math.max(0, atSec - 0.08);
    log.warn('scopes.gray.fallback', { atSec: roundSec(atSec), fallbackSec: roundSec(fallbackSec) });
    const accurateArgs = [
      '-hide_banner',
      '-v',
      'error',
      '-nostdin',
      '-i',
      absVideo,
      '-ss',
      fallbackSec.toFixed(4),
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'gray',
      'pipe:1',
    ];
    buf = await execFfmpegBuffer(accurateArgs, 32 * 1024 * 1024);
  }
  if (buf.length === 0) {
    throw new Error(`Could not decode 8-bit gray luma plane at ${atSec.toFixed(4)}s.`);
  }

  let clipped = 0;
  let crushed = 0;
  for (let i = 0; i < buf.length; i++) {
    const y = buf[i];
    if (y > 240) clipped++;
    else if (y < 16) crushed++;
  }
  return {
    clippedWhitePct: roundMetric((clipped / buf.length) * 100),
    crushedBlackPct: roundMetric((crushed / buf.length) * 100),
  };
}

async function renderCompositeScopesPng(
  absVideo: string,
  atSec: number,
  scopeWidth: number,
  scopeHeight: number
): Promise<Buffer> {
  const waveformW = Math.max(2, Math.round((scopeWidth * 0.44) / 2) * 2);
  const vectorW = Math.max(2, Math.round((scopeWidth - waveformW) / 4) * 2);
  const histW = scopeWidth - waveformW - vectorW;

  const filterComplex = [
    '[0:v]format=yuv444p,split=3[w_in][v_in][h_in]',
    `[w_in]waveform=mode=column:filter=lowpass:scale=digital,scale=${waveformW}:${scopeHeight}:flags=lanczos,format=rgb24[w_out]`,
    `[v_in]vectorscope=mode=color4:envelope=instant,scale=${vectorW}:${scopeHeight}:flags=lanczos,format=rgb24[v_out]`,
    `[h_in]histogram=display_mode=stack,scale=${histW}:${scopeHeight}:flags=lanczos,format=rgb24[h_out]`,
    '[w_out][v_out][h_out]hstack=inputs=3,format=rgb24',
  ].join(';');

  const fastArgs = [
    '-hide_banner',
    '-v',
    'error',
    '-nostdin',
    '-ss',
    atSec.toFixed(4),
    '-i',
    absVideo,
    '-frames:v',
    '1',
    '-filter_complex',
    filterComplex,
    '-f',
    'image2pipe',
    '-vcodec',
    'png',
    'pipe:1',
  ];
  let pngBuf = await execFfmpegBuffer(fastArgs, 16 * 1024 * 1024);
  if (pngBuf.length === 0) {
    const fallbackSec = Math.max(0, atSec - 0.08);
    log.warn('scopes.render.fallback', { atSec: roundSec(atSec), fallbackSec: roundSec(fallbackSec) });
    const accurateArgs = [
      '-hide_banner',
      '-v',
      'error',
      '-nostdin',
      '-i',
      absVideo,
      '-ss',
      fallbackSec.toFixed(4),
      '-frames:v',
      '1',
      '-filter_complex',
      filterComplex,
      '-f',
      'image2pipe',
      '-vcodec',
      'png',
      'pipe:1',
    ];
    pngBuf = await execFfmpegBuffer(accurateArgs, 16 * 1024 * 1024);
  }
  if (pngBuf.length < 24 || pngBuf[0] !== 0x89 || pngBuf[1] !== 0x50 || pngBuf[2] !== 0x4e || pngBuf[3] !== 0x47) {
    throw new Error(`Could not render broadcast scope PNG at ${atSec.toFixed(4)}s.`);
  }
  return pngBuf;
}

/**
 * Analyzes a single video frame for broadcast-grade luma, IRE, saturation, chroma cast,
 * highlight clipping / crushed black percentages, and renders a 3-panel composite PNG
 * (Luma Waveform + Vectorscope + Stacked Histogram).
 */
export async function analyzeVideoScopes(input: z.input<typeof videoScopesInput>): Promise<VideoScopesResult> {
  const parsed = videoScopesInput.parse(input);
  const done = log.time('scopes.analyze', {
    path: parsed.path,
    atSec: parsed.atSec !== undefined ? roundSec(parsed.atSec) : null,
    frameNumber: parsed.frameNumber ?? null,
    scopeWidth: parsed.width,
  });

  const absVideo = studioMediaPath(parsed.path, 'Video');
  const relPath = toPosixRelative(absVideo);
  const meta = await probeDetailedVideoMetadata(absVideo, relPath);

  const maxSec = Math.max(0, meta.durationSeconds - 1 / Math.max(1, meta.fps));
  const targetSec =
    parsed.frameNumber !== undefined
      ? parsed.frameNumber / meta.fps
      : (parsed.atSec ?? meta.durationSeconds / 2);
  const clampedSec = roundSec(Math.max(0, Math.min(targetSec, maxSec)));
  const resolvedFrameNumber =
    parsed.frameNumber !== undefined
      ? Math.min(parsed.frameNumber, Math.max(0, meta.frameCount - 1))
      : Math.round(clampedSec * meta.fps);

  const [telemetry, pngBuf] = await Promise.all([
    log.span(
      'scopes.signalstats',
      {
        path: relPath,
        atSec: clampedSec,
        frameNumber: resolvedFrameNumber,
        width: meta.width,
        height: meta.height,
        fps: meta.fps,
      },
      async () => {
        const [stats, extrema] = await Promise.all([
          runSingleFrameSignalstats(absVideo, clampedSec),
          measureGrayLumaExtrema(absVideo, clampedSec),
        ]);
        return { stats, extrema };
      }
    ),
    log.span(
      'scopes.render',
      {
        path: relPath,
        atSec: clampedSec,
        frameNumber: resolvedFrameNumber,
        scopeWidth: parsed.width,
        scopeHeight: SCOPE_HEIGHT,
      },
      () => renderCompositeScopesPng(absVideo, clampedSec, parsed.width, SCOPE_HEIGHT)
    ),
  ]);

  const { stats, extrema } = telemetry;
  const yMin = roundMetric(stats.YMIN ?? 0);
  const yAvg = roundMetric(stats.YAVG ?? 0);
  const yMax = roundMetric(stats.YMAX ?? 0);
  const yLow = roundMetric(stats.YLOW ?? yMin);
  const yHigh = roundMetric(stats.YHIGH ?? yMax);

  const luma: VideoLumaTelemetry = {
    min: yMin,
    avg: yAvg,
    max: yMax,
    low10: yLow,
    high90: yHigh,
    minIre: lumaToIre(yMin),
    avgIre: lumaToIre(yAvg),
    maxIre: lumaToIre(yMax),
    clippedWhitePct: extrema.clippedWhitePct,
    crushedBlackPct: extrema.crushedBlackPct,
  };

  const saturation: VideoSaturationTelemetry = {
    min: roundMetric(stats.SATMIN ?? 0),
    avg: roundMetric(stats.SATAVG ?? 0),
    max: roundMetric(stats.SATMAX ?? 0),
  };

  const chroma: VideoChromaTelemetry = {
    uAvg: roundMetric(stats.UAVG ?? 128),
    vAvg: roundMetric(stats.VAVG ?? 128),
  };

  const warnings: string[] = [];
  if (luma.clippedWhitePct > 2) {
    warnings.push(
      `Clipped highlights: ${luma.clippedWhitePct}% of pixels exceed 240 luma (max ${luma.max}, ${luma.maxIre} IRE).`
    );
  }
  if (luma.crushedBlackPct > 15) {
    warnings.push(
      `Crushed blacks: ${luma.crushedBlackPct}% of pixels fall below 16 luma (min ${luma.min}, ${luma.minIre} IRE).`
    );
  }
  if (luma.avg < 18) {
    warnings.push(`Near-black frame detected (avg luma ${luma.avg}, ${luma.avgIre} IRE).`);
  }
  if (saturation.avg < 4 && luma.avg >= 18) {
    warnings.push(`Frame appears monochrome or severely desaturated (avg saturation ${saturation.avg}).`);
  }
  const uShift = Math.abs(chroma.uAvg - 128);
  const vShift = Math.abs(chroma.vAvg - 128);
  if (uShift > 20 || vShift > 20) {
    warnings.push(
      `Strong color cast detected (U avg ${chroma.uAvg}, V avg ${chroma.vAvg}; neutral chroma is 128).`
    );
  }

  const dims = readPngDimensionsFromBuffer(pngBuf) ?? { width: parsed.width, height: SCOPE_HEIGHT };

  if (warnings.length > 0) {
    log.warn('scopes.diagnostics', {
      path: relPath,
      atSec: clampedSec,
      frameNumber: resolvedFrameNumber,
      width: meta.width,
      height: meta.height,
      fps: meta.fps,
      durationSeconds: meta.durationSeconds,
      frameCount: meta.frameCount,
      warningCount: warnings.length,
      warnings,
    });
  }

  done({
    path: relPath,
    atSec: clampedSec,
    frameNumber: resolvedFrameNumber,
    width: meta.width,
    height: meta.height,
    fps: meta.fps,
    durationSeconds: meta.durationSeconds,
    frameCount: meta.frameCount,
    scopeWidth: dims.width,
    scopeHeight: dims.height,
    lumaAvg: luma.avg,
    lumaAvgIre: luma.avgIre,
    clippedWhitePct: luma.clippedWhitePct,
    crushedBlackPct: luma.crushedBlackPct,
    saturationAvg: saturation.avg,
    warningCount: warnings.length,
  });

  return {
    path: relPath,
    atSec: clampedSec,
    frameNumber: resolvedFrameNumber,
    width: meta.width,
    height: meta.height,
    fps: meta.fps,
    durationSeconds: meta.durationSeconds,
    frameCount: meta.frameCount,
    pixelFormat: meta.pixelFormat,
    colorSpace: meta.colorSpace,
    scopeWidth: dims.width,
    scopeHeight: dims.height,
    luma,
    saturation,
    chroma,
    warnings,
    imageBase64: pngBuf.toString('base64'),
    mimeType: 'image/png',
  };
}

/**
 * Single-pass cutting intelligence: detects hard scene cuts (`scdet`), black spans
 * (`blackdetect`), frozen/held spans (`freezedetect`), and builds a contiguous shot table
 * with exact 4-decimal timestamps and integer frame counts.
 */
export async function detectVideoCuts(input: z.input<typeof videoCutsInput>): Promise<VideoCutsResult> {
  const parsed = videoCutsInput.parse(input);
  const done = log.time('cuts.detect', {
    path: parsed.path,
    sceneThreshold: roundMetric(parsed.sceneThreshold),
    blackMinSec: roundSec(parsed.blackMinSec),
    blackPixelThresh: roundUnit(parsed.blackPixelThresh),
    freezeMinSec: roundSec(parsed.freezeMinSec),
    freezeNoiseDb: roundDb(parsed.freezeNoiseDb),
  });

  const absVideo = studioMediaPath(parsed.path, 'Video');
  const relPath = toPosixRelative(absVideo);
  const meta = await probeDetailedVideoMetadata(absVideo, relPath);

  const filterGraph = [
    `scdet=t=${parsed.sceneThreshold}`,
    `blackdetect=d=${parsed.blackMinSec}:pix_th=${parsed.blackPixelThresh}`,
    `freezedetect=n=${parsed.freezeNoiseDb}dB:d=${parsed.freezeMinSec}`,
  ].join(',');

  const { stderr } = await log.span(
    'cuts.ffmpeg',
    {
      path: relPath,
      width: meta.width,
      height: meta.height,
      fps: meta.fps,
      durationSeconds: meta.durationSeconds,
      frameCount: meta.frameCount,
    },
    () =>
      execFileAsync(
        'ffmpeg',
        ['-hide_banner', '-v', 'info', '-nostdin', '-i', absVideo, '-vf', filterGraph, '-f', 'null', '-'],
        { windowsHide: true, maxBuffer: 32 * 1024 * 1024 }
      )
  );

  const rawCuts: DetectedVideoCut[] = [];
  const blackSpans: DetectedVideoSpan[] = [];
  const freezeSpans: DetectedVideoSpan[] = [];
  let pendingFreezeStart: number | null = null;

  for (const rawLine of stderr.split(/\r?\n/)) {
    const scdMatch = /lavfi\.scd\.score:\s*([\d.]+),\s*lavfi\.scd\.time:\s*([\d.]+)/.exec(rawLine);
    if (scdMatch) {
      const score = Number(scdMatch[1]);
      const timeSec = Number(scdMatch[2]);
      if (Number.isFinite(score) && Number.isFinite(timeSec) && timeSec > 0 && timeSec < meta.durationSeconds) {
        rawCuts.push({
          timeSeconds: roundSec(timeSec),
          frame: Math.round(timeSec * meta.fps),
          score: roundMetric(score),
        });
      }
      continue;
    }

    const blackMatch = /black_start:\s*([\d.]+)\s+black_end:\s*([\d.]+)\s+black_duration:\s*([\d.]+)/.exec(rawLine);
    if (blackMatch) {
      const start = Number(blackMatch[1]);
      const end = Number(blackMatch[2]);
      if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
        const clampedEnd = Math.min(end, meta.durationSeconds);
        blackSpans.push({
          startSeconds: roundSec(start),
          endSeconds: roundSec(clampedEnd),
          durationSeconds: roundSec(Math.max(0, clampedEnd - start)),
          startFrame: Math.round(start * meta.fps),
          endFrame: Math.min(meta.frameCount, Math.round(clampedEnd * meta.fps)),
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
        const clampedEnd = Math.min(endSec, meta.durationSeconds);
        const dur = Math.max(0, clampedEnd - pendingFreezeStart);
        freezeSpans.push({
          startSeconds: roundSec(pendingFreezeStart),
          endSeconds: roundSec(clampedEnd),
          durationSeconds: roundSec(dur),
          startFrame: Math.round(pendingFreezeStart * meta.fps),
          endFrame: Math.min(meta.frameCount, Math.round(clampedEnd * meta.fps)),
        });
        pendingFreezeStart = null;
      }
    }
  }

  // Close a trailing freeze span that extends to EOF
  if (pendingFreezeStart !== null) {
    const dur = Math.max(0, meta.durationSeconds - pendingFreezeStart);
    if (dur >= parsed.freezeMinSec - 0.02) {
      freezeSpans.push({
        startSeconds: roundSec(pendingFreezeStart),
        endSeconds: meta.durationSeconds,
        durationSeconds: roundSec(dur),
        startFrame: Math.round(pendingFreezeStart * meta.fps),
        endFrame: meta.frameCount,
      });
    }
  }

  // Sort cuts chronologically and deduplicate identical timestamps
  rawCuts.sort((a, b) => a.timeSeconds - b.timeSeconds);
  const cuts: DetectedVideoCut[] = [];
  for (const cut of rawCuts) {
    const prev = cuts[cuts.length - 1];
    if (prev && prev.timeSeconds === cut.timeSeconds) {
      if (cut.score > prev.score) cuts[cuts.length - 1] = cut;
      continue;
    }
    cuts.push(cut);
  }

  // Build contiguous shot table split by detected cuts
  const boundaries: Array<{ sec: number; frame: number }> = [{ sec: 0, frame: 0 }];
  for (const cut of cuts) {
    const clampedFrame = Math.max(
      boundaries[boundaries.length - 1].frame,
      Math.min(meta.frameCount, cut.frame)
    );
    if (cut.timeSeconds > boundaries[boundaries.length - 1].sec && cut.timeSeconds < meta.durationSeconds) {
      boundaries.push({ sec: cut.timeSeconds, frame: clampedFrame });
    }
  }
  boundaries.push({ sec: meta.durationSeconds, frame: meta.frameCount });

  const shots: DetectedShotSegment[] = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    const start = boundaries[i];
    const end = boundaries[i + 1];
    shots.push({
      index: i,
      startSeconds: roundSec(start.sec),
      endSeconds: roundSec(end.sec),
      durationSeconds: roundSec(Math.max(0, end.sec - start.sec)),
      startFrame: start.frame,
      endFrame: end.frame,
      frameCount: Math.max(0, end.frame - start.frame),
    });
  }

  if (blackSpans.length > 0 || freezeSpans.length > 0) {
    log.warn('cuts.anomalies', {
      path: relPath,
      width: meta.width,
      height: meta.height,
      fps: meta.fps,
      durationSeconds: meta.durationSeconds,
      frameCount: meta.frameCount,
      cutCount: cuts.length,
      blackSpanCount: blackSpans.length,
      freezeSpanCount: freezeSpans.length,
    });
  }

  done({
    path: relPath,
    width: meta.width,
    height: meta.height,
    fps: meta.fps,
    durationSeconds: meta.durationSeconds,
    frameCount: meta.frameCount,
    cutCount: cuts.length,
    blackSpanCount: blackSpans.length,
    freezeSpanCount: freezeSpans.length,
    shotCount: shots.length,
  });

  return {
    path: relPath,
    width: meta.width,
    height: meta.height,
    fps: meta.fps,
    durationSeconds: meta.durationSeconds,
    frameCount: meta.frameCount,
    sceneThreshold: roundMetric(parsed.sceneThreshold),
    cuts,
    blackSpans,
    freezeSpans,
    shots,
  };
}

// ---------------------------------------------------------------- filmstrip LRU cache

const filmstripCache = new Map<string, VideoFilmstripResult>();

function cloneFilmstrip(res: VideoFilmstripResult): VideoFilmstripResult {
  return {
    ...res,
    thumbnails: res.thumbnails.map((t) => ({ ...t })),
  };
}

function getCachedFilmstrip(key: string): VideoFilmstripResult | undefined {
  const hit = filmstripCache.get(key);
  if (!hit) return undefined;
  filmstripCache.delete(key);
  filmstripCache.set(key, hit);
  return cloneFilmstrip(hit);
}

function setCachedFilmstrip(key: string, value: VideoFilmstripResult): void {
  if (filmstripCache.has(key)) filmstripCache.delete(key);
  else if (filmstripCache.size >= MAX_FILMSTRIP_CACHE) {
    const oldest = filmstripCache.keys().next().value;
    if (oldest !== undefined) filmstripCache.delete(oldest);
  }
  filmstripCache.set(key, cloneFilmstrip(value));
}

async function extractSingleJpegThumbBuffer(
  absVideo: string,
  atSec: number,
  thumbWidth: number,
  thumbHeight: number
): Promise<Buffer> {
  const vf = `scale=${thumbWidth}:${thumbHeight}:flags=lanczos`;
  const fastArgs = [
    '-hide_banner',
    '-v',
    'error',
    '-nostdin',
    '-ss',
    atSec.toFixed(4),
    '-i',
    absVideo,
    '-frames:v',
    '1',
    '-vf',
    vf,
    '-f',
    'image2pipe',
    '-vcodec',
    'mjpeg',
    '-q:v',
    '4',
    'pipe:1',
  ];
  let buf = await execFfmpegBuffer(fastArgs, 8 * 1024 * 1024);
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    const fallbackSec = Math.max(0, atSec - 0.08);
    log.warn('filmstrip.frame.fallback', { atSec: roundSec(atSec), fallbackSec: roundSec(fallbackSec) });
    const accurateArgs = [
      '-hide_banner',
      '-v',
      'error',
      '-nostdin',
      '-i',
      absVideo,
      '-ss',
      fallbackSec.toFixed(4),
      '-frames:v',
      '1',
      '-vf',
      vf,
      '-f',
      'image2pipe',
      '-vcodec',
      'mjpeg',
      '-q:v',
      '4',
      'pipe:1',
    ];
    buf = await execFfmpegBuffer(accurateArgs, 8 * 1024 * 1024);
  }
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    throw new Error(`Could not extract filmstrip JPEG thumbnail at ${atSec.toFixed(4)}s.`);
  }
  return buf;
}

/**
 * Extracts `count` evenly spaced JPEG thumbnails over `[startSeconds, endSeconds]`
 * with an in-memory 128-entry LRU cache keyed by file stat and extraction parameters.
 */
export async function extractVideoFilmstrip(
  input: z.input<typeof videoFilmstripInput>
): Promise<VideoFilmstripResult> {
  const parsed = videoFilmstripInput.parse(input);
  const done = log.time('filmstrip.extract', {
    path: parsed.path,
    count: parsed.count,
    startSeconds: roundSec(parsed.startSeconds),
    endSeconds: parsed.endSeconds !== undefined ? roundSec(parsed.endSeconds) : null,
    cellWidth: parsed.cellWidth,
  });

  const absVideo = studioMediaPath(parsed.path, 'Video');
  const relPath = toPosixRelative(absVideo);
  const stat = await fsp.stat(absVideo);
  const cacheKey = `${absVideo}|${stat.mtimeMs}|${stat.size}|${parsed.count}|${roundSec(parsed.startSeconds)}|${
    parsed.endSeconds !== undefined ? roundSec(parsed.endSeconds) : 'end'
  }|${parsed.cellWidth}`;

  const cached = getCachedFilmstrip(cacheKey);
  if (cached) {
    done({
      path: relPath,
      width: cached.width,
      height: cached.height,
      fps: cached.fps,
      durationSeconds: cached.durationSeconds,
      frameCount: cached.frameCount,
      startSeconds: cached.startSeconds,
      endSeconds: cached.endSeconds,
      count: cached.thumbnails.length,
      cacheHit: true,
    });
    return cached;
  }

  const meta = await probeDetailedVideoMetadata(absVideo, relPath);

  if (parsed.startSeconds >= meta.durationSeconds) {
    log.warn('filmstrip.refused', {
      path: relPath,
      startSeconds: roundSec(parsed.startSeconds),
      durationSeconds: meta.durationSeconds,
      reason: 'startSeconds is outside video duration',
    });
    throw new Error('startSeconds must be less than video duration.');
  }

  const startSeconds = roundSec(parsed.startSeconds);
  const endSeconds = roundSec(Math.min(meta.durationSeconds, parsed.endSeconds ?? meta.durationSeconds));
  if (endSeconds <= startSeconds) {
    log.warn('filmstrip.refused', {
      path: relPath,
      startSeconds,
      endSeconds,
      durationSeconds: meta.durationSeconds,
      reason: 'endSeconds <= startSeconds',
    });
    throw new Error('endSeconds must be greater than startSeconds.');
  }

  const maxFrameSec = Math.max(0, meta.durationSeconds - 1 / Math.max(1, meta.fps));
  const safeEnd = Math.min(endSeconds, maxFrameSec);
  const sampleTimes: number[] = [];
  if (parsed.count === 1) {
    sampleTimes.push(roundSec(Math.min(maxFrameSec, (startSeconds + safeEnd) / 2)));
  } else {
    for (let i = 0; i < parsed.count; i++) {
      const t = startSeconds + ((Math.max(startSeconds, safeEnd) - startSeconds) * i) / (parsed.count - 1);
      sampleTimes.push(roundSec(Math.min(maxFrameSec, t)));
    }
  }

  const thumbWidth = parsed.cellWidth;
  const thumbHeight = roundEven((thumbWidth * meta.height) / meta.width);

  const thumbnails = await log.span(
    'filmstrip.ffmpeg',
    {
      path: relPath,
      width: meta.width,
      height: meta.height,
      fps: meta.fps,
      durationSeconds: meta.durationSeconds,
      frameCount: meta.frameCount,
      count: sampleTimes.length,
      thumbWidth,
      thumbHeight,
    },
    async () => {
      const results = new Array<FilmstripThumbnail>(sampleTimes.length);
      const concurrency = 4;
      let cursor = 0;

      const worker = async () => {
        while (cursor < sampleTimes.length) {
          const idx = cursor++;
          const atSec = sampleTimes[idx];
          const frameNumber = Math.min(meta.frameCount - 1, Math.round(atSec * meta.fps));
          const jpgBuf = await extractSingleJpegThumbBuffer(absVideo, atSec, thumbWidth, thumbHeight);
          const dims = readJpegDimensionsFromBuffer(jpgBuf) ?? { width: thumbWidth, height: thumbHeight };
          results[idx] = {
            index: idx,
            atSec,
            frameNumber,
            width: dims.width,
            height: dims.height,
            dataBase64: jpgBuf.toString('base64'),
            mimeType: 'image/jpeg',
          };
        }
      };

      await Promise.all(Array.from({ length: Math.min(concurrency, sampleTimes.length) }, () => worker()));
      return results;
    }
  );

  const result: VideoFilmstripResult = {
    path: relPath,
    width: meta.width,
    height: meta.height,
    fps: meta.fps,
    durationSeconds: meta.durationSeconds,
    frameCount: meta.frameCount,
    startSeconds,
    endSeconds,
    thumbnails,
  };

  setCachedFilmstrip(cacheKey, result);

  done({
    path: relPath,
    width: meta.width,
    height: meta.height,
    fps: meta.fps,
    durationSeconds: meta.durationSeconds,
    frameCount: meta.frameCount,
    startSeconds,
    endSeconds,
    count: thumbnails.length,
    cacheHit: false,
  });

  return result;
}
