import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { buildPrecisionMeta, roundSec, type ToolPrecisionMeta } from './audioPrecision';
import { getDirectorStyle, type DirectorStyle } from './directorStyles';
import {
  inferShotIntent,
  recommendShotEditingStrategies,
  type EditingShotIntent,
  type EditingStrategy,
} from './editingStyleGuide';
import { createLogger } from './logger';
import { getBoard, getScene } from './scenes';
import { loadStory } from './story';
import type { SceneDetail, ScriptLine } from '../src/core/scenes';
import { ratePerSecondUsd } from '../src/core/videoPricing';

const log = createLogger('episode-planner');

export const V2V_PLANNER_BACKENDS = [
  'muse-video-2-v2v',
  'muse-video-2-r2v',
  'kling-4.5-i2v',
  'kling-4.5-t2v',
  'seedance-2.5-us',
  'seedance-2.5-flash',
] as const;

export type V2vPlannerBackend = (typeof V2V_PLANNER_BACKENDS)[number];

export const PLANNER_RESOLUTIONS = ['480p', '720p', '1080p'] as const;
export type PlannerResolution = (typeof PLANNER_RESOLUTIONS)[number];

export const ANIME_ACT_IDS = [
  'cold_open',
  'op',
  'act_a',
  'eyecatch',
  'act_b',
  'cliffhanger',
  'ed',
] as const;

export type AnimeActId = (typeof ANIME_ACT_IDS)[number];

export const V2V_AUDIO_RULE =
  'Send ONLY clean character voices + 3D pre-vis + visual style refs + shot description into V2V — layer continuous ambience, foley SFX, and full musical score in 4-bus editorial post.';

/** Fallback per-second rates if videoPricing.ts has not yet registered Muse Video 2 tiers. */
const FALLBACK_RATE_PER_SEC_USD: Partial<Record<V2vPlannerBackend, number>> = {
  'muse-video-2-v2v': 0.16,
  'muse-video-2-r2v': 0.08,
};

const MUSE_IMAGE_2_ANCHOR_USD = 0.01;
const ELEVENLABS_USD_PER_CHAR = 0.00022;
const FAL_SCRIBE_V2_USD_PER_MIN = 0.008;

const OP_DURATION_SEC = 90;
const EYECATCH_DURATION_SEC = 8;
const ED_DURATION_SEC = 90;

const MIN_SHOT_SEC = 4;
const MAX_SHOT_SEC = 22;
const DIALOGUE_BREATH_MA_SEC = 0.45;
const MIN_DIALOGUE_LINE_SEC = 1.2;

export const episodePlanInput = z.object({
  episodeId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Story episode ID to plan. Omit to plan the first episode in the active series Story.'),
  targetRuntimeMin: z
    .number()
    .min(2)
    .max(90)
    .default(22)
    .describe('Target total episode runtime in minutes (default 22 for a standard anime TV episode).'),
  fps: z
    .number()
    .positive()
    .max(60)
    .default(24)
    .describe('Timeline frame rate in frames per second (default 24 fps anime cinema standard).'),
  includeOpEd: z
    .boolean()
    .default(true)
    .describe(
      'Budget classic 90s OP + 90s ED + 8s eyecatch bumper when targetRuntimeMin >= 15 (default true, leaving ~19 min of story).'
    ),
  v2vBackend: z
    .enum(V2V_PLANNER_BACKENDS)
    .default('muse-video-2-v2v')
    .describe('Video generation backend used for USD budget estimation (default "muse-video-2-v2v").'),
  resolution: z
    .enum(PLANNER_RESOLUTIONS)
    .default('720p')
    .describe('Output video resolution tier for pricing ("480p", "720p", or "1080p"; default "720p").'),
  includeMuseImage2Anchors: z
    .boolean()
    .default(true)
    .describe('Include $0.01/shot Muse Image 2 2D cel first-frame repaint anchor budget (default true).'),
  retryMultiplier: z
    .number()
    .min(1)
    .max(3)
    .default(1.25)
    .describe('Retake / re-roll budget multiplier for V2V and anchor frames (1.0–3.0, default 1.25 = 25% buffer).'),
  wordsPerSecond: z
    .number()
    .min(1.5)
    .max(4)
    .default(2.6)
    .describe('Anime dialogue delivery rate in spoken words per second (1.5–4.0, default 2.6).'),
  directorStyleIds: z
    .array(z.string().trim().min(1))
    .max(3)
    .optional()
    .describe(
      'Optional 1–3 director style slugs or names from directorStyles.ts (e.g. ["akira-kurosawa", "ufotable"]) to attach visual pacing guidance.'
    ),
});

export type EpisodePlanInput = z.input<typeof episodePlanInput>;
export type ParsedEpisodePlanInput = z.infer<typeof episodePlanInput>;

export interface PlannedEditingStrategy {
  id: string;
  name: string;
  murchRuleTier: EditingStrategy['murchRuleTier'];
  audiencePsychology: string;
  framingAndScale: string;
  cameraMotion: string;
  timingAndRhythm: string;
  audioBridge: string;
  cutEdgeRule: string;
  cameraPresets: string[];
  cadence: EditingStrategy['studioHints']['cadence'];
  preferredTransitions: string[];
  avoidPitfall: string;
}

