import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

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

const { initLogs, createLogger, logsDir } = await import('../../server/logger');
initLogs({ dbPath: process.env.ANIME_BONES_DB_PATH, source: 'server' });
const settings = await import('../../server/settings');
const { FACTORY_DEFAULTS } = await import('../../src/core/studioSettings');
const log = createLogger('settingstest');

const SETTINGS = path.resolve(process.env.ANIME_BONES_SETTINGS_PATH);

after(() => {
  if (path.basename(TMP).startsWith('studio-test-')) fs.rmSync(TMP, { recursive: true, force: true });
});

/** Every file under the throw-away folder whose text holds the needle. */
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

/** Clears the settings file and any key file a test made, so each test starts with nothing saved. */
function resetSettings(): void {
  fs.rmSync(SETTINGS, { force: true });
  delete process.env.ELEVENLABS_API_KEY;
  delete process.env.OPENAI_API_KEY;
  delete process.env.FAL_KEY;
}

function writeKeyFile(name: string, lines: string[]): string {
  const file = path.join(TMP, name);
  fs.writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');
  return file;
}

// Fake keys: shaped like keys, never real.
const TYPED = 'eleven-test-FAKE-TYPED-0000-wxyz';

test('a typed key is written only to the settings file', () => {
  resetSettings();
  settings.setTypedKey(TYPED);
  assert.equal(settings.currentElevenLabsKey(), TYPED);
  assert.deepEqual(filesContaining(TYPED), [SETTINGS], 'only the settings file holds the typed key');
  assert.ok(!allLogText().includes(TYPED), 'the key is in no log line');
});

test('the key setup for the page holds the last four characters and never the key', () => {
  resetSettings();
  settings.setTypedKey(TYPED);
  const setup = settings.getKeySetup('elevenLabs');
  assert.equal(setup.source, 'typed');
  assert.equal(setup.keyEnding, 'wxyz');
  assert.equal(setup.hasTypedKey, true);
  const described = settings.describeKeySetup('elevenLabs');
  for (const shape of [setup, described]) {
    const text = JSON.stringify(shape);
    assert.ok(!text.includes(TYPED), 'the key is not in the page object');
    assert.ok(!text.includes(TYPED.slice(0, -4)), 'no part of the key before its last four characters is in the page object');
  }
});

test('the key ending is null for a key too short to show four characters safely', () => {
  resetSettings();
  settings.setTypedKey('fake-1234', 'openai');
  assert.equal(settings.getKeySetup('openai').keyEnding, null);
  assert.ok(!JSON.stringify(settings.describeKeySetup('openai')).includes('fake-1234'));
});

test('a key file is read only for the one named variable', () => {
  resetSettings();
  const file = writeKeyFile('only-named.md', [
    'ELEVENLABS_API_KEY=eleven-test-FAKE-FILE-AAAA-1111',
    'OPENAI_API_KEY=sk-test-FAKE-FILE-BBBB-2222',
    'FAL_KEY=fal-test-FAKE-FILE-CCCC-3333',
  ]);
  settings.setKeyFile({ path: file, variable: 'OPENAI_API_KEY' }, 'openai');
  assert.equal(settings.currentServiceKey('openai'), 'sk-test-FAKE-FILE-BBBB-2222');
  assert.ok(!JSON.stringify(settings.describeKeySetup('openai')).includes('FAKE-FILE'), 'the page object holds no key from the file');
  assert.equal(settings.currentServiceKey('fal'), '', 'a line for another service is never used');
  assert.equal(settings.currentElevenLabsKey(), '', 'a line for another service is never used');
});

test('a variable whose name only contains the wanted name is not matched', () => {
  resetSettings();
  const file = writeKeyFile('prefix-only.md', [
    'XELEVENLABS_API_KEY=eleven-test-FAKE-PREFIX-DDDD-4444',
    'ELEVENLABS_API_KEY_OLD=eleven-test-FAKE-PREFIX-EEEE-5555',
  ]);
  // Written by hand: setKeyFile would refuse a file with no exact line for the name
  fs.writeFileSync(SETTINGS, JSON.stringify({ elevenLabs: { typedKey: '', keyFile: { path: file, variable: 'ELEVENLABS_API_KEY' } } }), 'utf8');
  assert.equal(settings.currentElevenLabsKey(), '', 'a longer name is not a match for the variable');
  assert.equal(settings.getKeySetup('elevenLabs').keyFile?.state, 'variable-missing');
});

test('a key file in the default place is read from the throw-away home folder', () => {
  resetSettings();
  const defaultFile = settings.defaultKeyFile('elevenLabs').path;
  assert.ok(defaultFile.startsWith(TMP), 'the default key file is under the throw-away home folder');
  fs.mkdirSync(path.dirname(defaultFile), { recursive: true });
  fs.writeFileSync(defaultFile, 'ELEVENLABS_API_KEY=eleven-test-FAKE-DEFAULT-6666-ffff\n', 'utf8');
  assert.equal(settings.currentElevenLabsKey(), 'eleven-test-FAKE-DEFAULT-6666-ffff');
  assert.equal(settings.getKeySetup('elevenLabs').source, 'key-file');
  fs.rmSync(path.dirname(defaultFile), { recursive: true, force: true });
});

