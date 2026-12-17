import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import {
  buildPrecisionMeta,
  roundDb,
  roundSec,
  roundUnit,
  type ToolPrecisionMeta,
} from './audioPrecision';
import { createLogger } from './logger';
import { sourcePath } from './sequenceMedia';
import { lumaToIre, roundMetric } from './videoScopes';
import { adjustmentFields, type Adjustments } from '../src/core/outputControls';
import type { CutClip, Sequence } from '../src/core/sequence';

const execFileAsync = promisify(execFile);
const log = createLogger('satsuei-grading');

export const SATSUEI_LOOK_PRESET_IDS = [
  'night_rain_ufotable',
  'golden_memory_shinkai',
  'kurosawa_steel_climax',
  'golden_dawn_finale',
  'bleak_thriller_concrete',
  'sakuga_high_contrast',
] as const;

export type SatsueiLookPresetId = (typeof SATSUEI_LOOK_PRESET_IDS)[number];

export const satsueiLookPresetIdSchema = z.enum(SATSUEI_LOOK_PRESET_IDS);

export interface SatsueiLookPreset {
  id: SatsueiLookPresetId;
  name: string;
  description: string;
  bestFor: string;
  targetAvgIre: number;
  targetSaturation: number;
  adjustments: Adjustments;
}

export const SATSUEI_LOOK_PRESETS: Record<SatsueiLookPresetId, SatsueiLookPreset> = {
  night_rain_ufotable: {
    id: 'night_rain_ufotable',
    name: 'Night Rain (ufotable)',
    description:
      'Moody deep indigo shadows, crisp cel ink linework, and warm amber specular halation bloom inspired by theatrical nocturnal anime photography.',
    bestFor:
      'Night rain duels, neon city alleys, dark supernatural confrontations, and high-contrast nocturnal action.',
    targetAvgIre: 22,
    targetSaturation: 22,
    adjustments: {
      bloom: 0.28,
      celSharpen: 0.45,
      grain: 0.24,
      vignette: 0.28,
      contrast: 1.12,
      saturation: 1.18,
      temperature: -0.06,
      highlights: 0.14,
    },
  },
  golden_memory_shinkai: {
    id: 'golden_memory_shinkai',
    name: 'Golden Memory (Shinkai)',
    description:
      'Warm nostalgic Kodachrome halation bloom with luminous sunlit highlights, gentle film grain, and soft atmospheric wrap.',
    bestFor:
      'Sunlit flashbacks, golden-hour rooftops, bittersweet character memories, and lyrical sky vistas.',
    targetAvgIre: 40,
    targetSaturation: 14,
    adjustments: {
      bloom: 0.42,
      celSharpen: 0.25,
      grain: 0.18,
      vignette: 0.2,
      contrast: 1.08,
      saturation: 1.08,
      temperature: 0.22,
      highlights: 0.18,
    },
  },
  kurosawa_steel_climax: {
    id: 'kurosawa_steel_climax',
    name: 'Kurosawa Steel Climax',
    description:
      'High-contrast cold silver-slate steel grade with razor-sharp cel ink contours, deep shadows, heavy vignette, and popping crimson accents.',
    bestFor:
      'Climactic sword standoffs, overcast battlefields, stark silhouette reveals, and high-tension psychological showdowns.',
    targetAvgIre: 26,
    targetSaturation: 12,
    adjustments: {
      bloom: 0.22,
      celSharpen: 0.55,
      grain: 0.3,
      vignette: 0.34,
      contrast: 1.16,
      saturation: 0.94,
      temperature: -0.14,
      shadows: -0.12,
    },
  },
  golden_dawn_finale: {
    id: 'golden_dawn_finale',
    name: 'Golden Dawn Finale',
    description:
      'Luminous amber sunrise glow with radiant highlight lift, balanced theatrical contrast, and refined 35mm organic grain.',
    bestFor:
      'Episode finales, post-battle dawn resolves, cathartic epilogues, and hopeful horizon wide shots.',
    targetAvgIre: 34,
    targetSaturation: 14,
    adjustments: {
      bloom: 0.36,
      celSharpen: 0.38,
      grain: 0.2,
      vignette: 0.22,
      contrast: 1.1,
      saturation: 1.1,
      temperature: 0.18,
      highlights: 0.2,
    },
  },
  bleak_thriller_concrete: {
    id: 'bleak_thriller_concrete',
    name: 'Bleak Thriller Concrete',
    description:
      'Desaturated urban dread with harsh tungsten/fluorescent green-cool shadows, heavy theatrical vignette, gritty 35mm grain, and crisp cel ink edges tailored for gritty seinen thrillers.',
    bestFor:
      'Concrete stairwells, fluorescent corridors, urban interrogations, and tense modern thriller sequences like Limit Breakers.',
    targetAvgIre: 24,
    targetSaturation: 11,
    adjustments: {
      bloom: 0.18,
      celSharpen: 0.5,
      grain: 0.32,
      vignette: 0.38,
      contrast: 1.18,
      saturation: 0.84,
      temperature: -0.12,
      tint: -0.08,
      shadows: -0.18,
    },
  },
  sakuga_high_contrast: {
    id: 'sakuga_high_contrast',
    name: 'Sakuga High Contrast',
    description:
      'Crisp theatrical 2D action clarity with maximum cel-ink linework micro-sharpening, punchy contrast, vibrant impact saturation, and controlled specular bloom.',
    bestFor:
      'High-frame-rate sakuga action sequences, kinetic combat choreography, impact cuts, and theatrical anime trailers.',
    targetAvgIre: 30,
    targetSaturation: 18,
    adjustments: {
      bloom: 0.3,
      celSharpen: 0.6,
      grain: 0.22,
      vignette: 0.24,
      contrast: 1.15,
      saturation: 1.16,
      highlights: 0.12,
    },
  },
};

