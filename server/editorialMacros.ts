import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  clipAtFrame,
  clipFrames,
  clipName,
  sequenceSchema,
  splitClip,
  syncDialogueCaptions,
  type CutClip,
  type CutMarker,
  type Sequence,
} from '../src/core/sequence';
import { cueProblem, newCue, samples, type AudioCue } from '../src/core/sequenceAudio';
import { auditTrimWindowDialogue } from '../src/core/transcript';
import {
  AUDIO_SAMPLE_RATE_HZ,
  buildPrecisionMeta,
  roundDb,
  roundSec,
  type ToolPrecisionMeta,
} from './audioPrecision';
import { detachClipSound } from './detachSound';
import { inspectAudio, loadCut, saveCut } from './sequence';
import { probeMedia, sourcePath } from './sequenceMedia';
import { auditSequenceWithCachedTranscripts, getCachedMediaTranscript } from './transcript';

export const applyJlCutInput = z.object({
  cutId: z
    .string()
    .uuid()
    .optional()
    .describe('Optional episode cut ID (from list_episode_cuts). Omit for the series default cut.'),
  revision: z
    .number()
    .int()
    .nonnegative()
    .describe('Saved sequence revision returned by get_video_sequence or edit_video_sequence.'),
  boundaryClipIndex: z
    .number()
    .int()
    .min(1)
    .describe(
      '1-based clip index of the incoming clip at the visual cut boundary between clips[boundaryClipIndex - 1] (outgoing) and clips[boundaryClipIndex] (incoming).'
    ),
  kind: z
    .enum(['j_cut', 'l_cut'])
    .describe(
      'j_cut: incoming clip audio leads before the visual cut boundary; l_cut: outgoing clip audio continues past the visual cut boundary.'
    ),
  overlapSec: z
    .number()
    .min(0.05)
    .max(8)
    .default(0.6)
    .describe('Desired audio overlap across the visual cut boundary in seconds (0.05–8s, default 0.6s).'),
  fadeSec: z
    .number()
    .min(0)
    .max(2)
    .default(0.12)
    .describe('Smooth equal-power fade duration in seconds at the overlap edge(s) (0–2s, default 0.12s).'),
  role: z
    .enum(['dialogue', 'sfx', 'music'])
    .default('dialogue')
    .describe('Destination audio bus role for the detached cue (default dialogue).'),
  dryRun: z
    .boolean()
    .default(false)
    .describe(
      'When true, computes exact sample-aligned cue placement and STT dialogue cut warnings without writing audio files or saving to SQLite.'
    ),
});

export type ApplyJlCutInput = z.input<typeof applyJlCutInput>;

export interface DialogueCutWarning {
  targetKind: 'clip' | 'audio_cue';
  id: string;
  label: string;
  edge: 'start' | 'end';
  severity: 'clipped' | 'tight';
  word: string;
  segmentText: string;
  clippedMs: number;
  marginMs: number;
  recommendedEdge: number;
  message: string;
}

export interface ApplyJlCutResult {
  dryRun: boolean;
  saved: boolean;
  cutId: string | null;
  revision: number;
  kind: 'j_cut' | 'l_cut';
  boundaryClipIndex: number;
  boundaryFrame: number;
  boundarySec: number;
  outgoingClipId: string;
  incomingClipId: string;
  targetClipId: string;
  requestedOverlapSec: number;
  actualOverlapSec: number;
  clampedByHandle: boolean;
  cuePlacement: {
    id: string;
    role: 'dialogue' | 'sfx' | 'music';
    path: string;
    at: number;
    length: number;
    sourceIn: number;
    sourceOut: number;
    fadeIn: number;
    fadeOut: number;
  };
  dialogueSafetyPass: boolean;
  dialogueCutWarnings: DialogueCutWarning[];
  note?: string;
  precision: ToolPrecisionMeta;
}

