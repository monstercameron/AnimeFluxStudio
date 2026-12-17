import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  MUSE_IMAGE_2_EDIT_COST_USD,
  estimateMuse2ShotCostUsd,
} from '../src/core/videoPricing';
import { buildPrecisionMeta, roundSec, type ToolPrecisionMeta } from './audioPrecision';
import type { AnimeFluxDB, AudioTrackRecord } from './db';
import { createLogger } from './logger';
import {
  STRICT_V2V_AUDIO_RULE,
  buildMuse2V2vPlan,
  extractFrameFromVideo,
  filterV2vVoiceStems,
  repaintFrame2dCel,
  type ExtractedFrameResult,
  type Muse2OrderedReferenceImage,
  type Muse2TimedBeat,
  type Muse2V2vPlan,
  type RepaintFrame2dCelOptions,
  type RepaintFrame2dCelResult,
} from './muse2Pipeline';
import {
  auditV2vTake,
  type AuditV2vTakeInput,
  type AuditV2vTakeResult,
  type QaIssue,
  type SafeTrimSuggestion,
} from './renderQaGate';
import { getScene } from './scenes';
import { getStyleBible } from './styleBible';
import {
  generateAnimeVideo,
  resolveShotReferenceImages,
  syncVideoRender,
} from './videoGenerator';

const log = createLogger('scene-v2v-chain');

export type SceneV2vBackendId = 'muse-video-2-v2v' | 'muse-video-2-r2v';

export const runSceneV2vChainInput = z.object({
  sceneId: z.string().min(1).describe('Scene ID from get_episode_board.'),
  masterStyleKeyframePath: z
    .string()
    .optional()
    .describe('Immutable @Image1 Episode Master Style Keyframe PNG inside exports/ or assets/.'),
  artDirectionLock: z
    .string()
    .optional()
    .describe('Locked traditional 2D cel anime art-direction block shared identically across every shot in the scene.'),
  backend: z
    .enum(['muse-video-2-v2v', 'muse-video-2-r2v'])
    .default('muse-video-2-v2v')
    .describe('Meta Muse Video 2 backend to execute across the scene ("muse-video-2-v2v" at $0.16/s or "muse-video-2-r2v" at $0.08/s).'),
  repaintFirstFrames: z
    .boolean()
    .default(true)
    .describe('Repaint each shot’s first 3D guide frame into locked 2D cel anime ($0.01/shot via Muse Image 2 Edit) before V2V.'),
  chainPrevEndFrame: z
    .boolean()
    .default(true)
    .describe('Extract previous shot’s final rendered frame (prev_end.png) and pass as @Image continuity anchor to the next shot.'),
  autoQaGate: z
    .boolean()
    .default(true)
    .describe('Automatically run audit_v2v_take after each shot render.'),
  maxRetriesPerShot: z
    .number()
    .int()
    .min(0)
    .max(2)
    .default(1)
    .describe('Max automatic retries per shot when audit_v2v_take returns "reject" (within maxBudgetUsd).'),
  maxBudgetUsd: z
    .number()
    .positive()
    .max(500)
    .default(25)
    .describe('Hard USD spend ceiling. Refuses to start if base cost exceeds cap and halts before any retry that would breach cap.'),
  shotIds: z
    .array(z.string().min(1))
    .optional()
    .describe('Optional subset of shot IDs inside this scene to run.'),
  resumeFromCheckpoint: z
    .boolean()
    .default(true)
    .describe('Skip shots already completed & approved in exports/v2v-chains/<sceneId>.checkpoint.json.'),
  dryRun: z
    .boolean()
    .default(true)
    .describe('When true (default), builds and returns the complete sequential shot plan, @Image/@Audio wiring, and exact USD budget without spending money.'),
});

export type RunSceneV2vChainInput = z.input<typeof runSceneV2vChainInput>;
export type ParsedRunSceneV2vChainInput = z.infer<typeof runSceneV2vChainInput>;

export interface PlannedVoiceStem {
  id: string;
  label: string;
  characterId: string | null;
  filePath: string;
  audioUrl: string;
  startTime: number;
  durationSec: number;
}

export interface PlannedSceneV2vShot {
  order: number;
  shotId: string;
  title: string;
  durationSec: number;
  clampedDurationSec: number;
  fps: number;
  aspectRatio: string;
  guideVideoPath: string;
  guideExistsOnDisk: boolean;
  latestCompletedTakePath: string | null;
  shotDescription: string;
  expectedDialogue: string[];
  beats: Muse2TimedBeat[];
  characterSheetPaths: Array<{ label: string; path: string }>;
  environmentRefPaths: Array<{ label: string; path: string }>;
  acceptedVoices: PlannedVoiceStem[];
  excludedNonVoiceCount: number;
  excludedOverflowCount: number;
  excludedKinds: string[];
  referenceImages: Muse2OrderedReferenceImage[];
  muse2Plan: Muse2V2vPlan;
  baseCostUsd: number;
  videoPassUsd: number;
  repaintUsd: number;
  worstCaseCostUsd: number;
  warnings: string[];
}

export interface SceneV2vChainPlan {
  sceneId: string;
  sceneTitle: string;
  backend: SceneV2vBackendId;
  shotCount: number;
  estimatedBaseUsd: number;
  estimatedWorstCaseUsd: number;
  withinBudget: boolean;
  worstCaseWithinBudget: boolean;
  maxBudgetUsd: number;
  checkpointPath: string;
  shots: PlannedSceneV2vShot[];
  v2vAudioRule: string;
  precision: ToolPrecisionMeta;
}

