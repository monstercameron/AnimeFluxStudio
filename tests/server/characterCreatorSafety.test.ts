import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// Point every settings and key path at a throw-away folder BEFORE any server module loads.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-test-'));
process.env.USERPROFILE = TMP;
process.env.HOME = TMP;
process.env.ANIME_BONES_SETTINGS_PATH = path.join(TMP, 'studio-settings.json');
process.env.ANIME_BONES_DB_PATH = path.join(TMP, 'anime-bones.sqlite');
for (const name of ['OPENAI_API_KEY', 'OPENAI_BASE_URL']) delete process.env[name];

if (!os.homedir().startsWith(TMP)) {
  throw new Error('Refusing to run: the home folder is not the test folder.');
}

const { pickOpenAiTarget, isSupportedImage, isPublicHttpsUrl } = await import('../../server/characterCreator');

after(() => {
  if (path.basename(TMP).startsWith('studio-test-')) fs.rmSync(TMP, { recursive: true, force: true });
});

// Fake key: shaped like a key, never real.
const SAVED_KEY = 'test-key-not-real';
const OWN_KEY = 'test-key-not-real-caller';
const DEFAULT_BASE = 'https://api.openai.com/v1';
const saved = { key: SAVED_KEY, baseUrl: DEFAULT_BASE };

test('the saved key goes to the default address', () => {
  assert.deepEqual(pickOpenAiTarget({}, saved), { apiKey: SAVED_KEY, baseUrl: DEFAULT_BASE });
});

test('a custom address without its own key is refused, and the saved key is not used', () => {
  assert.throws(
    () => pickOpenAiTarget({ baseUrl: 'https://attacker.example/v1' }, saved),
    (err: Error) => err.message === 'A custom OpenAI address needs its own key. The saved key is only sent to the address set in Settings.'
  );
});

test('a custom address with its own key uses that key and address', () => {
  assert.deepEqual(pickOpenAiTarget({ apiKey: OWN_KEY, baseUrl: 'https://other.example/v1/' }, saved), {
    apiKey: OWN_KEY,
    baseUrl: 'https://other.example/v1',
  });
});

test('the same origin with a different path may use the saved key', () => {
  assert.deepEqual(pickOpenAiTarget({ baseUrl: 'https://api.openai.com/v2' }, saved), {
    apiKey: SAVED_KEY,
    baseUrl: 'https://api.openai.com/v2',
  });
});

test('a caller key with no address goes to the configured address', () => {
  assert.deepEqual(pickOpenAiTarget({ apiKey: OWN_KEY }, saved), { apiKey: OWN_KEY, baseUrl: DEFAULT_BASE });
});

test('an unreadable custom address is treated as a different address', () => {
  assert.throws(() => pickOpenAiTarget({ baseUrl: 'not a url' }, saved), /needs its own key/);
});

test('PNG, JPEG and WebP headers are accepted', () => {
  assert.equal(isSupportedImage(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), true);
  assert.equal(isSupportedImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])), true);
  const webp = Buffer.alloc(16);
  webp.write('RIFF', 0, 'ascii');
  webp.write('WEBP', 8, 'ascii');
  assert.equal(isSupportedImage(webp), true);
});

test('a text file and an empty buffer are rejected', () => {
  assert.equal(isSupportedImage(Buffer.from('root:x:0:0:root:/root:/bin/sh\n', 'utf8')), false);
  assert.equal(isSupportedImage(Buffer.alloc(0)), false);
  assert.equal(isSupportedImage(Buffer.from('RIFF0000WAVE', 'ascii')), false, 'a WAV file is not a WebP');
});

test('a public https address is accepted', () => {
  assert.equal(isPublicHttpsUrl('https://files.example.com/img/abc.png'), true);
  assert.equal(isPublicHttpsUrl('https://172.32.0.1/x.png'), true, 'just outside the private 172.16-31 range');
});

test('http, loopback, private, link-local and malformed addresses are rejected', () => {
  for (const url of [
    'http://files.example.com/a.png',
    'https://localhost/a.png',
    'https://127.0.0.1/a.png',
    'https://[::1]/a.png',
    'https://10.0.0.5/a.png',
    'https://192.168.1.10/a.png',
    'https://169.254.169.254/latest/meta-data',
    'https://172.20.0.1/a.png',
    'ftp://files.example.com/a.png',
    'garbage',
    '',
  ]) {
    assert.equal(isPublicHttpsUrl(url), false, `rejected: ${url}`);
  }
});
