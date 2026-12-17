import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  PACING_PRESETS,
  analyzePacingFromShots,
  analyzeSequencePacing,
  pacingPresetIdSchema,
  pacingProfileSchema,
  type PacingAnalysisResult,
  type PacingProfile,
  type PacingShotSpan,
} from '../src/core/pacing';
import { AUDIO_SAMPLE_RATE_HZ, buildPrecisionMeta, type ToolPrecisionMeta } from './audioPrecision';
import { extractAudioPeaks } from './audioIntelligence';
import { inspectContainerTracks } from './containerTracks';
import { loadCut, saveCut } from './sequence';
import { getTranscriptsForPaths } from './transcript';
import { detectVideoCuts } from './videoScopes';

export const setSequencePacingProfileInput = z.object({
  cutId: z.string().uuid().optional().describe('Optional episode cut ID (omit for series default cut).'),
  revision: z.number().int().nonnegative().describe('Expected saved cut revision.'),
  profile: pacingProfileSchema
    .nullable()
    .describe('Pacing profile to pin onto the sequence (pass null to clear).'),
});

export const analyzeSequencePacingInput = z.object({
  cutId: z.string().uuid().optional().describe('Saved episode cut ID (omit for series default cut when path is not provided).'),
  path: z
    .string()
    .min(1)
    .optional()
    .describe('Optional studio-relative rendered MP4 path to analyze directly via FFmpeg cut detection + audio energy.'),
  detectInternalCuts: z
    .boolean()
    .default(false)
    .describe('When analyzing a sequence, also run FFmpeg detectVideoCuts inside clips to count internal camera cuts in multi-shot AI takes.'),
  presetId: pacingPresetIdSchema
    .optional()
    .describe('Optional pacing preset override (defaults to the sequence’s saved pacingProfile or classic_22min_anime).'),
  targetRuntimeSec: z
    .number()
    .positive()
    .max(7200)
    .optional()
    .describe('Optional target runtime override in seconds.'),
  bucketCount: z
    .number()
    .int()
    .min(8)
    .max(64)
    .optional()
    .describe('Number of timeline tension-curve buckets (default 24–40).'),
});

export function listPacingPresets() {
  return {
    count: Object.keys(PACING_PRESETS).length,
    presets: Object.values(PACING_PRESETS),
    scienceBasis:
      'Grounded in James Cutting’s Cornell Cinemetrics research (right-skewed 1/f shot distributions, ASL/CPM, 4-act escalation), Walter Murch’s Rule of Six, and 22-minute Japanese TV anime act pacing.',
  };
}

export function setSequencePacingProfile(
  db: DatabaseSync,
  rawInput: z.input<typeof setSequencePacingProfileInput>
) {
  const input = setSequencePacingProfileInput.parse(rawInput);
  const saved = loadCut(db, input.cutId);
  if (saved.revision !== input.revision) {
    throw new Error(
      `Stale revision: expected ${input.revision}, current is ${saved.revision}. Read the latest cut before updating pacingProfile.`
    );
  }
  const nextSeq = {
    ...saved.sequence,
    pacingProfile: input.profile,
  };
  const next = saveCut(db, input.revision, nextSeq, input.cutId);
  const paths = nextSeq.clips.map((c) => c.path);
  const transcriptsByPath = getTranscriptsForPaths(db, paths);
  const analysis = analyzeSequencePacing(nextSeq, { transcriptsByPath });

  return {
    ok: true,
    cutId: input.cutId ?? null,
    revision: next.revision,
    pacingProfile: nextSeq.pacingProfile ?? null,
    analysis,
    precision: buildPrecisionMeta({
      timeResolutionMs: 1000 / nextSeq.fps,
      fps: nextSeq.fps,
      uncertaintyNote: 'Clip & marker pacing quantized to exact integer sequence frames; dialogue density derived from cached lossless STT transcripts.',
    }),
  };
}

