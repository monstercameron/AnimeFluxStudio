import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// Redirect DB, settings, and logs to a throwaway folder BEFORE loading server modules.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'headless-vp-test-'));
const DATA = path.join(TMP, 'data');
fs.mkdirSync(DATA, { recursive: true });
process.env.USERPROFILE = TMP;
process.env.HOME = TMP;
process.env.ANIMEFLUX_SETTINGS_PATH = path.join(DATA, 'studio-settings.json');
process.env.ANIMEFLUX_DB_PATH = path.join(DATA, 'animeflux.sqlite');
process.env.ANIMEFLUX_LOG_LEVEL = 'error';

const { initLogs } = await import('../../server/logger');
initLogs({ dbPath: process.env.ANIMEFLUX_DB_PATH, source: 'server' });
const { AnimeFluxDB } = await import('../../server/db');
const { createSamuraiDuelShot } = await import('../../src/core/samuraiDuel');
const { exportShotGuide, renderShotPreviewFrames, resolveShotFrameSize } = await import('../../server/headlessViewport');
const { probeVideoMetadata } = await import('../../server/videoQa');
const { visualQaModule } = await import('../../mcp/tools/visualQa');

const createdExportDirs: string[] = [];
const openDbs: InstanceType<typeof AnimeFluxDB>[] = [];

