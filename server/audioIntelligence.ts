import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';
import { z } from 'zod';
import { createLogger } from './logger';
import { sourcePath } from './sequence';

const log = createLogger('audio-intelligence');
const exec = promisify(execFile);

export const ANALYSIS_SAMPLE_RATE_HZ = 48000;

/** Uniform measurement precision helpers across the audio intelligence stack. */
export const roundSec = (n: number) => Number(n.toFixed(4));
export const roundDb = (n: number) => Number(n.toFixed(2));
export const roundUnit = (n: number) => Number(n.toFixed(4));
export const roundBpm = (n: number) => Number(n.toFixed(2));

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

const formatWhitelist = 'mov,matroska,webm,wav,mp3,ogg,flac,aac';
const inputOptions = ['-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', formatWhitelist];
const infoInputOptions = ['-hide_banner', '-nostats', '-v', 'info', '-protocol_whitelist', 'file', '-format_whitelist', formatWhitelist];

export type MixSource = { file: string; duration: number };

export const audioPeaksInput = z.object({
  path: z.string().min(1).describe('Gallery audio/video path, or the path returned by render_video_sequence.'),
  bins: z.number().int().min(16).max(1024).default(120).describe('Number of normalized peak/RMS buckets (default 120).'),
  startSeconds: z.number().nonnegative().default(0).describe('Start offset in seconds.'),
  endSeconds: z.number().positive().optional().describe('Optional end offset in seconds (defaults to full media duration).'),
});

export interface AudioPeaksResult {
  path: string;
  hasAudio: boolean;
  sampleRateHz: number;
  peaks: number[];
  rms: number[];
  durationSeconds: number;
  startSeconds: number;
  endSeconds: number;
  peakMax: number;
}

export const silenceDetectInput = z.object({
  path: z.string().min(1).describe('Gallery audio/video path, or the path returned by render_video_sequence.'),
  noiseDb: z.number().min(-90).max(-5).default(-38).describe('Silence noise floor threshold in dBFS (default -38).'),
  minDurationSec: z.number().min(0.05).max(10).default(0.25).describe('Minimum contiguous silence length in seconds (default 0.25).'),
  startSeconds: z.number().nonnegative().default(0).describe('Window start offset in seconds.'),
  windowSeconds: z.number().positive().max(600).default(300).describe('Analysis window length in seconds (max 600).'),
});

export interface TimeSpan {
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
}

export interface SilenceDetectResult {
  path: string;
  hasAudio: boolean;
  sampleRateHz: number;
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  noiseDb: number;
  minDurationSec: number;
  silences: TimeSpan[];
  activeSpans: TimeSpan[];
  splitPoints: number[];
}

export const beatDetectInput = z.object({
  path: z.string().min(1).describe('Gallery audio/video path, or the path returned by render_video_sequence.'),
  startSeconds: z.number().nonnegative().default(0).describe('Window start offset in seconds.'),
  windowSeconds: z.number().positive().max(120).default(60).describe('Analysis window length in seconds (max 120).'),
  minBpm: z.number().min(40).max(200).default(60).describe('Minimum tempo bound in BPM (default 60).'),
  maxBpm: z.number().min(60).max(240).default(180).describe('Maximum tempo bound in BPM (default 180).'),
  fps: z.number().positive().max(120).optional().describe('Optional video frame rate to compute integer frame numbers for each beat.'),
});

export interface DetectedBeat {
  seconds: number;
  frame?: number;
  strength: number;
  isDownbeat: boolean;
}

export interface BeatDetectResult {
  path: string;
  hasAudio: boolean;
  sampleRateHz: number;
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  bpm: number;
  confidence: number;
  beatIntervalSec: number;
  firstBeatSeconds: number | null;
  beats: DetectedBeat[];
  downbeats: number[];
}

interface ProbeMeta {
  hasAudio: boolean;
  channels: number;
  duration: number;
}

