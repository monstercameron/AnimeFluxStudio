import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { adoptLegacyEnv, dbFileIn, defaultKeysPath } from '../../server/legacyName';
import { adoptLegacyStorage } from '../../src/core/legacyStorage';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-rename-'));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

test('old ANIME_BONES_ variables count unless the new name is set', () => {
  const env: NodeJS.ProcessEnv = { ANIME_BONES_DB_PATH: 'old.sqlite', ANIME_BONES_LOG_LEVEL: 'debug', ANIMEFLUX_LOG_LEVEL: 'warn' };
  adoptLegacyEnv(env);
  assert.equal(env.ANIMEFLUX_DB_PATH, 'old.sqlite');
  assert.equal(env.ANIMEFLUX_LOG_LEVEL, 'warn');
});

test('an existing anime-bones database and keys file keep being used', () => {
  const dir = path.join(TMP, 'db');
  fs.mkdirSync(dir);
  assert.equal(dbFileIn(dir), path.join(dir, 'animeflux.sqlite'));
  fs.writeFileSync(path.join(dir, 'anime-bones.sqlite'), '');
  fs.writeFileSync(path.join(dir, 'animeflux.sqlite'), '');
  assert.equal(dbFileIn(dir), path.join(dir, 'anime-bones.sqlite'));

  assert.equal(defaultKeysPath(TMP), path.join(TMP, '.animeflux', 'keys.env'));
  fs.mkdirSync(path.join(TMP, '.anime-bones'));
  fs.writeFileSync(path.join(TMP, '.anime-bones', 'keys.env'), '');
  assert.equal(defaultKeysPath(TMP), path.join(TMP, '.anime-bones', 'keys.env'));
});

test('browser settings under anime-bones: are copied once to animeflux:', () => {
  const data = new Map<string, string>([['anime-bones:series:v2', 'demo'], ['anime-bones:captions', '1'], ['animeflux:captions', '0'], ['other', 'x']]);
  const store = {
    get length() { return data.size; },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  } as Storage;
  adoptLegacyStorage(store);
  assert.equal(data.get('animeflux:series:v2'), 'demo');
  assert.equal(data.get('animeflux:captions'), '0');
  assert.equal(data.has('animeflux:other'), false);
});