export const addSakugaImpactHitInput = z.object({
  cutId: z
    .string()
    .uuid()
    .optional()
    .describe('Optional episode cut ID (from list_episode_cuts). Omit for the series default cut.'),
  revision: z
    .number()
    .int()
    .nonnegative()
    .describe('Saved sequence revision returned by get_video_sequence or edit_video_sequence.'),
  atFrame: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Exact 0-based target frame on the sequence timeline (takes precedence over atSec).'),
  atSec: z
    .number()
    .nonnegative()
    .optional()
    .describe('Target timeline timestamp in seconds, snapped to the nearest exact sequence frame.'),
  flashFrames: z
    .number()
    .int()
    .min(1)
    .max(3)
    .default(2)
    .describe('Length of the high-key impact flash clip in frames (1–3 frames, default 2).'),
  hitstopFrames: z
    .number()
    .int()
    .min(0)
    .max(6)
    .default(2)
    .describe('Freeze-frame hit-stop duration in frames applied via freezeStart on the impact clip (0–6 frames, default 2).'),
  shakeZoom: z
    .number()
    .min(1)
    .max(1.25)
    .default(1.06)
    .describe('Kinetic camera punch-in scale on the impact clip, easing back to 1.0 (1–1.25, default 1.06).'),
  shakeRotateDeg: z
    .number()
    .min(-12)
    .max(12)
    .default(2.5)
    .describe('Dutch-tilt rotation in degrees on the impact clip (-12 to +12, default 2.5).'),
  sfxPath: z
    .string()
    .min(1)
    .optional()
    .describe('Optional Gallery audio path (assets/... or exports/...) to place as a frame-locked sfx cue at impactFrame / fps.'),
  sfxGainDb: z
    .number()
    .min(-30)
    .max(6)
    .default(0)
    .describe('Gain in dB for the optional impact SFX cue (-30 to +6 dB, default 0 dB).'),
  markerLabel: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .default('Sakuga Impact Hit')
    .describe('Label for the timeline marker placed at the exact impact frame (default "Sakuga Impact Hit").'),
  dryRun: z
    .boolean()
    .default(false)
    .describe('When true, validates the split and returns the exact frame-locked impact plan without saving to SQLite.'),
});

export type AddSakugaImpactHitInput = z.input<typeof addSakugaImpactHitInput>;

export interface AddSakugaImpactHitResult {
  dryRun: boolean;
  saved: boolean;
  cutId: string | null;
  revision: number;
  impactFrame: number;
  impactSec: number;
  flashFrames: number;
  hitstopFrames: number;
  hitstopSec: number;
  impactClipId: string;
  transform: NonNullable<CutClip['transform']>;
  markerId: string;
  markerLabel: string;
  sfxCueId: string | null;
  sfxCue?: {
    id: string;
    path: string;
    at: number;
    length: number;
    gainDb: number;
  };
  clipCountBefore: number;
  clipCountAfter: number;
  dialogueSafetyPass: boolean;
  dialogueCutWarnings: DialogueCutWarning[];
  precision: ToolPrecisionMeta;
}

function assertRevisionMatch(expected: number, current: number): void {
  if (expected !== current) {
    throw new Error(
      `Stale sequence revision: expected ${expected}, but currentRevision is ${current}. Reload the sequence (get_video_sequence) and retry with revision=${current}.`
    );
  }
}

function clampSourceOut(val: number, maxDur: number): number {
  let out = roundSec(Math.min(val, maxDur));
  const maxSamples = samples(maxDur);
  while (samples(out) > maxSamples && out > 0.0001) {
    out = roundSec(out - 0.0001);
  }
  return Math.max(0.0001, out);
}

function safeCueLength(sourceIn: number, sourceOut: number): number {
  const spanSamples = samples(sourceOut) - samples(sourceIn);
  let len = roundSec(sourceOut - sourceIn);
  while (samples(len) > spanSamples && len > 0.0001) {
    len = roundSec(len - 0.0001);
  }
  return Math.max(0.0001, len);
}

function fullSpanEndSec(duration: number, fps: number): number {
  const frames = Math.max(1, Math.ceil(duration * fps - 1e-9));
  return Math.max(duration, frames / fps);
}