after(() => {
  for (const db of openDbs) {
    try {
      db.raw.close();
    } catch {
      // ignore
    }
  }
  for (const dir of createdExportDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if (path.basename(TMP).startsWith('headless-vp-test-')) {
    try {
      fs.rmSync(TMP, { recursive: true, force: true });
    } catch {
      // ignore if Windows still holds a handle briefly
    }
  }
});

test('resolveShotFrameSize matches ViewportEngine 720p aspect ratios', () => {
  assert.deepEqual(resolveShotFrameSize('16:9'), { width: 1280, height: 720 });
  assert.deepEqual(resolveShotFrameSize('9:16'), { width: 720, height: 1280 });
  assert.deepEqual(resolveShotFrameSize('1:1'), { width: 720, height: 720 });
  assert.deepEqual(resolveShotFrameSize('21:9'), { width: 1680, height: 720 });
});

test('renderShotPreviewFrames renders Samurai Duel contact sheet with actor screen telemetry', async () => {
  const shot = createSamuraiDuelShot();
  const expected320 = resolveShotFrameSize(shot.aspectRatio, 320);
  const res = await renderShotPreviewFrames(shot, {
    times: [0.5, 4.0, 12.0, 20.0],
    passMode: 'guide',
    width: 320,
    showContacts: true,
  });

  assert.equal(res.passMode, 'guide');
  assert.equal(res.frames.length, 4);
  assert.equal(res.cellWidth, expected320.width);
  assert.equal(res.cellHeight, expected320.height);
  assert.equal(res.columns, 3);
  assert.equal(res.rows, 2);
  assert.equal(res.mimeType, 'image/jpeg');

  const jpg = Buffer.from(res.imageBase64, 'base64');
  assert.equal(jpg[0], 0xff);
  assert.equal(jpg[1], 0xd8);
  assert.ok(jpg.length > 4000, `Expected rich rendered JPEG, got ${jpg.length} bytes`);

  for (const frame of res.frames) {
    assert.ok(frame.cameraPreset.length > 0);
    assert.ok(frame.cameraLensMm > 0);
    assert.equal(frame.actorScreenPositions.length, 2);
    for (const actor of frame.actorScreenPositions) {
      assert.ok(actor.actorId === 'shiro' || actor.actorId === 'kuro');
      assert.equal(typeof actor.head.x, 'number');
      assert.equal(typeof actor.head.y, 'number');
      assert.equal(typeof actor.hips.x, 'number');
      assert.equal(typeof actor.leftHand.x, 'number');
      assert.equal(typeof actor.rightHand.x, 'number');
    }
  }
});

test('renderShotPreviewFrames renders single full-res PNG and all pass modes (flat, depth, mask, edges)', async () => {
  const shot = createSamuraiDuelShot();
  const expected640 = resolveShotFrameSize(shot.aspectRatio, 640);
  const single = await renderShotPreviewFrames(shot, {
    times: [1.5],
    passMode: 'guide',
    width: 640,
  });
  assert.equal(single.mimeType, 'image/png');
  assert.equal(single.width, expected640.width);
  assert.equal(single.height, expected640.height);
  const png = Buffer.from(single.imageBase64, 'base64');
  assert.equal(png[0], 0x89);
  assert.equal(png[1], 0x50);

  const outputs = new Map<string, string>();
  for (const mode of ['flat', 'depth', 'mask', 'edges'] as const) {
    const r = await renderShotPreviewFrames(shot, {
      times: [1.5],
      passMode: mode,
      width: 240,
    });
    assert.equal(r.passMode, mode);
    assert.ok(r.imageBase64.length > 500);
    outputs.set(mode, r.imageBase64);
  }
  // Ensure distinct pass styles actually render distinct imagery
  assert.notEqual(outputs.get('flat'), outputs.get('depth'));
  assert.notEqual(outputs.get('flat'), outputs.get('mask'));
  assert.notEqual(outputs.get('depth'), outputs.get('edges'));
});

test('renderShotPreviewFrames flags off-screen clipped actors in telemetry', async () => {
  const shot = createSamuraiDuelShot();
  // Push second actor far off-screen to the right and lock camera on first actor
  shot.useAutoCameraCuts = false;
  shot.cameraPresetId = 'bust_portrait';
  for (const kf of shot.actors[1].keyframes) {
    kf.pose.rootPos = [40, 0, 0];
  }
  // Single actor camera target via one-cut auto camera targeting shiro
  shot.useAutoCameraCuts = true;
  shot.cameraCuts = [
    {
      id: 'cut-shiro-only',
      startTime: 0,
      endTime: shot.duration,
      presetId: 'bust_portrait',
      targetActorId: 'shiro',
      actLabel: 'Shiro Tight',
    },
  ];

  const res = await renderShotPreviewFrames(shot, { times: [0.5], width: 240 });
  const kuro = res.frames[0].actorScreenPositions.find((a) => a.actorId === 'kuro')!;
  assert.equal(kuro.visible, false);
  assert.equal(kuro.clipped, true);
  assert.ok(kuro.clippedEdges.length > 0);
});

test('exportShotGuide streams an H.264 yuv420p MP4 directly from headless 3D renderer', async () => {
  const db = new AnimeFluxDB(process.env.ANIMEFLUX_DB_PATH!);
  openDbs.push(db);
  const shotId = `headless-test-${crypto.randomBytes(4).toString('hex')}`;
  const shot = createSamuraiDuelShot();
  db.saveShot(shotId, shot);

  createdExportDirs.push(path.resolve(process.cwd(), 'exports', shotId));

  const exported = await exportShotGuide(db, shotId, {
    startSec: 0,
    endSec: 1.0,
    fps: 12,
    passMode: 'guide',
    width: 320,
    height: 180,
  });

  assert.equal(exported.shotId, shotId);
  assert.equal(exported.width, 320);
  assert.equal(exported.height, 180);
  assert.equal(exported.fps, 12);
  assert.equal(exported.frameCount, 12);
  assert.ok(exported.guideUrl.startsWith(`/exports/${shotId}/guide-headless-`));
  assert.ok(fs.existsSync(exported.guidePath));
  assert.ok(fs.statSync(exported.guidePath).size > 2000);

  const meta = await probeVideoMetadata(exported.guidePath);
  assert.equal(meta.width, 320);
  assert.equal(meta.height, 180);
  assert.ok(meta.durationSec >= 0.9 && meta.durationSec <= 1.2);
  assert.equal(Math.round(meta.fps), 24);
});

test('visualQaModule registers all 8 required MCP tools', () => {
  const registered: string[] = [];
  const fakeServer = {
    registerTool(name: string) {
      registered.push(name);
    },
  };
  const db = new AnimeFluxDB(process.env.ANIMEFLUX_DB_PATH!);
  openDbs.push(db);
  visualQaModule.register(fakeServer as never, { db });

  assert.deepEqual(registered.sort(), [
    'check_video_continuity',
    'compare_guide_and_take',
    'export_shot_guide',
    'extract_video_frame',
    'get_shot_layers',
    'inspect_video_frames',
    'render_shot_preview',
    'set_shot_layer_visibility',
  ]);
});