async function probeMediaMeta(file: string, pathLabel: string): Promise<ProbeMeta> {
  const { stdout } = await log.span('media.probe', { path: pathLabel, sampleRateHz: ANALYSIS_SAMPLE_RATE_HZ }, () =>
    exec(
      'ffprobe',
      [...inputOptions, '-show_entries', 'stream=codec_type,channels,duration:format=duration', '-of', 'json', file],
      { windowsHide: true },
    ),
  );
  const info = JSON.parse(stdout) as {
    streams?: { codec_type: string; channels?: number; duration?: string }[];
    format?: { duration?: string };
  };
  const track = info.streams?.find((s) => s.codec_type === 'audio');
  const duration = Number(info.format?.duration) || Number(track?.duration) || 0;
  return {
    hasAudio: Boolean(track),
    channels: track?.channels ?? 0,
    duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
  };
}

const MAX_PEAKS_CACHE = 256;
const peaksCache = new Map<string, AudioPeaksResult>();

function getCachedPeaks(key: string): AudioPeaksResult | undefined {
  const hit = peaksCache.get(key);
  if (!hit) return undefined;
  peaksCache.delete(key);
  peaksCache.set(key, hit);
  return { ...hit, peaks: [...hit.peaks], rms: [...hit.rms] };
}

function setCachedPeaks(key: string, value: AudioPeaksResult): void {
  if (peaksCache.has(key)) peaksCache.delete(key);
  else if (peaksCache.size >= MAX_PEAKS_CACHE) {
    const oldest = peaksCache.keys().next().value;
    if (oldest !== undefined) peaksCache.delete(oldest);
  }
  peaksCache.set(key, { ...value, peaks: [...value.peaks], rms: [...value.rms] });
}