export interface PlannedShot {
  shotIndex: number;
  sceneShotIndex: number;
  title: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  startFrame: number;
  endFrame: number;
  frameCount: number;
  v2vSegments: number;
  lineIds: string[];
  lineCount: number;
  dialogueLineCount: number;
  actionLineCount: number;
  soundLineCount: number;
  speakerIds: string[];
  wordCount: number;
  dialogueCharCount: number;
  beatsSummary: string;
  intent: EditingShotIntent;
  humanAudienceGoal: string;
  editingStrategies: PlannedEditingStrategy[];
}

export interface PlannedScene {
  sceneId: string;
  position: number;
  title: string;
  location: string;
  summary: string;
  act: Exclude<AnimeActId, 'op' | 'eyecatch' | 'ed'>;
  startSec: number;
  endSec: number;
  durationSec: number;
  startFrame: number;
  endFrame: number;
  frameCount: number;
  lineCount: number;
  dialogueLineCount: number;
  actionLineCount: number;
  soundLineCount: number;
  speakerIds: string[];
  shotCount: number;
  v2vSegments: number;
  dominantIntent: EditingShotIntent;
  editingStrategies: PlannedEditingStrategy[];
  shots: PlannedShot[];
}

export interface PlannedAct {
  act: AnimeActId;
  label: string;
  isBroadcastPackage: boolean;
  startSec: number;
  endSec: number;
  durationSec: number;
  startFrame: number;
  endFrame: number;
  frameCount: number;
  sceneIds: string[];
  shotCount: number;
  dialogueLineCount: number;
  v2vSegments: number;
}

export interface ResolvedDirectorTag {
  id: string;
  name: string;
  era: string;
  medium: DirectorStyle['medium'];
  tags: string[];
  cadence: DirectorStyle['studioRecipe']['cadence'];
  cameraPresets: string[];
  cutRhythm: string;
  holdDuration: string;
  promptKeywords: string[];
}

export interface EpisodeBudgetBreakdown {
  currency: 'USD';
  v2vBackend: V2vPlannerBackend;
  resolution: PlannerResolution;
  ratePerSecondUsd: number;
  retryMultiplier: number;
  includeMuseImage2Anchors: boolean;
  totalStorySec: number;
  totalPlannedSec: number;
  totalShotCount: number;
  totalV2vSegments: number;
  dialogueLineCount: number;
  dialogueCharCount: number;
  v2vBaseUsd: number;
  v2vWithRetriesUsd: number;
  museImage2AnchorsUsd: number;
  voiceGenerationEstimateUsd: number;
  sttAuditUsd: number;
  totalEstimatedUsd: number;
  costPerMinuteUsd: number;
  costPerStoryMinuteUsd: number;
  assumptions: string[];
}

export interface EpisodePlanResult {
  episode: {
    id: string;
    title: string;
    outline: string;
    seriesId: string;
    targetRuntimeMin: number;
    targetRuntimeSec: number;
    targetStorySec: number;
    naturalStorySec: number;
    plannedStorySec: number;
    plannedRuntimeSec: number;
    storyFrames: number;
    totalFrames: number;
    fps: number;
    includeOpEd: boolean;
    opEdApplied: boolean;
    appliedPacingScale: number;
    directorStyles: ResolvedDirectorTag[];
  };
  actBreakdown: PlannedAct[];
  scenes: PlannedScene[];
  pacingWarnings: string[];
  budget: EpisodeBudgetBreakdown;
  v2vAudioRule: string;
  precision: ToolPrecisionMeta;
}

type StoryActId = Exclude<AnimeActId, 'op' | 'eyecatch' | 'ed'>;

interface DraftShot {
  sceneId: string;
  sceneTitle: string;
  sceneSummary: string;
  sceneLocation: string;
  sceneSpeakerIds: string[];
  sceneShotIndex: number;
  lines: ScriptLine[];
  naturalSec: number;
  unbreakableMinSec: number;
  scaledSec: number;
  frameCount: number;
}

const ACT_LABELS: Record<AnimeActId, string> = {
  cold_open: 'Cold Open (Avant)',
  op: 'Opening Theme (OP)',
  act_a: 'Act A (Part 1)',
  eyecatch: 'Eyecatch Bumper',
  act_b: 'Act B (Part 2)',
  cliffhanger: 'Cliffhanger / Resolution',
  ed: 'Ending Theme (ED)',
};

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const roundUsd = (value: number): number => Number(value.toFixed(4));

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

function resolveV2vRatePerSec(backend: V2vPlannerBackend, resolution: PlannerResolution): number {
  const tableRate = ratePerSecondUsd(backend, resolution);
  if (tableRate > 0) return tableRate;
  return FALLBACK_RATE_PER_SEC_USD[backend] ?? 0;
}

function estimateLineSeconds(line: ScriptLine, wordsPerSecond: number): number {
  const words = countWords(line.text);
  if (line.kind === 'dialogue') {
    const speech = Math.max(1, words) / wordsPerSecond;
    const pauseBonus = /(pause|beat|silence|whisper|slow|breath|hesitat)/i.test(line.direction) ? 0.35 : 0;
    return Math.max(MIN_DIALOGUE_LINE_SEC, speech + DIALOGUE_BREATH_MA_SEC + pauseBonus);
  }
  if (line.kind === 'action') {
    // 2.5-4.5s per action beat scaled by visual complexity
    return clamp(2.5 + Math.min(2.0, (words / 24) * 2.0), 2.5, 4.5);
  }
  // Sound / SFX / ambience beat
  return clamp(1.5 + Math.min(1.5, (words / 18) * 1.5), 1.5, 3.0);
}

