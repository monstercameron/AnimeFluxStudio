import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { blankSequence, clipFrames, type CutClip, type Sequence } from '../../src/core/sequence.ts';
import { renderSequence, resolveLutPath } from '../../server/episodeRender.ts';
import { textTrack } from '../../server/sequenceLayers.ts';

const exec = promisify(execFile);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let origCwd = '';
let tmpDir = '';

async function ffmpeg(args: string[]) {
  await exec('ffmpeg', ['-hide_banner', '-v', 'error', '-nostdin', '-y', ...args], { windowsHide: true });
}

async function probeFrameCount(file: string): Promise<number> {
  const { stdout } = await exec('ffprobe', [
    '-v', 'error', '-count_frames', '-select_streams', 'v:0',
    '-show_entries', 'stream=nb_read_frames', '-of', 'default=noprint_wrappers=1:nokey=1', file,
  ], { windowsHide: true });
  return Number(stdout.trim());
}

async function sampleFrameRgb(file: string, frameIndex: number): Promise<[number, number, number]> {
  const { stdout } = await exec('ffmpeg', [
    '-hide_banner', '-v', 'error', '-nostdin', '-i', file,
    '-vf', `select=eq(n\\,${frameIndex}),scale=1:1:flags=area`,
    '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
  ], { windowsHide: true, encoding: 'buffer' as unknown as BufferEncoding });
  const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout, 'binary');
  assert.ok(buf.length >= 3, `Expected RGB bytes for frame ${frameIndex}, got ${buf.length}`);
  return [buf[0], buf[1], buf[2]];
}

function renderedPath(url: string) {
  return path.join(tmpDir, decodeURIComponent(url.replace(/^\//, '')));
}

function makeClip(n: number, asset: string, duration: number, extra: Partial<CutClip> = {}): CutClip {
  return {
    id: uuid(n), path: asset, duration, start: 0, end: duration,
    effect: 'none', twos: false, mute: true, ...extra,
  };
}

function makeSeq(clips: CutClip[], extra: Partial<Sequence> = {}): Sequence {
  return { ...blankSequence(), name: 'finishing-test', ratio: '16:9', resolution: 480, fps: 24, fit: 'fill', clips, ...extra };
}

before(async () => {
  origCwd = process.cwd();
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'anime-finishing-'));
  await fs.mkdir(path.join(tmpDir, 'assets'), { recursive: true });
  await fs.mkdir(path.join(tmpDir, 'exports'), { recursive: true });

  // clip-split.mp4: 1s @ 24fps, left half bright red (#e02020), right half bright blue (#2020e0)
  await ffmpeg([
    '-f', 'lavfi', '-i', 'color=c=0xe02020:s=160x180:r=24:d=1',
    '-f', 'lavfi', '-i', 'color=c=0x2020e0:s=160x180:r=24:d=1',
    '-filter_complex', '[0:v][1:v]hstack=inputs=2[v]', '-map', '[v]',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(tmpDir, 'assets', 'clip-split.mp4'),
  ]);

  // clip-dark.mp4: 1s @ 24fps, dark navy (#141828)
  await ffmpeg([
    '-f', 'lavfi', '-i', 'color=c=0x141828:s=320x180:r=24:d=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(tmpDir, 'assets', 'clip-dark.mp4'),
  ]);

  // clip-ramp.mp4: 1s @ 24fps, ramps smoothly from black to bright white over 24 frames (for freeze/speed verification)
  await ffmpeg([
    '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=24:d=1',
    '-vf', "geq=lum='min(235,16+N*9)':cb=128:cr=128",
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(tmpDir, 'assets', 'clip-ramp.mp4'),
  ]);

  // overlay-glow.mp4: 0.5s @ 24fps, bright warm gray (#b0b0b0) for screen/add/multiply blend testing
  await ffmpeg([
    '-f', 'lavfi', '-i', 'color=c=0xb0b0b0:s=320x180:r=24:d=0.5',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(tmpDir, 'assets', 'overlay-glow.mp4'),
  ]);

  // badge.png: 160x90 bright white PNG for image fadeIn/fadeOut testing
  await ffmpeg([
    '-f', 'lavfi', '-i', 'color=c=white:s=160x90:d=0.05',
    '-frames:v', '1', path.join(tmpDir, 'assets', 'badge.png'),
  ]);

  // warm.cube: valid 2x2x2 identity+warmth 3D LUT inside assets/
  const cube = [
    'TITLE "WarmTest"',
    'LUT_3D_SIZE 2',
    '0.05 0.00 0.00',
    '1.00 0.00 0.00',
    '0.05 0.95 0.00',
    '1.00 0.95 0.00',
    '0.05 0.00 0.85',
    '1.00 0.00 0.85',
    '0.05 0.95 0.85',
    '1.00 0.95 0.85',
  ].join('\n');
  await fs.writeFile(path.join(tmpDir, 'assets', 'warm.cube'), cube, 'utf8');

  process.chdir(tmpDir);
});

after(async () => {
  process.chdir(origCwd);
  if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true });
});

