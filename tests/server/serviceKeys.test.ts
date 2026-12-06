import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test, type TestContext } from 'node:test';

// Every path a key or setting could come from is pointed at a throw-away folder BEFORE any server module loads.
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

const { initLogs, logsDir } = await import('../../server/logger');
initLogs({ dbPath: process.env.ANIME_BONES_DB_PATH, source: 'server' });
const keys = await import('../../server/serviceKeys');
const settings = await import('../../server/settings');

const SETTINGS = path.resolve(process.env.ANIME_BONES_SETTINGS_PATH);

// No test may reach the network. Tests that need an answer from OpenAI mock fetch on top of this.
const realFetch = globalThis.fetch;
globalThis.fetch = (async () => {
  throw new Error('network blocked in tests');
}) as typeof fetch;

after(() => {
  globalThis.fetch = realFetch;
  if (path.basename(TMP).startsWith('studio-test-')) fs.rmSync(TMP, { recursive: true, force: true });
});

function filesContaining(needle: string): string[] {
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (fs.readFileSync(full, 'utf8').includes(needle)) hits.push(path.resolve(full));
    }
  };
  walk(TMP);
  return hits;
}

function allLogText(): string {
  const dir = logsDir();
  if (!fs.existsSync(dir)) return '';
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8'))
    .join('\n');
}

function resetSettings(): void {
  fs.rmSync(SETTINGS, { force: true });
  delete process.env.ELEVENLABS_API_KEY;
  delete process.env.OPENAI_API_KEY;
  delete process.env.FAL_KEY;
  delete process.env.OPENAI_BASE_URL;
}

function writeKeyFile(name: string, lines: string[]): string {
  const file = path.join(TMP, name);
  fs.writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');
  return file;
}

/** Replaces fetch for one test and records each call's URL and Authorization header. Never reaches the network. */
function mockOpenAI(t: TestContext, respond: () => Response | Promise<Response>) {
  const calls: Array<{ url: string; authorization: string }> = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), authorization: new Headers(init?.headers).get('authorization') ?? '' });
    return respond();
  });
  return calls;
}

// Fake keys: shaped like keys, never real. The fal key has the characters that get escaped in URLs and logs.
const FAL_KEY = 'fal-test-FAKE:KEY+0000/abcd-efgh';
const OPENAI_KEY = 'sk-test-FAKE-OPENAI-0000-wxyz';

test('replacing a fal.ai key stores it only in the settings file and the status has no key', async (t) => {
  resetSettings();
  const calls = mockOpenAI(t, () => new Response('{}', { status: 200 }));
  const status = await keys.replaceServiceKey('fal', FAL_KEY);
  assert.equal(status.source, 'typed');
  assert.equal(status.connected, true);
  assert.equal(status.keyEnding, 'efgh');
  assert.equal(status.canCheck, false);
  assert.ok(!JSON.stringify(status).includes(FAL_KEY), 'the status returned to the page has no key');
  assert.equal(calls.length, 0, 'fal.ai is never asked about the key');
  assert.deepEqual(filesContaining(FAL_KEY), [path.resolve(SETTINGS)], 'only the settings file holds the key');
  assert.ok(!allLogText().includes(FAL_KEY), 'the key is in no log line');
});

test('a key that is too short or has a space in it is refused and nothing is saved', async () => {
  resetSettings();
  await assert.rejects(keys.replaceServiceKey('fal', 'short-key'), keys.ServiceKeyError);
  await assert.rejects(keys.replaceServiceKey('fal', 'fal-test-FAKE with a space'), (err: unknown) => {
    assert.ok(err instanceof keys.ServiceKeyError);
    assert.ok(!err.message.includes('FAKE'), 'the refusal does not repeat the key');
    return true;
  });
  assert.equal(keys.getServiceKeyStatus('fal').connected, false);
  assert.equal(fs.existsSync(SETTINGS), false, 'no settings file was written for a refused key');
});