function toCompactStrategy(s: EditingStrategy): PlannedEditingStrategy {
  return {
    id: s.id,
    name: s.name,
    murchRuleTier: s.murchRuleTier,
    audiencePsychology: s.audiencePsychology,
    framingAndScale: s.execution.framingAndScale,
    cameraMotion: s.execution.cameraMotion,
    timingAndRhythm: s.execution.timingAndRhythm,
    audioBridge: s.execution.audioBridge,
    cutEdgeRule: s.execution.cutEdgeRule,
    cameraPresets: [...s.studioHints.cameraPresets],
    cadence: s.studioHints.cadence,
    preferredTransitions: [...s.studioHints.preferredTransitions],
    avoidPitfall: s.avoidPitfalls[0] ?? '',
  };
}

function summarizeShotBeats(lines: ScriptLine[], sceneTitle: string, sceneSummary: string): string {
  if (!lines.length) {
    return sceneSummary.trim() || `Visual establishing beat for ${sceneTitle}`;
  }
  const parts = lines.map((line) => {
    const snippet = line.text.trim().replace(/\s+/g, ' ');
    const clipped = snippet.length > 90 ? `${snippet.slice(0, 87)}...` : snippet;
    if (line.kind === 'dialogue') {
      return `${line.characterId ?? 'SPEAKER'}: "${clipped}"`;
    }
    if (line.kind === 'sound') {
      return `[SFX] ${clipped}`;
    }
    return clipped;
  });
  const joined = parts.join(' | ');
  return joined.length > 260 ? `${joined.slice(0, 257)}...` : joined;
}

function segmentSceneIntoDraftShots(
  scene: SceneDetail,
  wordsPerSecond: number,
  pacingWarnings: string[]
): DraftShot[] {
  const lines = scene.lines;
  if (!lines.length) {
    const fallbackNatural = scene.shots.length
      ? clamp(
          scene.shots.reduce((sum, s) => sum + (Number.isFinite(s.duration) ? s.duration : 6), 0),
          MIN_SHOT_SEC,
          MAX_SHOT_SEC
        )
      : 6;
    pacingWarnings.push(
      `Scene "${scene.title}" has no script lines yet; budgeted a ${roundSec(fallbackNatural)}s establishing placeholder shot.`
    );
    return [
      {
        sceneId: scene.id,
        sceneTitle: scene.title,
        sceneSummary: scene.summary,
        sceneLocation: scene.location,
        sceneSpeakerIds: [...scene.speakerIds],
        sceneShotIndex: 1,
        lines: [],
        naturalSec: fallbackNatural,
        unbreakableMinSec: MIN_SHOT_SEC,
        scaledSec: fallbackNatural,
        frameCount: 0,
      },
    ];
  }

  const lineDurations = lines.map((line) => estimateLineSeconds(line, wordsPerSecond));
  const groups: Array<{ lines: ScriptLine[]; dur: number }> = [];

  let currentLines: ScriptLine[] = [];
  let currentDur = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const dur = lineDurations[i];

    if (!currentLines.length) {
      currentLines.push(line);
      currentDur = dur;
      continue;
    }

    const prevLine = currentLines[currentLines.length - 1];
    const projected = currentDur + dur;
    const dialogueCount = currentLines.filter((l) => l.kind === 'dialogue').length;
    const kindBoundary =
      (prevLine.kind === 'action' && line.kind === 'dialogue' && currentDur >= 5.5) ||
      (prevLine.kind === 'dialogue' && line.kind === 'action' && currentDur >= 6.5);
    const dialogueTurnCap = line.kind === 'dialogue' && dialogueCount >= 3 && currentDur >= 9.5;
    const softTargetExceeded = projected > 15.5 && currentDur >= 5.5;
    const hardCapExceeded = projected > MAX_SHOT_SEC;

    if (hardCapExceeded || softTargetExceeded || kindBoundary || dialogueTurnCap) {
      groups.push({ lines: currentLines, dur: currentDur });
      currentLines = [line];
      currentDur = dur;
    } else {
      currentLines.push(line);
      currentDur = projected;
    }
  }

  if (currentLines.length) {
    groups.push({ lines: currentLines, dur: currentDur });
  }

  // Avoid dangling sub-4s tail shot if it can merge safely under 22s without splitting any line
  if (groups.length >= 2) {
    const last = groups[groups.length - 1];
    const prev = groups[groups.length - 2];
    if (last.dur < MIN_SHOT_SEC && prev.dur + last.dur <= MAX_SHOT_SEC) {
      prev.lines.push(...last.lines);
      prev.dur += last.dur;
      groups.pop();
    }
  }

  return groups.map((group, idx) => {
    const unbreakableMinSec = group.lines.length === 1 && group.lines[0].kind === 'dialogue'
      ? Math.max(MIN_SHOT_SEC, group.dur)
      : MIN_SHOT_SEC;
    const naturalSec = Math.max(MIN_SHOT_SEC, group.dur);
    if (naturalSec > MAX_SHOT_SEC) {
      pacingWarnings.push(
        `Scene "${scene.title}" shot ${idx + 1} contains a single long monologue (~${roundSec(naturalSec)}s > ${MAX_SHOT_SEC}s V2V cap); split into ${Math.ceil(naturalSec / MAX_SHOT_SEC)} V2V segments or add a reaction cutaway.`
      );
    }
    return {
      sceneId: scene.id,
      sceneTitle: scene.title,
      sceneSummary: scene.summary,
      sceneLocation: scene.location,
      sceneSpeakerIds: [...scene.speakerIds],
      sceneShotIndex: idx + 1,
      lines: group.lines,
      naturalSec,
      unbreakableMinSec,
      scaledSec: naturalSec,
      frameCount: 0,
    };
  });
}