export async function extractAudioPeaks(
  input: z.input<typeof audioPeaksInput>,
  mix?: MixSource,
): Promise<AudioPeaksResult> {
  const parsed = audioPeaksInput.parse(input);
  const sampleRateHz = ANALYSIS_SAMPLE_RATE_HZ;
  const done = log.time('peaks.extract', {
    path: parsed.path,
    startSeconds: roundSec(parsed.startSeconds),
    endSeconds: parsed.endSeconds !== undefined ? roundSec(parsed.endSeconds) : null,
    bins: parsed.bins,
    sampleRateHz,
  });
  const file = mix?.file ?? (await sourcePath(parsed.path, 'audio-analysis'));

  let cacheKey: string | null = null;
  if (!mix) {
    const stat = await fs.stat(file);
    cacheKey = `${file}|${stat.mtimeMs}|${stat.size}|${parsed.bins}|${parsed.startSeconds}|${parsed.endSeconds ?? 'end'}|${sampleRateHz}`;
    const cached = getCachedPeaks(cacheKey);
    if (cached) {
      done({
        path: parsed.path,
        startSeconds: cached.startSeconds,
        endSeconds: cached.endSeconds,
        durationSeconds: cached.durationSeconds,
        sampleRateHz,
        hasAudio: cached.hasAudio,
        bins: cached.peaks.length,
        peakMax: cached.peakMax,
        cacheHit: true,
      });
      return cached;
    }
  }

  const meta = await probeMediaMeta(file, parsed.path);
  const duration = mix?.duration ?? meta.duration;

  if (!meta.hasAudio) {
    const end = parsed.endSeconds !== undefined && duration > 0 ? Math.min(duration, parsed.endSeconds) : duration;
    const noAudio: AudioPeaksResult = {
      path: parsed.path,
      hasAudio: false,
      sampleRateHz,
      peaks: [],
      rms: [],
      durationSeconds: roundSec(duration),
      startSeconds: roundSec(parsed.startSeconds),
      endSeconds: roundSec(Math.max(parsed.startSeconds, end)),
      peakMax: 0,
    };
    if (cacheKey) setCachedPeaks(cacheKey, noAudio);
    log.warn('peaks.no-audio', {
      path: parsed.path,
      startSeconds: noAudio.startSeconds,
      endSeconds: noAudio.endSeconds,
      durationSeconds: noAudio.durationSeconds,
      sampleRateHz,
    });
    done({
      path: parsed.path,
      startSeconds: noAudio.startSeconds,
      endSeconds: noAudio.endSeconds,
      durationSeconds: noAudio.durationSeconds,
      sampleRateHz,
      hasAudio: false,
      bins: 0,
      peakMax: 0,
      cacheHit: false,
    });
    return noAudio;
  }

  if (!Number.isFinite(duration) || duration <= 0 || parsed.startSeconds >= duration) {
    log.warn('peaks.refused', {
      path: parsed.path,
      startSeconds: roundSec(parsed.startSeconds),
      durationSeconds: roundSec(duration),
      sampleRateHz,
      reason: 'start is outside media duration',
    });
    throw Error('Start must be inside a media file with a known duration.');
  }

  const start = parsed.startSeconds;
  const end = Math.min(duration, parsed.endSeconds ?? duration);
  if (end <= start) {
    log.warn('peaks.refused', {
      path: parsed.path,
      startSeconds: roundSec(start),
      endSeconds: roundSec(end),
      durationSeconds: roundSec(duration),
      sampleRateHz,
      reason: 'endSeconds <= startSeconds',
    });
    throw Error('endSeconds must be greater than startSeconds.');
  }
  const length = end - start;
  const seek = mix ? 0 : start;

  const pcm = await log.span(
    'peaks.decode',
    {
      path: parsed.path,
      startSeconds: roundSec(start),
      endSeconds: roundSec(end),
      durationSeconds: roundSec(length),
      sampleRateHz,
      bins: parsed.bins,
    },
    () =>
      exec(
        'ffmpeg',
        [
          ...inputOptions,
          '-ss',
          String(seek),
          '-i',
          file,
          '-t',
          String(length),
          '-map',
          '0:a:0',
          '-ac',
          '1',
          '-ar',
          String(sampleRateHz),
          '-f',
          'f32le',
          'pipe:1',
        ],
        {
          windowsHide: true,
          encoding: 'buffer',
          maxBuffer: Math.max(8 * 1024 * 1024, Math.ceil((length + 2) * sampleRateHz * 4)),
        },
      ),
  );

  const raw = pcm.stdout;
  const sampleCount = Math.floor(raw.length / 4);
  const peaks: number[] = new Array(parsed.bins);
  const rms: number[] = new Array(parsed.bins);
  let peakMax = 0;

  if (sampleCount === 0) {
    peaks.fill(0);
    rms.fill(0);
  } else {
    for (let b = 0; b < parsed.bins; b++) {
      const s0 = Math.floor((b * sampleCount) / parsed.bins);
      const s1 = Math.min(sampleCount, Math.max(s0 + 1, Math.floor(((b + 1) * sampleCount) / parsed.bins)));
      let binPeak = 0;
      let binPower = 0;
      let n = 0;
      for (let i = s0; i < s1; i++) {
        const v = raw.readFloatLE(i * 4);
        const abs = Math.abs(v);
        if (abs > binPeak) binPeak = abs;
        binPower += v * v;
        n++;
      }
      const p = clamp01(binPeak);
      const r = clamp01(n > 0 ? Math.sqrt(binPower / n) : 0);
      if (p > peakMax) peakMax = p;
      peaks[b] = roundUnit(p);
      rms[b] = roundUnit(r);
    }
  }

  const result: AudioPeaksResult = {
    path: parsed.path,
    hasAudio: true,
    sampleRateHz,
    peaks,
    rms,
    durationSeconds: roundSec(duration),
    startSeconds: roundSec(start),
    endSeconds: roundSec(end),
    peakMax: roundUnit(peakMax),
  };

  if (cacheKey) setCachedPeaks(cacheKey, result);
  done({
    path: parsed.path,
    startSeconds: result.startSeconds,
    endSeconds: result.endSeconds,
    durationSeconds: result.durationSeconds,
    sampleRateHz,
    hasAudio: true,
    bins: parsed.bins,
    peakMax: result.peakMax,
    cacheHit: false,
  });
  return result;
}