const DEFAULT_OPTICAL_COHESION_FINISH: Pick<
  Adjustments,
  'bloom' | 'celSharpen' | 'grain' | 'vignette'
> = {
  bloom: 0.22,
  celSharpen: 0.35,
  grain: 0.18,
  vignette: 0.18,
};

const VISUAL_GRADE_KEYS = [
  'brightness',
  'contrast',
  'saturation',
  'temperature',
  'tint',
  'shadows',
  'highlights',
  'bloom',
  'celSharpen',
  'grain',
  'vignette',
] as const;

export const visualAdjustmentsSchema = z.object({
  brightness: adjustmentFields.brightness,
  contrast: adjustmentFields.contrast,
  saturation: adjustmentFields.saturation,
  temperature: adjustmentFields.temperature,
  tint: adjustmentFields.tint,
  shadows: adjustmentFields.shadows,
  highlights: adjustmentFields.highlights,
  bloom: adjustmentFields.bloom,
  celSharpen: adjustmentFields.celSharpen,
  grain: adjustmentFields.grain,
  vignette: adjustmentFields.vignette,
});

export interface ClipSignalStats {
  yAvg: number;
  avgIre: number;
  satAvg: number;
  uAvg: number;
  vAvg: number;
}

export interface GradeMatchTarget {
  avgIre: number;
  satAvg: number;
  uAvg?: number;
  vAvg?: number;
}

export interface ClipGradeMatchReport {
  clipId: string;
  label: string;
  path: string;
  startSec: number;
  endSec: number;
  isReference: boolean;
  beforeYAvg: number;
  beforeAvgIre: number;
  targetAvgIre: number;
  ireDelta: number;
  lumaGainDb: number;
  beforeSat: number;
  targetSat: number;
  beforeUAvg: number;
  beforeVAvg: number;
  appliedAdjustments: Adjustments;
}

export interface MatchSequenceShotGradesOptions {
  referenceClipId?: string;
  lookPresetId?: SatsueiLookPresetId;
  clipIds?: string[];
  applyOpticalFinish?: boolean;
  dryRun?: boolean;
}

export interface MatchSequenceShotGradesResult {
  dryRun: boolean;
  mode: 'reference_clip' | 'look_preset' | 'reference_plus_look' | 'sequence_mean';
  referenceClipId: string | null;
  lookPresetId: SatsueiLookPresetId | null;
  applyOpticalFinish: boolean;
  target: {
    avgIre: number;
    satAvg: number;
    uAvg: number;
    vAvg: number;
  };
  updatedCount: number;
  clips: ClipGradeMatchReport[];
  skippedClips: Array<{ clipId: string; reason: string }>;
  sequence: Sequence;
  precision: ToolPrecisionMeta;
}

export interface ApplySatsueiLookOptions {
  lookPresetId?: SatsueiLookPresetId;
  adjustments?: Partial<Adjustments>;
  target?: 'master' | 'clips';
  clipIds?: string[];
  dryRun?: boolean;
}