export interface RenderShotV2vRequest {
  shotId: string;
  backend: SceneV2vBackendId;
  prompt: string;
  guidePath: string;
  aspectRatio: string;
  durationSec: number;
  masterStyleKeyframePath?: string;
  firstFrameAnchorPath?: string;
  prevEndFramePath?: string;
  extraRefImagePaths: string[];
  referenceAudioPaths: string[];
  attempt: number;
  estimatedCostUsd: number;
}

export interface RenderShotV2vResponse {
  renderId: string;
  outputPath: string;
  outputUrl?: string | null;
  costUsd?: number;
}

export interface SceneV2vChainDeps {
  repaintFrame2dCel?: (opts: RepaintFrame2dCelOptions) => Promise<RepaintFrame2dCelResult>;
  extractFrameFromVideo?: (
    videoPath: string,
    atSec: number,
    outPngPath: string
  ) => Promise<ExtractedFrameResult>;
  renderShotV2v?: (req: RenderShotV2vRequest) => Promise<RenderShotV2vResponse>;
  auditV2vTake?: (db: DatabaseSync, input: AuditV2vTakeInput) => Promise<AuditV2vTakeResult>;
}

export interface SceneV2vShotExecutionResult {
  order: number;
  shotId: string;
  title: string;
  status: 'completed' | 'failed';
  approved: boolean;
  skippedFromCheckpoint: boolean;
  attempts: number;
  retried: boolean;
  retryBlockedByBudget: boolean;
  renderId: string | null;
  outputPath: string | null;
  outputUrl: string | null;
  firstFrameAnchorPath: string | null;
  prevEndFramePath: string | null;
  referenceImagePaths: string[];
  referenceAudioPaths: string[];
  excludedNonVoiceCount: number;
  qaVerdict: 'pass' | 'warn' | 'reject' | 'skipped';
  qaScore: number | null;
  qaIssues: QaIssue[];
  safeTrimSuggestion: SafeTrimSuggestion | null;
  spentUsd: number;
  error?: string;
}

export interface SceneV2vCheckpointShot {
  shotId: string;
  title: string;
  status: 'completed' | 'failed';
  approved: boolean;
  qaVerdict: 'pass' | 'warn' | 'reject' | 'skipped';
  renderId: string | null;
  outputPath: string | null;
  outputUrl: string | null;
  firstFrameAnchorPath: string | null;
  prevEndFramePath: string | null;
  attempts: number;
  spentUsd: number;
  qaScore: number | null;
  qaIssues: QaIssue[];
  error?: string;
  updatedAt: string;
}

export interface SceneV2vCheckpoint {
  version: 1;
  sceneId: string;
  sceneTitle: string;
  backend: SceneV2vBackendId;
  masterStyleKeyframePath: string | null;
  artDirectionLock: string | null;
  updatedAt: string;
  totalSpentUsd: number;
  shots: Record<string, SceneV2vCheckpointShot>;
}

export interface SceneV2vDryRunResult extends SceneV2vChainPlan {
  executed: false;
  spentUsd: 0;
}

export interface SceneV2vExecutedResult {
  executed: true;
  sceneId: string;
  sceneTitle: string;
  backend: SceneV2vBackendId;
  completedShots: number;
  failedShots: number;
  skippedFromCheckpoint: number;
  spentUsd: number;
  maxBudgetUsd: number;
  checkpointPath: string;
  v2vAudioRule: string;
  results: SceneV2vShotExecutionResult[];
  precision: ToolPrecisionMeta;
}

export type RunSceneV2vChainResult = SceneV2vDryRunResult | SceneV2vExecutedResult;

const roundUsd = (value: number): number => Number(value.toFixed(4));

export function sanitizeChainSlug(id: string, fallback = 'scene'): string {
  return id.replace(/[^a-z0-9_-]+/gi, '_').replace(/^_+|_+$/g, '') || fallback;
}

export function getV2vChainsDir(): string {
  return path.resolve(process.cwd(), 'exports', 'v2v-chains');
}

export function getSceneV2vCheckpointPath(sceneId: string): { absPath: string; relativePath: string } {
  const safeSceneId = sanitizeChainSlug(sceneId, 'scene');
  const absPath = path.join(getV2vChainsDir(), `${safeSceneId}.checkpoint.json`);
  const relativePath = `exports/v2v-chains/${safeSceneId}.checkpoint.json`;
  return { absPath, relativePath };
}

function toStudioRelPosix(filePath: string): string {
  const trimmed = filePath.trim();
  if (!trimmed) return '';
  if (!path.isAbsolute(trimmed)) {
    return trimmed.replace(/\\/g, '/').replace(/^\/+/, '');
  }
  const rel = path.relative(process.cwd(), trimmed);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return rel.replace(/\\/g, '/');
  }
  return trimmed;
}