function assignScenesToStoryActs(
  scenes: SceneDetail[],
  sceneNaturalDurations: number[]
): StoryActId[] {
  const n = scenes.length;
  if (n === 0) return [];
  if (n === 1) return ['act_a'];
  if (n === 2) return ['act_a', 'act_b'];
  if (n === 3) return ['cold_open', 'act_a', 'act_b'];
  if (n === 4) return ['cold_open', 'act_a', 'act_b', 'cliffhanger'];

  // Preserve exact story order:
  // index 0 -> cold_open, last index -> cliffhanger, middle indices split cleanly across act_a and act_b
  const acts = new Array<StoryActId>(n);
  acts[0] = 'cold_open';
  acts[n - 1] = 'cliffhanger';

  const middleStart = 1;
  const middleEnd = n - 2;
  const middleCount = middleEnd - middleStart + 1;

  if (middleCount === 1) {
    acts[middleStart] = 'act_a';
    return acts;
  }

  // Split middle scenes near 50% cumulative natural duration while guaranteeing >=1 scene in both act_a and act_b
  let middleTotal = 0;
  for (let i = middleStart; i <= middleEnd; i++) middleTotal += sceneNaturalDurations[i];
  const half = middleTotal / 2;

  let bestSplit = middleStart; // last index belonging to act_a
  let bestDiff = Infinity;
  let running = 0;
  for (let i = middleStart; i < middleEnd; i++) {
    running += sceneNaturalDurations[i];
    const diff = Math.abs(running - half);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestSplit = i;
    }
  }

  for (let i = middleStart; i <= middleEnd; i++) {
    acts[i] = i <= bestSplit ? 'act_a' : 'act_b';
  }
  return acts;
}

function scaleAndQuantizeShots(
  drafts: DraftShot[],
  targetStorySec: number,
  fps: number,
  pacingWarnings: string[]
): { appliedScale: number } {
  if (!drafts.length) return { appliedScale: 1 };

  const naturalTotal = drafts.reduce((sum, d) => sum + d.naturalSec, 0);
  const rawRatio = naturalTotal > 0 ? targetStorySec / naturalTotal : 1;

  let appliedScale = rawRatio;
  let tryExactTarget = true;

  if (rawRatio > 1.5) {
    appliedScale = 1.35;
    tryExactTarget = false;
    const deficitSec = Math.max(0, targetStorySec - naturalTotal);
    const estExtraLines = Math.max(1, Math.round(deficitSec / 4));
    pacingWarnings.push(
      `Script is underwritten for target runtime: natural story script is ~${roundSec(naturalTotal)}s (${(naturalTotal / 60).toFixed(1)} min) vs ${roundSec(targetStorySec)}s (${(targetStorySec / 60).toFixed(1)} min) target. Applied gentle 1.35x pacing stretch while keeping V2V shots inside ${MIN_SHOT_SEC}–${MAX_SHOT_SEC}s; add roughly ${estExtraLines} more script lines/beats or lower targetRuntimeMin.`
    );
  } else if (rawRatio < 0.7) {
    appliedScale = 0.75;
    tryExactTarget = false;
    const excessSec = Math.max(0, naturalTotal - targetStorySec);
    pacingWarnings.push(
      `Script is overwritten for target runtime: natural story script is ~${roundSec(naturalTotal)}s (${(naturalTotal / 60).toFixed(1)} min) vs ${roundSec(targetStorySec)}s (${(targetStorySec / 60).toFixed(1)} min) target. Applied gentle 0.75x compression; trim ~${Math.round(excessSec)}s of beats or split into two episodes.`
    );
  } else if (rawRatio > 1.25) {
    pacingWarnings.push(
      `Script runs slightly lean (${roundSec(naturalTotal)}s natural vs ${roundSec(targetStorySec)}s target); expanded breathing room (Ma) by ${Math.round((rawRatio - 1) * 100)}% to hit target runtime.`
    );
  } else if (rawRatio < 0.82) {
    pacingWarnings.push(
      `Script runs dense (${roundSec(naturalTotal)}s natural vs ${roundSec(targetStorySec)}s target); tightened pacing by ${Math.round((1 - rawRatio) * 100)}% to fit target runtime.`
    );
  }

  for (const shot of drafts) {
    const maxAllowed = Math.max(MAX_SHOT_SEC, shot.unbreakableMinSec);
    const minAllowed = Math.min(maxAllowed, Math.max(MIN_SHOT_SEC, shot.unbreakableMinSec));
    shot.scaledSec = clamp(shot.naturalSec * appliedScale, minAllowed, maxAllowed);
  }

  // When natural runtime is within healthy pacing bounds, redistribute clamping residual to hit targetStorySec cleanly
  if (tryExactTarget) {
    for (let pass = 0; pass < 6; pass++) {
      const currentSum = drafts.reduce((sum, d) => sum + d.scaledSec, 0);
      const residual = targetStorySec - currentSum;
      if (Math.abs(residual) < 0.01) break;

      const adjustable = drafts.filter((d) => {
        const maxAllowed = Math.max(MAX_SHOT_SEC, d.unbreakableMinSec);
        const minAllowed = Math.min(maxAllowed, Math.max(MIN_SHOT_SEC, d.unbreakableMinSec));
        return residual > 0 ? d.scaledSec < maxAllowed - 0.001 : d.scaledSec > minAllowed + 0.001;
      });
      if (!adjustable.length) break;

      const weightSum = adjustable.reduce((sum, d) => sum + d.scaledSec, 0) || adjustable.length;
      for (const d of adjustable) {
        const maxAllowed = Math.max(MAX_SHOT_SEC, d.unbreakableMinSec);
        const minAllowed = Math.min(maxAllowed, Math.max(MIN_SHOT_SEC, d.unbreakableMinSec));
        const share = residual * (d.scaledSec / weightSum);
        d.scaledSec = clamp(d.scaledSec + share, minAllowed, maxAllowed);
      }
    }
  }

  // Quantize to exact integer frames
  const minFramesGlobal = Math.ceil(MIN_SHOT_SEC * fps);
  const maxFramesGlobal = Math.floor(MAX_SHOT_SEC * fps);

  for (const shot of drafts) {
    const minF = Math.max(minFramesGlobal, Math.ceil(shot.unbreakableMinSec * fps));
    const maxF = Math.max(maxFramesGlobal, minF);
    shot.frameCount = clamp(Math.round(shot.scaledSec * fps), minF, maxF);
  }

  // Distribute tiny frame-rounding residual so exact target story frames are hit when within bounds
  if (tryExactTarget) {
    const targetStoryFrames = Math.round(targetStorySec * fps);
    let diff = targetStoryFrames - drafts.reduce((sum, d) => sum + d.frameCount, 0);
    let safety = Math.abs(diff) + drafts.length;
    while (diff !== 0 && safety-- > 0) {
      let moved = false;
      const ordered = [...drafts].sort((a, b) => (diff > 0 ? a.frameCount - b.frameCount : b.frameCount - a.frameCount));
      for (const d of ordered) {
        if (diff === 0) break;
        const minF = Math.max(minFramesGlobal, Math.ceil(d.unbreakableMinSec * fps));
        const maxF = Math.max(maxFramesGlobal, minF);
        if (diff > 0 && d.frameCount < maxF) {
          d.frameCount += 1;
          diff -= 1;
          moved = true;
        } else if (diff < 0 && d.frameCount > minF) {
          d.frameCount -= 1;
          diff += 1;
          moved = true;
        }
      }
      if (!moved) break;
    }
  }

  return { appliedScale: Number(appliedScale.toFixed(4)) };
}