export interface ApplySatsueiLookResult {
  dryRun: boolean;
  target: 'master' | 'clips';
  lookPresetId: SatsueiLookPresetId | null;
  appliedAdjustments: Adjustments;
  affectedClipIds: string[];
  sequence: Sequence;
  precision: ToolPrecisionMeta;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function cleanUnit(value: number): number {
  const rounded = roundUnit(value);
  return Object.is(rounded, -0) ? 0 : rounded;
}

function ireToStudioLuma(ire: number): number {
  return 16 + (clamp(ire, 0, 109) / 100) * (235 - 16);
}

export function getSatsueiLookPreset(id: string): SatsueiLookPreset | null {
  if (id in SATSUEI_LOOK_PRESETS) {
    return SATSUEI_LOOK_PRESETS[id as SatsueiLookPresetId];
  }
  return null;
}

export function listSatsueiLookPresets(query?: string): SatsueiLookPreset[] {
  const all = SATSUEI_LOOK_PRESET_IDS.map((id) => SATSUEI_LOOK_PRESETS[id]);
  const q = query?.trim().toLowerCase();
  if (!q) return all;
  return all.filter(
    (p) =>
      p.id.toLowerCase().includes(q) ||
      p.name.toLowerCase().includes(q) ||
      p.description.toLowerCase().includes(q) ||
      p.bestFor.toLowerCase().includes(q),
  );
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

async function sampleSingleFrameSignalstats(
  absVideo: string,
  atSec: number,
): Promise<Record<string, number>> {
  const fastArgs = [
    '-hide_banner',
    '-v',
    'error',
    '-nostdin',
    '-ss',
    roundSec(atSec).toFixed(4),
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
  const fastOut = await execFileAsync('ffmpeg', fastArgs, {
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  const fastParsed = parseSignalstatsOutput(fastOut.stdout);
  if (fastParsed.YAVG !== undefined) return fastParsed;

  const fallbackSec = roundSec(Math.max(0, atSec - 0.08));
  log.warn('satsuei.signalstats.fallback', {
    atSec: roundSec(atSec),
    fallbackSec,
  });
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
  const accOut = await execFileAsync('ffmpeg', accurateArgs, {
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  const accParsed = parseSignalstatsOutput(accOut.stdout);
  if (accParsed.YAVG !== undefined) return accParsed;

  // Ultimate fallback: decode first available frame if seeking landed past EOS on ultra-short clips
  const headArgs = [
    '-hide_banner',
    '-v',
    'error',
    '-nostdin',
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
  const headOut = await execFileAsync('ffmpeg', headArgs, {
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  const headParsed = parseSignalstatsOutput(headOut.stdout);
  if (headParsed.YAVG === undefined) {
    throw new Error(
      `Could not measure FFmpeg signalstats telemetry at ${roundSec(atSec).toFixed(4)}s.`,
    );
  }
  return headParsed;
}

/**
 * Measures average broadcast signalstats (YAVG, IRE, SATAVG, UAVG, VAVG) at 3 representative
 * points inside [startSec, endSec] (25%, 50%, 75%) at uniform 0.01 precision.
 */
export async function measureClipSignalStats(
  mediaPath: string,
  startSec: number,
  endSec: number,
): Promise<ClipSignalStats> {
  if (
    !Number.isFinite(startSec) ||
    !Number.isFinite(endSec) ||
    startSec < 0 ||
    endSec <= startSec
  ) {
    throw new Error(
      `Invalid clip measurement window [${startSec}, ${endSec}]: require 0 <= startSec < endSec.`,
    );
  }

  const normalized = mediaPath.replace(/\\/g, '/');
  const absVideo = await sourcePath(normalized, 'video');
  const span = endSec - startSec;
  const samplePoints = [0.25, 0.5, 0.75].map((frac) => roundSec(startSec + span * frac));

  const samples = await Promise.all(
    samplePoints.map((atSec) => sampleSingleFrameSignalstats(absVideo, atSec)),
  );

  const count = samples.length;
  const meanOf = (key: string, fallback: number) =>
    samples.reduce((sum, s) => sum + (s[key] ?? fallback), 0) / count;

  const yAvg = roundMetric(meanOf('YAVG', 16));
  const avgIre = lumaToIre(yAvg);
  const satAvg = roundMetric(meanOf('SATAVG', 0));
  const uAvg = roundMetric(meanOf('UAVG', 128));
  const vAvg = roundMetric(meanOf('VAVG', 128));

  return { yAvg, avgIre, satAvg, uAvg, vAvg };
}

/**
 * Pure shot-to-shot color & exposure solver. Computes exact bounded `Adjustments` rounded to
 * 4 decimals to bring `measured` toward `target` (optionally layered with a `baseLook`) without
 * crushing blacks or clipping whites.
 */
export function computeGradeMatchDelta(
  measured: ClipSignalStats,
  target: GradeMatchTarget,
  baseLook?: Partial<Adjustments>,
): Adjustments {
  const deltaIre = target.avgIre - measured.avgIre;

  // Studio-swing 100 IRE maps to 219/255 (~0.8588) full-scale RGB.
  // Dampen to 0.78 and bound delta so shadows are not crushed and highlights are not hard-clipped.
  const rawBrightnessDelta = (deltaIre / 100) * (219 / 255) * 0.78;
  const brightnessDelta = clamp(rawBrightnessDelta, -0.32, 0.32);

  // Subtle shadow/highlight protection during large exposure moves
  let shadowsDelta = 0;
  let highlightsDelta = 0;
  let contrastFactor = 1;

  if (deltaIre > 8) {
    // Lifting a dark shot: protect shadows softly and guard highlight headroom
    shadowsDelta = clamp((deltaIre - 8) * 0.004, 0, 0.18);
    highlightsDelta = clamp(-(deltaIre - 8) * 0.002, -0.1, 0);
    if (measured.avgIre < 14) {
      // Keep contrast gentle on very dark shots to avoid crushing shadow detail
      contrastFactor = 0.96;
    }
  } else if (deltaIre < -8) {
    // Pulling down a bright shot: roll off highlights gently to avoid dulling shadows
    highlightsDelta = clamp((deltaIre + 8) * 0.0045, -0.22, 0);
    shadowsDelta = clamp(-(deltaIre + 8) * 0.0018, 0, 0.1);
  }

  // Saturation ratio with damped power curve so extreme inputs stay natural
  let satFactor = 1;
  if (measured.satAvg > 1.5 && target.satAvg > 0) {
    const ratio = target.satAvg / measured.satAvg;
    satFactor = clamp(Math.pow(ratio, 0.7), 0.5, 1.6);
  }

  // Chroma warmth (V - U)/2 and green/magenta tint (U + V)/2 - 128
  const targetU = target.uAvg ?? 128;
  const targetV = target.vAvg ?? 128;
  const measuredWarmth = (measured.vAvg - measured.uAvg) / 2;
  const targetWarmth = (targetV - targetU) / 2;
  const temperatureDelta = clamp((targetWarmth - measuredWarmth) / 65, -0.35, 0.35);

  const measuredTintIdx = (measured.uAvg + measured.vAvg) / 2 - 128;
  const targetTintIdx = (targetU + targetV) / 2 - 128;
  const tintDelta = clamp((targetTintIdx - measuredTintIdx) / 65, -0.25, 0.25);

  const baseBrightness = baseLook?.brightness ?? 0;
  const baseContrast = baseLook?.contrast ?? 1;
  const baseSaturation = baseLook?.saturation ?? 1;
  const baseTemperature = baseLook?.temperature ?? 0;
  const baseTint = baseLook?.tint ?? 0;
  const baseShadows = baseLook?.shadows ?? 0;
  const baseHighlights = baseLook?.highlights ?? 0;

  return {
    brightness: cleanUnit(clamp(baseBrightness + brightnessDelta, -0.5, 0.5)),
    contrast: cleanUnit(clamp(baseContrast * contrastFactor, 0.7, 1.45)),
    saturation: cleanUnit(clamp(baseSaturation * satFactor, 0.35, 1.75)),
    temperature: cleanUnit(clamp(baseTemperature + temperatureDelta, -0.6, 0.6)),
    tint: cleanUnit(clamp(baseTint + tintDelta, -0.5, 0.5)),
    shadows: cleanUnit(clamp(baseShadows + shadowsDelta, -0.45, 0.45)),
    highlights: cleanUnit(clamp(baseHighlights + highlightsDelta, -0.45, 0.45)),
    bloom: cleanUnit(clamp(baseLook?.bloom ?? 0, 0, 1)),
    celSharpen: cleanUnit(clamp(baseLook?.celSharpen ?? 0, 0, 1)),
    grain: cleanUnit(clamp(baseLook?.grain ?? 0, 0, 1)),
    vignette: cleanUnit(clamp(baseLook?.vignette ?? 0, 0, 1)),
  };
}

function buildSatsueiPrecision(fps: number, note: string): ToolPrecisionMeta {
  return buildPrecisionMeta({
    timeResolutionMs: fps > 0 ? 1000 / fps : 0.1,
    fps: fps > 0 ? fps : undefined,
    lumaIrePrecision: 0.01,
    amplitudePrecisionDb: 0.01,
    uncertaintyNote: note,
  });
}

function applyVisualAdjustmentsToObject<T extends Adjustments>(
  item: T,
  patch: Adjustments,
): T {
  const next: T = { ...item };
  for (const key of VISUAL_GRADE_KEYS) {
    const val = patch[key];
    if (val !== undefined) {
      next[key] = val;
    }
  }
  return next;
}

/**
 * Applies a Satsuei look preset and/or custom optical finishing adjustments to master sequence
 * settings or selected clips (supporting dryRun preview without mutating the input sequence).
 */
export function applySatsueiLookToSequence(
  seq: Sequence,
  opts: ApplySatsueiLookOptions,
): ApplySatsueiLookResult {
  const dryRun = opts.dryRun ?? false;
  const preset = opts.lookPresetId ? getSatsueiLookPreset(opts.lookPresetId) : null;
  if (opts.lookPresetId && !preset) {
    throw new Error(
      `Unknown Satsuei look preset "${opts.lookPresetId}". Available presets: ${SATSUEI_LOOK_PRESET_IDS.join(', ')}.`,
    );
  }

  const customPatch: Adjustments = {};
  if (opts.adjustments) {
    const parsed = visualAdjustmentsSchema.parse(opts.adjustments);
    for (const key of VISUAL_GRADE_KEYS) {
      const val = parsed[key];
      if (val !== undefined) {
        customPatch[key] = cleanUnit(val);
      }
    }
  }

  const merged: Adjustments = {};
  if (preset) {
    for (const key of VISUAL_GRADE_KEYS) {
      const val = preset.adjustments[key];
      if (val !== undefined) {
        merged[key] = cleanUnit(val);
      }
    }
  }
  for (const key of VISUAL_GRADE_KEYS) {
    const val = customPatch[key];
    if (val !== undefined) {
      merged[key] = val;
    }
  }

  if (Object.keys(merged).length === 0) {
    throw new Error(
      'Provide a lookPresetId or at least one Satsuei visual adjustment (bloom, celSharpen, grain, vignette, brightness, contrast, saturation, temperature, tint, shadows, highlights).',
    );
  }

  const target: 'master' | 'clips' = opts.target ?? (opts.clipIds?.length ? 'clips' : 'master');
  const knownClipIds = new Set(seq.clips.map((c) => c.id));
  if (opts.clipIds) {
    for (const cid of opts.clipIds) {
      if (!knownClipIds.has(cid)) {
        throw new Error(`Unknown clip ID "${cid}" in sequence.`);
      }
    }
  }

  const targetClipIdSet = opts.clipIds ? new Set(opts.clipIds) : null;
  let affectedClipIds: string[] = [];
  let updatedSequence: Sequence = seq;

  if (target === 'master') {
    if (!dryRun) {
      updatedSequence = applyVisualAdjustmentsToObject(seq, merged);
    }
  } else {
    const nextClips: CutClip[] = seq.clips.map((clip) => {
      if (clip.placeholder) return clip;
      if (targetClipIdSet && !targetClipIdSet.has(clip.id)) return clip;
      affectedClipIds.push(clip.id);
      return dryRun ? clip : applyVisualAdjustmentsToObject(clip, merged);
    });
    if (!dryRun) {
      updatedSequence = { ...seq, clips: nextClips };
    }
  }

  const precision = buildSatsueiPrecision(
    seq.fps,
    `Satsuei finishing parameters validated to outputControls bounds and rounded to 0.0001 at ${seq.fps} fps.`,
  );

  return {
    dryRun,
    target,
    lookPresetId: opts.lookPresetId ?? null,
    appliedAdjustments: merged,
    affectedClipIds,
    sequence: updatedSequence,
    precision,
  };
}

/**
 * Measures every target clip in a sequence via 3-point FFmpeg signalstats (25%/50%/75%) and
 * auto-balances exposure, saturation, chroma temperature/tint, and unified Satsuei optical
 * finishing so brightness and color never jump across cuts.
 */
export async function matchSequenceShotGrades(
  seq: Sequence,
  opts: MatchSequenceShotGradesOptions = {},
): Promise<MatchSequenceShotGradesResult> {
  const applyOpticalFinish = opts.applyOpticalFinish ?? true;
  const dryRun = opts.dryRun ?? false;
  const preset = opts.lookPresetId ? getSatsueiLookPreset(opts.lookPresetId) : null;

  if (opts.lookPresetId && !preset) {
    throw new Error(
      `Unknown Satsuei look preset "${opts.lookPresetId}". Available presets: ${SATSUEI_LOOK_PRESET_IDS.join(', ')}.`,
    );
  }

  const clipById = new Map(seq.clips.map((c) => [c.id, c]));

  let referenceClip: CutClip | null = null;
  if (opts.referenceClipId) {
    const found = clipById.get(opts.referenceClipId);
    if (!found) {
      throw new Error(`Reference clip "${opts.referenceClipId}" was not found in sequence.`);
    }
    if (found.placeholder) {
      throw new Error(`Reference clip "${opts.referenceClipId}" is a placeholder and has no video media.`);
    }
    referenceClip = found;
  }

  if (opts.clipIds) {
    for (const cid of opts.clipIds) {
      if (!clipById.has(cid)) {
        throw new Error(`Unknown clip ID "${cid}" in sequence.`);
      }
    }
  }

  const requestedSet = opts.clipIds ? new Set(opts.clipIds) : null;
  const skippedClips: Array<{ clipId: string; reason: string }> = [];
  const targetClips: CutClip[] = [];

  for (const clip of seq.clips) {
    if (requestedSet && !requestedSet.has(clip.id)) continue;
    if (clip.placeholder) {
      skippedClips.push({ clipId: clip.id, reason: 'placeholder clip (no video source)' });
      continue;
    }
    targetClips.push(clip);
  }

  if (targetClips.length === 0) {
    throw new Error('No measurable video clips found to grade-match in this sequence.');
  }

  // Measure every unique clip needed (target clips + reference clip if outside subset)
  const clipsToMeasure = new Map<string, CutClip>();
  for (const clip of targetClips) clipsToMeasure.set(clip.id, clip);
  if (referenceClip) clipsToMeasure.set(referenceClip.id, referenceClip);

  const measuredEntries = await Promise.all(
    Array.from(clipsToMeasure.values()).map(async (clip) => {
      const stats = await measureClipSignalStats(clip.path, clip.start, clip.end);
      return [clip.id, stats] as const;
    }),
  );
  const measuredById = new Map<string, ClipSignalStats>(measuredEntries);

  let mode: MatchSequenceShotGradesResult['mode'];
  let targetStats: { avgIre: number; satAvg: number; uAvg: number; vAvg: number };
  let baseLook: Partial<Adjustments> = {};

  if (referenceClip && preset) {
    mode = 'reference_plus_look';
    const refStats = measuredById.get(referenceClip.id)!;
    targetStats = {
      avgIre: refStats.avgIre,
      satAvg: refStats.satAvg,
      uAvg: refStats.uAvg,
      vAvg: refStats.vAvg,
    };
    baseLook = applyOpticalFinish
      ? {
          bloom: preset.adjustments.bloom,
          celSharpen: preset.adjustments.celSharpen,
          grain: preset.adjustments.grain,
          vignette: preset.adjustments.vignette,
        }
      : {};
  } else if (referenceClip) {
    mode = 'reference_clip';
    const refStats = measuredById.get(referenceClip.id)!;
    targetStats = {
      avgIre: refStats.avgIre,
      satAvg: refStats.satAvg,
      uAvg: refStats.uAvg,
      vAvg: refStats.vAvg,
    };
    if (applyOpticalFinish) {
      const hasRefFinish =
        (referenceClip.bloom ?? 0) > 0 ||
        (referenceClip.celSharpen ?? 0) > 0 ||
        (referenceClip.grain ?? 0) > 0 ||
        (referenceClip.vignette ?? 0) > 0;
      baseLook = hasRefFinish
        ? {
            bloom: referenceClip.bloom ?? 0,
            celSharpen: referenceClip.celSharpen ?? 0,
            grain: referenceClip.grain ?? 0,
            vignette: referenceClip.vignette ?? 0,
          }
        : { ...DEFAULT_OPTICAL_COHESION_FINISH };
    }
  } else if (preset) {
    mode = 'look_preset';
    targetStats = {
      avgIre: roundMetric(preset.targetAvgIre),
      satAvg: roundMetric(preset.targetSaturation),
      uAvg: 128,
      vAvg: 128,
    };
    baseLook = applyOpticalFinish
      ? { ...preset.adjustments }
      : {
          brightness: preset.adjustments.brightness,
          contrast: preset.adjustments.contrast,
          saturation: preset.adjustments.saturation,
          temperature: preset.adjustments.temperature,
          tint: preset.adjustments.tint,
          shadows: preset.adjustments.shadows,
          highlights: preset.adjustments.highlights,
          bloom: 0,
          celSharpen: 0,
          grain: 0,
          vignette: 0,
        };
  } else {
    mode = 'sequence_mean';
    const n = targetClips.length;
    const meanIre = roundMetric(
      targetClips.reduce((s, c) => s + measuredById.get(c.id)!.avgIre, 0) / n,
    );
    const meanSat = roundMetric(
      targetClips.reduce((s, c) => s + measuredById.get(c.id)!.satAvg, 0) / n,
    );
    const meanU = roundMetric(
      targetClips.reduce((s, c) => s + measuredById.get(c.id)!.uAvg, 0) / n,
    );
    const meanV = roundMetric(
      targetClips.reduce((s, c) => s + measuredById.get(c.id)!.vAvg, 0) / n,
    );
    targetStats = { avgIre: meanIre, satAvg: meanSat, uAvg: meanU, vAvg: meanV };
    baseLook = applyOpticalFinish ? { ...DEFAULT_OPTICAL_COHESION_FINISH } : {};
  }

  const targetStudioY = ireToStudioLuma(targetStats.avgIre);
  const reports: ClipGradeMatchReport[] = [];
  const adjustmentsByClipId = new Map<string, Adjustments>();

  for (const clip of targetClips) {
    const measured = measuredById.get(clip.id)!;
    const appliedAdjustments = computeGradeMatchDelta(measured, targetStats, baseLook);
    adjustmentsByClipId.set(clip.id, appliedAdjustments);

    const ireDelta = roundMetric(targetStats.avgIre - measured.avgIre);
    const lumaGainDb = roundDb(20 * Math.log10(Math.max(1, targetStudioY) / Math.max(1, measured.yAvg)));

    reports.push({
      clipId: clip.id,
      label: clip.label ?? clip.path.split('/').pop() ?? clip.id,
      path: clip.path,
      startSec: roundSec(clip.start),
      endSec: roundSec(clip.end),
      isReference: referenceClip?.id === clip.id,
      beforeYAvg: measured.yAvg,
      beforeAvgIre: measured.avgIre,
      targetAvgIre: targetStats.avgIre,
      ireDelta,
      lumaGainDb,
      beforeSat: measured.satAvg,
      targetSat: targetStats.satAvg,
      beforeUAvg: measured.uAvg,
      beforeVAvg: measured.vAvg,
      appliedAdjustments,
    });
  }

  const nextSequence: Sequence = dryRun
    ? seq
    : {
        ...seq,
        clips: seq.clips.map((clip) => {
          const adj = adjustmentsByClipId.get(clip.id);
          return adj ? applyVisualAdjustmentsToObject(clip, adj) : clip;
        }),
      };

  const precision = buildSatsueiPrecision(
    seq.fps,
    `3-point FFmpeg signalstats (25%/50%/75% of trimmed clip span) at ${seq.fps} fps; studio-swing IRE (16=0, 235=100) and saturation rounded to 0.01, luma gain rounded to 0.01 dB, grade deltas rounded to 0.0001.`,
  );

  log.info('satsuei.match_complete', {
    mode,
    dryRun,
    updatedCount: reports.length,
    targetAvgIre: targetStats.avgIre,
    targetSat: targetStats.satAvg,
    lookPresetId: opts.lookPresetId ?? null,
    referenceClipId: opts.referenceClipId ?? null,
  });

  return {
    dryRun,
    mode,
    referenceClipId: opts.referenceClipId ?? null,
    lookPresetId: opts.lookPresetId ?? null,
    applyOpticalFinish,
    target: targetStats,
    updatedCount: reports.length,
    clips: reports,
    skippedClips,
    sequence: nextSequence,
    precision,
  };
}