function resolveGuidePath(
  shotId: string,
  renders: ReturnType<AnimeFluxDB['listVideoRenders']>
): { guideVideoPath: string; existsOnDisk: boolean } {
  const safeShot = sanitizeChainSlug(shotId, 'shot');

  // Prefer an existing guidePath from recorded renders (newest first)
  for (const r of renders) {
    if (r.guidePath && r.guidePath.trim()) {
      const candidate = r.guidePath.trim();
      if (fs.existsSync(candidate) || fs.existsSync(path.resolve(process.cwd(), candidate))) {
        return { guideVideoPath: toStudioRelPosix(candidate), existsOnDisk: true };
      }
    }
  }

  // Check standard screening guide filenames under exports/<safeShot>/
  const candidates = [
    path.join('exports', safeShot, 'guide.mp4'),
    path.join('exports', safeShot, 'screening.mp4'),
  ];
  for (const rel of candidates) {
    if (fs.existsSync(path.resolve(process.cwd(), rel))) {
      return { guideVideoPath: rel.replace(/\\/g, '/'), existsOnDisk: true };
    }
  }

  // Fallback to recorded guidePath (even if not yet on disk) or conventional path
  const firstRecorded = renders.find((r) => r.guidePath && r.guidePath.trim());
  if (firstRecorded) {
    return { guideVideoPath: toStudioRelPosix(firstRecorded.guidePath), existsOnDisk: false };
  }

  return { guideVideoPath: `exports/${safeShot}/guide.mp4`, existsOnDisk: false };
}

function buildShotDescription(opts: {
  sceneTitle: string;
  sceneLocation: string;
  sceneSummary: string;
  shotTitle: string;
  environmentName?: string;
  actionLines: string[];
  actorNames: string[];
}): string {
  const parts: string[] = [];
  parts.push(`${opts.shotTitle} (Scene: ${opts.sceneTitle})`);
  const loc = opts.environmentName?.trim() || opts.sceneLocation?.trim();
  if (loc) parts.push(`Setting: ${loc}`);
  if (opts.actorNames.length > 0) parts.push(`Characters in frame: ${opts.actorNames.join(', ')}`);
  if (opts.actionLines.length > 0) {
    parts.push(opts.actionLines.join(' '));
  } else if (opts.sceneSummary.trim()) {
    parts.push(opts.sceneSummary.trim());
  }
  return parts.join('. ');
}

function buildTimedBeatsFromVoices(voices: readonly AudioTrackRecord[]): Muse2TimedBeat[] {
  return voices.map((v) => {
    const startSec = roundSec(Math.max(0, Number.isFinite(v.startTime) ? v.startTime : 0));
    const dur = Number.isFinite(v.durationSec) && v.durationSec > 0 ? v.durationSec : 2;
    const endSec = roundSec(startSec + dur);
    return {
      startSec,
      endSec,
      action: v.characterId ? `${v.characterId} delivers dialogue (${v.label})` : `Dialogue (${v.label})`,
      speaker: v.characterId ?? undefined,
      dialogue: v.textOrPrompt?.trim() || undefined,
    };
  });
}

function readCheckpoint(absPath: string): SceneV2vCheckpoint | null {
  if (!fs.existsSync(absPath)) return null;
  try {
    const raw = fs.readFileSync(absPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<SceneV2vCheckpoint>;
    if (parsed && parsed.version === 1 && parsed.shots && typeof parsed.shots === 'object') {
      return parsed as SceneV2vCheckpoint;
    }
  } catch (err) {
    log.warn('checkpoint.read_failed', { absPath }, err);
  }
  return null;
}

function writeCheckpoint(absPath: string, checkpoint: SceneV2vCheckpoint): void {
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, `${JSON.stringify(checkpoint, null, 2)}\n`, 'utf8');
}

function buildQaRetryFixHints(qa: AuditV2vTakeResult, nextAttempt: number): string {
  const hints: string[] = [];
  const seen = new Set<string>();
  for (const issue of qa.issues) {
    const raw = issue.fixHint?.trim() || issue.message?.trim();
    if (!raw || seen.has(raw)) continue;
    seen.add(raw);
    hints.push(`[${issue.category}] ${raw}`);
  }
  if (hints.length === 0) {
    return `QA RETRY CORRECTIONS (Attempt ${nextAttempt}): Eliminate visual/audio defects, preserve strict 2D cel anime linework and palette from @Image1, and maintain clean dialogue audio.`;
  }
  return `QA RETRY CORRECTIONS (Attempt ${nextAttempt}, previous score ${qa.overallScore}/100): ${hints.join(' | ')}`;
}

async function defaultRenderShotV2v(
  db: AnimeFluxDB,
  req: RenderShotV2vRequest
): Promise<RenderShotV2vResponse> {
  const initial = await generateAnimeVideo(db, {
    shotId: req.shotId,
    backend: req.backend,
    prompt: req.prompt,
    guidePath: req.guidePath,
    aspectRatio: req.aspectRatio,
    durationSec: req.durationSec,
    resolution: '720p',
    generateAudio: true,
    extraRefImagePaths: req.extraRefImagePaths,
    referenceAudioPaths: req.referenceAudioPaths,
  });

  if (initial.status === 'completed' && initial.outputPath) {
    return {
      renderId: initial.id,
      outputPath: initial.outputPath,
      outputUrl: initial.outputUrl,
      costUsd: initial.actualCostUsd ?? initial.estimatedCostUsd,
    };
  }
  if (initial.status === 'failed') {
    throw new Error(`V2V render ${initial.id} failed immediately for shot ${req.shotId}.`);
  }

  const deadline = Date.now() + 660_000;
  let polls = 0;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2500));
    polls += 1;
    let current = db.listVideoRenders(req.shotId).find((r) => r.id === initial.id);
    if (current && current.status === 'running' && polls % 6 === 0) {
      try {
        const synced = await syncVideoRender(db, { shotId: req.shotId, renderId: initial.id });
        current = synced.render;
      } catch {
        // Transient sync error; background poller continues
      }
    }
    if (current?.status === 'completed' && current.outputPath) {
      return {
        renderId: current.id,
        outputPath: current.outputPath,
        outputUrl: current.outputUrl,
        costUsd: current.actualCostUsd ?? current.estimatedCostUsd,
      };
    }
    if (current?.status === 'failed') {
      throw new Error(`V2V render ${initial.id} failed for shot ${req.shotId}.`);
    }
  }

  throw new Error(`Timed out waiting for V2V render ${initial.id} (shot ${req.shotId}) to complete.`);
}