test('resolveLutPath accepts .cube inside studio roots and rejects traversal or invalid extensions', async () => {
  const valid = await resolveLutPath('assets/warm.cube');
  assert.ok(valid.endsWith('warm.cube'));
  await assert.rejects(() => resolveLutPath('../warm.cube'), /assets\/ or exports\//);
  await assert.rejects(() => resolveLutPath('assets/../assets/warm.cube'), /assets\/ or exports\//);
  await assert.rejects(() => resolveLutPath('C:/Windows/win.ini'), /assets\/ or exports\//);
  await assert.rejects(() => resolveLutPath('assets/badge.png'), /\.cube/);
  await assert.rejects(() => resolveLutPath('assets/missing.cube'), /Missing LUT/);
});

test('textTrack emits native ASS \\fad(inMs,outMs) for title and subtitle fades', () => {
  const ass = textTrack([
    {
      layer: { id: uuid(10), kind: 'title', text: 'EPISODE 1', start: 0, end: 2, fadeIn: 0.5, fadeOut: 0.25 },
      relStart: 0, relEnd: 48, fullDuration: 2, clipBeforeSec: 0,
    },
  ], 640, 360, 24);
  assert.ok(ass.includes('\\fad(500,250)'), `Expected \\fad(500,250) in ASS output:\n${ass}`);
});

test('transform supports static reframing (panX left vs right) and smooth Ken Burns zoom without dissolve pop', async () => {
  const leftCrop = await renderSequence(
    makeSeq([makeClip(1, 'assets/clip-split.mp4', 1, { transform: { scale: 2, panX: -1, panY: 0 } })]),
    true, { encoder: 'cpu' },
  );
  const rightCrop = await renderSequence(
    makeSeq([makeClip(2, 'assets/clip-split.mp4', 1, { transform: { scale: 2, panX: 1, panY: 0 } })]),
    true, { encoder: 'cpu' },
  );
  const [lr, , lb] = await sampleFrameRgb(renderedPath(leftCrop.url), 10);
  const [rr, , rb] = await sampleFrameRgb(renderedPath(rightCrop.url), 10);
  assert.ok(lr > lb + 80, `Left reframe should be strongly red, got rgb(${lr}, _, ${lb})`);
  assert.ok(rb > rr + 80, `Right reframe should be strongly blue, got rgb(${rr}, _, ${rb})`);

  // Ken Burns pan from left (red) to right (blue) followed by a dissolve into clip-dark
  const kb = await renderSequence(
    makeSeq([
      makeClip(3, 'assets/clip-split.mp4', 1, {
        transform: { scale: 2, panX: -1, panY: 0, endScale: 2, endPanX: 1, endPanY: 0, rotateDeg: 1.5 },
      }),
      makeClip(4, 'assets/clip-dark.mp4', 1, { transition: { kind: 'dissolve', seconds: 0.5 } }),
    ]),
    true, { encoder: 'cpu' },
  );
  const kbFile = renderedPath(kb.url);
  assert.equal(await probeFrameCount(kbFile), 48);
  const [sr, , sb] = await sampleFrameRgb(kbFile, 0);
  const [er, , eb] = await sampleFrameRgb(kbFile, 23);
  const [dr, , db] = await sampleFrameRgb(kbFile, 25); // early in dissolve — must stay blue, NOT pop back to red!
  assert.ok(sr > sb + 60, `Ken Burns start should be red, got rgb(${sr}, _, ${sb})`);
  assert.ok(eb > er + 60, `Ken Burns end should be blue, got rgb(${er}, _, ${eb})`);
  assert.ok(db > dr + 20, `Dissolve outgoing frame should hold end pan (blue), not pop back to red: rgb(${dr}, _, ${db})`);
});

test('speed (0.5x & 2x) and freezeEnd render exact expected frame counts and hold the last frame', async () => {
  const halfSpeedClip = makeClip(5, 'assets/clip-ramp.mp4', 1, { speed: 0.5 });
  const doubleSpeedClip = makeClip(6, 'assets/clip-ramp.mp4', 1, { speed: 2 });
  const freezeClip = makeClip(7, 'assets/clip-ramp.mp4', 1, { freezeStart: 0.25, freezeEnd: 0.5 });

  assert.equal(clipFrames(halfSpeedClip, 24), 48);
  assert.equal(clipFrames(doubleSpeedClip, 24), 12);
  assert.equal(clipFrames(freezeClip, 24), 42);

  const slow = await renderSequence(makeSeq([halfSpeedClip]), true, { encoder: 'cpu' });
  const fast = await renderSequence(makeSeq([doubleSpeedClip]), true, { encoder: 'cpu' });
  const frozen = await renderSequence(makeSeq([freezeClip]), true, { encoder: 'cpu' });

  assert.equal(await probeFrameCount(renderedPath(slow.url)), 48);
  assert.equal(await probeFrameCount(renderedPath(fast.url)), 12);
  const frozenFile = renderedPath(frozen.url);
  assert.equal(await probeFrameCount(frozenFile), 42);

  // First 6 frames are frozen at dark start; last 12 frames are frozen at bright end
  const [f0] = await sampleFrameRgb(frozenFile, 0);
  const [f4] = await sampleFrameRgb(frozenFile, 4);
  const [f32] = await sampleFrameRgb(frozenFile, 32);
  const [f41] = await sampleFrameRgb(frozenFile, 41);
  assert.ok(Math.abs(f0 - f4) <= 6, `freezeStart should hold frame 0 luminance: ${f0} vs ${f4}`);
  assert.ok(f32 > f0 + 120, `freezeEnd should be bright end frame: ${f32} vs ${f0}`);
  assert.ok(Math.abs(f32 - f41) <= 6, `freezeEnd should stay steady through end: ${f32} vs ${f41}`);
});

test('dip_to_white transition peaks to bright white at its midpoint between two dark clips', async () => {
  const seq = makeSeq([
    makeClip(8, 'assets/clip-dark.mp4', 1),
    makeClip(9, 'assets/clip-dark.mp4', 1, { transition: { kind: 'dip_to_white', seconds: 0.5 } }),
  ]);
  const out = await renderSequence(seq, true, { encoder: 'cpu' });
  const file = renderedPath(out.url);
  assert.equal(await probeFrameCount(file), 48);

  const [beforeR, beforeG, beforeB] = await sampleFrameRgb(file, 10);
  const [midR, midG, midB] = await sampleFrameRgb(file, 30); // 6 frames into 12-frame transition = midpoint!
  const [afterR, afterG, afterB] = await sampleFrameRgb(file, 44);
  assert.ok(beforeR < 50 && beforeG < 50, `Before transition should be dark: ${beforeR},${beforeG},${beforeB}`);
  assert.ok(midR > 220 && midG > 220 && midB > 220, `Midpoint of dip_to_white should be white: ${midR},${midG},${midB}`);
  assert.ok(afterR < 50 && afterG < 50, `After transition should be dark again: ${afterR},${afterG},${afterB}`);
});

test('native title/image fadeIn/fadeOut and video overlay with screen blend render cleanly', async () => {
  const seq = makeSeq([makeClip(10, 'assets/clip-dark.mp4', 1)], {
    layers: [
      {
        id: uuid(20), kind: 'video', path: 'assets/overlay-glow.mp4',
        start: 0.25, end: 1.0, loop: true, scale: 1, opacity: 0.8, blend: 'screen', fadeIn: 0.2, fadeOut: 0.2,
      },
      {
        id: uuid(21), kind: 'image', path: 'assets/badge.png',
        start: 0, end: 1.0, anchor: 'center', scale: 1, opacity: 1, fadeIn: 0.25, fadeOut: 0.25,
      },
      {
        id: uuid(22), kind: 'title', text: 'ANIME STUDIO',
        start: 0, end: 1.0, anchor: 'bottom', fadeIn: 0.25, fadeOut: 0.25,
      },
    ],
  });
  const out = await renderSequence(seq, true, { encoder: 'cpu' });
  const file = renderedPath(out.url);
  assert.equal(await probeFrameCount(file), 24);

  // Frame 0 is at the start of fadeIn -> dark; frame 12 is full opacity badge + screened video glow -> bright!
  const [startR] = await sampleFrameRgb(file, 0);
  const [midR] = await sampleFrameRgb(file, 12);
  const [endR] = await sampleFrameRgb(file, 23);
  assert.ok(midR > startR + 80, `Midpoint should be much brighter than fadeIn start: mid=${midR}, start=${startR}`);
  assert.ok(midR > endR + 50, `Midpoint should be brighter than fadeOut end: mid=${midR}, end=${endR}`);

  // Also exercise add and multiply blend modes + sourceStart on video/image overlays
  const blends = await renderSequence(makeSeq([makeClip(13, 'assets/clip-split.mp4', 0.5)], {
    layers: [
      {
        id: uuid(23), kind: 'video', path: 'assets/overlay-glow.mp4',
        start: 0, end: 0.5, sourceStart: 0.1, scale: 1, opacity: 0.6, blend: 'add',
      },
      {
        id: uuid(24), kind: 'image', path: 'assets/badge.png',
        start: 0, end: 0.5, anchor: 'top-left', scale: 0.5, opacity: 0.5, blend: 'multiply',
      },
    ],
  }), true, { encoder: 'cpu' });
  assert.equal(await probeFrameCount(renderedPath(blends.url)), 12);
});

test('anime finishing look controls (temperature, tint, shadows, highlights, vignette, bloom, grain, lutPath) render cleanly', async () => {
  const neutral = await renderSequence(
    makeSeq([makeClip(11, 'assets/clip-split.mp4', 0.5)]),
    true, { encoder: 'cpu' },
  );
  const graded = await renderSequence(
    makeSeq([
      makeClip(12, 'assets/clip-split.mp4', 0.5, {
        temperature: 0.45, tint: -0.1, shadows: 0.2, highlights: -0.15,
      }),
    ], {
      vignette: 0.45, bloom: 0.4, grain: 0.3, lutPath: 'assets/warm.cube',
    }),
    true, { encoder: 'cpu' },
  );
  const gradedFile = renderedPath(graded.url);
  assert.equal(await probeFrameCount(gradedFile), 12);
  const [nr, ng, nb] = await sampleFrameRgb(renderedPath(neutral.url), 6);
  const [gr, gg, gb] = await sampleFrameRgb(gradedFile, 6);
  // Warm temperature + warm LUT shifts red up relative to blue
  assert.ok((gr - gb) > (nr - nb) + 10, `Expected warm finishing shift: graded=(${gr},${gg},${gb}) vs neutral=(${nr},${ng},${nb})`);
});