test('an OpenAI key the service accepts is stored, and is sent only in the Authorization header', async (t) => {
  resetSettings();
  const calls = mockOpenAI(t, () => new Response('{"data":[]}', { status: 200 }));
  const status = await keys.replaceServiceKey('openai', OPENAI_KEY);
  assert.equal(calls.length, 1, 'one check was made');
  assert.equal(calls[0].authorization, `Bearer ${OPENAI_KEY}`, 'the key goes in the header');
  assert.ok(!calls[0].url.includes(OPENAI_KEY), 'the key is not in the address');
  assert.equal(status.lastCheck?.result, 'accepted');
  assert.equal(status.source, 'typed');
  assert.ok(!JSON.stringify(status).includes(OPENAI_KEY), 'the status has no key');
  assert.deepEqual(filesContaining(OPENAI_KEY), [path.resolve(SETTINGS)]);
  assert.ok(!allLogText().includes(OPENAI_KEY), 'the key is in no log line');
});

test('an OpenAI key the service refuses is not stored, and the error has no key', async (t) => {
  resetSettings();
  // The real service echoes part of a refused key in its body; the module must not pass that body on
  mockOpenAI(t, () => new Response(`{"error":"Incorrect API key provided: ${OPENAI_KEY}"}`, { status: 401 }));
  await assert.rejects(keys.replaceServiceKey('openai', OPENAI_KEY), (err: unknown) => {
    assert.ok(err instanceof keys.ServiceKeyError);
    assert.ok(!err.message.includes(OPENAI_KEY), 'the error message has no key');
    return true;
  });
  assert.equal(keys.getServiceKeyStatus('openai').connected, false, 'the refused key was not kept');
  assert.deepEqual(filesContaining(OPENAI_KEY), [], 'the refused key is in no file');
  assert.ok(!allLogText().includes(OPENAI_KEY), 'the refused key is in no log line');
});

test('a network error that echoes the key does not leak it into errors or logs', async (t) => {
  resetSettings();
  mockOpenAI(t, () => {
    throw new Error(`connect failed while sending Bearer ${OPENAI_KEY}`);
  });
  await assert.rejects(keys.replaceServiceKey('openai', OPENAI_KEY), (err: unknown) => {
    assert.ok(err instanceof keys.ServiceKeyError);
    assert.ok(!err.message.includes(OPENAI_KEY));
    return true;
  });
  assert.ok(!allLogText().includes(OPENAI_KEY), 'the network error text is scrubbed in the log');
});

test('checking a stored key reports the result without the key', async (t) => {
  resetSettings();
  settings.setTypedKey(OPENAI_KEY, 'openai');
  mockOpenAI(t, () => new Response('forbidden', { status: 403 }));
  const status = await keys.checkServiceKey('openai');
  assert.equal(status.lastCheck?.result, 'rejected');
  assert.ok(!JSON.stringify(status).includes(OPENAI_KEY));
  assert.ok(!allLogText().includes(OPENAI_KEY));
});

test('checking with no key in use is refused with a plain sentence', async () => {
  resetSettings();
  await assert.rejects(keys.checkServiceKey('openai'), (err: unknown) => {
    assert.ok(err instanceof keys.ServiceKeyError);
    assert.equal(err.message, 'There is no key to check yet. Add one first.');
    return true;
  });
});

test('forgetting a key removes it from the settings file', async () => {
  resetSettings();
  await keys.replaceServiceKey('fal', FAL_KEY);
  keys.forgetServiceKey('fal');
  assert.deepEqual(filesContaining(FAL_KEY), [], 'the forgotten key is in no file');
  assert.equal(keys.getServiceKeyStatus('fal').connected, false);
});