function collectDialogueWarnings(
  db: DatabaseSync,
  seq: Sequence,
  detachedCheck?: { cue: AudioCue; originalClipPath: string; cueIndex: number }
): DialogueCutWarning[] {
  const { audit } = auditSequenceWithCachedTranscripts(db, seq);
  const warnings: DialogueCutWarning[] = [];
  const seen = new Set<string>();

  const pushViolation = (
    targetKind: 'clip' | 'audio_cue',
    id: string,
    label: string,
    v: {
      edge: 'start' | 'end';
      severity: 'clipped' | 'tight';
      word: string;
      segmentText: string;
      clippedMs: number;
      marginMs: number;
      recommendedEdge: number;
      message: string;
    }
  ) => {
    const key = `${targetKind}:${id}:${v.edge}:${v.word}`;
    if (seen.has(key)) return;
    seen.add(key);
    warnings.push({
      targetKind,
      id,
      label,
      edge: v.edge,
      severity: v.severity,
      word: v.word,
      segmentText: v.segmentText,
      clippedMs: v.clippedMs,
      marginMs: v.marginMs,
      recommendedEdge: v.recommendedEdge,
      message: v.message,
    });
  };

  for (const item of audit.items) {
    for (const v of item.violations) {
      pushViolation(item.targetKind, item.id, item.label, v);
    }
  }

  // Detached WAVs live under assets/edit-media/clip-audio/<hash>.wav, while the cached STT
  // transcript is keyed by the original video clip path. Audit the detached cue's sourceIn/sourceOut
  // directly against the original video's cached transcript when available.
  if (detachedCheck && !detachedCheck.cue.mute && detachedCheck.cue.path !== detachedCheck.originalClipPath) {
    const originalTranscript = getCachedMediaTranscript(db, detachedCheck.originalClipPath);
    if (originalTranscript) {
      const { audit: detachedAudit } = auditTrimWindowDialogue({
        targetKind: 'audio_cue',
        id: detachedCheck.cue.id,
        index: detachedCheck.cueIndex,
        label: detachedCheck.cue.label,
        path: detachedCheck.originalClipPath,
        muted: false,
        sourceDuration: detachedCheck.cue.sourceDuration,
        trimStart: detachedCheck.cue.sourceIn,
        trimEnd: detachedCheck.cue.sourceOut,
        timelineStart: detachedCheck.cue.at,
        timelineEnd: detachedCheck.cue.at + detachedCheck.cue.length,
        transcript: originalTranscript,
        padSec: 0.15,
      });
      for (const v of detachedAudit.violations) {
        pushViolation('audio_cue', detachedCheck.cue.id, detachedCheck.cue.label, v);
      }
    }
  }

  return warnings;
}

/**
 * One-call anime editorial macro: applies a frame-locked, 48 kHz sample-aligned J-cut or L-cut
 * across the visual cut boundary between clips[boundaryClipIndex - 1] and clips[boundaryClipIndex],
 * detaching the target clip's audio with smooth fades and running the STT Dialogue Cut Guard.
 */
