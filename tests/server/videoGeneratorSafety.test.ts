import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// The database and logs go to a throw-away folder BEFORE any server module loads.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-test-'));
const DATA = path.join(TMP, 'data');
fs.mkdirSync(DATA, { recursive: true });
process.env.USERPROFILE = TMP;
process.env.HOME = TMP;
process.env.ANIME_BONES_SETTINGS_PATH = path.join(DATA, 'studio-settings.json');
process.env.ANIME_BONES_DB_PATH = path.join(DATA, 'anime-bones.sqlite');
for (const name of ['ELEVENLABS_API_KEY', 'OPENAI_API_KEY', 'FAL_KEY', 'ANIME_BONES_KEYS_FILE', 'ANIME_BONES_EXTRA_MEDIA_ROOTS']) {
  delete process.env[name];
}
process.env.ANIME_BONES_LOG_LEVEL = 'error';

if (!os.homedir().startsWith(TMP)) {
  throw new Error('Refusing to run: the home folder is not the test folder.');
}

const { initLogs } = await import('../../server/logger');
initLogs({ dbPath: process.env.ANIME_BONES_DB_PATH, source: 'server' });
const { studioMediaPath, loopbackUrl, isHttpsHostUnder } = await import('../../server/safePaths');
const { generateAnimeVideo } = await import('../../server/videoGenerator');

// Test folders are created inside the project's assets/ and exports/ folders, under a random name, and removed afterwards.
const RUN = `.safety-test-${crypto.randomBytes(6).toString('hex')}`;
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

after(() => {
  for (const dir of createdFolders) fs.rmSync(dir, { recursive: true, force: true });
  for (const parent of createdParents) {
    try {
      fs.rmdirSync(parent);
    } catch {
      // Not empty: something else lives there, leave it
    }
  }
  if (path.basename(TMP).startsWith('studio-test-')) fs.rmSync(TMP, { recursive: true, force: true });
});

test('studioMediaPath accepts real files under exports/ and assets/', () => {
  const exportsFile = path.join(folderIn('exports'), 'guide.mp4');
  const assetsFile = path.join(folderIn('assets'), 'sheet.png');
  fs.writeFileSync(exportsFile, 'x');
  fs.writeFileSync(assetsFile, 'x');
  assert.equal(studioMediaPath(exportsFile, 'Guide'), fs.realpathSync(exportsFile));
  assert.equal(studioMediaPath(assetsFile, 'Sheet'), fs.realpathSync(assetsFile));
  // A project-relative path is accepted too
  assert.equal(
    studioMediaPath(path.relative(PROJECT, exportsFile), 'Guide'),
    fs.realpathSync(exportsFile)
  );
});

test('studioMediaPath rejects files outside the library', () => {
  const outside = path.join(os.tmpdir(), `safety-test-${RUN}.mp4`);
  fs.writeFileSync(outside, 'x');
  try {
    assert.throws(() => studioMediaPath(outside, 'Guide'), /assets or exports folder/);
  } finally {
    fs.rmSync(outside, { force: true });
  }
  assert.throws(() => studioMediaPath('../package.json', 'Guide'), /not found|assets or exports folder/);
  assert.throws(() => studioMediaPath('package.json', 'Guide'), /assets or exports folder/);
});

test('studioMediaPath rejects a missing file and an empty path', () => {
  assert.throws(() => studioMediaPath(path.join('exports', RUN, 'missing.mp4'), 'Guide'), /not found/);
  assert.throws(() => studioMediaPath('', 'Guide'), /no path given/);
});

test('ANIME_BONES_EXTRA_MEDIA_ROOTS adds an extra allowed folder', () => {
  const extra = fs.mkdtempSync(path.join(os.tmpdir(), 'safety-extra-'));
  const file = path.join(extra, 'clip.mp4');
  fs.writeFileSync(file, 'x');
  const before = process.env.ANIME_BONES_EXTRA_MEDIA_ROOTS;
  try {
    assert.throws(() => studioMediaPath(file, 'Guide'), /assets or exports folder/);
    process.env.ANIME_BONES_EXTRA_MEDIA_ROOTS = extra;
    assert.equal(studioMediaPath(file, 'Guide'), fs.realpathSync(file));
  } finally {
    if (before === undefined) delete process.env.ANIME_BONES_EXTRA_MEDIA_ROOTS;
    else process.env.ANIME_BONES_EXTRA_MEDIA_ROOTS = before;
    fs.rmSync(extra, { recursive: true, force: true });
  }
});

test('loopbackUrl accepts only addresses on this computer', () => {
  assert.equal(loopbackUrl('http://127.0.0.1:8188', 'ComfyUI'), 'http://127.0.0.1:8188');
  assert.equal(loopbackUrl('http://localhost:8188/', 'ComfyUI'), 'http://localhost:8188');
  assert.equal(loopbackUrl('http://[::1]:8188', 'ComfyUI'), 'http://[::1]:8188');
  for (const bad of ['http://example.com', 'http://127.0.0.1.evil.example', 'ftp://localhost', 'not a url', '']) {
    assert.throws(() => loopbackUrl(bad, 'ComfyUI'), /ComfyUI/, `expected rejection for ${JSON.stringify(bad)}`);
  }
});

test('isHttpsHostUnder accepts fal.run hosts over https only', () => {
  assert.equal(isHttpsHostUnder('https://queue.fal.run/x', ['fal.run']), true);
  assert.equal(isHttpsHostUnder('https://fal.run/x', ['fal.run']), true);
  assert.equal(isHttpsHostUnder('http://queue.fal.run/x', ['fal.run']), false);
  assert.equal(isHttpsHostUnder('https://fal.run.evil.example/x', ['fal.run']), false);
  assert.equal(isHttpsHostUnder('https://notfal.run/x', ['fal.run']), false);
  assert.equal(isHttpsHostUnder('garbage', ['fal.run']), false);
});

// generateAnimeVideo checks its inputs before it touches the database or the network, so an unused database is enough here.
test('generateAnimeVideo refuses a guide outside the library before any upload', async () => {
  const outside = path.join(os.tmpdir(), `safety-guide-${RUN}.mp4`);
  fs.writeFileSync(outside, 'x');
  const base = {
    shotId: 'safety-shot',
    backend: 'seedance-2.5-us' as const,
    prompt: 'a quiet street at night',
    guideUrl: 'https://example.invalid/guide.mp4',
    aspectRatio: '16:9',
    durationSec: 10,
  };
  try {
    await assert.rejects(
      generateAnimeVideo({} as never, { ...base, guidePath: outside }),
      /assets or exports folder/
    );
  } finally {
    fs.rmSync(outside, { force: true });
  }
  await assert.rejects(
    generateAnimeVideo({} as never, { ...base, guidePath: path.join('exports', RUN, 'no-such-guide.mp4') }),
    /Exported screening video not found/
  );
});

test('generateAnimeVideo refuses a ComfyUI address that is not this computer', async () => {
  const dir = folderIn('exports');
  const guide = path.join(dir, 'guide.mp4');
  fs.writeFileSync(guide, 'x');
  await assert.rejects(
    generateAnimeVideo({} as never, {
      shotId: 'safety-shot',
      backend: 'minimax-h3-local',
      prompt: 'a quiet street at night',
      guidePath: guide,
      guideUrl: 'https://example.invalid/guide.mp4',
      aspectRatio: '16:9',
      durationSec: 10,
      comfyUrl: 'http://example.com:8188',
    }),
    /must point at this computer/
  );
});
