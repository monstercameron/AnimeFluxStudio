import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

// Redirect DB, settings, and logs to a throwaway folder BEFORE loading server modules.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'video-qa-test-'));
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
  checkVideoContinuity,
  compareGuideAndTake,
  extractVideoFrame,
  inspectVideoFrames,
  probeVideoMetadata,
} = await import('../../server/videoQa');

const RUN = `.qa-test-${crypto.randomBytes(6).toString('hex')}`;
const EXPORTS_ROOT = path.resolve(process.cwd(), 'exports');
const TEST_DIR = path.join(EXPORTS_ROOT, RUN);
const CREATED_EXPORTS = !fs.existsSync(EXPORTS_ROOT);

let smoothVideoRel = '';
let smoothVideo2Rel = '';
let problemVideoRel = '';

before(async () => {
  fs.mkdirSync(TEST_DIR, { recursive: true });

  const smooth1 = path.join(TEST_DIR, 'smooth1.mp4');
  const smooth2 = path.join(TEST_DIR, 'smooth2.mp4');
  const problem = path.join(TEST_DIR, 'problem.mp4');

  // 1. Clean moving synthetic video (640x360, 24fps, 1.5s) — no cuts, no freezes, no black borders
  await runFfmpeg([
    '-y',
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x360:rate=24:duration=1.5',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-preset',
    'ultrafast',
    smooth1,
  ]);

  // 2. Second synthetic video (shorter: 1.0s) for guide-vs-take comparison
  await runFfmpeg([
    '-y',
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'smptebars=size=640x360:rate=24:duration=1.0',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-preset',
    'ultrafast',
    smooth2,
  ]);

  // 3. Problem video: 0.8s bright gold + hard cut at 0.8s to 0.8s dark indigo,
  //    padded with 40px top and bottom black letterbox bars (total 640x360).
  await runFfmpeg([
    '-y',
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'color=c=#ffee66:s=640x280:r=24:d=0.8',
    '-f',
    'lavfi',
    '-i',
    'color=c=#1b2448:s=640x280:r=24:d=0.8',
    '-filter_complex',
    '[0:v][1:v]concat=n=2:v=1:a=0,pad=640:360:0:40:black',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-preset',
    'ultrafast',
    problem,
  ]);

  smoothVideoRel = path.relative(process.cwd(), smooth1).split(path.sep).join('/');
  smoothVideo2Rel = path.relative(process.cwd(), smooth2).split(path.sep).join('/');
  problemVideoRel = path.relative(process.cwd(), problem).split(path.sep).join('/');
});

after(() => {
  fs.rmSync(TEST_DIR, { recursive: true, force: true });
  if (CREATED_EXPORTS) {
    try {
      fs.rmdirSync(EXPORTS_ROOT);
    } catch {
      // Leave if non-empty
    }
  }
  if (path.basename(TMP).startsWith('video-qa-test-')) {
    fs.rmSync(TMP, { recursive: true, force: true });
  }
});

test('all videoQa functions reject paths outside assets/ and exports/', async () => {
  const outside = path.join(TMP, 'outside.mp4');
  fs.writeFileSync(outside, 'not-allowed');
  await assert.rejects(() => extractVideoFrame({ path: outside, atSec: 0 }), /assets or exports folder/);
  await assert.rejects(() => inspectVideoFrames({ path: outside }), /assets or exports folder/);
  await assert.rejects(
    () => compareGuideAndTake({ guidePath: outside, takePath: smoothVideoRel }),
    /assets or exports folder/
  );
  await assert.rejects(() => checkVideoContinuity({ path: outside }), /assets or exports folder/);
  await assert.rejects(
    () => extractVideoFrame({ path: smoothVideoRel, atSec: 0, outDir: '../../outside' }),
    /inside the studio exports folder/
  );
});

test('extractVideoFrame extracts a crisp full-resolution PNG inside exports/', async () => {
  const res = await extractVideoFrame({
    path: smoothVideoRel,
    atSec: 0.5,
    outDir: `exports/${RUN}/frames`,
    outName: 'beat01',
  });
  assert.equal(res.width, 640);
  assert.equal(res.height, 360);
  assert.equal(res.atSec, 0.5);
  assert.ok(res.path.endsWith('/frames/beat01.png'));
  assert.ok(fs.existsSync(res.absolutePath));

  const buf = fs.readFileSync(res.absolutePath);
  // PNG magic header
  assert.equal(buf[0], 0x89);
  assert.equal(buf[1], 0x50);
  assert.equal(buf[2], 0x4e);
  assert.equal(buf[3], 0x47);
  assert.ok(buf.length > 1000);
});

