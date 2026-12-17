import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// Redirect database, settings, and logs to a throw-away folder BEFORE any server module loads.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'muse2-pipeline-test-'));
const DATA = path.join(TMP, 'data');
fs.mkdirSync(DATA, { recursive: true });
process.env.USERPROFILE = TMP;
process.env.HOME = TMP;
process.env.ANIMEFLUX_SETTINGS_PATH = path.join(DATA, 'studio-settings.json');
process.env.ANIMEFLUX_DB_PATH = path.join(DATA, 'animeflux.sqlite');
for (const name of ['ELEVENLABS_API_KEY', 'OPENAI_API_KEY', 'FAL_KEY', 'ANIMEFLUX_KEYS_FILE', 'ANIMEFLUX_EXTRA_MEDIA_ROOTS']) {
  delete process.env[name];
}
process.env.ANIMEFLUX_LOG_LEVEL = 'error';

if (!os.homedir().startsWith(TMP)) {
  throw new Error('Refusing to run: the home folder is not the test folder.');
}

const { initLogs } = await import('../../server/logger');
initLogs({ dbPath: process.env.ANIMEFLUX_DB_PATH, source: 'server' });

const {
  MUSE_IMAGE_2_EDIT_COST_USD,
  estimateMuse2ShotCostUsd,
  estimateVideoCostUsd,
  ratePerSecondUsd,
} = await import('../../src/core/videoPricing');
const {
  DEFAULT_2D_CEL_LOCK_PROMPT,
  MUSE2_FAL_ENDPOINTS,
  MUSE2_MAX_REFERENCE_AUDIO,
  MUSE2_MAX_REFERENCE_IMAGES,
  STRICT_V2V_AUDIO_RULE,
  buildMuse2V2vPlan,
  filterV2vVoiceStems,
  repaintFrame2dCel,
} = await import('../../server/muse2Pipeline');
const {
  buildFalVideoRequestBody,
  clampVideoDuration,
  normalizeVideoResolution,
} = await import('../../server/videoGenerator');
const { videoModule } = await import('../../mcp/tools/video');
const { AnimeFluxDB } = await import('../../server/db');

const db = new AnimeFluxDB(process.env.ANIMEFLUX_DB_PATH);

