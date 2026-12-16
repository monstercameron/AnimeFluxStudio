import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

// Redirect DB, settings, and logs to a throwaway folder BEFORE loading server modules.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'video-scopes-test-'));
const DATA = path.join(TMP, 'data');
fs.mkdirSync(DATA, { recursive: true });
process.env.USERPROFILE = TMP;
process.env.HOME = TMP;
process.env.ANIMEFLUX_SETTINGS_PATH = path.join(DATA, 'studio-settings.json');
process.env.ANIMEFLUX_DB_PATH = path.join(DATA, 'animeflux.sqlite');
process.env.ANIMEFLUX_LOG_LEVEL = 'error';

const { initLogs } = await import('../../server/logger');
initLogs({ dbPath: process.env.ANIMEFLUX_DB_PATH, source: 'server' });
const { runFfmpeg } = await import('../../server/videoExporter');
const {
  analyzeVideoScopes,
  detectVideoCuts,
  extractVideoFilmstrip,
  lumaToIre,
} = await import('../../server/videoScopes');

const ASSETS_ROOT = path.resolve(process.cwd(), 'assets');
const CREATED_ASSETS = !fs.existsSync(ASSETS_ROOT);
const FIXTURE_DIR = path.join(ASSETS_ROOT, `test-video-scopes-${crypto.randomUUID()}`);

let fixtureRel = '';

function decimalPlaces(n: number): number {
  const s = String(n);
  const dot = s.indexOf('.');
  return dot === -1 ? 0 : s.length - dot - 1;
}

before(async () => {
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
  const fixturePath = path.join(FIXTURE_DIR, 'broadcast_fixture.mp4');

  // 3.0s 24fps 640x360 synthetic fixture:
  //   0.0–1.0s: bright SMPTE color bars
  //   1.0–1.5s: pure black
  //   1.5–3.0s: static red frame (tests hard cuts at ~1.0s & ~1.5s, black span 1.0–1.5s, freeze span 1.5–3.0s)
  await runFfmpeg([
    '-y',
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'smptebars=s=640x360:r=24:d=1.0',
    '-f',
    'lavfi',
    '-i',
    'color=c=black:s=640x360:r=24:d=0.5',
    '-f',
    'lavfi',
    '-i',
    'color=c=red:s=640x360:r=24:d=1.5',
    '-filter_complex',
    '[0:v][1:v][2:v]concat=n=3:v=1:a=0',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-preset',
    'ultrafast',
    fixturePath,
  ]);

  fixtureRel = path.relative(process.cwd(), fixturePath).split(path.sep).join('/');
});

after(() => {
  fs.rmSync(FIXTURE_DIR, { recursive: true, force: true });
  if (CREATED_ASSETS) {
    try {
      fs.rmdirSync(ASSETS_ROOT);
    } catch {
      // Leave if non-empty
    }
  }
  if (path.basename(TMP).startsWith('video-scopes-test-')) {
    fs.rmSync(TMP, { recursive: true, force: true });
  }
});

test('all videoScopes functions reject paths outside assets/ and exports/', async () => {
  const outside = path.join(TMP, 'outside.mp4');
  fs.writeFileSync(outside, 'not-allowed');
  await assert.rejects(() => analyzeVideoScopes({ path: outside }), /assets or exports folder/);
  await assert.rejects(() => detectVideoCuts({ path: outside }), /assets or exports folder/);
  await assert.rejects(() => extractVideoFilmstrip({ path: outside }), /assets or exports folder/);
});

test('lumaToIre maps studio-swing 16..235 to 0..100 IRE clamped to 0..109', () => {
  assert.equal(lumaToIre(0), 0);
  assert.equal(lumaToIre(16), 0);
  assert.equal(lumaToIre(235), 100);
  assert.equal(lumaToIre(255), 109);
  assert.ok(lumaToIre(125.5) > 49 && lumaToIre(125.5) < 51);
});

