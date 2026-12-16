import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// Redirect database, settings, and logs to a throw-away folder BEFORE any server module loads.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'kling-video-test-'));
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
  buildFalVideoRequestBody,
  clampVideoDuration,
  generateAnimeVideo,
  normalizeVideoResolution,
  promoteVideoDraft,
} = await import('../../server/videoGenerator');
const { AnimeFluxDB } = await import('../../server/db');
import type { VideoRenderRecord } from '../../server/db';

const RUN = `.kling-test-${crypto.randomBytes(6).toString('hex')}`;
const PROJECT = process.cwd();
const createdFolders: string[] = [];
const createdParents: string[] = [];

function folderIn(parent: string): string {
  const dir = path.join(PROJECT, parent, RUN);
  if (!fs.existsSync(path.join(PROJECT, parent))) {
    fs.mkdirSync(path.join(PROJECT, parent), { recursive: true });
    createdParents.push(path.join(PROJECT, parent));
  }
  fs.mkdirSync(dir, { recursive: true });
  createdFolders.push(dir);
  return dir;
}

const db = new AnimeFluxDB(process.env.ANIMEFLUX_DB_PATH);

after(() => {
  db.close();
  for (const dir of createdFolders) fs.rmSync(dir, { recursive: true, force: true });
  for (const parent of createdParents) {
    try {
      fs.rmdirSync(parent);
    } catch {
      // Not empty: leave it
    }
  }
  if (path.basename(TMP).startsWith('kling-video-test-')) fs.rmSync(TMP, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// 1. Duration clamping & resolution normalization
// ---------------------------------------------------------------------------

test('clampVideoDuration enforces exact integer bounds per backend', () => {
  assert.equal(clampVideoDuration('kling-4.5-i2v', 1), 3);
  assert.equal(clampVideoDuration('kling-4.5-i2v', 10.6), 11);
  assert.equal(clampVideoDuration('kling-4.5-i2v', 90), 45);
  assert.equal(clampVideoDuration('kling-4.5-t2v', 2), 3);
  assert.equal(clampVideoDuration('kling-4.5-t2v', 45), 45);
  assert.equal(clampVideoDuration('kling-4.5-t2v', 60), 45);
  assert.equal(clampVideoDuration('kling-4.5-t2v', Number.NaN), 3);

  assert.equal(clampVideoDuration('kling-4.0-r2v', 1), 3);
  assert.equal(clampVideoDuration('kling-4.0-r2v', 15), 15);
  assert.equal(clampVideoDuration('kling-4.0-r2v', 45), 30);
  assert.equal(clampVideoDuration('kling-4.0-flash-r2v', 2), 3);
  assert.equal(clampVideoDuration('kling-4.0-flash-r2v', 31), 30);

  assert.equal(clampVideoDuration('seedance-2.0', 2), 4);
  assert.equal(clampVideoDuration('seedance-2.0', 25), 15);
  assert.equal(clampVideoDuration('seedance-2.5-us', 2), 4);
  assert.equal(clampVideoDuration('seedance-2.5-us', 45), 30);
});

test('normalizeVideoResolution maps requested resolutions to backend capabilities', () => {
  assert.equal(normalizeVideoResolution('kling-4.5-i2v', '480p'), '480p');
  assert.equal(normalizeVideoResolution('kling-4.5-i2v', '720p'), '1080p');
  assert.equal(normalizeVideoResolution('kling-4.5-i2v', '1080p'), '1080p');
  assert.equal(normalizeVideoResolution('kling-4.5-t2v', '480p'), '480p');
  assert.equal(normalizeVideoResolution('kling-4.5-t2v', '720p'), '1080p');
  assert.equal(normalizeVideoResolution('kling-4.5-t2v', '1080p'), '1080p');

  assert.equal(normalizeVideoResolution('kling-4.0-r2v', '480p'), '720p');
  assert.equal(normalizeVideoResolution('kling-4.0-r2v', '720p'), '720p');
  assert.equal(normalizeVideoResolution('kling-4.0-r2v', '1080p'), '1080p');

  assert.equal(normalizeVideoResolution('kling-4.0-flash-r2v', '480p'), '720p');
  assert.equal(normalizeVideoResolution('kling-4.0-flash-r2v', '720p'), '720p');
  assert.equal(normalizeVideoResolution('kling-4.0-flash-r2v', '1080p'), '720p');

  assert.equal(normalizeVideoResolution('seedance-2.0', '1080p'), '720p');
  assert.equal(normalizeVideoResolution('seedance-2.5-us', '1080p'), '1080p');
});

// ---------------------------------------------------------------------------
// 2. Payload construction
// ---------------------------------------------------------------------------

test('buildFalVideoRequestBody constructs exact kling-4.5-i2v payloads', () => {
  const withEnd = buildFalVideoRequestBody({
    backend: 'kling-4.5-i2v',
    prompt: 'sakuga duel under falling petals',
    aspectRatio: '16:9',
    durationSec: 12.4,
    resolution: '480p',
    startImageUrl: 'https://fal.media/start.png',
    endImageUrl: 'https://fal.media/end.png',
  });
  assert.deepEqual(withEnd, {
    prompt: 'sakuga duel under falling petals',
    start_image_url: 'https://fal.media/start.png',
    end_image_url: 'https://fal.media/end.png',
    duration: 12,
    resolution: '480p',
  });

  const withoutEnd = buildFalVideoRequestBody({
    backend: 'kling-4.5-i2v',
    prompt: 'quiet shrine courtyard',
    aspectRatio: '16:9',
    durationSec: 99,
    resolution: '720p',
    startImageUrl: 'https://fal.media/start.png',
  });
  assert.deepEqual(withoutEnd, {
    prompt: 'quiet shrine courtyard',
    start_image_url: 'https://fal.media/start.png',
    duration: 45,
    resolution: '1080p',
  });
  assert.equal('end_image_url' in withoutEnd, false);
});

test('buildFalVideoRequestBody constructs exact kling-4.5-t2v payloads', () => {
  const draft = buildFalVideoRequestBody({
    backend: 'kling-4.5-t2v',
    prompt: 'anime train passing over a sunlit bridge',
    aspectRatio: '16:9',
    durationSec: 2,
    resolution: '480p',
  });
  assert.deepEqual(draft, {
    prompt: 'anime train passing over a sunlit bridge',
    aspect_ratio: '16:9',
    duration: 3,
    resolution: '480p',
  });

  const hd = buildFalVideoRequestBody({
    backend: 'kling-4.5-t2v',
    prompt: 'anime train passing over a sunlit bridge',
    aspectRatio: '9:16',
    durationSec: 45,
    resolution: '720p',
  });
  assert.deepEqual(hd, {
    prompt: 'anime train passing over a sunlit bridge',
    aspect_ratio: '9:16',
    duration: 45,
    resolution: '1080p',
  });
});

test('buildFalVideoRequestBody constructs exact kling-4.0-r2v and kling-4.0-flash-r2v payloads', () => {
  const twelveImages = Array.from({ length: 12 }, (_, i) => `https://fal.media/ref_${i + 1}.png`);

  const r2v = buildFalVideoRequestBody({
    backend: 'kling-4.0-r2v',
    prompt: 'sword clash following reference motion',
    aspectRatio: '16:9',
    durationSec: 35,
    resolution: '1080p',
    generateAudio: true,
    uploadedVideos: ['https://fal.media/guide.mp4'],
    uploadedImages: twelveImages,
  });
  assert.deepEqual(r2v, {
    prompt: 'sword clash following reference motion',
    video_urls: ['https://fal.media/guide.mp4'],
    image_urls: twelveImages.slice(0, 10),
    aspect_ratio: '16:9',
    duration: 30,
    resolution: '1080p',
    keep_audio: false,
  });

  const r2vKeepAudio = buildFalVideoRequestBody({
    backend: 'kling-4.0-r2v',
    prompt: 'keep guide dialogue audio',
    aspectRatio: '16:9',
    durationSec: 8,
    resolution: '480p',
    generateAudio: false,
    uploadedVideos: ['https://fal.media/guide.mp4'],
    uploadedImages: [],
  });
  assert.deepEqual(r2vKeepAudio, {
    prompt: 'keep guide dialogue audio',
    video_urls: ['https://fal.media/guide.mp4'],
    aspect_ratio: '16:9',
    duration: 8,
    resolution: '720p',
    keep_audio: true,
  });
  assert.equal('image_urls' in r2vKeepAudio, false);

  const flash = buildFalVideoRequestBody({
    backend: 'kling-4.0-flash-r2v',
    prompt: 'fast draft V2V',
    aspectRatio: '16:9',
    durationSec: 10,
    resolution: '1080p',
    generateAudio: true,
    uploadedVideos: ['https://fal.media/guide.mp4'],
    uploadedImages: twelveImages,
  });
  assert.deepEqual(flash, {
    prompt: 'fast draft V2V',
    video_urls: ['https://fal.media/guide.mp4'],
    image_urls: twelveImages.slice(0, 10),
    aspect_ratio: '16:9',
    duration: 10,
    resolution: '720p',
    keep_audio: false,
  });
});

// ---------------------------------------------------------------------------
// 3. Security path vetting for startImagePath / endImagePath & optional guidePath
// ---------------------------------------------------------------------------

test('generateAnimeVideo vets startImagePath and endImagePath against studio media roots', async () => {
  const assetsDir = folderIn('assets');
  const validStart = path.join(assetsDir, 'start.png');
  fs.writeFileSync(validStart, 'png-bytes');

  const outsideStart = path.join(os.tmpdir(), `kling-outside-start-${RUN}.png`);
  const outsideEnd = path.join(os.tmpdir(), `kling-outside-end-${RUN}.png`);
  fs.writeFileSync(outsideStart, 'x');
  fs.writeFileSync(outsideEnd, 'x');

  try {
    await assert.rejects(
      generateAnimeVideo(db, {
        shotId: 'kling-sec-shot',
        backend: 'kling-4.5-i2v',
        prompt: 'hero draws katana',
        startImagePath: outsideStart,
        aspectRatio: '16:9',
        durationSec: 5,
      }),
      /assets or exports folder/
    );

    await assert.rejects(
      generateAnimeVideo(db, {
        shotId: 'kling-sec-shot',
        backend: 'kling-4.5-i2v',
        prompt: 'hero draws katana',
        startImagePath: validStart,
        endImagePath: outsideEnd,
        aspectRatio: '16:9',
        durationSec: 5,
      }),
      /assets or exports folder/
    );
  } finally {
    fs.rmSync(outsideStart, { force: true });
    fs.rmSync(outsideEnd, { force: true });
  }

  // Missing file inside library is rejected
  await assert.rejects(
    generateAnimeVideo(db, {
      shotId: 'kling-sec-shot',
      backend: 'kling-4.5-i2v',
      prompt: 'hero draws katana',
      startImagePath: path.join('assets', RUN, 'does-not-exist.png'),
      aspectRatio: '16:9',
      durationSec: 5,
    }),
    /not found/
  );
});

test('generateAnimeVideo enforces optional vs required guidePath rules per Kling backend', async () => {
  const assetsDir = folderIn('assets');
  const validStart = path.join(assetsDir, 'kling_start.png');
  fs.writeFileSync(validStart, 'png-bytes');

  // kling-4.5-i2v with neither startImagePath nor guidePath -> rejected
  await assert.rejects(
    generateAnimeVideo(db, {
      shotId: 'kling-opt-shot',
      backend: 'kling-4.5-i2v',
      prompt: 'missing both inputs',
      aspectRatio: '16:9',
      durationSec: 5,
    }),
    /startImagePath or a guidePath/
  );

  // kling-4.5-i2v with valid startImagePath and NO guidePath -> passes vetting, fails only on missing FAL_KEY
  await assert.rejects(
    generateAnimeVideo(db, {
      shotId: 'kling-opt-shot',
      backend: 'kling-4.5-i2v',
      prompt: 'valid start image without guide',
      startImagePath: validStart,
      aspectRatio: '16:9',
      durationSec: 5,
    }),
    /no fal\.ai key/
  );

  // kling-4.5-t2v with NO guidePath -> passes vetting, fails only on missing FAL_KEY
  await assert.rejects(
    generateAnimeVideo(db, {
      shotId: 'kling-opt-shot',
      backend: 'kling-4.5-t2v',
      prompt: 'pure text to video',
      aspectRatio: '16:9',
      durationSec: 8,
    }),
    /no fal\.ai key/
  );

  // kling-4.0-r2v and kling-4.0-flash-r2v still require guidePath
  for (const backend of ['kling-4.0-r2v', 'kling-4.0-flash-r2v'] as const) {
    await assert.rejects(
      generateAnimeVideo(db, {
        shotId: 'kling-opt-shot',
        backend,
        prompt: 'needs guide video',
        aspectRatio: '16:9',
        durationSec: 8,
      }),
      /Exported screening video not found/
    );
  }
});

// ---------------------------------------------------------------------------
// 4. promoteVideoDraft validation (zero network calls)
// ---------------------------------------------------------------------------

function seedRender(overrides: Partial<Omit<VideoRenderRecord, 'backend'>> & { id: string; backend: string }): VideoRenderRecord {
  const rec: VideoRenderRecord = {
    id: overrides.id,
    shotId: overrides.shotId ?? 'promote-shot',
    backend: overrides.backend as VideoRenderRecord['backend'],
    status: overrides.status ?? 'completed',
    prompt: overrides.prompt ?? 'moonlit rooftop',
    guideUrl: overrides.guideUrl ?? '',
    guidePath: overrides.guidePath ?? '',
    outputUrl: overrides.outputUrl ?? '/exports/promote-shot/out.mp4',
    outputPath: overrides.outputPath ?? null,
    workflowPath: overrides.workflowPath ?? null,
    draftId: overrides.draftId === undefined ? 'fala1_valid_draft_123' : overrides.draftId,
    resolution: overrides.resolution ?? '480p',
    durationSec: overrides.durationSec ?? 10,
    estimatedCostUsd: overrides.estimatedCostUsd ?? 0.49,
    actualCostUsd: overrides.actualCostUsd ?? null,
    createdAt: overrides.createdAt ?? Date.now(),
  };
  db.saveVideoRender(rec);
  return rec;
}

test('promoteVideoDraft validates source render, backend, status, resolution, and draft_id before network', async () => {
  // 1. Missing render and no explicit draftId
  await assert.rejects(
    promoteVideoDraft(db, { shotId: 'promote-shot', renderId: 'no-such-render' }),
    /not found/
  );

  // 2. Non-Kling-4.5 backend (Seedance & Kling 4.0)
  seedRender({ id: 'render-seedance', backend: 'seedance-2.5-us', draftId: 'req-123' });
  await assert.rejects(
    promoteVideoDraft(db, { shotId: 'promote-shot', renderId: 'render-seedance' }),
    /Only Kling 4\.5 Preview/
  );

  seedRender({ id: 'render-kling40', backend: 'kling-4.0-r2v', draftId: 'req-456' });
  await assert.rejects(
    promoteVideoDraft(db, { shotId: 'promote-shot', renderId: 'render-kling40' }),
    /Only Kling 4\.5 Preview/
  );

  // 3. Incomplete Kling 4.5 render
  seedRender({ id: 'render-kling45-running', backend: 'kling-4.5-i2v', status: 'running', draftId: 'req-running' });
  await assert.rejects(
    promoteVideoDraft(db, { shotId: 'promote-shot', renderId: 'render-kling45-running' }),
    /not completed yet/
  );

  // 4. Already 1080p render
  seedRender({ id: 'render-kling45-1080p', backend: 'kling-4.5-t2v', resolution: '1080p', draftId: 'fala1_nope' });
  await assert.rejects(
    promoteVideoDraft(db, { shotId: 'promote-shot', renderId: 'render-kling45-1080p' }),
    /already 1080p/
  );

  // 5. Missing draftId
  seedRender({ id: 'render-kling45-nodraft', backend: 'kling-4.5-i2v', draftId: null });
  await assert.rejects(
    promoteVideoDraft(db, { shotId: 'promote-shot', renderId: 'render-kling45-nodraft' }),
    /no Kling 4\.5 draft_id/
  );

  // 6. Render whose draftId only holds the fal.ai requestId (manifest confirms no draftId returned)
  const manifestPath = path.join(DATA, 'render-kling45-reqonly_job.json');
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({ requestId: 'uuid-req-only-999', status: 'completed' }),
    'utf8'
  );
  seedRender({
    id: 'render-kling45-reqonly',
    backend: 'kling-4.5-i2v',
    draftId: 'uuid-req-only-999',
    workflowPath: manifestPath,
  });
  await assert.rejects(
    promoteVideoDraft(db, { shotId: 'promote-shot', renderId: 'render-kling45-reqonly' }),
    /only a fal\.ai request ID was saved/
  );

  // 7. Valid completed 480p Kling 4.5 draft passes all validations and stops at missing FAL_KEY (no network!)
  seedRender({
    id: 'render-kling45-good',
    backend: 'kling-4.5-i2v',
    status: 'completed',
    resolution: '480p',
    draftId: 'fala1_ready_to_promote',
  });
  await assert.rejects(
    promoteVideoDraft(db, { shotId: 'promote-shot', renderId: 'render-kling45-good' }),
    /no fal\.ai key/
  );

  // 8. Explicit draftId override passes validation and stops at missing FAL_KEY (no network!)
  await assert.rejects(
    promoteVideoDraft(db, {
      shotId: 'promote-shot',
      renderId: 'external-render-id',
      draftId: 'fala1_explicit_override',
    }),
    /no fal\.ai key/
  );
});