test('inspectVideoFrames produces high-res contact sheet, supports normalized crop & fullRes PNGs', async () => {
  const sheet = await inspectVideoFrames({
    path: smoothVideoRel,
    count: 6,
    maxWidth: 640,
  });
  assert.equal(sheet.sourceWidth, 640);
  assert.equal(sheet.sourceHeight, 360);
  assert.equal(sheet.fullRes, false);
  assert.equal(sheet.cellWidth, 640);
  assert.equal(sheet.cellHeight, 360);
  assert.equal(sheet.columns, 3);
  assert.equal(sheet.rows, 2);
  assert.equal(sheet.frames.length, 6);
  assert.equal(sheet.mimeType, 'image/jpeg');
  assert.equal(sheet.images.length, 1);
  const jpgBuf = Buffer.from(sheet.imageBase64!, 'base64');
  assert.equal(jpgBuf[0], 0xff);
  assert.equal(jpgBuf[1], 0xd8);

  // Full-res + 4x zoom crop (0.5 x 0.5 of 640x360 = 320x180)
  const zoomed = await inspectVideoFrames({
    path: smoothVideoRel,
    times: [0.1, 0.7],
    crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 },
    fullRes: true,
  });
  assert.equal(zoomed.fullRes, true);
  assert.equal(zoomed.images.length, 2);
  assert.deepEqual(zoomed.crop, { x: 160, y: 90, w: 320, h: 180 });
  assert.equal(zoomed.images[0].mimeType, 'image/png');
  assert.equal(zoomed.images[0].width, 320);
  assert.equal(zoomed.images[0].height, 180);

  // Explicit frameNumbers works
  const byFrames = await inspectVideoFrames({
    path: smoothVideoRel,
    frameNumbers: [0, 12, 24],
    maxWidth: 320,
  });
  assert.equal(byFrames.frames.length, 3);
  assert.equal(byFrames.cellWidth, 320);

  // fullRes rejects > 4 frames
  await assert.rejects(
    () => inspectVideoFrames({ path: smoothVideoRel, times: [0, 0.2, 0.4, 0.6, 0.8], fullRes: true }),
    /at most 4 frames/
  );
});

test('compareGuideAndTake stacks matched timestamps side-by-side at 1280px wide', async () => {
  const cmp = await compareGuideAndTake({
    guidePath: smoothVideoRel,
    takePath: smoothVideo2Rel,
    count: 4,
  });
  assert.equal(cmp.frames.length, 4);
  assert.equal(cmp.cellWidth, 640);
  assert.equal(cmp.cellHeight, 360);
  assert.equal(cmp.width, 1280);
  assert.ok(cmp.height >= 360 * 4);
  assert.ok(cmp.commonDurationSec <= 1.05);
  assert.equal(cmp.mimeType, 'image/jpeg');
  const buf = Buffer.from(cmp.imageBase64, 'base64');
  assert.equal(buf[0], 0xff);
  assert.equal(buf[1], 0xd8);
});

test('checkVideoContinuity distinguishes clean footage from hard cuts, freezes, and black borders', async () => {
  const clean = await checkVideoContinuity({ path: smoothVideoRel });
  assert.equal(clean.width, 640);
  assert.equal(clean.height, 360);
  assert.equal(clean.cuts.length, 0);
  assert.equal(clean.frozenSpans.length, 0);
  assert.equal(clean.blackBorders.hasBlackBorders, false);
  assert.equal(clean.ok, true);

  const meta = await probeVideoMetadata(path.resolve(process.cwd(), problemVideoRel));
  assert.equal(meta.width, 640);
  assert.equal(meta.height, 360);

  const issues = await checkVideoContinuity({
    path: problemVideoRel,
    jumpThreshold: 10,
    borderThreshold: 16,
  });
  assert.equal(issues.ok, false);
  assert.ok(issues.cuts.length >= 1, 'Expected at least one detected scene jump at 0.8s');
  assert.ok(Math.abs(issues.cuts[0].timeSec - 0.8) < 0.15, `Cut time ${issues.cuts[0].timeSec} should be near 0.8s`);
  assert.ok(issues.frozenSpans.length >= 1, 'Expected frozen spans on static color segments');
  assert.equal(issues.blackBorders.hasBlackBorders, true, 'Expected letterbox detection');
  assert.ok(issues.blackBorders.top >= 36, `Expected top border ~40px, got ${issues.blackBorders.top}`);
  assert.ok(issues.blackBorders.bottom >= 36, `Expected bottom border ~40px, got ${issues.blackBorders.bottom}`);
  assert.ok(issues.warnings.length >= 3);
});