test('analyzeVideoScopes renders 1280x360 broadcast scope PNG and valid telemetry on SMPTE bars', async () => {
  const res = await analyzeVideoScopes({ path: fixtureRel, atSec: 0.5 });

  assert.equal(res.width, 640);
  assert.equal(res.height, 360);
  assert.equal(res.fps, 24);
  assert.ok(Math.abs(res.durationSeconds - 3.0) < 0.1, `Expected ~3.0s duration, got ${res.durationSeconds}`);
  assert.ok(res.frameCount >= 70 && res.frameCount <= 74, `Expected ~72 frames, got ${res.frameCount}`);
  assert.equal(res.atSec, 0.5);
  assert.equal(res.frameNumber, 12);
  assert.equal(res.scopeWidth, 1280);
  assert.equal(res.scopeHeight, 360);
  assert.equal(res.mimeType, 'image/png');
  assert.ok(res.pixelFormat.length > 0);
  assert.ok(res.colorSpace.length > 0);

  // Verify PNG magic signature and IHDR width/height
  const pngBuf = Buffer.from(res.imageBase64, 'base64');
  assert.equal(pngBuf[0], 0x89);
  assert.equal(pngBuf[1], 0x50);
  assert.equal(pngBuf[2], 0x4e);
  assert.equal(pngBuf[3], 0x47);
  assert.equal(pngBuf.readUInt32BE(16), 1280);
  assert.equal(pngBuf.readUInt32BE(20), 360);

  // Verify luma and saturation ranges on SMPTE color bars
  assert.ok(res.luma.min >= 0 && res.luma.max <= 255);
  assert.ok(res.luma.min <= res.luma.avg && res.luma.avg <= res.luma.max);
  assert.ok(res.luma.avg > 50 && res.luma.avg < 200, `Expected mid luma avg, got ${res.luma.avg}`);
  assert.ok(res.luma.minIre >= 0 && res.luma.maxIre <= 109);
  assert.ok(res.luma.avgIre > 20 && res.luma.avgIre < 95);
  assert.ok(res.saturation.avg > 20, `Expected saturation.avg > 20 on color bars, got ${res.saturation.avg}`);
  assert.ok(res.saturation.min <= res.saturation.avg && res.saturation.avg <= res.saturation.max);

  // Uniform precision checks (4 dp time, 3 dp fps, 2 dp metrics)
  assert.ok(decimalPlaces(res.atSec) <= 4);
  assert.ok(decimalPlaces(res.durationSeconds) <= 4);
  assert.ok(decimalPlaces(res.fps) <= 3);
  for (const val of [
    res.luma.min,
    res.luma.avg,
    res.luma.max,
    res.luma.low10,
    res.luma.high90,
    res.luma.minIre,
    res.luma.avgIre,
    res.luma.maxIre,
    res.luma.clippedWhitePct,
    res.luma.crushedBlackPct,
    res.saturation.min,
    res.saturation.avg,
    res.saturation.max,
    res.chroma.uAvg,
    res.chroma.vAvg,
  ]) {
    assert.ok(Number.isFinite(val));
    assert.ok(decimalPlaces(val) <= 2, `Expected <=2 decimal places, got ${val}`);
  }

  // frameNumber input resolves identically to frame 12 (0.5s at 24fps)
  const byFrame = await analyzeVideoScopes({ path: fixtureRel, frameNumber: 12, width: 960 });
  assert.equal(byFrame.frameNumber, 12);
  assert.equal(byFrame.atSec, 0.5);
  const byFramePng = Buffer.from(byFrame.imageBase64, 'base64');
  assert.equal(byFramePng.readUInt32BE(16), 960);
  assert.equal(byFramePng.readUInt32BE(20), 360);
});

test('analyzeVideoScopes flags black segment with low luma, >90% crushed black, and warnings', async () => {
  const res = await analyzeVideoScopes({ path: fixtureRel, atSec: 1.25 });

  assert.equal(res.atSec, 1.25);
  assert.equal(res.frameNumber, 30);
  assert.ok(res.luma.avg < 20, `Expected luma.avg < 20 on black segment, got ${res.luma.avg}`);
  assert.ok(
    res.luma.crushedBlackPct > 90,
    `Expected luma.crushedBlackPct > 90 on black segment, got ${res.luma.crushedBlackPct}`
  );
  assert.ok(res.warnings.length > 0, 'Expected diagnostic warnings on pure black frame');
});