export async function analyzeSavedSequencePacing(
  db: DatabaseSync,
  rawInput: z.input<typeof analyzeSequencePacingInput>
): Promise<{
  mode: 'sequence';
  cutId: string | null;
  revision: number;
  analysis: PacingAnalysisResult;
  precision: ToolPrecisionMeta;
}> {
  const input = analyzeSequencePacingInput.parse(rawInput);
  const saved = loadCut(db, input.cutId);
  const seq = saved.sequence;

  const uniquePaths = Array.from(new Set(seq.clips.map((c) => c.path)));
  const transcriptsByPath = getTranscriptsForPaths(db, uniquePaths);

  const internalCutsByPath: Record<string, number[]> = {};
  if (input.detectInternalCuts && uniquePaths.length > 0) {
    const concurrency = 3;
    let cursor = 0;
    const worker = async () => {
      while (cursor < uniquePaths.length) {
        const idx = cursor++;
        const p = uniquePaths[idx];
        try {
          const cuts = await detectVideoCuts({ path: p });
          internalCutsByPath[p] = cuts.cuts.map((c) => c.timeSeconds);
        } catch {
          // Ignore non-decodable placeholder clip
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, uniquePaths.length) }, () => worker()));
  }

  let profileOverride: PacingProfile | null | undefined = undefined;
  if (input.presetId || input.targetRuntimeSec !== undefined) {
    profileOverride = {
      ...(seq.pacingProfile ?? { presetId: input.presetId ?? 'classic_22min_anime' }),
      ...(input.presetId ? { presetId: input.presetId } : {}),
      ...(input.targetRuntimeSec !== undefined ? { targetRuntimeSec: input.targetRuntimeSec } : {}),
    };
  }

  const analysis = analyzeSequencePacing(seq, {
    transcriptsByPath,
    internalCutsByPath: input.detectInternalCuts ? internalCutsByPath : undefined,
    profileOverride,
    bucketCount: input.bucketCount,
  });

  return {
    mode: 'sequence',
    cutId: input.cutId ?? null,
    revision: saved.revision,
    analysis,
    precision: buildPrecisionMeta({
      timeResolutionMs: 1000 / seq.fps,
      fps: seq.fps,
      uncertaintyNote: input.detectInternalCuts
        ? `Combined sequence clip cuts + FFmpeg scdet internal shot cuts at ${seq.fps} fps (${(1000 / seq.fps).toFixed(2)} ms/frame) + cached STT dialogue density.`
        : `Sequence clip boundaries quantized to exact frames at ${seq.fps} fps (${(1000 / seq.fps).toFixed(2)} ms/frame) + cached STT dialogue density.`,
    }),
  };
}

/**
 * Analyzes any rendered video MP4 directly using FFmpeg shot-cut detection + 48 kHz audio RMS energy
 * + embedded container chapters, computing full ASL/CPM/CV/tension-curve pacing diagnostics.
 */
export async function analyzeVideoFilePacing(
  rawInput: z.input<typeof analyzeSequencePacingInput>
): Promise<{
  mode: 'video_file';
  path: string;
  analysis: PacingAnalysisResult;
  precision: ToolPrecisionMeta;
}> {
  const input = analyzeSequencePacingInput.parse(rawInput);
  if (!input.path) throw new Error('Provide path to analyze a rendered video file.');

  const [cutsRes, peaksRes, containerRes] = await Promise.all([
    detectVideoCuts({ path: input.path }),
    extractAudioPeaks({ path: input.path, bins: 160 }).catch(() => null),
    inspectContainerTracks({ path: input.path }).catch(() => null),
  ]);

  const fps = cutsRes.fps || 24;
  const shots: PacingShotSpan[] = cutsRes.shots.map((sh, i) => ({
    index: i,
    startSec: sh.startSeconds,
    endSec: sh.endSeconds,
    durationSec: sh.durationSeconds,
    startFrame: sh.startFrame,
    endFrame: sh.endFrame,
    label: `Shot ${i + 1}`,
    source: 'internal_cut',
  }));

  const actMarkers = (containerRes?.chapters ?? []).map((ch) => ({
    title: ch.title,
    startSec: ch.startSec,
  }));

  const profile: PacingProfile = {
    presetId: input.presetId ?? (cutsRes.durationSeconds <= 420 ? 'short_film_showcase' : 'classic_22min_anime'),
    ...(input.targetRuntimeSec !== undefined ? { targetRuntimeSec: input.targetRuntimeSec } : {}),
  };

  const analysis = analyzePacingFromShots({
    shots,
    totalSeconds: cutsRes.durationSeconds,
    fps,
    profile,
    usesInternalCuts: true,
    audioRmsBins: peaksRes?.hasAudio ? peaksRes.rms : undefined,
    actMarkers,
    bucketCount: input.bucketCount,
  });

  return {
    mode: 'video_file',
    path: input.path,
    analysis,
    precision: buildPrecisionMeta({
      timeResolutionMs: 1000 / fps,
      sampleRateHz: peaksRes?.hasAudio ? AUDIO_SAMPLE_RATE_HZ : undefined,
      fps,
      uncertaintyNote: `FFmpeg single-pass scdet cut detection aligned to exact video frames at ${fps} fps + 48 kHz audio RMS energy envelope.`,
    }),
  };
}