export async function applyJlCut(db: DatabaseSync, input: ApplyJlCutInput): Promise<ApplyJlCutResult> {
  const opts = applyJlCutInput.parse(input);
  const loaded = loadCut(db, opts.cutId);
  assertRevisionMatch(opts.revision, loaded.revision);

  const seq = loaded.sequence;
  const fps = seq.fps;
  if (seq.clips.length < 2) {
    throw new Error(
      `Sequence requires at least 2 clips to apply a ${opts.kind} (currently has ${seq.clips.length}).`
    );
  }
  if (opts.boundaryClipIndex < 1 || opts.boundaryClipIndex >= seq.clips.length) {
    throw new Error(
      `boundaryClipIndex ${opts.boundaryClipIndex} is out of range for ${seq.clips.length} clips; valid values are 1..${seq.clips.length - 1}.`
    );
  }

  const outgoingIndex = opts.boundaryClipIndex - 1;
  const incomingIndex = opts.boundaryClipIndex;
  const outgoingClip = seq.clips[outgoingIndex];
  const incomingClip = seq.clips[incomingIndex];

  let outgoingStartFrame = 0;
  for (let i = 0; i < outgoingIndex; i++) {
    outgoingStartFrame += clipFrames(seq.clips[i], fps);
  }
  const boundaryFrame = outgoingStartFrame + clipFrames(outgoingClip, fps);
  const boundarySec = roundSec(boundaryFrame / fps);

  const targetIndex = opts.kind === 'j_cut' ? incomingIndex : outgoingIndex;
  const targetClip = seq.clips[targetIndex];
  const targetStartFrame = opts.kind === 'j_cut' ? boundaryFrame : outgoingStartFrame;
  const targetStartSec = targetStartFrame / fps;

  const existingCueIndex = seq.audioCues.findIndex((c) => c.detachedFrom === targetClip.id);
  const existingCue = existingCueIndex >= 0 ? seq.audioCues[existingCueIndex] : undefined;

  // Determine whether we need a full-source WAV extraction so pre-roll (J-cut) or post-roll (L-cut)
  // handles outside [targetClip.start, targetClip.end] are present in the detached cue's audio file.
  const needsFullExtract =
    !existingCue ||
    (opts.kind === 'j_cut' && existingCue.sourceIn < opts.overlapSec && targetClip.start > existingCue.sourceIn) ||
    (opts.kind === 'l_cut' &&
      existingCue.sourceDuration - existingCue.sourceOut < opts.overlapSec &&
      targetClip.duration - targetClip.end > existingCue.sourceDuration - existingCue.sourceOut);

  let baseCue: AudioCue;
  let baseAt: number;
  let baseSourceIn: number;
  let baseSourceOut: number;
  let usedFullSourceCoord: boolean;

  if (needsFullExtract) {
    usedFullSourceCoord = true;
    const fullEnd = fullSpanEndSec(targetClip.duration, fps);
    const label = existingCue?.label ?? (targetClip.label ?? clipName(targetClip.path)).slice(0, 160);

    if (opts.dryRun) {
      const file = await sourcePath(targetClip.path);
      const media = await probeMedia(file);
      if (!media.channels) {
        throw new Error('This video has no embedded audio to detach.');
      }
      const previewSourceDur = roundSec(fullEnd);
      baseCue = newCue(
        existingCue?.path ?? targetClip.path,
        previewSourceDur,
        opts.role,
        roundSec(targetStartSec),
        label,
        {
          id: existingCue?.id ?? randomUUID(),
          detachedFrom: targetClip.id,
          gainDb: existingCue?.gainDb ?? targetClip.gainDb,
          balance: existingCue?.balance ?? targetClip.balance,
          mute: false,
          sourceIn: roundSec(targetClip.start),
          sourceOut: clampSourceOut(targetClip.end, previewSourceDur),
          length: safeCueLength(roundSec(targetClip.start), clampSourceOut(targetClip.end, previewSourceDur)),
        }
      );
    } else {
      const fullClip: CutClip = {
        ...targetClip,
        start: 0,
        end: fullEnd,
        duration: Math.max(targetClip.duration, fullEnd),
        speed: undefined,
        freezeStart: undefined,
        freezeEnd: undefined,
        mute: false,
      };
      const fullRangeSeq: Sequence = {
        ...seq,
        clips: [fullClip],
        audioCues: [],
      };
      const detached = await detachClipSound(fullRangeSeq, targetClip.id, opts.role, label);
      baseCue = {
        ...detached,
        id: existingCue?.id ?? detached.id,
        role: opts.role,
        gainDb: existingCue?.gainDb ?? targetClip.gainDb,
        balance: existingCue?.balance ?? targetClip.balance,
        fx: existingCue?.fx,
        gainPoints: existingCue?.gainPoints,
        panPoints: existingCue?.panPoints,
        mute: false,
      };
    }

    baseAt = targetStartSec;
    baseSourceIn = targetClip.start;
    baseSourceOut = targetClip.end;
  } else {
    usedFullSourceCoord = false;
    baseCue = { ...existingCue!, role: opts.role, mute: false };
    baseAt = existingCue!.at;
    baseSourceIn = existingCue!.sourceIn;
    baseSourceOut = existingCue!.sourceOut;
  }

  let actualOverlapSec = 0;
  let newAt: number;
  let newSourceIn: number;
  let newSourceOut: number;
  let newLength: number;
  let fadeIn: number;
  let fadeOut: number;
  let note: string | undefined;

  if (opts.kind === 'j_cut') {
    const rawOverlap = Math.min(opts.overlapSec, baseSourceIn, baseAt);
    const overlapSamples = Math.max(0, Math.round(rawOverlap * AUDIO_SAMPLE_RATE_HZ));
    actualOverlapSec = roundSec(overlapSamples / AUDIO_SAMPLE_RATE_HZ);
    newAt = roundSec(Math.max(0, (samples(baseAt) - overlapSamples) / AUDIO_SAMPLE_RATE_HZ));
    newSourceIn = roundSec(Math.max(0, (samples(baseSourceIn) - overlapSamples) / AUDIO_SAMPLE_RATE_HZ));
    newSourceOut = clampSourceOut(baseSourceOut, Math.min(targetClip.duration, baseCue.sourceDuration));
    newLength = safeCueLength(newSourceIn, newSourceOut);
    fadeIn = roundSec(Math.min(opts.fadeSec, newLength));
    fadeOut = roundSec(Math.min(opts.fadeSec, newLength));

    if (actualOverlapSec < roundSec(opts.overlapSec)) {
      note =
        actualOverlapSec === 0
          ? `Incoming clip has 0s of available pre-roll handle (sourceIn=${roundSec(baseSourceIn)}s, boundary=${boundarySec}s); trim incoming clip start > 0s to open a J-cut handle.`
          : `J-cut overlap clamped from ${roundSec(opts.overlapSec)}s to ${actualOverlapSec}s by available incoming handle / timeline start.`;
    }
  } else {
    const maxOut = Math.min(targetClip.duration, baseCue.sourceDuration);
    const availableTail = Math.max(0, maxOut - baseSourceOut);
    const rawOverlap = Math.min(opts.overlapSec, availableTail);
    const overlapSamples = Math.max(0, Math.round(rawOverlap * AUDIO_SAMPLE_RATE_HZ));
    actualOverlapSec = roundSec(overlapSamples / AUDIO_SAMPLE_RATE_HZ);
    newAt = roundSec(Math.max(0, samples(baseAt) / AUDIO_SAMPLE_RATE_HZ));
    newSourceIn = roundSec(Math.max(0, samples(baseSourceIn) / AUDIO_SAMPLE_RATE_HZ));
    newSourceOut = clampSourceOut((samples(baseSourceOut) + overlapSamples) / AUDIO_SAMPLE_RATE_HZ, maxOut);
    newLength = safeCueLength(newSourceIn, newSourceOut);
    fadeIn = roundSec(Math.min(existingCue?.fadeIn ?? 0, newLength));
    fadeOut = roundSec(Math.min(opts.fadeSec, newLength));

    if (actualOverlapSec < roundSec(opts.overlapSec)) {
      note =
        actualOverlapSec === 0
          ? `Outgoing clip has 0s of available post-roll handle past end=${roundSec(baseSourceOut)}s (duration=${roundSec(targetClip.duration)}s); trim outgoing clip end earlier to open an L-cut tail.`
          : `L-cut overlap clamped from ${roundSec(opts.overlapSec)}s to ${actualOverlapSec}s by outgoing clip duration (${roundSec(targetClip.duration)}s).`;
    }
  }

  const nextCue: AudioCue = {
    ...baseCue,
    at: newAt,
    sourceIn: newSourceIn,
    sourceOut: newSourceOut,
    length: newLength,
    fadeIn,
    fadeOut,
    ...(fadeIn > 0 ? { fadeInCurve: 'equal_power' as const } : {}),
    ...(fadeOut > 0 ? { fadeOutCurve: 'equal_power' as const } : {}),
  };

  const issue = cueProblem(nextCue);
  if (issue) {
    throw new Error(`Invalid detached audio cue after ${opts.kind}: ${issue}`);
  }

  const nextClips = seq.clips.map((c, idx) => (idx === targetIndex ? { ...c, mute: true } : c));
  const nextAudioCues = [...seq.audioCues];
  let nextCueIndex: number;
  if (existingCueIndex >= 0) {
    nextAudioCues[existingCueIndex] = nextCue;
    nextCueIndex = existingCueIndex;
  } else {
    nextCueIndex = nextAudioCues.length;
    nextAudioCues.push(nextCue);
  }

  const nextSeq = sequenceSchema.parse(
    syncDialogueCaptions({
      ...seq,
      clips: nextClips,
      audioCues: nextAudioCues,
    })
  );

  const dialogueCutWarnings = collectDialogueWarnings(
    db,
    nextSeq,
    usedFullSourceCoord
      ? { cue: nextCue, originalClipPath: targetClip.path, cueIndex: nextCueIndex }
      : undefined
  );

  const newRevision = opts.dryRun ? loaded.revision : saveCut(db, opts.revision, nextSeq, opts.cutId).revision;

  return {
    dryRun: opts.dryRun,
    saved: !opts.dryRun,
    cutId: opts.cutId ?? null,
    revision: newRevision,
    kind: opts.kind,
    boundaryClipIndex: opts.boundaryClipIndex,
    boundaryFrame,
    boundarySec,
    outgoingClipId: outgoingClip.id,
    incomingClipId: incomingClip.id,
    targetClipId: targetClip.id,
    requestedOverlapSec: roundSec(opts.overlapSec),
    actualOverlapSec,
    clampedByHandle: actualOverlapSec < roundSec(opts.overlapSec),
    cuePlacement: {
      id: nextCue.id,
      role: nextCue.role,
      path: nextCue.path,
      at: nextCue.at,
      length: nextCue.length,
      sourceIn: nextCue.sourceIn,
      sourceOut: nextCue.sourceOut,
      fadeIn: nextCue.fadeIn,
      fadeOut: nextCue.fadeOut,
    },
    dialogueSafetyPass: dialogueCutWarnings.every((w) => w.severity !== 'clipped'),
    dialogueCutWarnings,
    ...(note ? { note } : {}),
    precision: buildPrecisionMeta({
      timeResolutionMs: 0.1,
      sampleRateHz: AUDIO_SAMPLE_RATE_HZ,
      fps,
      amplitudePrecisionDb: 0.01,
      uncertaintyNote:
        'Visual cut boundary is exact to 1 sequence frame; detached J/L-cut audio placement is 48 kHz sample-aligned and rounded to 0.1 ms (4 decimal places).',
    }),
  };
}