/**
 * Builds a frame-exact 22-minute anime episode shot-list, classic act pacing breakdown,
 * per-shot human-audience editing strategy blueprint, and itemized USD production budget
 * directly from the active series' Writers' Room scenes & script lines in SQLite.
 */
export function planEpisodeBudgetAndPacing(
  db: DatabaseSync,
  rawInput: EpisodePlanInput = {}
): EpisodePlanResult {
  const input = episodePlanInput.parse(rawInput);
  const story = loadStory(db);
  const board = getBoard(db);
  const pacingWarnings: string[] = [];

  // Resolve target episode and its ordered scenes
  let episodeId: string;
  let episodeTitle: string;
  let episodeOutline = '';
  let sceneSummaries: Array<{ id: string }>;

  if (input.episodeId) {
    const storyEp = story.episodes.find((ep) => ep.id === input.episodeId);
    const boardEp = board.episodes.find((ep) => ep.id === input.episodeId);
    if (!storyEp && !boardEp) {
      throw new Error(`Episode "${input.episodeId}" was not found in the active series Story.`);
    }
    episodeId = input.episodeId;
    episodeTitle = storyEp?.title ?? boardEp?.title ?? input.episodeId;
    episodeOutline = storyEp?.outline ?? '';
    sceneSummaries = boardEp?.scenes ?? [];
  } else if (story.episodes.length > 0) {
    const firstEp = story.episodes[0];
    const boardEp = board.episodes.find((ep) => ep.id === firstEp.id);
    episodeId = firstEp.id;
    episodeTitle = firstEp.title;
    episodeOutline = firstEp.outline;
    sceneSummaries = boardEp?.scenes ?? [];
  } else if (board.episodes.length > 0) {
    const firstBoardEp = board.episodes[0];
    episodeId = firstBoardEp.id;
    episodeTitle = firstBoardEp.title;
    sceneSummaries = firstBoardEp.scenes;
  } else if (board.unplaced.length > 0) {
    episodeId = 'unplaced-episode';
    episodeTitle = story.title || 'Unplaced Episode Scenes';
    episodeOutline = story.synopsis || '';
    sceneSummaries = board.unplaced;
    pacingWarnings.push('No episodes exist in the Story yet; planning unplaced scenes from the active series.');
  } else {
    throw new Error('No episodes or scenes found in the active series. Add an episode in Story and create scenes first.');
  }

  // Resolve optional director style tags
  const directorStyles: ResolvedDirectorTag[] = [];
  if (input.directorStyleIds?.length) {
    const seenDir = new Set<string>();
    for (const ref of input.directorStyleIds) {
      const style = getDirectorStyle(ref);
      if (!style) {
        pacingWarnings.push(`Unknown director style "${ref}" was ignored. Use list_director_styles for valid IDs.`);
        continue;
      }
      if (seenDir.has(style.id)) continue;
      seenDir.add(style.id);
      directorStyles.push({
        id: style.id,
        name: style.name,
        era: style.era,
        medium: style.medium,
        tags: [...style.tags],
        cadence: style.studioRecipe.cadence,
        cameraPresets: [...style.studioRecipe.cameraPresets],
        cutRhythm: style.editingAndPacing.cutRhythm,
        holdDuration: style.editingAndPacing.holdDuration,
        promptKeywords: style.promptKeywords.slice(0, 5),
      });
    }
  }

  // Load full scene details + script lines in exact story order
  const sceneDetails: SceneDetail[] = sceneSummaries.map((s) => getScene(db, s.id));
  if (!sceneDetails.length) {
    pacingWarnings.push(`Episode "${episodeTitle}" has no scenes yet. Add scenes and script lines to populate the shot-list.`);
  }

  // Compute broadcast package timing (OP + Eyecatch + ED when includeOpEd && targetRuntimeMin >= 15)
  const opEdApplied = input.includeOpEd && input.targetRuntimeMin >= 15;
  const targetRuntimeSec = roundSec(input.targetRuntimeMin * 60);
  const broadcastPackageSec = opEdApplied ? OP_DURATION_SEC + EYECATCH_DURATION_SEC + ED_DURATION_SEC : 0;
  const targetStorySec = roundSec(Math.max(10, targetRuntimeSec - broadcastPackageSec));

  // Segment every scene's script lines into V2V-sized draft shots
  const draftsByScene = new Map<string, DraftShot[]>();
  const allDrafts: DraftShot[] = [];
  const sceneNaturalDurations: number[] = [];

  for (const scene of sceneDetails) {
    const drafts = segmentSceneIntoDraftShots(scene, input.wordsPerSecond, pacingWarnings);
    draftsByScene.set(scene.id, drafts);
    allDrafts.push(...drafts);
    sceneNaturalDurations.push(drafts.reduce((sum, d) => sum + d.naturalSec, 0));
  }

  const naturalStorySec = roundSec(allDrafts.reduce((sum, d) => sum + d.naturalSec, 0));

  // Scale & quantize shots to exact integer frame counts
  const { appliedScale } = scaleAndQuantizeShots(allDrafts, targetStorySec, input.fps, pacingWarnings);

  // Assign each scene to its classic anime story act while preserving exact story order
  const sceneActs = assignScenesToStoryActs(sceneDetails, sceneNaturalDurations);
  const scenesByAct = new Map<StoryActId, SceneDetail[]>([
    ['cold_open', []],
    ['act_a', []],
    ['act_b', []],
    ['cliffhanger', []],
  ]);
  sceneDetails.forEach((scene, idx) => {
    scenesByAct.get(sceneActs[idx])!.push(scene);
  });

  // Walk the broadcast act sequence monotonically, assigning exact frame cursors
  const actOrder: AnimeActId[] = opEdApplied
    ? ['cold_open', 'op', 'act_a', 'eyecatch', 'act_b', 'cliffhanger', 'ed']
    : ['cold_open', 'act_a', 'act_b', 'cliffhanger'];

  let frameCursor = 0;
  let globalShotIndex = 0;
  const actBreakdown: PlannedAct[] = [];
  const plannedScenesById = new Map<string, PlannedScene>();

  let totalStoryFrames = 0;
  let totalShotCount = 0;
  let totalV2vSegments = 0;
  let totalDialogueLines = 0;
  let totalDialogueChars = 0;

  for (const actId of actOrder) {
    if (actId === 'op' || actId === 'eyecatch' || actId === 'ed') {
      const pkgSec = actId === 'op' ? OP_DURATION_SEC : actId === 'eyecatch' ? EYECATCH_DURATION_SEC : ED_DURATION_SEC;
      const frameCount = Math.round(pkgSec * input.fps);
      const startFrame = frameCursor;
      const endFrame = startFrame + frameCount;
      frameCursor = endFrame;
      actBreakdown.push({
        act: actId,
        label: ACT_LABELS[actId],
        isBroadcastPackage: true,
        startSec: roundSec(startFrame / input.fps),
        endSec: roundSec(endFrame / input.fps),
        durationSec: roundSec(frameCount / input.fps),
        startFrame,
        endFrame,
        frameCount,
        sceneIds: [],
        shotCount: 0,
        dialogueLineCount: 0,
        v2vSegments: 0,
      });
      continue;
    }

    const actScenes = scenesByAct.get(actId) ?? [];
    if (!actScenes.length && !opEdApplied) continue;

    const actStartFrame = frameCursor;
    let actShotCount = 0;
    let actDialogueLines = 0;
    let actV2vSegments = 0;

    for (const scene of actScenes) {
      const drafts = draftsByScene.get(scene.id) ?? [];
      const sceneStartFrame = frameCursor;
      const plannedShots: PlannedShot[] = [];

      let sceneDialogueCount = 0;
      let sceneActionCount = 0;
      let sceneSoundCount = 0;
      let sceneV2vSegments = 0;

      for (const draft of drafts) {
        globalShotIndex += 1;
        const startFrame = frameCursor;
        const frameCount = draft.frameCount;
        const endFrame = startFrame + frameCount;
        frameCursor = endFrame;

        const startSec = roundSec(startFrame / input.fps);
        const endSec = roundSec(endFrame / input.fps);
        const durationSec = roundSec(frameCount / input.fps);
        const v2vSegments = Math.max(1, Math.ceil(durationSec / MAX_SHOT_SEC));

        const dialogueLines = draft.lines.filter((l) => l.kind === 'dialogue');
        const actionLines = draft.lines.filter((l) => l.kind === 'action');
        const soundLines = draft.lines.filter((l) => l.kind === 'sound');

        const speakerIds: string[] = [];
        for (const dl of dialogueLines) {
          if (dl.characterId && !speakerIds.includes(dl.characterId)) {
            speakerIds.push(dl.characterId);
          }
        }

        const wordCount = draft.lines.reduce((sum, l) => sum + countWords(l.text), 0);
        const dialogueCharCount = dialogueLines.reduce((sum, l) => sum + l.text.trim().length, 0);
        const beatsSummary = summarizeShotBeats(draft.lines, scene.title, scene.summary);
        const shotTitle = `${scene.title} — Shot ${draft.sceneShotIndex}`;
        const hasDialogue = dialogueLines.length > 0;
        const actorCount = Math.max(speakerIds.length, hasDialogue ? 1 : scene.speakerIds.length);
        const descriptionForIntent = [
          scene.location,
          scene.summary,
          ...draft.lines.map((l) => `${l.text} ${l.direction}`.trim()),
        ]
          .filter(Boolean)
          .join(' ');

        const intent = inferShotIntent({
          title: shotTitle,
          description: descriptionForIntent,
          hasDialogue,
          actorCount,
        });
        const rec = recommendShotEditingStrategies({
          intent,
          title: shotTitle,
          description: descriptionForIntent,
          durationSec,
          hasDialogue,
          actorCount,
          maxStrategies: 3,
        });

        plannedShots.push({
          shotIndex: globalShotIndex,
          sceneShotIndex: draft.sceneShotIndex,
          title: shotTitle,
          startSec,
          endSec,
          durationSec,
          startFrame,
          endFrame,
          frameCount,
          v2vSegments,
          lineIds: draft.lines.map((l) => l.id),
          lineCount: draft.lines.length,
          dialogueLineCount: dialogueLines.length,
          actionLineCount: actionLines.length,
          soundLineCount: soundLines.length,
          speakerIds,
          wordCount,
          dialogueCharCount,
          beatsSummary,
          intent,
          humanAudienceGoal: rec.humanAudienceGoal,
          editingStrategies: rec.strategies.map(toCompactStrategy),
        });

        sceneDialogueCount += dialogueLines.length;
        sceneActionCount += actionLines.length;
        sceneSoundCount += soundLines.length;
        sceneV2vSegments += v2vSegments;

        totalStoryFrames += frameCount;
        totalShotCount += 1;
        totalV2vSegments += v2vSegments;
        totalDialogueLines += dialogueLines.length;
        totalDialogueChars += dialogueCharCount;
      }

      const sceneEndFrame = frameCursor;
      const sceneFrameCount = sceneEndFrame - sceneStartFrame;
      const sceneDurationSec = roundSec(sceneFrameCount / input.fps);

      const sceneDescription = [
        scene.location,
        scene.summary,
        ...scene.lines.map((l) => `${l.text} ${l.direction}`.trim()),
      ]
        .filter(Boolean)
        .join(' ');
      const dominantIntent = inferShotIntent({
        title: scene.title,
        description: sceneDescription,
        hasDialogue: sceneDialogueCount > 0,
        actorCount: scene.speakerIds.length,
      });
      const sceneRec = recommendShotEditingStrategies({
        intent: dominantIntent,
        title: scene.title,
        description: sceneDescription,
        durationSec: sceneDurationSec > 0 ? sceneDurationSec : undefined,
        hasDialogue: sceneDialogueCount > 0,
        actorCount: scene.speakerIds.length,
        maxStrategies: 3,
      });

      plannedScenesById.set(scene.id, {
        sceneId: scene.id,
        position: scene.position,
        title: scene.title,
        location: scene.location,
        summary: scene.summary,
        act: actId,
        startSec: roundSec(sceneStartFrame / input.fps),
        endSec: roundSec(sceneEndFrame / input.fps),
        durationSec: sceneDurationSec,
        startFrame: sceneStartFrame,
        endFrame: sceneEndFrame,
        frameCount: sceneFrameCount,
        lineCount: scene.lines.length,
        dialogueLineCount: sceneDialogueCount,
        actionLineCount: sceneActionCount,
        soundLineCount: sceneSoundCount,
        speakerIds: [...scene.speakerIds],
        shotCount: plannedShots.length,
        v2vSegments: sceneV2vSegments,
        dominantIntent,
        editingStrategies: sceneRec.strategies.map(toCompactStrategy),
        shots: plannedShots,
      });

      actShotCount += plannedShots.length;
      actDialogueLines += sceneDialogueCount;
      actV2vSegments += sceneV2vSegments;
    }

    const actEndFrame = frameCursor;
    const actFrameCount = actEndFrame - actStartFrame;
    actBreakdown.push({
      act: actId,
      label: ACT_LABELS[actId],
      isBroadcastPackage: false,
      startSec: roundSec(actStartFrame / input.fps),
      endSec: roundSec(actEndFrame / input.fps),
      durationSec: roundSec(actFrameCount / input.fps),
      startFrame: actStartFrame,
      endFrame: actEndFrame,
      frameCount: actFrameCount,
      sceneIds: actScenes.map((s) => s.id),
      shotCount: actShotCount,
      dialogueLineCount: actDialogueLines,
      v2vSegments: actV2vSegments,
    });
  }

  // Preserve exact story order for scenes[]
  const scenes: PlannedScene[] = sceneDetails.map((s) => plannedScenesById.get(s.id)!);

  const plannedStorySec = roundSec(totalStoryFrames / input.fps);
  const plannedRuntimeSec = roundSec(frameCursor / input.fps);

  // Itemized USD budget calculation (4-decimal precision)
  const ratePerSec = resolveV2vRatePerSec(input.v2vBackend, input.resolution);
  const v2vBaseUsd = roundUsd(plannedStorySec * ratePerSec);
  const v2vWithRetriesUsd = roundUsd(v2vBaseUsd * input.retryMultiplier);
  const museImage2AnchorsUsd = input.includeMuseImage2Anchors
    ? roundUsd(totalShotCount * MUSE_IMAGE_2_ANCHOR_USD * input.retryMultiplier)
    : 0;
  const voiceGenerationEstimateUsd = roundUsd(totalDialogueChars * ELEVENLABS_USD_PER_CHAR);
  const sttAuditUsd = roundUsd((plannedStorySec / 60) * FAL_SCRIBE_V2_USD_PER_MIN);
  const totalEstimatedUsd = roundUsd(
    v2vWithRetriesUsd + museImage2AnchorsUsd + voiceGenerationEstimateUsd + sttAuditUsd
  );
  const costPerMinuteUsd =
    plannedRuntimeSec > 0 ? roundUsd(totalEstimatedUsd / (plannedRuntimeSec / 60)) : 0;
  const costPerStoryMinuteUsd =
    plannedStorySec > 0 ? roundUsd(totalEstimatedUsd / (plannedStorySec / 60)) : 0;

  const budget: EpisodeBudgetBreakdown = {
    currency: 'USD',
    v2vBackend: input.v2vBackend,
    resolution: input.resolution,
    ratePerSecondUsd: ratePerSec,
    retryMultiplier: input.retryMultiplier,
    includeMuseImage2Anchors: input.includeMuseImage2Anchors,
    totalStorySec: plannedStorySec,
    totalPlannedSec: plannedRuntimeSec,
    totalShotCount,
    totalV2vSegments,
    dialogueLineCount: totalDialogueLines,
    dialogueCharCount: totalDialogueChars,
    v2vBaseUsd,
    v2vWithRetriesUsd,
    museImage2AnchorsUsd,
    voiceGenerationEstimateUsd,
    sttAuditUsd,
    totalEstimatedUsd,
    costPerMinuteUsd,
    costPerStoryMinuteUsd,
    assumptions: [
      `V2V (${input.v2vBackend} @ ${input.resolution}): $${ratePerSec}/sec × ${plannedStorySec}s story × ${input.retryMultiplier}x retry buffer.`,
      input.includeMuseImage2Anchors
        ? `Muse Image 2 first-frame 2D cel anchors: ${totalShotCount} shots × $${MUSE_IMAGE_2_ANCHOR_USD}/shot × ${input.retryMultiplier}x retry buffer.`
        : 'Muse Image 2 anchors disabled ($0.00).',
      `Voice synthesis (ElevenLabs estimate): ${totalDialogueChars} dialogue chars × $${ELEVENLABS_USD_PER_CHAR}/char.`,
      `Word-level STT dialogue cut audit (fal-scribe-v2): ${(plannedStorySec / 60).toFixed(2)} story min × $${FAL_SCRIBE_V2_USD_PER_MIN}/min.`,
      ...(opEdApplied
        ? ['Standard 90s OP + 90s ED + 8s eyecatch are amortized across the season and excluded from per-episode V2V cost.']
        : []),
    ],
  };

  const precision = buildPrecisionMeta({
    timeResolutionMs: 1000 / input.fps,
    fps: input.fps,
    uncertaintyNote:
      'All shot, scene, and act boundaries are quantized to exact integer frames at the target fps; actual dialogue durations refine once voiced takes are probed and STT-audited.',
  });

  log.info('episode.planned', {
    episodeId,
    scenes: scenes.length,
    shots: totalShotCount,
    plannedStorySec,
    plannedRuntimeSec,
    v2vBackend: input.v2vBackend,
    totalEstimatedUsd,
  });

  return {
    episode: {
      id: episodeId,
      title: episodeTitle,
      outline: episodeOutline,
      seriesId: board.seriesId,
      targetRuntimeMin: input.targetRuntimeMin,
      targetRuntimeSec,
      targetStorySec,
      naturalStorySec,
      plannedStorySec,
      plannedRuntimeSec,
      storyFrames: totalStoryFrames,
      totalFrames: frameCursor,
      fps: input.fps,
      includeOpEd: input.includeOpEd,
      opEdApplied,
      appliedPacingScale: appliedScale,
      directorStyles,
    },
    actBreakdown,
    scenes,
    pacingWarnings,
    budget,
    v2vAudioRule: V2V_AUDIO_RULE,
    precision,
  };
}