/**
 * Pure planner (no money spent, no files written) that compiles the complete sequential V2V
 * execution plan for a scene:
 * - Resolves every shot in story order (or filtered `shotIds` subset)
 * - Strictly filters audio tracks through `filterV2vVoiceStems` (ONLY `kind === 'dialogue'`, max 5)
 * - Collects expected scripted dialogue lines per shot for post-render STT QA
 * - Plans `@Image1` Master Style Keyframe, `@Image2` `$0.01` 2D Cel First-Frame Anchor,
 *   `@Image3` `prev_end.png` continuity chaining, character sheets, and environment refs
 * - Computes exact base and worst-case USD spend and checks against `maxBudgetUsd`
 */
export function planSceneV2vChain(
  db: AnimeFluxDB,
  rawInput: RunSceneV2vChainInput
): SceneV2vChainPlan {
  const input = runSceneV2vChainInput.parse(rawInput);
  const scene = getScene(db.raw, input.sceneId);
  const safeSceneId = sanitizeChainSlug(scene.id, 'scene');
  const checkpoint = getSceneV2vCheckpointPath(scene.id);

  let selectedSceneShots = [...scene.shots];
  if (input.shotIds && input.shotIds.length > 0) {
    const requestedSet = new Set(input.shotIds);
    const sceneShotIds = new Set(scene.shots.map((s) => s.id));
    const unknown = input.shotIds.filter((id) => !sceneShotIds.has(id));
    if (unknown.length > 0) {
      throw new Error(
        `Shot ID(s) not found in scene "${scene.title}" (${scene.id}): ${unknown.join(', ')}. Available shots: ${scene.shots.map((s) => s.id).join(', ') || '(none)'}.`
      );
    }
    selectedSceneShots = scene.shots.filter((s) => requestedSet.has(s.id));
  }

  if (selectedSceneShots.length === 0) {
    throw new Error(`Scene "${scene.title}" (${scene.id}) has no shots to render.`);
  }

  const firstSceneShotId = scene.shots[0]?.id ?? null;
  const styleBible = getStyleBible(db.raw, scene.episodeId ?? undefined);
  const masterStyleKeyframePath = input.masterStyleKeyframePath?.trim()
    ? toStudioRelPosix(input.masterStyleKeyframePath)
    : styleBible.masterKeyframePath
      ? toStudioRelPosix(styleBible.masterKeyframePath)
      : undefined;
  const effectiveArtDirectionLock = input.artDirectionLock?.trim() || styleBible.artDirectionPrompt || undefined;

  const shots: PlannedSceneV2vShot[] = [];
  let estimatedBaseUsd = 0;
  let estimatedWorstCaseUsd = 0;
  let sceneFps = 24;

  for (let idx = 0; idx < selectedSceneShots.length; idx++) {
    const sceneShot = selectedSceneShots[idx];
    const shotState = db.loadShot(sceneShot.id);
    const audioTracks = db.listAudioTracks(sceneShot.id);
    const renders = db.listVideoRenders(sceneShot.id);

    const fps =
      shotState?.fps && Number.isFinite(shotState.fps) && shotState.fps > 0 ? shotState.fps : 24;
    if (idx === 0) sceneFps = fps;
    const durationSec =
      shotState?.duration && Number.isFinite(shotState.duration) && shotState.duration > 0
        ? shotState.duration
        : sceneShot.duration;
    const aspectRatio = shotState?.aspectRatio || '16:9';

    // Strict voices-only V2V audio rule: ONLY kind === 'dialogue' (NEVER music or sfx)
    const filteredAudio = filterV2vVoiceStems(audioTracks);
    const acceptedVoices: PlannedVoiceStem[] = filteredAudio.acceptedVoices.map((v) => ({
      id: v.id,
      label: v.label,
      characterId: v.characterId,
      filePath: toStudioRelPosix(v.filePath || v.audioUrl || ''),
      audioUrl: v.audioUrl,
      startTime: roundSec(v.startTime),
      durationSec: roundSec(v.durationSec),
    }));

    // Collect expected dialogue lines & action lines belonging to this shot
    const isFirstSceneShot = sceneShot.id === firstSceneShotId;
    const shotLines = scene.lines.filter(
      (line) => line.shotId === sceneShot.id || (line.shotId === null && isFirstSceneShot)
    );
    const expectedDialogue = shotLines
      .filter((line) => line.kind === 'dialogue')
      .map((line) => line.text.trim())
      .filter(Boolean);
    const actionLines = shotLines
      .filter((line) => line.kind === 'action')
      .map((line) => line.text.trim())
      .filter(Boolean);

    // Resolve shot character sheets & environment references on disk
    const resolvedRefs = resolveShotReferenceImages(db, sceneShot.id);
    const characterSheetPaths = resolvedRefs
      .filter((r) => r.kind === 'character')
      .map((r) => ({ label: r.label, path: toStudioRelPosix(r.filePath) }));
    const environmentRefPaths = resolvedRefs
      .filter((r) => r.kind === 'environment' || r.kind === 'background')
      .map((r) => ({ label: r.label, path: toStudioRelPosix(r.filePath) }));

    const { guideVideoPath, existsOnDisk: guideExistsOnDisk } = resolveGuidePath(sceneShot.id, renders);
    const latestCompletedTake = renders.find((r) => r.status === 'completed' && r.outputPath);
    const latestCompletedTakePath = latestCompletedTake?.outputPath
      ? toStudioRelPosix(latestCompletedTake.outputPath)
      : null;

    const safeShotId = sanitizeChainSlug(sceneShot.id, `shot_${idx + 1}`);
    const plannedAnchorPath = input.repaintFirstFrames
      ? `exports/muse2-anchors/${safeShotId}_2d_cel_anchor.png`
      : undefined;
    const prevSafeShotId =
      idx > 0 ? sanitizeChainSlug(selectedSceneShots[idx - 1].id, `shot_${idx}`) : null;
    const plannedPrevEndPath =
      input.chainPrevEndFrame && prevSafeShotId
        ? `exports/v2v-chains/${safeSceneId}/${prevSafeShotId}_prev_end.png`
        : undefined;

    const shotDescription = buildShotDescription({
      sceneTitle: scene.title,
      sceneLocation: scene.location,
      sceneSummary: scene.summary,
      shotTitle: shotState?.title || sceneShot.title,
      environmentName: shotState?.environmentName,
      actionLines,
      actorNames: (shotState?.actors ?? []).map((a) => a.character.name),
    });
    const beats = buildTimedBeatsFromVoices(filteredAudio.acceptedVoices);

    const muse2Plan = buildMuse2V2vPlan({
      shotId: sceneShot.id,
      backend: input.backend,
      guideVideoPath,
      masterStyleKeyframePath,
      firstFrameAnchorPath: plannedAnchorPath,
      prevEndFramePath: plannedPrevEndPath,
      characterSheetPaths,
      environmentRefPaths,
      audioTracks,
      shotDescription,
      beats,
      artDirection: effectiveArtDirectionLock,
      durationSec,
      aspectRatio,
      fps,
      repaintFirstFrame: input.repaintFirstFrames,
      retries: 0,
    });

    const baseCostUsd = muse2Plan.costEstimate.totalUsd;
    const videoPassUsd = muse2Plan.costEstimate.videoPassUsd;
    const repaintUsd = muse2Plan.costEstimate.repaintUsd;
    const worstCaseCostUsd = estimateMuse2ShotCostUsd(muse2Plan.durationSec, {
      backend: input.backend,
      repaintFirstFrame: input.repaintFirstFrames,
      retries: input.autoQaGate ? input.maxRetriesPerShot : 0,
    });

    estimatedBaseUsd = roundUsd(estimatedBaseUsd + baseCostUsd);
    estimatedWorstCaseUsd = roundUsd(estimatedWorstCaseUsd + worstCaseCostUsd);

    const warnings = [...muse2Plan.warnings];
    if (!guideExistsOnDisk) {
      warnings.push(
        `3D pre-vis guide video not yet present at "${guideVideoPath}"; export the screening MP4 before running live V2V.`
      );
    }

    shots.push({
      order: idx + 1,
      shotId: sceneShot.id,
      title: shotState?.title || sceneShot.title,
      durationSec: roundSec(durationSec),
      clampedDurationSec: muse2Plan.durationSec,
      fps,
      aspectRatio,
      guideVideoPath,
      guideExistsOnDisk,
      latestCompletedTakePath,
      shotDescription,
      expectedDialogue,
      beats,
      characterSheetPaths,
      environmentRefPaths,
      acceptedVoices,
      excludedNonVoiceCount: filteredAudio.excludedNonVoiceCount,
      excludedOverflowCount: filteredAudio.excludedOverflowCount,
      excludedKinds: filteredAudio.excludedKinds,
      referenceImages: muse2Plan.referenceImages,
      muse2Plan,
      baseCostUsd,
      videoPassUsd,
      repaintUsd,
      worstCaseCostUsd,
      warnings,
    });
  }

  const precision = buildPrecisionMeta({
    timeResolutionMs: 1000 / sceneFps,
    fps: sceneFps,
    uncertaintyNote: `Sequential Meta Muse Video 2 chain (${input.backend}) across ${shots.length} shot(s) at ${sceneFps} fps (${(1000 / sceneFps).toFixed(2)} ms/frame); prev_end.png extraction seeks -0.0800s from EOF (0.1 ms precision); USD pricing exact to $0.0001.`,
  });

  return {
    sceneId: scene.id,
    sceneTitle: scene.title,
    backend: input.backend,
    shotCount: shots.length,
    estimatedBaseUsd,
    estimatedWorstCaseUsd,
    withinBudget: estimatedBaseUsd <= input.maxBudgetUsd,
    worstCaseWithinBudget: estimatedWorstCaseUsd <= input.maxBudgetUsd,
    maxBudgetUsd: input.maxBudgetUsd,
    checkpointPath: checkpoint.relativePath,
    shots,
    v2vAudioRule: STRICT_V2V_AUDIO_RULE,
    precision,
  };
}

