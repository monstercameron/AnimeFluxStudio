import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// Every path the studio would use for keys or logs is pointed at a throw-away folder BEFORE any server module loads.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-test-'));
const DATA = path.join(TMP, 'data');
fs.mkdirSync(DATA, { recursive: true });
process.env.USERPROFILE = TMP;
process.env.HOME = TMP;
process.env.ANIME_BONES_SETTINGS_PATH = path.join(DATA, 'studio-settings.json');
process.env.ANIME_BONES_DB_PATH = path.join(DATA, 'anime-bones.sqlite');
for (const name of ['ELEVENLABS_API_KEY', 'OPENAI_API_KEY', 'FAL_KEY', 'OPENAI_BASE_URL', 'ANIME_BONES_KEYS_FILE', 'ANIME_BONES_FAL_KEY_VARIABLE']) delete process.env[name];
process.env.ANIME_BONES_LOG_LEVEL = 'debug';

if (!os.homedir().startsWith(TMP)) {
  throw new Error('Refusing to run: the home folder is not the test folder.');
}

const { addLogSecret, createLogger, initLogs, logsDir } = await import('../../server/logger');
initLogs({ dbPath: process.env.ANIME_BONES_DB_PATH, source: 'server' });
const log = createLogger('logtest');

function allLogText(): string {
  const dir = logsDir();
  if (!fs.existsSync(dir)) return '';
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8'))
    .join('\n');
}

function entriesFor(event: string): Array<Record<string, unknown>> {
  return allLogText()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((e) => e.event === event);
}

after(() => {
  if (path.basename(TMP).startsWith('studio-test-')) fs.rmSync(TMP, { recursive: true, force: true });
});

// Fake secrets: shaped like keys, never real. Each test uses its own so the log folder can be checked per test.
const KEY_PLAIN = 'sk-test-FAKE-KEY-0000-abcd';
const KEY_SPECIAL = 'fal-test-FAKE:KEY+0000/abcd';

test('a registered secret is redacted in the message, in fields and in nested objects', () => {
  const KEY = 'eleven-test-FAKE-MESSAGE-1001-aaaa';
  addLogSecret(KEY);
  log.info('plain.message', { note: `value is ${KEY}`, nested: { deep: { list: [KEY, 'ok'] } } });
  const [entry] = entriesFor('plain.message');
  assert.ok(entry, 'the entry was written');
  assert.match(JSON.stringify(entry), /\[redacted\]/);
  assert.ok(!allLogText().includes(KEY), 'the key is in no log line');
});

test('an Error whose message holds the key is redacted', () => {
  const KEY = 'eleven-test-FAKE-ERROR-2002-bbbb';
  addLogSecret(KEY);
  log.error('error.message', new Error(`request failed with ${KEY}`), { attempt: 1 });
  const [entry] = entriesFor('error.message');
  assert.ok(entry, 'the entry was written');
  assert.ok(!allLogText().includes(KEY), 'the key is in no log line, including the error text');
});

test('the key inside a URL query string is redacted, also when it is URL-encoded', () => {
  addLogSecret(KEY_PLAIN);
  addLogSecret(KEY_SPECIAL);
  log.info('url.plain', { url: `https://api.example.test/v1/models?api_key=${KEY_PLAIN}` });
  log.info('url.encoded', { url: `https://api.example.test/v1/x?token=${encodeURIComponent(KEY_SPECIAL)}` });
  assert.equal(entriesFor('url.plain').length, 1);
  assert.equal(entriesFor('url.encoded').length, 1);
  assert.ok(!allLogText().includes(KEY_PLAIN), 'the plain key is not in the log');
  assert.ok(!allLogText().includes(KEY_SPECIAL), 'the key as written is not in the log');
  assert.ok(!allLogText().includes(encodeURIComponent(KEY_SPECIAL)), 'the URL-encoded key is not in the log');
});

test('the key inside an Authorization Bearer header value is redacted', () => {
  const KEY = 'openai-test-FAKE-HEADER-3003-cccc';
  addLogSecret(KEY);
  log.warn('header.value', { line: `Authorization: Bearer ${KEY}` });
  log.info('header.object', { headers: { Authorization: `Bearer ${KEY}` } });
  assert.equal(entriesFor('header.value').length, 1);
  assert.equal(entriesFor('header.object').length, 1);
  assert.ok(!allLogText().includes(KEY), 'the key is in no log line, in either header form');
});

test('the key inside a JSON string is redacted', () => {
  const KEY = 'eleven-test-FAKE-JSON-4004-dddd';
  addLogSecret(KEY);
  log.info('json.string', { body: JSON.stringify({ apiKey: KEY, voice: 'narrator' }) });
  assert.equal(entriesFor('json.string').length, 1);
  assert.ok(!allLogText().includes(KEY), 'the key inside the JSON text is not in the log');
});

test('a field named like a secret is redacted whatever its value', () => {
  log.info('field.named', { apiKey: 'not-registered-value-5005', hasKey: true, token: '' });
  const [entry] = entriesFor('field.named');
  assert.ok(entry);
  const data = entry.data as Record<string, unknown>;
  assert.equal(data.apiKey, '[redacted]');
  assert.equal(data.hasKey, true, 'whether a key exists is kept');
  assert.equal(data.token, '', 'an empty secret field stays empty');
});

test('a short secret (under 8 characters) is not registered, so ordinary text is kept', () => {
  addLogSecret('abc');
  addLogSecret('xyzw');
  log.info('short.secret', { msg: 'abc and xyzw are ordinary words here' });
  const [entry] = entriesFor('short.secret');
  assert.ok(entry);
  assert.equal((entry.data as Record<string, unknown>).msg, 'abc and xyzw are ordinary words here');
});

test('an empty, null or undefined secret redacts nothing', () => {
  addLogSecret('');
  addLogSecret(null);
  addLogSecret(undefined);
  log.info('empty.secret', { msg: 'ordinary text with spaces and words' });
  const [entry] = entriesFor('empty.secret');
  assert.ok(entry);
  assert.equal((entry.data as Record<string, unknown>).msg, 'ordinary text with spaces and words');
});

test('a registered 8-character secret redacts only itself', () => {
  addLogSecret('FAKE8888');
  log.info('eight.secret', { msg: 'FAKE8888 is gone but FAKE9999 stays' });
  const [entry] = entriesFor('eight.secret');
  assert.ok(entry);
  assert.equal((entry.data as Record<string, unknown>).msg, '[redacted] is gone but FAKE9999 stays');
});

test('a secret used as a field name is redacted too', () => {
  const KEY = 'eleven-test-FAKE-MAPKEY-6006-eeee';
  addLogSecret(KEY);
  log.info('map.key', { [KEY]: 'value' });
  assert.ok(!allLogText().includes(KEY));
});