test('the key source is environment, then typed, then key file', () => {
  resetSettings();
  const ENV = 'eleven-test-FAKE-ENV-7777-gggg';
  const FILE = 'eleven-test-FAKE-FILE-8888-hhhh';
  const file = writeKeyFile('order.md', [`ELEVENLABS_API_KEY=${FILE}`]);
  settings.setKeyFile({ path: file, variable: 'ELEVENLABS_API_KEY' }, 'elevenLabs');
  assert.equal(settings.getKeySetup('elevenLabs').source, 'key-file');
  assert.equal(settings.currentElevenLabsKey(), FILE);

  settings.setTypedKey(TYPED);
  assert.equal(settings.getKeySetup('elevenLabs').source, 'typed', 'a typed key comes before the key file');
  assert.equal(settings.currentElevenLabsKey(), TYPED);

  process.env.ELEVENLABS_API_KEY = ENV;
  try {
    assert.equal(settings.getKeySetup('elevenLabs').source, 'environment', 'the environment comes before both');
    assert.equal(settings.currentElevenLabsKey(), ENV);
    assert.equal(settings.getKeySetup('elevenLabs').keyEnding, 'gggg');
  } finally {
    delete process.env.ELEVENLABS_API_KEY;
  }
});

test('a damaged settings file is treated as empty, and the warning does not quote it', () => {
  resetSettings();
  const DAMAGED = 'eleven-test-FAKE-DAMAGED-9999-qqqq';
  fs.writeFileSync(SETTINGS, `{"elevenLabs":{"typedKey":"${DAMAGED}"`, 'utf8');
  assert.equal(settings.currentElevenLabsKey(), '', 'the damaged file gives no key');
  assert.deepEqual(settings.getDefaults(), FACTORY_DEFAULTS, 'the damaged file gives the factory defaults');
  const warned = allLogText()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { level: string; event: string })
    .some((e) => e.level === 'warn' && e.event === 'settings.unreadable');
  assert.ok(warned, 'a warning was logged');
  assert.ok(!allLogText().includes(DAMAGED), 'the damaged file contents are in no log line');
});

test('clearing a typed key removes it from the settings file', () => {
  resetSettings();
  const CLEARED = 'eleven-test-FAKE-CLEARED-1212-rrrr';
  settings.setTypedKey(CLEARED);
  assert.deepEqual(filesContaining(CLEARED), [SETTINGS]);
  settings.forgetTypedKey('elevenLabs');
  assert.deepEqual(filesContaining(CLEARED), [], 'the cleared key is in no file');
  assert.equal(settings.getKeySetup('elevenLabs').hasTypedKey, false);
  assert.equal(settings.currentElevenLabsKey(), '');
});

test('a variable name that is not a valid identifier is refused', () => {
  resetSettings();
  const file = writeKeyFile('names.md', ['FAL_KEY=fal-test-FAKE-NAMES-1313-ssss']);
  const bad = ['', ' ', '1ABC', 'A-B', 'A B', 'A=B', '../x', 'FOO;rm', 'a'.repeat(101)];
  for (const variable of bad) {
    assert.throws(() => settings.setKeyFile({ path: file, variable }, 'fal'), settings.KeyFileProblem, `refused: ${JSON.stringify(variable.slice(0, 12))}`);
  }
  assert.equal(settings.getKeySetup('fal').keyFile?.variable, 'FAL_KEY', 'the saved keys file did not change');
  assert.equal(settings.currentServiceKey('fal'), '', 'no key was read for a refused name');
});

test('a valid variable name with spaces around it is accepted', () => {
  resetSettings();
  const file = writeKeyFile('spaces.md', ['FAL_KEY=fal-test-FAKE-SPACES-1414-tttt']);
  settings.setKeyFile({ path: file, variable: '  FAL_KEY  ' }, 'fal');
  assert.equal(settings.currentServiceKey('fal'), 'fal-test-FAKE-SPACES-1414-tttt');
});

test('a hand-edited settings file with an invalid variable name ignores the keys file', () => {
  resetSettings();
  const file = writeKeyFile('hand.md', ['OPENAI_API_KEY=sk-test-FAKE-HAND-1515-uuuu']);
  fs.writeFileSync(SETTINGS, JSON.stringify({ openai: { typedKey: '', keyFile: { path: file, variable: 'A=B' } } }), 'utf8');
  assert.equal(settings.currentServiceKey('openai'), '');
  assert.ok(allLogText().includes('settings.keyfile.invalid'), 'the ignored setting is logged');
});

test('the environment key is registered for redaction', () => {
  resetSettings();
  const ENV = 'eleven-test-FAKE-REDACT-1616-vvvv';
  process.env.ELEVENLABS_API_KEY = ENV;
  try {
    assert.equal(settings.currentElevenLabsKey(), ENV);
    log.error('env.redaction', new Error(`boom ${ENV}`));
    assert.ok(!allLogText().includes(ENV), 'the environment key is in no log line');
  } finally {
    delete process.env.ELEVENLABS_API_KEY;
  }
});