test('detectVideoCuts detects cuts (~1.0s & ~1.5s), black span (1.0-1.5s), freeze span (1.5-3.0s), and contiguous shots', async () => {
  const res = await detectVideoCuts({ path: fixtureRel });

  assert.equal(res.width, 640);
  assert.equal(res.height, 360);
  assert.equal(res.fps, 24);
  assert.ok(Math.abs(res.durationSeconds - 3.0) < 0.1);
  assert.ok(res.frameCount >= 70);

  // Hard cuts near 1.0s and 1.5s
  assert.ok(res.cuts.length >= 2, `Expected >=2 cuts, got ${JSON.stringify(res.cuts)}`);
  const cutNear1 = res.cuts.find((c) => Math.abs(c.timeSeconds - 1.0) < 0.15);
  const cutNear15 = res.cuts.find((c) => Math.abs(c.timeSeconds - 1.5) < 0.15);
  assert.ok(cutNear1, `Expected a cut near 1.0s, got ${JSON.stringify(res.cuts)}`);
  assert.ok(cutNear15, `Expected a cut near 1.5s, got ${JSON.stringify(res.cuts)}`);
  assert.ok(Math.abs(cutNear1.frame - 24) <= 2);
  assert.ok(Math.abs(cutNear15.frame - 36) <= 2);

  // Black span covering ~1.0-1.5s
  assert.ok(res.blackSpans.length >= 1, 'Expected at least 1 black span');
  const black = res.blackSpans.find(
    (b) => Math.abs(b.startSeconds - 1.0) < 0.15 && Math.abs(b.endSeconds - 1.5) < 0.15
  );
  assert.ok(black, `Expected black span near 1.0–1.5s, got ${JSON.stringify(res.blackSpans)}`);
  assert.ok(Math.abs(black.durationSeconds - 0.5) < 0.15);

  // Freeze span covering static red segment ~1.5-3.0s
  assert.ok(res.freezeSpans.length >= 1, 'Expected at least 1 freeze span');
  const redFreeze = res.freezeSpans.find(
    (f) => f.startSeconds >= 1.35 && f.startSeconds <= 1.7 && f.endSeconds >= 2.8 && f.durationSeconds >= 1.2
  );
  assert.ok(redFreeze, `Expected freeze span covering ~1.5–3.0s, got ${JSON.stringify(res.freezeSpans)}`);

  // Contiguous shots table with exact frame counts
  assert.ok(res.shots.length >= 3, `Expected >=3 shots, got ${res.shots.length}`);
  assert.equal(res.shots[0].startSeconds, 0);
  assert.equal(res.shots[0].startFrame, 0);
  assert.equal(res.shots[res.shots.length - 1].endSeconds, res.durationSeconds);
  assert.equal(res.shots[res.shots.length - 1].endFrame, res.frameCount);

  let totalFrames = 0;
  for (let i = 0; i < res.shots.length; i++) {
    const shot = res.shots[i];
    assert.equal(shot.index, i);
    assert.equal(shot.frameCount, shot.endFrame - shot.startFrame);
    assert.ok(shot.frameCount > 0);
    assert.ok(decimalPlaces(shot.startSeconds) <= 4);
    assert.ok(decimalPlaces(shot.endSeconds) <= 4);
    assert.ok(decimalPlaces(shot.durationSeconds) <= 4);
    if (i > 0) {
      assert.equal(shot.startSeconds, res.shots[i - 1].endSeconds);
      assert.equal(shot.startFrame, res.shots[i - 1].endFrame);
    }
    totalFrames += shot.frameCount;
  }
  assert.equal(totalFrames, res.frameCount);
});

test('extractVideoFilmstrip returns 6 valid JPEG thumbnails and hits LRU cache identically', async () => {
  const first = await extractVideoFilmstrip({ path: fixtureRel, count: 6, cellWidth: 160 });

  assert.equal(first.width, 640);
  assert.equal(first.height, 360);
  assert.equal(first.fps, 24);
  assert.equal(first.startSeconds, 0);
  assert.equal(first.endSeconds, first.durationSeconds);
  assert.equal(first.thumbnails.length, 6);

  for (let i = 0; i < first.thumbnails.length; i++) {
    const thumb = first.thumbnails[i];
    assert.equal(thumb.index, i);
    assert.equal(thumb.mimeType, 'image/jpeg');
    assert.equal(thumb.width, 160);
    assert.equal(thumb.height, 90);
    assert.ok(decimalPlaces(thumb.atSec) <= 4);
    if (i > 0) {
      assert.ok(thumb.atSec > first.thumbnails[i - 1].atSec);
      assert.ok(thumb.frameNumber >= first.thumbnails[i - 1].frameNumber);
    }
    const buf = Buffer.from(thumb.dataBase64, 'base64');
    assert.equal(buf[0], 0xff, `Thumbnail ${i} missing JPEG SOI byte 0`);
    assert.equal(buf[1], 0xd8, `Thumbnail ${i} missing JPEG SOI byte 1`);
    assert.equal(buf[buf.length - 2], 0xff, `Thumbnail ${i} missing JPEG EOI byte -2`);
    assert.equal(buf[buf.length - 1], 0xd9, `Thumbnail ${i} missing JPEG EOI byte -1`);
    assert.ok(buf.length > 100, `Thumbnail ${i} unexpectedly tiny: ${buf.length} bytes`);
  }

  // Second identical call hits the in-memory LRU cache and returns an identical payload
  const t0 = performance.now();
  const second = await extractVideoFilmstrip({ path: fixtureRel, count: 6, cellWidth: 160 });
  const cacheMs = performance.now() - t0;

  assert.deepEqual(second, first);
  assert.ok(cacheMs < 50, `Expected cached filmstrip call to be fast (<50ms), took ${cacheMs.toFixed(1)}ms`);

  // Mutating returned object must not corrupt cached copy
  second.thumbnails[0].dataBase64 = 'mutated';
  const third = await extractVideoFilmstrip({ path: fixtureRel, count: 6, cellWidth: 160 });
  assert.deepEqual(third, first);
});