export async function detectAudioSilences(
  input: z.input<typeof silenceDetectInput>,
  mix?: MixSource,
): Promise<SilenceDetectResult> {
  const parsed = silenceDetectInput.parse(input);
  const sampleRateHz = ANALYSIS_SAMPLE_RATE_HZ;
  const noiseDb = roundDb(parsed.noiseDb);
  const minDurationSec = roundSec(parsed.minDurationSec);
  const done = log.time('silences.detect', {
    path: parsed.path,
    startSeconds: roundSec(parsed.startSeconds),
    windowSeconds: roundSec(parsed.windowSeconds),
    sampleRateHz,
    noiseDb,
    minDurationSec,
  });
  const file = mix?.file ?? (await sourcePath(parsed.path, 'audio-analysis'));
  const meta = await probeMediaMeta(file, parsed.path);
  const duration = mix?.duration ?? meta.duration;

  if (!meta.hasAudio) {
    const res: SilenceDetectResult = {
      path: parsed.path,
      hasAudio: false,
      sampleRateHz,
      startSeconds: roundSec(parsed.startSeconds),
      endSeconds: roundSec(Math.max(parsed.startSeconds, duration)),
      durationSeconds: roundSec(duration),
      noiseDb,
      minDurationSec,
      silences: [],
      activeSpans: [],
      splitPoints: [],
    };
    log.warn('silences.no-audio', {
      path: parsed.path,
      startSeconds: res.startSeconds,
      endSeconds: res.endSeconds,
      durationSeconds: res.durationSeconds,
      sampleRateHz,
      noiseDb,
    });
    done({
      path: parsed.path,
      startSeconds: res.startSeconds,
      endSeconds: res.endSeconds,
      durationSeconds: res.durationSeconds,
      sampleRateHz,
      hasAudio: false,
      noiseDb,
      silenceCount: 0,
      activeSpanCount: 0,
      splitPointCount: 0,
    });
    return res;
  }

  if (!Number.isFinite(duration) || duration <= 0 || parsed.startSeconds >= duration) {
    log.warn('silences.refused', {
      path: parsed.path,
      startSeconds: roundSec(parsed.startSeconds),
      durationSeconds: roundSec(duration),
      sampleRateHz,
      reason: 'start is outside media duration',
    });
    throw Error('Start must be inside a media file with a known duration.');
  }

  const length = Math.min(parsed.windowSeconds, duration - parsed.startSeconds);
  const endSeconds = parsed.startSeconds + length;
  const seek = mix ? 0 : parsed.startSeconds;
  const filter = `aresample=${sampleRateHz}:async=1:first_pts=0,asetpts=PTS-STARTPTS,silencedetect=noise=${noiseDb}dB:d=${minDurationSec}`;

  const { stderr } = await log.span(
    'silences.ffmpeg',
    {
      path: parsed.path,
      startSeconds: roundSec(parsed.startSeconds),
      endSeconds: roundSec(endSeconds),
      durationSeconds: roundSec(length),
      sampleRateHz,
      noiseDb,
    },
    () =>
      exec(
        'ffmpeg',
        [
          ...infoInputOptions,
          '-ss',
          String(seek),
          '-i',
          file,
          '-t',
          String(length),
          '-map',
          '0:a:0',
          '-af',
          filter,
          '-f',
          'null',
          '-',
        ],
        { windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      ),
  );

  const rawSilences: Array<{ start: number; end: number }> = [];
  let pendingStart: number | null = null;
  const startRe = /silence_start:\s*(-?\d+(?:\.\d+)?)/;
  const endRe = /silence_end:\s*(-?\d+(?:\.\d+)?)(?:\s*\|\s*silence_duration:\s*(-?\d+(?:\.\d+)?))?/;

  for (const line of stderr.split(/\r?\n/)) {
    const startMatch = startRe.exec(line);
    if (startMatch) {
      pendingStart = Math.max(0, Math.min(length, Number(startMatch[1])));
      continue;
    }
    const endMatch = endRe.exec(line);
    if (endMatch) {
      const endRel = Math.max(0, Math.min(length, Number(endMatch[1])));
      let startRel: number;
      if (pendingStart !== null) {
        startRel = pendingStart;
      } else if (endMatch[2] !== undefined) {
        startRel = Math.max(0, endRel - Number(endMatch[2]));
      } else {
        startRel = 0;
      }
      pendingStart = null;
      if (endRel > startRel + 1e-4) {
        rawSilences.push({ start: parsed.startSeconds + startRel, end: parsed.startSeconds + endRel });
      }
    }
  }

  // Handle trailing silence reaching the end of the analysis window.
  if (pendingStart !== null) {
    const startAbs = parsed.startSeconds + pendingStart;
    if (endSeconds > startAbs + 1e-4) {
      rawSilences.push({ start: startAbs, end: endSeconds });
    }
  }

  rawSilences.sort((a, b) => a.start - b.start);
  const silences: TimeSpan[] = [];
  for (const seg of rawSilences) {
    const prev = silences.at(-1);
    if (prev && seg.start <= prev.endSeconds + 1e-4) {
      prev.endSeconds = roundSec(Math.max(prev.endSeconds, seg.end));
      prev.durationSeconds = roundSec(prev.endSeconds - prev.startSeconds);
    } else {
      const s = roundSec(seg.start);
      const e = roundSec(seg.end);
      silences.push({ startSeconds: s, endSeconds: e, durationSeconds: roundSec(e - s) });
    }
  }

  const activeSpans: TimeSpan[] = [];
  let cursor = parsed.startSeconds;
  for (const s of silences) {
    if (s.startSeconds - cursor > 0.001) {
      activeSpans.push({
        startSeconds: roundSec(cursor),
        endSeconds: roundSec(s.startSeconds),
        durationSeconds: roundSec(s.startSeconds - cursor),
      });
    }
    cursor = Math.max(cursor, s.endSeconds);
  }
  if (endSeconds - cursor > 0.001) {
    activeSpans.push({
      startSeconds: roundSec(cursor),
      endSeconds: roundSec(endSeconds),
      durationSeconds: roundSec(endSeconds - cursor),
    });
  }

  // Interior silences only (excluding leading or trailing silences touching window edges).
  const edgeEps = 0.015;
  const splitPoints = silences
    .filter((s) => s.startSeconds > parsed.startSeconds + edgeEps && s.endSeconds < endSeconds - edgeEps)
    .map((s) => roundSec((s.startSeconds + s.endSeconds) / 2));

  const result: SilenceDetectResult = {
    path: parsed.path,
    hasAudio: true,
    sampleRateHz,
    startSeconds: roundSec(parsed.startSeconds),
    endSeconds: roundSec(endSeconds),
    durationSeconds: roundSec(duration),
    noiseDb,
    minDurationSec,
    silences,
    activeSpans,
    splitPoints,
  };

  done({
    path: parsed.path,
    startSeconds: result.startSeconds,
    endSeconds: result.endSeconds,
    durationSeconds: result.durationSeconds,
    sampleRateHz,
    hasAudio: true,
    noiseDb,
    silenceCount: silences.length,
    activeSpanCount: activeSpans.length,
    splitPointCount: splitPoints.length,
  });
  return result;
}

export async function detectAudioBeats(
  input: z.input<typeof beatDetectInput>,
  mix?: MixSource,
): Promise<BeatDetectResult> {
  const parsed = beatDetectInput.parse(input);
  const sampleRateHz = ANALYSIS_SAMPLE_RATE_HZ;
  if (parsed.maxBpm <= parsed.minBpm) {
    log.warn('beats.refused', {
      path: parsed.path,
      minBpm: parsed.minBpm,
      maxBpm: parsed.maxBpm,
      sampleRateHz,
      reason: 'maxBpm <= minBpm',
    });
    throw Error('maxBpm must be greater than minBpm.');
  }

  const done = log.time('beats.detect', {
    path: parsed.path,
    startSeconds: roundSec(parsed.startSeconds),
    windowSeconds: roundSec(parsed.windowSeconds),
    sampleRateHz,
    minBpm: parsed.minBpm,
    maxBpm: parsed.maxBpm,
    fps: parsed.fps ?? null,
  });

  const file = mix?.file ?? (await sourcePath(parsed.path, 'audio-analysis'));
  const meta = await probeMediaMeta(file, parsed.path);
  const duration = mix?.duration ?? meta.duration;

  if (!meta.hasAudio) {
    const res: BeatDetectResult = {
      path: parsed.path,
      hasAudio: false,
      sampleRateHz,
      startSeconds: roundSec(parsed.startSeconds),
      endSeconds: roundSec(Math.max(parsed.startSeconds, duration)),
      durationSeconds: roundSec(duration),
      bpm: 0,
      confidence: 0,
      beatIntervalSec: 0,
      firstBeatSeconds: null,
      beats: [],
      downbeats: [],
    };
    log.warn('beats.no-audio', {
      path: parsed.path,
      startSeconds: res.startSeconds,
      endSeconds: res.endSeconds,
      durationSeconds: res.durationSeconds,
      sampleRateHz,
    });
    done({
      path: parsed.path,
      startSeconds: res.startSeconds,
      endSeconds: res.endSeconds,
      durationSeconds: res.durationSeconds,
      sampleRateHz,
      hasAudio: false,
      bpm: 0,
      confidence: 0,
      beatCount: 0,
    });
    return res;
  }

  if (!Number.isFinite(duration) || duration <= 0 || parsed.startSeconds >= duration) {
    log.warn('beats.refused', {
      path: parsed.path,
      startSeconds: roundSec(parsed.startSeconds),
      durationSeconds: roundSec(duration),
      sampleRateHz,
      reason: 'start is outside media duration',
    });
    throw Error('Start must be inside a media file with a known duration.');
  }

  const length = Math.min(parsed.windowSeconds, duration - parsed.startSeconds);
  const endSeconds = parsed.startSeconds + length;
  const seek = mix ? 0 : parsed.startSeconds;
  const hop = 480; // Exact 10.0000 ms per frame at 48 kHz (exact 100.0000 Hz frame rate).
  const frameRate = sampleRateHz / hop;

  const pcm = await log.span(
    'beats.decode',
    {
      path: parsed.path,
      startSeconds: roundSec(parsed.startSeconds),
      endSeconds: roundSec(endSeconds),
      durationSeconds: roundSec(length),
      sampleRateHz,
    },
    () =>
      exec(
        'ffmpeg',
        [
          ...inputOptions,
          '-ss',
          String(seek),
          '-i',
          file,
          '-t',
          String(length),
          '-map',
          '0:a:0',
          '-ac',
          '1',
          '-ar',
          String(sampleRateHz),
          '-f',
          'f32le',
          'pipe:1',
        ],
        {
          windowsHide: true,
          encoding: 'buffer',
          maxBuffer: Math.max(8 * 1024 * 1024, Math.ceil((length + 2) * sampleRateHz * 4)),
        },
      ),
  );

  const raw = pcm.stdout;
  const sampleCount = Math.floor(raw.length / 4);
  const numFrames = Math.floor(sampleCount / hop);

  const emptyResult = (): BeatDetectResult => ({
    path: parsed.path,
    hasAudio: true,
    sampleRateHz,
    startSeconds: roundSec(parsed.startSeconds),
    endSeconds: roundSec(endSeconds),
    durationSeconds: roundSec(duration),
    bpm: 0,
    confidence: 0,
    beatIntervalSec: 0,
    firstBeatSeconds: null,
    beats: [],
    downbeats: [],
  });

  if (numFrames < 20) {
    log.warn('beats.empty', {
      path: parsed.path,
      startSeconds: roundSec(parsed.startSeconds),
      endSeconds: roundSec(endSeconds),
      durationSeconds: roundSec(duration),
      sampleRateHz,
      reason: 'too-short',
    });
    done({
      path: parsed.path,
      startSeconds: roundSec(parsed.startSeconds),
      endSeconds: roundSec(endSeconds),
      durationSeconds: roundSec(duration),
      sampleRateHz,
      hasAudio: true,
      bpm: 0,
      confidence: 0,
      beatCount: 0,
    });
    return emptyResult();
  }

  // 1. Compute exact 10 ms frame RMS + high-frequency difference onset curve with log compression.
  const logEnergy = new Float64Array(numFrames);
  let prevSample = 0;
  for (let f = 0; f < numFrames; f++) {
    const base = f * hop;
    let sumSq = 0;
    let sumDiff = 0;
    for (let j = 0; j < hop; j++) {
      const s = raw.readFloatLE((base + j) * 4);
      sumSq += s * s;
      sumDiff += Math.abs(s - prevSample);
      prevSample = s;
    }
    const rms = Math.sqrt(sumSq / hop);
    const hfDiff = sumDiff / hop;
    const val = rms + 0.8 * hfDiff;
    logEnergy[f] = Math.log1p(100 * val);
  }

  // 2. Half-wave rectified first-order difference novelty curve.
  const novelty = new Float64Array(numFrames);
  novelty[0] = Math.max(0, logEnergy[0]);
  for (let f = 1; f < numFrames; f++) {
    const d = logEnergy[f] - logEnergy[f - 1];
    novelty[f] = d > 0 ? d : 0;
  }

  // 3. Subtract local moving average (~0.25 s window), keeping positive onset peaks.
  const prefix = new Float64Array(numFrames + 1);
  for (let f = 0; f < numFrames; f++) {
    prefix[f + 1] = prefix[f] + novelty[f];
  }
  const halfWin = Math.max(1, Math.round(0.125 * frameRate));
  const fullWin = 2 * halfWin + 1;
  const onset = new Float64Array(numFrames);
  let maxOnset = 0;
  let sumOnset = 0;
  for (let f = 0; f < numFrames; f++) {
    const a = Math.max(0, f - halfWin);
    const b = Math.min(numFrames - 1, f + halfWin);
    const localMean = (prefix[b + 1] - prefix[a]) / fullWin;
    const v = novelty[f] - localMean;
    if (v > 0) {
      onset[f] = v;
      if (v > maxOnset) maxOnset = v;
      sumOnset += v;
    }
  }

  if (maxOnset < 1e-4) {
    log.warn('beats.empty', {
      path: parsed.path,
      startSeconds: roundSec(parsed.startSeconds),
      endSeconds: roundSec(endSeconds),
      durationSeconds: roundSec(duration),
      sampleRateHz,
      reason: 'silent',
    });
    done({
      path: parsed.path,
      startSeconds: roundSec(parsed.startSeconds),
      endSeconds: roundSec(endSeconds),
      durationSeconds: roundSec(duration),
      sampleRateHz,
      hasAudio: true,
      bpm: 0,
      confidence: 0,
      beatCount: 0,
    });
    return emptyResult();
  }

  // Lightly smoothed onset curve for robust autocorrelation & grid phase scoring.
  const smooth = new Float64Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    const left = f > 0 ? onset[f - 1] : 0;
    const right = f + 1 < numFrames ? onset[f + 1] : 0;
    smooth[f] = 0.25 * left + 0.5 * onset[f] + 0.25 * right;
  }

  // 4. Normalized autocorrelation over [minBpm, maxBpm] with gentle Gaussian tempo prior centered at 120 BPM.
  const minLag = Math.max(2, Math.floor((60 * frameRate) / parsed.maxBpm));
  const maxLag = Math.min(Math.floor(numFrames / 2), Math.ceil((60 * frameRate) / parsed.minBpm));

  if (maxLag <= minLag) {
    log.warn('beats.empty', {
      path: parsed.path,
      startSeconds: roundSec(parsed.startSeconds),
      endSeconds: roundSec(endSeconds),
      durationSeconds: roundSec(duration),
      sampleRateHz,
      reason: 'window-too-short-for-bpm-range',
    });
    done({
      path: parsed.path,
      startSeconds: roundSec(parsed.startSeconds),
      endSeconds: roundSec(endSeconds),
      durationSeconds: roundSec(duration),
      sampleRateHz,
      hasAudio: true,
      bpm: 0,
      confidence: 0,
      beatCount: 0,
    });
    return emptyResult();
  }

  const acf = new Float64Array(maxLag + 2);
  let bestLag = minLag;
  let bestWeighted = -1;

  for (let lag = minLag; lag <= maxLag; lag++) {
    const count = numFrames - lag;
    let dot = 0;
    let e0 = 0;
    let e1 = 0;
    for (let i = 0; i < count; i++) {
      const a = smooth[i];
      const b = smooth[i + lag];
      dot += a * b;
      e0 += a * a;
      e1 += b * b;
    }
    const denom = Math.sqrt(e0 * e1);
    const corr = denom > 1e-12 ? dot / denom : 0;
    acf[lag] = corr;

    const candBpm = (60 * frameRate) / lag;
    const octavesFrom120 = Math.log2(candBpm / 120);
    const prior = 0.85 + 0.15 * Math.exp(-0.5 * (octavesFrom120 / 0.55) ** 2);
    const weighted = corr * prior;
    if (weighted > bestWeighted) {
      bestWeighted = weighted;
      bestLag = lag;
    }
  }

  // Sub-frame parabolic interpolation around bestLag.
  let refinedLag = bestLag;
  if (bestLag > minLag && bestLag < maxLag) {
    const yPrev = acf[bestLag - 1];
    const yCur = acf[bestLag];
    const yNext = acf[bestLag + 1];
    const denom = yPrev - 2 * yCur + yNext;
    if (denom < -1e-12 && yCur >= yPrev && yCur >= yNext) {
      const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (yPrev - yNext)) / denom));
      refinedLag = bestLag + delta;
    }
  }

  const beatIntervalSec = refinedLag / frameRate;
  const rawBpm = 60 / beatIntervalSec;
  const bpm = Math.max(parsed.minBpm, Math.min(parsed.maxBpm, rawBpm));
  const confidence = clamp01(acf[bestLag]);

  // 5. Find optimal phase offset maximizing summed onset strength along t0 + k * beatInterval.
  const maxPhaseSteps = Math.max(1, Math.ceil(refinedLag * 2));
  let bestPhase = 0;
  let bestPhaseScore = -1;
  for (let step = 0; step < maxPhaseSteps; step++) {
    const phase = step * 0.5;
    if (phase >= refinedLag) break;
    let score = 0;
    for (let pos = phase; pos < numFrames; pos += refinedLag) {
      const idx = Math.round(pos);
      if (idx >= 0 && idx < numFrames) {
        score += smooth[idx];
      }
    }
    if (score > bestPhaseScore) {
      bestPhaseScore = score;
      bestPhase = phase;
    }
  }

  // 6. Track beats along grid and refine each beat to strongest local onset peak within ±35 ms.
  const refineRadius = Math.max(1, Math.round(0.035 * frameRate));
  const meanOnset = sumOnset / numFrames;
  const peakThreshold = Math.max(meanOnset * 0.5, maxOnset * 0.08);
  const rawBeats: Array<{ seconds: number; strength: number }> = [];

  for (let pos = bestPhase; pos < numFrames; pos += refinedLag) {
    const center = Math.round(pos);
    const lo = Math.max(0, center - refineRadius);
    const hi = Math.min(numFrames - 1, center + refineRadius);
    let bestIdx = center;
    let bestVal = onset[Math.min(numFrames - 1, Math.max(0, center))];
    for (let f = lo; f <= hi; f++) {
      if (onset[f] > bestVal) {
        bestVal = onset[f];
        bestIdx = f;
      }
    }
    const chosenFrame = bestVal >= peakThreshold ? bestIdx : pos;
    const sec = Math.max(parsed.startSeconds, Math.min(endSeconds, parsed.startSeconds + chosenFrame / frameRate));
    const strength = roundUnit(clamp01(bestVal / maxOnset));
    const prev = rawBeats.at(-1);
    if (!prev || sec - prev.seconds >= beatIntervalSec * 0.5) {
      rawBeats.push({ seconds: roundSec(sec), strength });
    }
  }

  // 7. Determine 4/4 downbeat alignment (strongest mean beat strength across mod-4 phases).
  let bestBarPhase = 0;
  let bestBarMean = -1;
  for (let offset = 0; offset < 4; offset++) {
    let sum = 0;
    let cnt = 0;
    for (let i = offset; i < rawBeats.length; i += 4) {
      sum += rawBeats[i].strength;
      cnt++;
    }
    const mean = cnt > 0 ? sum / cnt : 0;
    if (mean > bestBarMean + 1e-6) {
      bestBarMean = mean;
      bestBarPhase = offset;
    }
  }

  const beats: DetectedBeat[] = rawBeats.map((b, i) => ({
    seconds: b.seconds,
    ...(parsed.fps !== undefined ? { frame: Math.round(b.seconds * parsed.fps) } : {}),
    strength: b.strength,
    isDownbeat: i % 4 === bestBarPhase,
  }));
  const downbeats = beats.filter((b) => b.isDownbeat).map((b) => b.seconds);
  const firstBeatSeconds = beats.length > 0 ? beats[0].seconds : null;

  const result: BeatDetectResult = {
    path: parsed.path,
    hasAudio: true,
    sampleRateHz,
    startSeconds: roundSec(parsed.startSeconds),
    endSeconds: roundSec(endSeconds),
    durationSeconds: roundSec(duration),
    bpm: roundBpm(bpm),
    confidence: roundUnit(confidence),
    beatIntervalSec: roundSec(beatIntervalSec),
    firstBeatSeconds,
    beats,
    downbeats,
  };

  done({
    path: parsed.path,
    startSeconds: result.startSeconds,
    endSeconds: result.endSeconds,
    durationSeconds: result.durationSeconds,
    sampleRateHz,
    hasAudio: true,
    bpm: result.bpm,
    confidence: result.confidence,
    beatCount: beats.length,
    downbeatCount: downbeats.length,
  });
  return result;
}