after(() => {
  db.close();
  if (path.basename(TMP).startsWith('muse2-pipeline-test-')) {
    fs.rmSync(TMP, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 1. Pricing: Meta Muse Video 2 ($0.16/s V2V, $0.08/s R2V/I2V/continue) + $0.01 Muse Image 2
// ---------------------------------------------------------------------------

test('videoPricing publishes exact Meta Muse Video 2 and Muse Image 2 USD rates', () => {
  assert.equal(MUSE_IMAGE_2_EDIT_COST_USD, 0.01);

  for (const res of ['480p', '720p', '1080p'] as const) {
    assert.equal(ratePerSecondUsd('muse-video-2-v2v', res), 0.16);
    assert.equal(ratePerSecondUsd('muse-video-2-r2v', res), 0.08);
    assert.equal(ratePerSecondUsd('muse-video-2-i2v', res), 0.08);
    assert.equal(ratePerSecondUsd('muse-video-2-continue', res), 0.08);
  }

  assert.equal(estimateVideoCostUsd('muse-video-2-v2v', '720p', 10), 1.6);
  assert.equal(estimateVideoCostUsd('muse-video-2-r2v', '720p', 10), 0.8);
  assert.equal(estimateVideoCostUsd('muse-video-2-i2v', '720p', 15), 1.2);
  assert.equal(estimateVideoCostUsd('muse-video-2-continue', '720p', 5), 0.4);

  // Default V2V + $0.01 first-frame repaint
  assert.equal(estimateMuse2ShotCostUsd(10), 1.61);
  // Without repaint
  assert.equal(estimateMuse2ShotCostUsd(10, { repaintFirstFrame: false }), 1.6);
  // With 1 retry (2 video passes + 1 reused $0.01 anchor repaint)
  assert.equal(estimateMuse2ShotCostUsd(10, { backend: 'muse-video-2-v2v', repaintFirstFrame: true, retries: 1 }), 3.21);
  // R2V with repaint
  assert.equal(estimateMuse2ShotCostUsd(10, { backend: 'muse-video-2-r2v', repaintFirstFrame: true }), 0.81);
  // Zero / invalid duration
  assert.equal(estimateMuse2ShotCostUsd(0), 0);
  assert.equal(estimateMuse2ShotCostUsd(-5), 0);
});

// ---------------------------------------------------------------------------
// 2. Strict V2V voices-only audio policy (filterV2vVoiceStems)
// ---------------------------------------------------------------------------

test('filterV2vVoiceStems strictly excludes music and sfx and enforces max 5 dialogue voices', () => {
  const tracks = [
    { id: 'score-1', kind: 'music', label: 'Taiko Orchestral Score', filePath: 'assets/audio/score.wav' },
    { id: 'sfx-1', kind: 'sfx', label: 'Rain & Wind Ambience', filePath: 'assets/audio/rain.wav' },
    { id: 'v1', kind: 'dialogue', characterId: 'kuro', label: 'Kuro Line 1', filePath: 'assets/audio/kuro_1.wav' },
    { id: 'v2', kind: 'dialogue', characterId: 'ren', label: 'Ren Line 1', filePath: 'assets/audio/ren_1.wav' },
    { id: 'sfx-2', kind: 'sfx', label: 'Katana Clash', filePath: 'assets/audio/clash.wav' },
    { id: 'v3', kind: 'dialogue', characterId: 'kuro', label: 'Kuro Line 2', filePath: 'assets/audio/kuro_2.wav' },
    { id: 'v4', kind: 'dialogue', characterId: 'ren', label: 'Ren Line 2', filePath: 'assets/audio/ren_2.wav' },
    { id: 'v5', kind: 'dialogue', characterId: 'hana', label: 'Hana Line 1', filePath: 'assets/audio/hana_1.wav' },
    { id: 'v6', kind: 'dialogue', characterId: 'kuro', label: 'Kuro Overflow', filePath: 'assets/audio/kuro_3.wav' },
    { id: 'amb-1', kind: 'ambience', label: 'Shrine Cicadas', filePath: 'assets/audio/cicadas.wav' },
  ];

  const result = filterV2vVoiceStems(tracks);

  assert.equal(result.acceptedVoices.length, MUSE2_MAX_REFERENCE_AUDIO);
  assert.deepEqual(
    result.acceptedVoices.map((v) => v.id),
    ['v1', 'v2', 'v3', 'v4', 'v5']
  );
  assert.ok(result.acceptedVoices.every((v) => v.kind === 'dialogue'));
  assert.equal(result.excludedNonVoiceCount, 4);
  assert.equal(result.excludedOverflowCount, 1);
  assert.deepEqual(result.excludedKinds.sort(), ['ambience', 'music', 'sfx']);
  assert.equal(result.rule, STRICT_V2V_AUDIO_RULE);
});

// ---------------------------------------------------------------------------
// 3. buildMuse2V2vPlan (@Image ordering, duration clamping, precision, zero-music)
// ---------------------------------------------------------------------------

test('buildMuse2V2vPlan locks @Image1..N order, clamps duration 4..30s, filters audio, and emits precision metadata', () => {
  const extraEnvRefs = Array.from({ length: 18 }, (_, i) => `assets/environments/plate_${i + 1}.png`);

  const plan = buildMuse2V2vPlan({
    shotId: 'ep01-sh04',
    backend: 'muse-video-2-v2v',
    guideVideoPath: 'exports/ep01-sh04/guide.mp4',
    masterStyleKeyframePath: 'assets/style/ep01_master_keyframe.png',
    firstFrameAnchorPath: 'exports/muse2-anchors/ep01_sh04_anchor.png',
    prevEndFramePath: 'exports/ep01-sh03/prev_end.png',
    characterSheetPaths: [
      { label: 'Kuro Turnaround', path: 'assets/sheets/kuro_sheet.png' },
      { label: 'Ren Turnaround', path: 'assets/sheets/ren_sheet.png' },
    ],
    environmentRefPaths: extraEnvRefs,
    audioTracks: [
      { id: 'bgm', kind: 'music', label: 'Battle BGM', filePath: 'assets/audio/bgm.wav' },
      { id: 'amb', kind: 'sfx', label: 'Temple Wind', filePath: 'assets/audio/wind.wav' },
      { id: 'dlg1', kind: 'dialogue', characterId: 'kuro', label: 'Kuro Challenge', filePath: 'assets/audio/kuro.wav', startTime: 0.5, durationSec: 2.1 },
    ],
    shotDescription: 'Kuro draws his katana in a moonlit shrine courtyard as Ren dashes forward.',
    beats: [
      { startSec: 0, endSec: 2.5, action: 'Kuro unsheathes blade in low stance', speaker: 'Kuro', dialogue: 'End of the line.' },
      { startSec: 2.5, endSec: 6.0, action: 'Sparks erupt as steel collides in mid-air' },
    ],
    durationSec: 12,
    aspectRatio: '16:9',
    fps: 24,
    repaintFirstFrame: true,
    retries: 0,
  });

  // Endpoints & metadata
  assert.equal(plan.endpoint, MUSE2_FAL_ENDPOINTS['muse-video-2-v2v']);
  assert.equal(plan.durationSec, 12);
  assert.equal(plan.durationClamped, false);
  assert.equal(plan.resolution, '720p');

  // Exact @Image ordering & 20-image cap (3 anchors + 2 sheets + 18 env refs = 23 -> 20 kept, 3 dropped)
  assert.equal(plan.referenceImages.length, MUSE2_MAX_REFERENCE_IMAGES);
  assert.equal(plan.droppedReferenceImageCount, 3);
  assert.equal(plan.referenceImages[0].tag, '@Image1');
  assert.equal(plan.referenceImages[0].role, 'master_style');
  assert.equal(plan.referenceImages[0].path, 'assets/style/ep01_master_keyframe.png');
  assert.equal(plan.referenceImages[1].tag, '@Image2');
  assert.equal(plan.referenceImages[1].role, 'first_frame_anchor');
  assert.equal(plan.referenceImages[1].path, 'exports/muse2-anchors/ep01_sh04_anchor.png');
  assert.equal(plan.referenceImages[2].tag, '@Image3');
  assert.equal(plan.referenceImages[2].role, 'prev_end_chain');
  assert.equal(plan.referenceImages[2].path, 'exports/ep01-sh03/prev_end.png');
  assert.equal(plan.referenceImages[3].tag, '@Image4');
  assert.equal(plan.referenceImages[3].role, 'character_sheet');
  assert.equal(plan.referenceImages[4].tag, '@Image5');
  assert.equal(plan.referenceImages[4].role, 'character_sheet');
  assert.equal(plan.referenceImages[5].tag, '@Image6');
  assert.equal(plan.referenceImages[5].role, 'environment_ref');

  // Audio policy strictly enforces voices-only
  assert.equal(plan.audioPolicy.acceptedVoiceCount, 1);
  assert.equal(plan.audioPolicy.excludedNonVoiceCount, 2);
  assert.deepEqual(plan.payload.reference_audio_urls, ['assets/audio/kuro.wav']);
  assert.equal(plan.payload.video_url, 'exports/ep01-sh04/guide.mp4');
  assert.equal((plan.payload.reference_image_urls as string[]).length, 20);
  assert.equal(plan.payload.generate_audio, true);

  // Prompt checks: PRIORITY lock, @Video1, @Image1..3, 2D cel enforcement, zero-music instruction, timed beats
  assert.match(plan.prompt, /^PRIORITY:/);
  assert.match(plan.prompt, /@Video1/);
  assert.match(plan.prompt, /@Image1/);
  assert.match(plan.prompt, /@Image2/);
  assert.match(plan.prompt, /@Image3/);
  assert.ok(plan.prompt.includes(DEFAULT_2D_CEL_LOCK_PROMPT));
  assert.match(plan.prompt, /ZERO background music/i);
  assert.match(plan.prompt, /\[0\.0000s–2\.5000s\]/);

  // Cost estimate ($0.16 * 12 + $0.01 = $1.93)
  assert.equal(plan.costEstimate.ratePerSecUsd, 0.16);
  assert.equal(plan.costEstimate.videoPassUsd, 1.92);
  assert.equal(plan.costEstimate.repaintUsd, 0.01);
  assert.equal(plan.costEstimate.totalUsd, 1.93);

  // Precision metadata with frameDurationMs
  assert.equal(plan.precision.timeUnit, 'seconds');
  assert.equal(plan.precision.timeDecimals, 4);
  assert.equal(plan.precision.fps, 24);
  assert.equal(plan.precision.frameDurationMs, Number((1000 / 24).toFixed(4)));
});

test('buildMuse2V2vPlan clamps duration strictly to integer 4..30s', () => {
  const tooShort = buildMuse2V2vPlan({
    guideVideoPath: 'exports/s/guide.mp4',
    shotDescription: 'Quick flash cut',
    durationSec: 1.2,
  });
  assert.equal(tooShort.durationSec, 4);
  assert.equal(tooShort.durationClamped, true);
  assert.equal(tooShort.payload.duration, 4);

  const tooLong = buildMuse2V2vPlan({
    guideVideoPath: 'exports/s/guide.mp4',
    shotDescription: 'Extended panoramic pan',
    durationSec: 45,
  });
  assert.equal(tooLong.durationSec, 30);
  assert.equal(tooLong.durationClamped, true);
  assert.equal(tooLong.payload.duration, 30);
});

// ---------------------------------------------------------------------------
// 4. videoGenerator.ts integration (clampVideoDuration, normalizeVideoResolution, buildFalVideoRequestBody)
// ---------------------------------------------------------------------------

test('videoGenerator supports Meta Muse Video 2 duration bounds, 720p normalization, and exact request bodies', () => {
  const museBackends = [
    'muse-video-2-v2v',
    'muse-video-2-r2v',
    'muse-video-2-i2v',
    'muse-video-2-continue',
  ] as const;

  for (const backend of museBackends) {
    assert.equal(clampVideoDuration(backend, 1), 4);
    assert.equal(clampVideoDuration(backend, 14.6), 15);
    assert.equal(clampVideoDuration(backend, 60), 30);
    assert.equal(normalizeVideoResolution(backend, '480p'), '720p');
    assert.equal(normalizeVideoResolution(backend, '720p'), '720p');
    assert.equal(normalizeVideoResolution(backend, '1080p'), '720p');
  }

  const twentyFiveImages = Array.from({ length: 25 }, (_, i) => `https://fal.media/img_${i + 1}.png`);
  const sevenAudios = Array.from({ length: 7 }, (_, i) => `https://fal.media/voice_${i + 1}.wav`);

  const v2vBody = buildFalVideoRequestBody({
    backend: 'muse-video-2-v2v',
    prompt: 'PRIORITY: lock blocking to @Video1 in 2D cel',
    aspectRatio: '16:9',
    durationSec: 35,
    resolution: '1080p',
    generateAudio: true,
    uploadedVideos: ['https://fal.media/guide.mp4'],
    uploadedImages: twentyFiveImages,
    uploadedAudio: sevenAudios,
  });

  assert.deepEqual(v2vBody, {
    prompt: 'PRIORITY: lock blocking to @Video1 in 2D cel',
    video_url: 'https://fal.media/guide.mp4',
    reference_image_urls: twentyFiveImages.slice(0, 20),
    reference_audio_urls: sevenAudios.slice(0, 5),
    aspect_ratio: '16:9',
    duration: 30,
    generate_audio: true,
  });

  const i2vBody = buildFalVideoRequestBody({
    backend: 'muse-video-2-i2v',
    prompt: 'animate 2D cel anchor frame',
    aspectRatio: '16:9',
    durationSec: 2,
    startImageUrl: 'https://fal.media/anchor.png',
    uploadedImages: twentyFiveImages.slice(0, 3),
  });

  assert.deepEqual(i2vBody, {
    prompt: 'animate 2D cel anchor frame',
    image_url: 'https://fal.media/anchor.png',
    reference_image_urls: twentyFiveImages.slice(0, 3),
    aspect_ratio: '16:9',
    duration: 4,
    generate_audio: true,
  });
  assert.equal('reference_audio_urls' in i2vBody, false);

  const r2vBody = buildFalVideoRequestBody({
    backend: 'muse-video-2-r2v',
    prompt: 'reference driven anime scene',
    aspectRatio: '9:16',
    durationSec: 8,
    uploadedVideos: ['https://fal.media/ref.mp4'],
    uploadedImages: twentyFiveImages.slice(0, 2),
    uploadedAudio: sevenAudios.slice(0, 2),
  });
  assert.equal(r2vBody.reference_video_url, 'https://fal.media/ref.mp4');
  assert.deepEqual(r2vBody.reference_image_urls, twentyFiveImages.slice(0, 2));
  assert.deepEqual(r2vBody.reference_audio_urls, sevenAudios.slice(0, 2));
  assert.equal(r2vBody.duration, 8);
});

// ---------------------------------------------------------------------------
// 5. Security vetting & MCP tool registration
// ---------------------------------------------------------------------------

test('repaintFrame2dCel vets paths against studio media roots before any network call', async () => {
  const outsideImg = path.join(TMP, 'outside_frame.png');
  fs.writeFileSync(outsideImg, 'png-bytes');

  await assert.rejects(
    repaintFrame2dCel({ guideFramePath: outsideImg }),
    /assets or exports folder/
  );

  await assert.rejects(
    repaintFrame2dCel({}),
    /guideFramePath or guideVideoPath/
  );
});

test('videoModule registers repaint_frame_2d_cel and build_muse2_v2v_plan MCP tools and executes dry-run plan', async () => {
  type RegisteredTool = {
    config: Record<string, unknown>;
    handler: (args: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text?: string }>; isError?: boolean }>;
  };
  const registered = new Map<string, RegisteredTool>();

  const fakeServer = {
    registerTool(
      name: string,
      config: Record<string, unknown>,
      handler: RegisteredTool['handler']
    ) {
      registered.set(name, { config, handler });
    },
  };

  videoModule.register(fakeServer as never, { db });

  assert.ok(registered.has('repaint_frame_2d_cel'), 'repaint_frame_2d_cel should be registered');
  assert.ok(registered.has('build_muse2_v2v_plan'), 'build_muse2_v2v_plan should be registered');
  assert.ok(registered.has('generate_anime_video'), 'generate_anime_video should remain registered');

  const planTool = registered.get('build_muse2_v2v_plan')!;
  const res = await planTool.handler({
    backend: 'muse-video-2-v2v',
    guideVideoPath: 'exports/demo/guide.mp4',
    masterStyleKeyframePath: 'assets/style/master.png',
    firstFrameAnchorPath: 'exports/muse2-anchors/anchor.png',
    audioTracks: [
      { kind: 'music', label: 'Score', filePath: 'assets/audio/score.wav' },
      { kind: 'dialogue', label: 'Hero', filePath: 'assets/audio/hero.wav' },
    ],
    shotDescription: 'Hero leaps across moonlit rooftops.',
    durationSec: 10,
    aspectRatio: '16:9',
    fps: 24,
    repaintFirstFrame: true,
    retries: 0,
  });

  assert.notEqual(res.isError, true);
  const parsed = JSON.parse(res.content[0].text ?? '{}');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.endpoint, 'meta/muse-video-2/video-to-video');
  assert.equal(parsed.audioPolicy.acceptedVoiceCount, 1);
  assert.equal(parsed.audioPolicy.excludedNonVoiceCount, 1);
  assert.equal(parsed.costEstimate.totalUsd, 1.61);
  assert.equal(parsed.precision.frameDurationMs, Number((1000 / 24).toFixed(4)));
});
