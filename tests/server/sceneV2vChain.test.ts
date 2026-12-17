import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, describe, it } from 'node:test';

// Redirect database, settings, and logs to a throw-away folder BEFORE any server module loads.
const ENV_TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-v2v-chain-env-'));
const ENV_DATA = path.join(ENV_TMP, 'data');
fs.mkdirSync(ENV_DATA, { recursive: true });
process.env.USERPROFILE = ENV_TMP;
process.env.HOME = ENV_TMP;
process.env.ANIMEFLUX_SETTINGS_PATH = path.join(ENV_DATA, 'studio-settings.json');
process.env.ANIMEFLUX_DB_PATH = path.join(ENV_DATA, 'animeflux.sqlite');
for (const name of ['ELEVENLABS_API_KEY', 'OPENAI_API_KEY', 'FAL_KEY', 'ANIMEFLUX_KEYS_FILE']) {
  delete process.env[name];
}
process.env.ANIMEFLUX_LOG_LEVEL = 'error';

if (!os.homedir().startsWith(ENV_TMP)) {
  throw new Error('Refusing to run: the home folder is not the test folder.');
}

const { initLogs } = await import('../../server/logger');
initLogs({ dbPath: process.env.ANIMEFLUX_DB_PATH, source: 'server' });

const { AnimeFluxDB } = await import('../../server/db');
const { addLine, addShotToScene, createScene } = await import('../../server/scenes');
const { buildPrecisionMeta } = await import('../../server/audioPrecision');
const {
  getSceneV2vCheckpointPath,
  getV2vChainsDir,
  planSceneV2vChain,
  runSceneV2vChain,
  sanitizeChainSlug,
} = await import('../../server/sceneV2vChain');
const { sceneV2vChainModule } = await import('../../mcp/tools/sceneV2vChain');

import type { AuditV2vTakeResult } from '../../server/renderQaGate';
import type { RenderShotV2vRequest, SceneV2vChainDeps } from '../../server/sceneV2vChain';

const EXPORTS_ROOT = path.resolve(process.cwd(), 'exports');
const CHAINS_DIR = getV2vChainsDir();
const CREATED_EXPORTS = !fs.existsSync(EXPORTS_ROOT);
const CREATED_CHAINS = !fs.existsSync(CHAINS_DIR);

const openDbs: InstanceType<typeof AnimeFluxDB>[] = [];
const tempDirs: string[] = [];
const trackedSceneIds: string[] = [];