test('a keys file that uses another name for a service is read by naming that variable', () => {
  resetSettings();
  const file = writeKeyFile('renamed.md', ['MY_FAL_LINE=fal-test-FAKE-RENAMED-1111-zzzz', 'FAL_KEY=fal-test-FAKE-PRIMARY-3333-xxxx']);
  const status = keys.useServiceKeyFile('fal', { path: file, variable: 'MY_FAL_LINE' });
  assert.equal(status.source, 'key-file');
  assert.equal(settings.currentServiceKey('fal'), 'fal-test-FAKE-RENAMED-1111-zzzz');

  keys.useServiceKeyFile('fal', { path: file, variable: 'FAL_KEY' });
  assert.equal(settings.currentServiceKey('fal'), 'fal-test-FAKE-PRIMARY-3333-xxxx');
});

test('the default keys file and line name come from the environment when it sets them', () => {
  const before = { file: process.env.ANIME_BONES_KEYS_FILE, variable: process.env.ANIME_BONES_FAL_KEY_VARIABLE };
  try {
    delete process.env.ANIME_BONES_KEYS_FILE;
    delete process.env.ANIME_BONES_FAL_KEY_VARIABLE;
    const plain = settings.defaultKeyFile('fal');
    assert.equal(plain.variable, 'FAL_KEY');
    assert.equal(plain.path, path.join(os.homedir(), '.anime-bones', 'keys.env'));

    process.env.ANIME_BONES_KEYS_FILE = path.join(TMP, 'elsewhere.env');
    process.env.ANIME_BONES_FAL_KEY_VARIABLE = 'MY_FAL_LINE';
    const named = settings.defaultKeyFile('fal');
    assert.equal(named.path, path.join(TMP, 'elsewhere.env'));
    assert.equal(named.variable, 'MY_FAL_LINE');

    process.env.ANIME_BONES_FAL_KEY_VARIABLE = 'not a name!';
    assert.equal(settings.defaultKeyFile('fal').variable, 'FAL_KEY', 'a name that is not an identifier is ignored');
  } finally {
    for (const [name, value] of [['ANIME_BONES_KEYS_FILE', before.file], ['ANIME_BONES_FAL_KEY_VARIABLE', before.variable]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('a keys file with no line for the named variable is refused, and its other values are not repeated', () => {
  resetSettings();
  const OTHER = 'sk-test-FAKE-OTHERLINE-4444-vvvv';
  const file = writeKeyFile('other-line.md', [`FAL_KEY=${OTHER}`]);
  assert.throws(
    () => keys.useServiceKeyFile('openai', { path: file, variable: 'OPENAI_API_KEY' }),
    (err: unknown) => {
      assert.ok(err instanceof settings.KeyFileProblem);
      assert.ok(!err.message.includes(OTHER), 'the refusal does not repeat a value from the file');
      return true;
    }
  );
  assert.equal(keys.getServiceKeyStatus('openai').connected, false);
  assert.ok(!allLogText().includes(OTHER), 'the value from the file is in no log line');
});

test('stopping the use of a keys file clears the link', () => {
  resetSettings();
  const file = writeKeyFile('stop.md', ['FAL_KEY=fal-test-FAKE-STOP-5555-uuuu']);
  keys.useServiceKeyFile('fal', { path: file, variable: 'FAL_KEY' });
  const status = keys.stopServiceKeyFile('fal');
  assert.equal(status.keyFile, null);
  assert.equal(status.connected, false);
});

test('the OpenAI address comes from Settings, then the environment, then OpenAI itself, without a trailing slash', () => {
  resetSettings();
  assert.equal(keys.openaiBaseUrl(), 'https://api.openai.com/v1');
  process.env.OPENAI_BASE_URL = 'https://proxy.example.test/v1/';
  assert.equal(keys.openaiBaseUrl(), 'https://proxy.example.test/v1');
  settings.saveDefaults({ openaiBaseUrl: 'https://settings.example.test/v1//' });
  assert.equal(keys.openaiBaseUrl(), 'https://settings.example.test/v1');
  delete process.env.OPENAI_BASE_URL;
});