/**
 * Budget-Capped Sequential V2V Scene Runner:
 * - Defaults to `dryRun: true` (zero spend, returns complete sequential plan + USD budget)
 * - Enforces hard `maxBudgetUsd` ceiling before starting AND before every repaint / V2V / retry pass
 * - Strictly executes shots sequentially in story order:
 *   1. Optional `$0.01` 2D cel first-frame repaint (`repaintFrame2dCel`)
 *   2. Optional `prev_end.png` frame extraction at `-0.08s` from previous shot's output MP4
 *   3. Voices-only V2V render (`muse-video-2-v2v` or `muse-video-2-r2v`)
 *   4. Optional automated QA gate (`auditV2vTake`) with prompt-patched retry on `'reject'` within budget
 *   5. Checkpoint persistence after every shot for crash-safe resume
 */
export async function runSceneV2vChain(
  db: AnimeFluxDB,
  rawInput: RunSceneV2vChainInput,
  deps: SceneV2vChainDeps = {}
): Promise<RunSceneV2vChainResult> {
  const input = runSceneV2vChainInput.parse(rawInput);
  const plan = planSceneV2vChain(db, input);

  if (input.dryRun) {
    return {
      executed: false,
      spentUsd: 0,
      ...plan,
    };
  }

  // Hard pre-flight budget ceiling BEFORE spending a single cent
  if (plan.estimatedBaseUsd > input.maxBudgetUsd) {
    throw new Error(
      `Budget cap exceeded before start: base scene V2V cost $${plan.estimatedBaseUsd.toFixed(2)} (${plan.shotCount} shot(s) on ${input.backend}) exceeds maxBudgetUsd $${input.maxBudgetUsd.toFixed(2)}. Increase maxBudgetUsd, switch backend to "muse-video-2-r2v" ($0.08/s), or pass a smaller shotIds subset.`
    );
  }

  const repaintFn = deps.repaintFrame2dCel ?? repaintFrame2dCel;
  const extractFrameFn = deps.extractFrameFromVideo ?? extractFrameFromVideo;
  const renderFn = deps.renderShotV2v ?? ((req) => defaultRenderShotV2v(db, req));
  const auditFn = deps.auditV2vTake ?? auditV2vTake;

  const safeSceneId = sanitizeChainSlug(plan.sceneId, 'scene');
  const checkpointPaths = getSceneV2vCheckpointPath(plan.sceneId);
  const existingCheckpoint = input.resumeFromCheckpoint
    ? readCheckpoint(checkpointPaths.absPath)
    : null;

  const checkpoint: SceneV2vCheckpoint = existingCheckpoint ?? {
    version: 1,
    sceneId: plan.sceneId,
    sceneTitle: plan.sceneTitle,
    backend: input.backend,
    masterStyleKeyframePath: input.masterStyleKeyframePath?.trim()
      ? toStudioRelPosix(input.masterStyleKeyframePath)
      : null,
    artDirectionLock: input.artDirectionLock?.trim() || null,
    updatedAt: new Date().toISOString(),
    totalSpentUsd: 0,
    shots: {},
  };

  let spentUsd = 0;
  let completedShots = 0;
  let failedShots = 0;
  let skippedFromCheckpoint = 0;
  let previousOutputPath: string | null = null;
  const results: SceneV2vShotExecutionResult[] = [];

  log.info('chain.started', {
    sceneId: plan.sceneId,
    shotCount: plan.shotCount,
    backend: input.backend,
    estimatedBaseUsd: plan.estimatedBaseUsd,
    maxBudgetUsd: input.maxBudgetUsd,
    resumeFromCheckpoint: input.resumeFromCheckpoint,
  });

  for (let idx = 0; idx < plan.shots.length; idx++) {
    const shotPlan = plan.shots[idx];
    const existingShot = input.resumeFromCheckpoint ? checkpoint.shots[shotPlan.shotId] : undefined;

    if (
      existingShot &&
      existingShot.status === 'completed' &&
      existingShot.approved &&
      existingShot.outputPath
    ) {
      skippedFromCheckpoint += 1;
      completedShots += 1;
      previousOutputPath = existingShot.outputPath;
      results.push({
        order: shotPlan.order,
        shotId: shotPlan.shotId,
        title: shotPlan.title,
        status: 'completed',
        approved: true,
        skippedFromCheckpoint: true,
        attempts: existingShot.attempts,
        retried: existingShot.attempts > 1,
        retryBlockedByBudget: false,
        renderId: existingShot.renderId,
        outputPath: existingShot.outputPath,
        outputUrl: existingShot.outputUrl,
        firstFrameAnchorPath: existingShot.firstFrameAnchorPath,
        prevEndFramePath: existingShot.prevEndFramePath,
        referenceImagePaths: shotPlan.referenceImages.map((r) => r.path),
        referenceAudioPaths: shotPlan.acceptedVoices.map((v) => v.filePath).filter(Boolean),
        excludedNonVoiceCount: shotPlan.excludedNonVoiceCount,
        qaVerdict: existingShot.qaVerdict,
        qaScore: existingShot.qaScore,
        qaIssues: existingShot.qaIssues ?? [],
        safeTrimSuggestion: null,
        spentUsd: 0,
      });
      continue;
    }

    let shotSpentUsd = 0;
    let firstFrameAnchorPath: string | undefined;
    let prevEndFramePath: string | undefined;
    let renderId: string | null = null;
    let outputPath: string | null = null;
    let outputUrl: string | null = null;
    let qaVerdict: SceneV2vShotExecutionResult['qaVerdict'] = 'skipped';
    let qaScore: number | null = null;
    let qaIssues: QaIssue[] = [];
    let safeTrimSuggestion: SafeTrimSuggestion | null = null;
    let approved = false;
    let attempts = 0;
    let retryBlockedByBudget = false;
    let errorMessage: string | undefined;
    let runtimeRefImagePaths: string[] = [];
    let runtimeRefAudioPaths: string[] = [];

    try {
      // Step 1: Optional $0.01 2D cel first-frame anchor repaint (Muse Image 2 Edit)
      if (input.repaintFirstFrames) {
        if (roundUsd(spentUsd + MUSE_IMAGE_2_EDIT_COST_USD) > input.maxBudgetUsd) {
          throw new Error(
            `Budget cap reached before repainting shot ${shotPlan.shotId}: spent $${spentUsd.toFixed(4)} + $${MUSE_IMAGE_2_EDIT_COST_USD.toFixed(2)} > maxBudgetUsd $${input.maxBudgetUsd.toFixed(2)}.`
          );
        }
        const repaintRes = await repaintFn({
          guideVideoPath: shotPlan.guideVideoPath,
          atSec: 0,
          masterStyleKeyframePath: input.masterStyleKeyframePath?.trim() || undefined,
          characterSheetPaths: shotPlan.characterSheetPaths.map((c) => c.path),
          shotDescription: shotPlan.shotDescription,
          stylePrompt: input.artDirectionLock?.trim() || undefined,
          aspectRatio: shotPlan.aspectRatio,
          shotId: shotPlan.shotId,
        });
        firstFrameAnchorPath = toStudioRelPosix(repaintRes.relativePath || repaintRes.path);
        const repaintCost =
          typeof repaintRes.costUsd === 'number' && Number.isFinite(repaintRes.costUsd)
            ? repaintRes.costUsd
            : MUSE_IMAGE_2_EDIT_COST_USD;
        shotSpentUsd = roundUsd(shotSpentUsd + repaintCost);
        spentUsd = roundUsd(spentUsd + repaintCost);
      }

      // Step 2: Optional prev_end.png extraction from previous shot's rendered MP4 at -0.08s
      if (input.chainPrevEndFrame && previousOutputPath) {
        const prevShotSlug = sanitizeChainSlug(
          idx > 0 ? plan.shots[idx - 1].shotId : `shot_${idx}`,
          `shot_${idx}`
        );
        const prevEndOutAbs = path.join(
          getV2vChainsDir(),
          safeSceneId,
          `${prevShotSlug}_prev_end.png`
        );
        const extracted = await extractFrameFn(previousOutputPath, -0.08, prevEndOutAbs);
        prevEndFramePath = toStudioRelPosix(extracted.outPngPath);
      }

      // Step 3: Compile runtime Muse 2 V2V plan with actual repainted anchor + extracted prev_end.png
      const rawAudioTracks = db.listAudioTracks(shotPlan.shotId);
      const runtimeStyleBible = getStyleBible(db.raw);
      const runtimeMasterPath = input.masterStyleKeyframePath?.trim()
        ? toStudioRelPosix(input.masterStyleKeyframePath)
        : runtimeStyleBible.masterKeyframePath
          ? toStudioRelPosix(runtimeStyleBible.masterKeyframePath)
          : undefined;
      const runtimePlan = buildMuse2V2vPlan({
        shotId: shotPlan.shotId,
        backend: input.backend,
        guideVideoPath: shotPlan.guideVideoPath,
        masterStyleKeyframePath: runtimeMasterPath,
        firstFrameAnchorPath,
        prevEndFramePath,
        characterSheetPaths: shotPlan.characterSheetPaths,
        environmentRefPaths: shotPlan.environmentRefPaths,
        audioTracks: rawAudioTracks,
        shotDescription: shotPlan.shotDescription,
        beats: shotPlan.beats,
        artDirection: input.artDirectionLock?.trim() || runtimeStyleBible.artDirectionPrompt || undefined,
        durationSec: shotPlan.durationSec,
        aspectRatio: shotPlan.aspectRatio,
        fps: shotPlan.fps,
        repaintFirstFrame: input.repaintFirstFrames,
        retries: 0,
      });

      runtimeRefImagePaths = runtimePlan.referenceImages.map((r) => r.path);
      runtimeRefAudioPaths = runtimePlan.audioPolicy.acceptedVoices
        .map((v) => v.source)
        .filter(Boolean);
      const shotV2vCost = runtimePlan.costEstimate.videoPassUsd;

      // Step 4: Render V2V + Auto QA Gate + Budget-Capped Retry Loop
      const maxAttempts = 1 + (input.autoQaGate ? input.maxRetriesPerShot : 0);
      let currentPrompt = runtimePlan.prompt;

      while (attempts < maxAttempts) {
        if (roundUsd(spentUsd + shotV2vCost) > input.maxBudgetUsd) {
          if (attempts === 0) {
            throw new Error(
              `Budget cap reached before rendering shot ${shotPlan.shotId}: spent $${spentUsd.toFixed(4)} + $${shotV2vCost.toFixed(4)} > maxBudgetUsd $${input.maxBudgetUsd.toFixed(2)}.`
            );
          }
          retryBlockedByBudget = true;
          log.warn('chain.retry_blocked_budget', {
            sceneId: plan.sceneId,
            shotId: shotPlan.shotId,
            spentUsd,
            shotV2vCost,
            maxBudgetUsd: input.maxBudgetUsd,
          });
          break;
        }

        attempts += 1;
        const renderRes = await renderFn({
          shotId: shotPlan.shotId,
          backend: input.backend,
          prompt: currentPrompt,
          guidePath: shotPlan.guideVideoPath,
          aspectRatio: shotPlan.aspectRatio,
          durationSec: runtimePlan.durationSec,
          masterStyleKeyframePath: input.masterStyleKeyframePath?.trim()
            ? toStudioRelPosix(input.masterStyleKeyframePath)
            : undefined,
          firstFrameAnchorPath,
          prevEndFramePath,
          extraRefImagePaths: runtimeRefImagePaths,
          referenceAudioPaths: runtimeRefAudioPaths,
          attempt: attempts,
          estimatedCostUsd: shotV2vCost,
        });

        const passCost =
          typeof renderRes.costUsd === 'number' && Number.isFinite(renderRes.costUsd)
            ? renderRes.costUsd
            : shotV2vCost;
        shotSpentUsd = roundUsd(shotSpentUsd + passCost);
        spentUsd = roundUsd(spentUsd + passCost);
        renderId = renderRes.renderId;
        outputPath = toStudioRelPosix(renderRes.outputPath);
        outputUrl = renderRes.outputUrl ?? null;

        if (!input.autoQaGate) {
          qaVerdict = 'skipped';
          approved = true;
          break;
        }

        const qaRes = await auditFn(db.raw, {
          path: outputPath,
          expectedDialogue:
            shotPlan.expectedDialogue.length > 0 ? shotPlan.expectedDialogue : undefined,
          masterStyleKeyframePath: input.masterStyleKeyframePath?.trim()
            ? toStudioRelPosix(input.masterStyleKeyframePath)
            : undefined,
        });

        qaVerdict = qaRes.verdict;
        qaScore = qaRes.overallScore;
        qaIssues = qaRes.issues;
        safeTrimSuggestion = qaRes.safeTrimSuggestion;

        if (qaRes.verdict !== 'reject') {
          approved = true;
          break;
        }

        if (attempts < maxAttempts) {
          const fixHints = buildQaRetryFixHints(qaRes, attempts + 1);
          currentPrompt = `${runtimePlan.prompt}\n\n${fixHints}`;
          log.info('chain.shot_retrying', {
            sceneId: plan.sceneId,
            shotId: shotPlan.shotId,
            nextAttempt: attempts + 1,
            previousScore: qaRes.overallScore,
          });
        }
      }
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : String(err);
      approved = false;
      log.error('chain.shot_failed', err, {
        sceneId: plan.sceneId,
        shotId: shotPlan.shotId,
        spentUsd,
      });
    }

    const status: 'completed' | 'failed' = approved && outputPath ? 'completed' : 'failed';
    if (status === 'completed') {
      completedShots += 1;
    } else {
      failedShots += 1;
    }

    if (outputPath) {
      previousOutputPath = outputPath;
    }

    const shotResult: SceneV2vShotExecutionResult = {
      order: shotPlan.order,
      shotId: shotPlan.shotId,
      title: shotPlan.title,
      status,
      approved,
      skippedFromCheckpoint: false,
      attempts,
      retried: attempts > 1,
      retryBlockedByBudget,
      renderId,
      outputPath,
      outputUrl,
      firstFrameAnchorPath: firstFrameAnchorPath ?? null,
      prevEndFramePath: prevEndFramePath ?? null,
      referenceImagePaths: runtimeRefImagePaths,
      referenceAudioPaths: runtimeRefAudioPaths,
      excludedNonVoiceCount: shotPlan.excludedNonVoiceCount,
      qaVerdict,
      qaScore,
      qaIssues,
      safeTrimSuggestion,
      spentUsd: shotSpentUsd,
      ...(errorMessage ? { error: errorMessage } : {}),
    };
    results.push(shotResult);

    // Step 5: Persist checkpoint JSON immediately after every shot
    checkpoint.shots[shotPlan.shotId] = {
      shotId: shotPlan.shotId,
      title: shotPlan.title,
      status,
      approved,
      qaVerdict,
      renderId,
      outputPath,
      outputUrl,
      firstFrameAnchorPath: firstFrameAnchorPath ?? null,
      prevEndFramePath: prevEndFramePath ?? null,
      attempts,
      spentUsd: shotSpentUsd,
      qaScore,
      qaIssues,
      ...(errorMessage ? { error: errorMessage } : {}),
      updatedAt: new Date().toISOString(),
    };
    checkpoint.totalSpentUsd = roundUsd(
      Object.values(checkpoint.shots).reduce((sum, s) => sum + (s.spentUsd || 0), 0)
    );
    checkpoint.updatedAt = new Date().toISOString();
    writeCheckpoint(checkpointPaths.absPath, checkpoint);
  }

  log.info('chain.finished', {
    sceneId: plan.sceneId,
    completedShots,
    failedShots,
    skippedFromCheckpoint,
    spentUsd,
    maxBudgetUsd: input.maxBudgetUsd,
    checkpointPath: checkpointPaths.relativePath,
  });

  return {
    executed: true,
    sceneId: plan.sceneId,
    sceneTitle: plan.sceneTitle,
    backend: input.backend,
    completedShots,
    failedShots,
    skippedFromCheckpoint,
    spentUsd,
    maxBudgetUsd: input.maxBudgetUsd,
    checkpointPath: checkpointPaths.relativePath,
    v2vAudioRule: STRICT_V2V_AUDIO_RULE,
    results,
    precision: plan.precision,
  };
}