afterEach(() => {
  while (openDbs.length) {
    try {
      openDbs.pop()!.close();
    } catch {
      // ignore close errors
    }
  }
  while (trackedSceneIds.length) {
    const sceneId = trackedSceneIds.pop()!;
    const cp = getSceneV2vCheckpointPath(sceneId);
    if (fs.existsSync(cp.absPath)) {
      fs.rmSync(cp.absPath, { force: true });
    }
    const sceneDir = path.join(CHAINS_DIR, sanitizeChainSlug(sceneId, 'scene'));
    if (fs.existsSync(sceneDir)) {
      fs.rmSync(sceneDir, { recursive: true, force: true });
    }
  }
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

after(() => {
  if (CREATED_CHAINS && fs.existsSync(CHAINS_DIR)) {
    try {
      fs.rmdirSync(CHAINS_DIR);
    } catch {
      // leave if non-empty
    }
  }
  if (CREATED_EXPORTS && fs.existsSync(EXPORTS_ROOT)) {
    try {
      fs.rmdirSync(EXPORTS_ROOT);
    } catch {
      // leave if non-empty
    }
  }
  if (path.basename(ENV_TMP).startsWith('scene-v2v-chain-env-')) {
    fs.rmSync(ENV_TMP, { recursive: true, force: true });
  }
});

function createTwoShotSceneFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-v2v-chain-db-'));
  tempDirs.push(dir);
  const db = new AnimeFluxDB(path.join(dir, 'test.sqlite'));
  openDbs.push(db);

  const scene = createScene(db, {
    title: 'Moonlit Shrine Clash',
    summary: 'Kuro and Shiro exchange words before steel meets steel beneath the torii gate.',
    location: 'Rainy Mountain Shrine',
  });
  trackedSceneIds.push(scene.id);

  // Scene comes with Shot 1; update its duration to 10s, then add Shot 2 at 8s.
  const shot1Id = scene.shots[0].id;
  const loadedShot1 = db.loadShot(shot1Id)!;
  db.saveShot(shot1Id, {
    ...loadedShot1,
    title: 'Shrine Standoff Opening',
    duration: 10,
    fps: 24,
    aspectRatio: '16:9',
  });

  const shot2 = addShotToScene(db, scene.id, {
    title: 'Katana Draw Counter',
    duration: 8,
  });
  const shot2Id = shot2.id;

  // Script lines: Shot 1 gets a shotId: null dialogue line (must assign to scene's first shot) + action line.
  addLine(db.raw, scene.id, {
    kind: 'action',
    text: 'Rain sheets across the stone lanterns as Kuro grips his hilt.',
    shotId: shot1Id,
  });
  addLine(db.raw, scene.id, {
    kind: 'dialogue',
    characterId: 'kuro',
    text: 'Your stance is too low.',
    shotId: null,
  });
  addLine(db.raw, scene.id, {
    kind: 'dialogue',
    characterId: 'shiro',
    text: 'Then step closer and test it.',
    shotId: shot2Id,
  });

  // Audio tracks on Shot 1: 1 clean dialogue stem + 1 music score + 1 rain sfx
  const now = Date.now();
  db.saveAudioTrack({
    id: 'trk-s1-dlg',
    shotId: shot1Id,
    kind: 'dialogue',
    characterId: 'kuro',
    label: 'Kuro Line 1',
    textOrPrompt: 'Your stance is too low.',
    provider: 'elevenlabs',
    voiceId: 'voice-kuro',
    startTime: 0.5,
    durationSec: 2.2,
    volume: 1,
    audioUrl: '/assets/audio/kuro_line1.wav',
    filePath: 'assets/audio/kuro_line1.wav',
    createdAt: now,
  });
  db.saveAudioTrack({
    id: 'trk-s1-music',
    shotId: shot1Id,
    kind: 'music',
    characterId: null,
    label: 'Taiko Battle Score',
    textOrPrompt: 'Orchestral taiko score',
    provider: 'local',
    voiceId: null,
    startTime: 0,
    durationSec: 10,
    volume: 0.8,
    audioUrl: '/assets/audio/taiko_score.wav',
    filePath: 'assets/audio/taiko_score.wav',
    createdAt: now + 1,
  });
  db.saveAudioTrack({
    id: 'trk-s1-sfx',
    shotId: shot1Id,
    kind: 'sfx',
    characterId: null,
    label: 'Rainstorm Ambience',
    textOrPrompt: 'Heavy shrine rain',
    provider: 'local',
    voiceId: null,
    startTime: 0,
    durationSec: 10,
    volume: 0.6,
    audioUrl: '/assets/audio/rain_sfx.wav',
    filePath: 'assets/audio/rain_sfx.wav',
    createdAt: now + 2,
  });

  // Audio tracks on Shot 2: 1 clean dialogue stem + 1 katana sfx
  db.saveAudioTrack({
    id: 'trk-s2-dlg',
    shotId: shot2Id,
    kind: 'dialogue',
    characterId: 'shiro',
    label: 'Shiro Line 1',
    textOrPrompt: 'Then step closer and test it.',
    provider: 'elevenlabs',
    voiceId: 'voice-shiro',
    startTime: 0.4,
    durationSec: 2.0,
    volume: 1,
    audioUrl: '/assets/audio/shiro_line1.wav',
    filePath: 'assets/audio/shiro_line1.wav',
    createdAt: now + 3,
  });
  db.saveAudioTrack({
    id: 'trk-s2-sfx',
    shotId: shot2Id,
    kind: 'sfx',
    characterId: null,
    label: 'Steel Unsheathe',
    textOrPrompt: 'Katana unsheathe ring',
    provider: 'local',
    voiceId: null,
    startTime: 1.5,
    durationSec: 1.2,
    volume: 0.9,
    audioUrl: '/assets/audio/steel_sfx.wav',
    filePath: 'assets/audio/steel_sfx.wav',
    createdAt: now + 4,
  });

  return { db, sceneId: scene.id, shot1Id, shot2Id };
}

function makeQaResult(
  videoPath: string,
  verdict: 'pass' | 'warn' | 'reject',
  overallScore: number,
  fixHint?: string
): AuditV2vTakeResult {
  return {
    path: videoPath,
    verdict,
    overallScore,
    issues:
      verdict === 'reject'
        ? [
            {
              category: 'style_drift',
              severity: 'error',
              message: 'Visual style drift (72/100 vs Master Style Keyframe): 3D CG shading drift.',
              fixHint:
                fixHint ??
                'Lock flat two-tone 2D cel ink lines to @Image1 and eliminate plastic 3D shading.',
            },
          ]
        : [],
    safeTrimSuggestion: {
      start: 0,
      end: 8,
      trimmedHeadSec: 0,
      trimmedTailSec: 0,
      speechProtected: false,
      reason: 'Full clip bounds are clean; no trim adjustment required.',
    },
    videoCuts: {
      width: 1280,
      height: 720,
      fps: 24,
      durationSeconds: 8,
      frameCount: 192,
      shotCount: 1,
      cutCount: 0,
      blackSpans: [],
      freezeSpans: [],
      totalBlackSec: 0,
      totalFreezeSec: 0,
      trailingFreezeTailSec: 0,
    },
    videoScopes: {
      atSec: 4,
      frameNumber: 96,
      luma: {
        min: 18,
        avg: 112,
        max: 230,
        low10: 32,
        high90: 205,
        minIre: 0.91,
        avgIre: 43.84,
        maxIre: 97.72,
        clippedWhitePct: 0,
        crushedBlackPct: 0,
      },
      saturation: { min: 8, avg: 44, max: 92 },
      chroma: { uAvg: 126, vAvg: 130 },
      warnings: [],
    },
    loudness: {
      hasAudio: true,
      sampleRateHz: 48000,
      integratedLufs: -16.2,
      truePeakDbtp: -1.4,
      loudnessRangeLu: 4.5,
      minLufsThreshold: -28,
      maxTruePeakThresholdDbtp: -0.5,
    },
    styleDrift: null,
    scriptFidelity: {
      status: 'pass',
      expectedText: '',
      transcribedText: '',
      expectedWordCount: 0,
      transcribedWordCount: 0,
      matchedWordCount: 0,
      lcsMatchCount: 0,
      wordRecall: 1,
      orderedMatchRatio: 1,
      fidelityScore: 1,
      missingWords: [],
      transcriptAvailable: false,
      transcriptCached: false,
      transcriptProvider: null,
    },
    precision: buildPrecisionMeta({
      timeResolutionMs: 1000 / 24,
      fps: 24,
      uncertaintyNote: 'Mock QA precision.',
    }),
  };
}

describe('Budget-Capped Sequential V2V Scene Runner (run_scene_v2v_chain)', () => {
  it('dryRun: true builds exact sequential plan, enforces voices-only V2V audio, computes exact USD budget, and exposes frameDurationMs', async () => {
    const { db, sceneId, shot1Id, shot2Id } = createTwoShotSceneFixture();

    const plan = await runSceneV2vChain(db, {
      sceneId,
      masterStyleKeyframePath: 'assets/style/ep01_master_keyframe.png',
      artDirectionLock: '1990s hand-inked theatrical cel anime, gouache rain reflections',
      backend: 'muse-video-2-v2v',
      repaintFirstFrames: true,
      chainPrevEndFrame: true,
      autoQaGate: true,
      maxRetriesPerShot: 1,
      maxBudgetUsd: 25,
      dryRun: true,
    });

    assert.equal(plan.executed, false);
    assert.equal(plan.spentUsd, 0);
    assert.equal(plan.sceneId, sceneId);
    assert.equal(plan.sceneTitle, 'Moonlit Shrine Clash');
    assert.equal(plan.shotCount, 2);
    assert.equal(plan.withinBudget, true);

    // Exact USD math on muse-video-2-v2v ($0.16/s) + $0.01 repaint/shot:
    // Shot 1 (10s): $1.60 + $0.01 = $1.61 base; with 1 retry: $3.21 worst-case
    // Shot 2 (8s):  $1.28 + $0.01 = $1.29 base; with 1 retry: $2.57 worst-case
    // Total base = $2.90, total worst-case = $5.78
    assert.equal(plan.estimatedBaseUsd, 2.9);
    assert.equal(plan.estimatedWorstCaseUsd, 5.78);

    // Shot 1: music + sfx excluded, only Kuro dialogue kept, unmapped dialogue line mapped to first shot
    const s1 = plan.shots[0];
    assert.equal(s1.shotId, shot1Id);
    assert.equal(s1.acceptedVoices.length, 1);
    assert.equal(s1.acceptedVoices[0].id, 'trk-s1-dlg');
    assert.equal(s1.excludedNonVoiceCount, 2);
    assert.deepEqual([...s1.excludedKinds].sort(), ['music', 'sfx']);
    assert.deepEqual(s1.expectedDialogue, ['Your stance is too low.']);
    assert.deepEqual(s1.muse2Plan.payload.reference_audio_urls, ['assets/audio/kuro_line1.wav']);
    assert.equal(s1.referenceImages[0].role, 'master_style');
    assert.equal(s1.referenceImages[1].role, 'first_frame_anchor');
    assert.equal(
      s1.referenceImages.some((r) => r.role === 'prev_end_chain'),
      false,
      'First shot must not have prev_end_chain'
    );

    // Shot 2: sfx excluded, only Shiro dialogue kept, prev_end.png wired as @Image3
    const s2 = plan.shots[1];
    assert.equal(s2.shotId, shot2Id);
    assert.equal(s2.acceptedVoices.length, 1);
    assert.equal(s2.acceptedVoices[0].id, 'trk-s2-dlg');
    assert.equal(s2.excludedNonVoiceCount, 1);
    assert.deepEqual(s2.excludedKinds, ['sfx']);
    assert.deepEqual(s2.expectedDialogue, ['Then step closer and test it.']);
    assert.deepEqual(s2.muse2Plan.payload.reference_audio_urls, ['assets/audio/shiro_line1.wav']);
    assert.equal(s2.referenceImages[2].tag, '@Image3');
    assert.equal(s2.referenceImages[2].role, 'prev_end_chain');
    assert.match(s2.referenceImages[2].path, /prev_end\.png$/);

    // Uniform precision metadata with frameDurationMs
    assert.equal(plan.precision.timeUnit, 'seconds');
    assert.equal(plan.precision.fps, 24);
    assert.equal(plan.precision.frameDurationMs, Number((1000 / 24).toFixed(4)));

    // Dry run must NOT create a checkpoint file on disk
    const cp = getSceneV2vCheckpointPath(sceneId);
    assert.equal(fs.existsSync(cp.absPath), false);

    // planSceneV2vChain matches dryRun numbers directly
    const directPlan = planSceneV2vChain(db, { sceneId, maxBudgetUsd: 25 });
    assert.equal(directPlan.estimatedBaseUsd, 2.9);
  });

  it('hard maxBudgetUsd cap refuses execution before spending a cent when base cost exceeds cap', async () => {
    const { db, sceneId } = createTwoShotSceneFixture();

    let repaintCalls = 0;
    let renderCalls = 0;
    const deps: SceneV2vChainDeps = {
      repaintFrame2dCel: async () => {
        repaintCalls += 1;
        throw new Error('Should never repaint when over budget');
      },
      renderShotV2v: async () => {
        renderCalls += 1;
        throw new Error('Should never render when over budget');
      },
    };

    // Base cost is $2.90; cap at $2.00 -> must refuse immediately before any side effects
    await assert.rejects(
      runSceneV2vChain(
        db,
        {
          sceneId,
          backend: 'muse-video-2-v2v',
          repaintFirstFrames: true,
          maxBudgetUsd: 2.0,
          dryRun: false,
        },
        deps
      ),
      /Budget cap exceeded before start.*\$2\.90.*\$2\.00/
    );

    assert.equal(repaintCalls, 0);
    assert.equal(renderCalls, 0);
    assert.equal(fs.existsSync(getSceneV2vCheckpointPath(sceneId).absPath), false);
  });

  it('executes sequentially with prev_end.png chaining, QA reject -> retry with fixHint -> pass, and checkpoint resume', async () => {
    const { db, sceneId, shot1Id, shot2Id } = createTwoShotSceneFixture();

    const callOrder: string[] = [];
    const renderRequests: RenderShotV2vRequest[] = [];
    const extractCalls: Array<{ videoPath: string; atSec: number; outPngPath: string }> = [];
    const auditCalls: Array<{ path: string; expectedDialogue?: string[] }> = [];
    let shot1AuditAttempt = 0;

    const deps: SceneV2vChainDeps = {
      repaintFrame2dCel: async (opts) => {
        callOrder.push(`repaint:${opts.shotId}`);
        const rel = `exports/muse2-anchors/${opts.shotId}_mock_anchor.png`;
        return {
          path: path.resolve(process.cwd(), rel),
          relativePath: rel,
          url: `/${rel}`,
          sourceFramePath: opts.guideVideoPath ?? '',
          atSec: 0,
          endpoint: 'meta/muse-image-2/edit',
          costUsd: 0.01,
          prompt: opts.stylePrompt ?? 'cel lock',
          referenceCount: 2,
          precision: buildPrecisionMeta({
            timeResolutionMs: 0.1,
            fps: 24,
            uncertaintyNote: 'Mock repaint.',
          }),
        };
      },
      extractFrameFromVideo: async (videoPath, atSec, outPngPath) => {
        callOrder.push(`extract:${path.basename(outPngPath)}`);
        extractCalls.push({ videoPath, atSec, outPngPath });
        return {
          outPngPath,
          atSec,
          fps: 24,
          bytes: 4096,
          precision: buildPrecisionMeta({
            timeResolutionMs: 0.1,
            fps: 24,
            uncertaintyNote: 'Mock frame extract.',
          }),
        };
      },
      renderShotV2v: async (req) => {
        callOrder.push(`render:${req.shotId}:attempt${req.attempt}`);
        renderRequests.push(req);
        const outPath = `exports/${req.shotId}/take_attempt_${req.attempt}.mp4`;
        return {
          renderId: `render-${req.shotId}-a${req.attempt}`,
          outputPath: outPath,
          outputUrl: `/${outPath}`,
          costUsd: req.estimatedCostUsd,
        };
      },
      auditV2vTake: async (_rawDb, input) => {
        callOrder.push(`audit:${input.path}`);
        auditCalls.push({ path: input.path, expectedDialogue: input.expectedDialogue });
        if (input.path.includes(shot1Id)) {
          shot1AuditAttempt += 1;
          if (shot1AuditAttempt === 1) {
            return makeQaResult(
              input.path,
              'reject',
              48,
              'Fix 3D CG shading drift: enforce crisp black 2D cel outlines from @Image1.'
            );
          }
          return makeQaResult(input.path, 'pass', 94);
        }
        return makeQaResult(input.path, 'pass', 96);
      },
    };

    // Run 1: live sequential execution
    const run1 = await runSceneV2vChain(
      db,
      {
        sceneId,
        masterStyleKeyframePath: 'assets/style/ep01_master_keyframe.png',
        artDirectionLock: 'Traditional 2D cel anime with crisp black ink lines',
        backend: 'muse-video-2-v2v',
        repaintFirstFrames: true,
        chainPrevEndFrame: true,
        autoQaGate: true,
        maxRetriesPerShot: 1,
        maxBudgetUsd: 10,
        resumeFromCheckpoint: true,
        dryRun: false,
      },
      deps
    );

    assert.equal(run1.executed, true);
    if (!run1.executed) throw new Error('Expected executed result');

    assert.equal(run1.completedShots, 2);
    assert.equal(run1.failedShots, 0);
    assert.equal(run1.skippedFromCheckpoint, 0);
    // Spend: Shot 1 ($0.01 repaint + $1.60 pass 1 + $1.60 retry = $3.21) + Shot 2 ($0.01 repaint + $1.28 pass 1 = $1.29) = $4.50
    assert.equal(run1.spentUsd, 4.5);

    // Strictly sequential order: Shot 1 repaint -> attempt 1 -> audit reject -> attempt 2 -> audit pass -> Shot 2 repaint -> extract prev_end -> attempt 1 -> audit pass
    assert.deepEqual(callOrder, [
      `repaint:${shot1Id}`,
      `render:${shot1Id}:attempt1`,
      `audit:exports/${shot1Id}/take_attempt_1.mp4`,
      `render:${shot1Id}:attempt2`,
      `audit:exports/${shot1Id}/take_attempt_2.mp4`,
      `repaint:${shot2Id}`,
      `extract:${sanitizeChainSlug(shot1Id, 'shot')}_prev_end.png`,
      `render:${shot2Id}:attempt1`,
      `audit:exports/${shot2Id}/take_attempt_1.mp4`,
    ]);

    // Verify Shot 1 retry prompt received the QA fixHint!
    const shot1RetryReq = renderRequests.find((r) => r.shotId === shot1Id && r.attempt === 2)!;
    assert.ok(shot1RetryReq, 'Shot 1 attempt 2 should have been rendered');
    assert.match(shot1RetryReq.prompt, /QA RETRY CORRECTIONS/);
    assert.match(shot1RetryReq.prompt, /Fix 3D CG shading drift/);
    // Verify voices-only audio in live render requests (NEVER music or sfx!)
    assert.deepEqual(shot1RetryReq.referenceAudioPaths, ['assets/audio/kuro_line1.wav']);

    // Verify Shot 2 received Shot 1's FINAL (retry-passed) MP4 extracted at -0.08s as prev_end.png!
    assert.equal(extractCalls.length, 1);
    assert.equal(extractCalls[0].videoPath, `exports/${shot1Id}/take_attempt_2.mp4`);
    assert.equal(extractCalls[0].atSec, -0.08);

    const shot2Req = renderRequests.find((r) => r.shotId === shot2Id)!;
    assert.ok(shot2Req, 'Shot 2 should have been rendered');
    assert.ok(shot2Req.prevEndFramePath && shot2Req.prevEndFramePath.endsWith('prev_end.png'));
    assert.ok(
      shot2Req.extraRefImagePaths.includes(shot2Req.prevEndFramePath!),
      'Shot 2 extraRefImagePaths must include extracted prev_end.png'
    );
    assert.equal(shot2Req.extraRefImagePaths[0], 'assets/style/ep01_master_keyframe.png');
    assert.equal(shot2Req.extraRefImagePaths[1], `exports/muse2-anchors/${shot2Id}_mock_anchor.png`);
    assert.equal(shot2Req.extraRefImagePaths[2], shot2Req.prevEndFramePath);
    assert.deepEqual(shot2Req.referenceAudioPaths, ['assets/audio/shiro_line1.wav']);

    // Verify audit received expectedDialogue lines per shot
    assert.deepEqual(auditCalls[0].expectedDialogue, ['Your stance is too low.']);
    assert.deepEqual(auditCalls[2].expectedDialogue, ['Then step closer and test it.']);

    // Verify checkpoint file persisted on disk
    const cpPath = getSceneV2vCheckpointPath(sceneId);
    assert.equal(fs.existsSync(cpPath.absPath), true);
    assert.equal(run1.checkpointPath, cpPath.relativePath);

    // Run 2: checkpoint resume skips all already-passed shots and spends $0!
    const priorCalls = callOrder.length;
    const run2 = await runSceneV2vChain(
      db,
      {
        sceneId,
        masterStyleKeyframePath: 'assets/style/ep01_master_keyframe.png',
        backend: 'muse-video-2-v2v',
        repaintFirstFrames: true,
        chainPrevEndFrame: true,
        autoQaGate: true,
        maxRetriesPerShot: 1,
        maxBudgetUsd: 10,
        resumeFromCheckpoint: true,
        dryRun: false,
      },
      deps
    );

    assert.equal(run2.executed, true);
    if (!run2.executed) throw new Error('Expected executed result on resume');
    assert.equal(run2.completedShots, 2);
    assert.equal(run2.failedShots, 0);
    assert.equal(run2.skippedFromCheckpoint, 2);
    assert.equal(run2.spentUsd, 0);
    assert.equal(callOrder.length, priorCalls, 'No repaint/render/audit calls should happen for checkpointed shots');
    assert.equal(run2.results[0].skippedFromCheckpoint, true);
    assert.equal(run2.results[1].skippedFromCheckpoint, true);
  });

  it('halts QA retry cleanly when retry pass would breach maxBudgetUsd', async () => {
    const { db, sceneId, shot1Id } = createTwoShotSceneFixture();

    let shot1Renders = 0;
    const deps: SceneV2vChainDeps = {
      repaintFrame2dCel: async (opts) => ({
        path: `exports/muse2-anchors/${opts.shotId}_a.png`,
        relativePath: `exports/muse2-anchors/${opts.shotId}_a.png`,
        url: `/exports/muse2-anchors/${opts.shotId}_a.png`,
        sourceFramePath: '',
        atSec: 0,
        endpoint: 'meta/muse-image-2/edit',
        costUsd: 0.01,
        prompt: '',
        referenceCount: 1,
        precision: buildPrecisionMeta({ timeResolutionMs: 0.1, fps: 24, uncertaintyNote: 'Mock.' }),
      }),
      extractFrameFromVideo: async (_v, atSec, outPngPath) => ({
        outPngPath,
        atSec,
        fps: 24,
        bytes: 1024,
        precision: buildPrecisionMeta({ timeResolutionMs: 0.1, fps: 24, uncertaintyNote: 'Mock.' }),
      }),
      renderShotV2v: async (req) => {
        if (req.shotId === shot1Id) shot1Renders += 1;
        return {
          renderId: `r-${req.shotId}-${req.attempt}`,
          outputPath: `exports/${req.shotId}/out_${req.attempt}.mp4`,
          costUsd: req.estimatedCostUsd,
        };
      },
      auditV2vTake: async (_rawDb, input) => makeQaResult(input.path, 'reject', 40),
    };

    // Base cost for Shot 1 alone = $1.61. Cap at $2.00 -> base passes, retry (+$1.60 -> $3.21) is blocked!
    const res = await runSceneV2vChain(
      db,
      {
        sceneId,
        shotIds: [shot1Id],
        backend: 'muse-video-2-v2v',
        repaintFirstFrames: true,
        autoQaGate: true,
        maxRetriesPerShot: 1,
        maxBudgetUsd: 2.0,
        resumeFromCheckpoint: false,
        dryRun: false,
      },
      deps
    );

    assert.equal(res.executed, true);
    if (!res.executed) throw new Error('Expected executed result');
    assert.equal(shot1Renders, 1, 'Retry must be blocked because it would breach maxBudgetUsd');
    assert.equal(res.spentUsd, 1.61);
    assert.ok(res.spentUsd <= 2.0);
    assert.equal(res.results[0].retryBlockedByBudget, true);
    assert.equal(res.failedShots, 1);
  });

  it('registers run_scene_v2v_chain on sceneV2vChainModule with described inputs and executes dry-run cleanly', async () => {
    const { db, sceneId } = createTwoShotSceneFixture();

    type RegisteredTool = {
      config: {
        title?: string;
        description?: string;
        inputSchema?: Record<string, { description?: string }>;
        annotations?: Record<string, unknown>;
      };
      handler: (
        args: Record<string, unknown>
      ) => Promise<{ content: Array<{ type: string; text?: string }>; isError?: boolean }>;
    };

    const registered = new Map<string, RegisteredTool>();
    const fakeServer = {
      registerTool(
        name: string,
        config: RegisteredTool['config'],
        handler: RegisteredTool['handler']
      ) {
        registered.set(name, { config, handler });
      },
    };

    sceneV2vChainModule.register(fakeServer as never, { db });

    assert.equal(sceneV2vChainModule.name, 'scene-v2v-chain');
    assert.ok(registered.has('run_scene_v2v_chain'), 'run_scene_v2v_chain should be registered');

    const tool = registered.get('run_scene_v2v_chain')!;
    assert.ok(tool.config.title && tool.config.title.length > 5);
    assert.ok(tool.config.description && tool.config.description.length > 20);
    assert.ok(tool.config.annotations, 'annotations should be present');

    const schemaEntries = Object.entries(tool.config.inputSchema ?? {});
    assert.ok(schemaEntries.length >= 12, `Expected 12 input fields, got ${schemaEntries.length}`);
    for (const [fieldName, zodField] of schemaEntries) {
      assert.ok(
        typeof zodField.description === 'string' && zodField.description.trim().length > 0,
        `Input field "${fieldName}" must have a non-empty .describe(...)`
      );
    }

    // Dry-run execution via MCP handler
    const okRes = await tool.handler({ sceneId, dryRun: true });
    assert.notEqual(okRes.isError, true);
    const body = JSON.parse(okRes.content[0].text ?? '{}');
    assert.equal(body.ok, true);
    assert.equal(body.executed, false);
    assert.equal(body.spentUsd, 0);
    assert.equal(body.shotCount, 2);
    assert.equal(body.estimatedBaseUsd, 2.9);
    assert.equal(body.precision.frameDurationMs, Number((1000 / 24).toFixed(4)));

    // Unknown scene returns clean MCP errorResult
    const errRes = await tool.handler({ sceneId: 'scene-does-not-exist', dryRun: true });
    assert.equal(errRes.isError, true);
    const errBody = JSON.parse(errRes.content[0].text ?? '{}');
    assert.equal(typeof errBody.error, 'string');
  });
});