/**
 * One-call anime editorial macro: splits the sequence cleanly around [targetFrame, targetFrame + flashFrames],
 * applies high-key sakuga impact flash + optional freeze-frame hit-stop + kinetic camera punch-in / Dutch tilt,
 * adds a frame-locked timeline marker, and optionally drops a frame-locked SFX cue.
 */
export async function addSakugaImpactHit(
  db: DatabaseSync,
  input: AddSakugaImpactHitInput
): Promise<AddSakugaImpactHitResult> {
  const opts = addSakugaImpactHitInput.parse(input);
  if (opts.atFrame === undefined && opts.atSec === undefined) {
    throw new Error('Specify either atFrame (0-based sequence frame) or atSec (timeline seconds) for the impact hit.');
  }

  const loaded = loadCut(db, opts.cutId);
  assertRevisionMatch(opts.revision, loaded.revision);

  const seq = loaded.sequence;
  const fps = seq.fps;
  const totalFrames = seq.clips.reduce((n, c) => n + clipFrames(c, fps), 0);
  if (!seq.clips.length || totalFrames <= 0) {
    throw new Error('Sequence has no clips to place a sakuga impact hit.');
  }

  const impactFrame = opts.atFrame !== undefined ? opts.atFrame : Math.round(opts.atSec! * fps);
  const hit = clipAtFrame(seq, impactFrame);
  if (!hit) {
    throw new Error(
      `Target impact frame ${impactFrame} is outside the sequence (valid frame range: 0..${totalFrames - 1} at ${fps} fps).`
    );
  }

  const { index, clip, offset } = hit;
  let beforeClip: CutClip | null = null;
  let working: CutClip = { ...clip };
  if (offset > 0) {
    const [left, right] = splitClip(clip, offset, fps);
    beforeClip = left;
    working = right;
  }

  const workingFrames = clipFrames(working, fps);
  const actualFlashFrames = Math.min(opts.flashFrames, workingFrames);
  let impactClip: CutClip = { ...working };
  let afterClip: CutClip | null = null;
  if (actualFlashFrames < workingFrames) {
    const [mid, right] = splitClip(working, actualFlashFrames, fps);
    impactClip = mid;
    afterClip = right;
  }

  impactClip = {
    ...impactClip,
    effect: 'impact',
    transform: {
      scale: opts.shakeZoom,
      panX: 0,
      panY: 0,
      rotateDeg: opts.shakeRotateDeg,
      endScale: 1,
      endPanX: 0,
      endPanY: 0,
    },
  };
  if (actualFlashFrames === 1) {
    impactClip.impactFrames = 1;
  } else {
    delete impactClip.impactFrames;
  }

  const hitstopSec = opts.hitstopFrames > 0 ? roundSec(opts.hitstopFrames / fps) : 0;
  if (opts.hitstopFrames > 0) {
    impactClip.freezeStart = hitstopSec;
  } else {
    delete impactClip.freezeStart;
  }

  const replacementClips: CutClip[] = [];
  if (beforeClip) replacementClips.push(beforeClip);
  replacementClips.push(impactClip);
  if (afterClip) replacementClips.push(afterClip);

  const nextClips = [...seq.clips];
  nextClips.splice(index, 1, ...replacementClips);

  const impactSec = roundSec(impactFrame / fps);
  const marker: CutMarker = {
    id: randomUUID(),
    label: opts.markerLabel,
    seconds: impactSec,
  };
  const nextMarkers = [...seq.markers, marker];

  let sfxCue: AudioCue | null = null;
  const nextAudioCues = [...seq.audioCues];
  if (opts.sfxPath) {
    const audioInfo = await inspectAudio(opts.sfxPath);
    sfxCue = newCue(opts.sfxPath, audioInfo.duration, 'sfx', impactSec, opts.markerLabel, {
      gainDb: roundDb(opts.sfxGainDb),
    });
    nextAudioCues.push(sfxCue);
  }

  const nextSeq = sequenceSchema.parse({
    ...seq,
    clips: nextClips,
    markers: nextMarkers,
    audioCues: nextAudioCues,
  });

  const dialogueCutWarnings = collectDialogueWarnings(db, nextSeq);
  const newRevision = opts.dryRun ? loaded.revision : saveCut(db, opts.revision, nextSeq, opts.cutId).revision;

  return {
    dryRun: opts.dryRun,
    saved: !opts.dryRun,
    cutId: opts.cutId ?? null,
    revision: newRevision,
    impactFrame,
    impactSec,
    flashFrames: actualFlashFrames,
    hitstopFrames: opts.hitstopFrames,
    hitstopSec,
    impactClipId: impactClip.id,
    transform: impactClip.transform!,
    markerId: marker.id,
    markerLabel: marker.label,
    sfxCueId: sfxCue?.id ?? null,
    ...(sfxCue
      ? {
          sfxCue: {
            id: sfxCue.id,
            path: sfxCue.path,
            at: sfxCue.at,
            length: roundSec(sfxCue.length),
            gainDb: sfxCue.gainDb ?? 0,
          },
        }
      : {}),
    clipCountBefore: seq.clips.length,
    clipCountAfter: nextClips.length,
    dialogueSafetyPass: dialogueCutWarnings.every((w) => w.severity !== 'clipped'),
    dialogueCutWarnings,
    precision: buildPrecisionMeta({
      timeResolutionMs: 0.1,
      sampleRateHz: AUDIO_SAMPLE_RATE_HZ,
      fps,
      amplitudePrecisionDb: 0.01,
      uncertaintyNote:
        'Impact flash, split boundaries, and hit-stop freezeStart are exact to 1 sequence frame; optional SFX cue is locked to impactFrame / fps at 48 kHz and reported to 0.1 ms.',
    }),
  };
}
