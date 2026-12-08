// Studio settings: where the keys for ElevenLabs, OpenAI and fal.ai come from, and the defaults for
// speech, sound, images and video.
//
// They live in one JSON file beside the database, never inside it, so database backups never hold a
// key. The studio server and the MCP server both read this file, so they use the same key and defaults.
//
// A key never leaves this module except to the code that puts it in a request header.
// It is never logged, never returned to the page and never written anywhere but this settings file,
// and only when the person typed it into Settings. A keys file is read when the key is needed; only
// the one named line is looked at and nothing from that file is stored or shown.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanDefaults, FACTORY_DEFAULTS, type StudioDefaults } from '../src/core/studioSettings';
import { addLogSecret, createLogger } from './logger';
import { dbFileIn, defaultKeysPath } from './legacyName';

const log = createLogger('settings');

export interface KeyFileRef {
  path: string;
  /** The name before the equals sign on the line that holds the key. */
  variable: string;
}

export type KeySource = 'environment' | 'typed' | 'key-file';
/** in-use: the key comes from this file. ready: the file has a key, but another source comes first. */
export type KeyFileState = 'in-use' | 'ready' | 'file-missing' | 'variable-missing' | 'unreadable';

export interface KeySetup {
  source: KeySource | null;
  /** The last four characters of the key in use, and never more. */
  keyEnding: string | null;
  hasTypedKey: boolean;
  keyFile: (KeyFileRef & { state: KeyFileState; onDesktop: boolean }) | null;
}

/** The outside services the studio holds a key for. */
export type ServiceId = 'elevenLabs' | 'openai' | 'fal';
export const SERVICES: ServiceId[] = ['elevenLabs', 'openai', 'fal'];

/** The environment variable each service's key is read from, and its usual name in a keys file. */
const ENV_KEYS: Record<ServiceId, string> = {
  elevenLabs: 'ELEVENLABS_API_KEY',
  openai: 'OPENAI_API_KEY',
  fal: 'FAL_KEY',
};

interface ServiceKeys {
  typedKey: string;
  keyFile: KeyFileRef | null;
}

type StoredSettings = Record<ServiceId, ServiceKeys> & { defaults: StudioDefaults };

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;

function projectRoot(): string {
  try {
    return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  } catch {
    return process.cwd();
  }
}

/** The settings file sits beside the database. */
export function settingsFilePath(): string {
  if (process.env.ANIMEFLUX_SETTINGS_PATH) return path.resolve(process.env.ANIMEFLUX_SETTINGS_PATH);
  const dbPath = process.env.ANIMEFLUX_DB_PATH ?? dbFileIn(projectRoot());
  return path.join(path.dirname(path.resolve(dbPath)), 'studio-settings.json');
}

/** The environment variable that renames a service's line in the keys file, for a file that uses other names. */
const VARIABLE_OVERRIDES: Record<ServiceId, string> = {
  elevenLabs: 'ANIMEFLUX_ELEVENLABS_KEY_VARIABLE',
  openai: 'ANIMEFLUX_OPENAI_KEY_VARIABLE',
  fal: 'ANIMEFLUX_FAL_KEY_VARIABLE',
};

/**
 * Where a keys file is looked for unless the person names another in Settings: the file named by
 * ANIMEFLUX_KEYS_FILE, else `keys.env` in a `.animeflux` folder in the home folder (`.anime-bones` if that exists). The line read for a
 * service is the usual variable name unless ANIMEFLUX_<SERVICE>_KEY_VARIABLE gives another.
 */
export function defaultKeyFile(service: ServiceId = 'elevenLabs'): KeyFileRef {
  const file = (process.env.ANIMEFLUX_KEYS_FILE ?? '').trim();
  const variable = (process.env[VARIABLE_OVERRIDES[service]] ?? '').trim();
  return {
    path: file ? path.resolve(file) : defaultKeysPath(),
    variable: VARIABLE_NAME.test(variable) ? variable : ENV_KEYS[service],
  };
}

const freshKeys = (service: ServiceId): ServiceKeys => ({ typedKey: '', keyFile: defaultKeyFile(service) });

function cleanKeyFile(raw: unknown): KeyFileRef | null {
  if (!raw || typeof raw !== 'object') return null;
  const { path: p, variable } = raw as { path?: unknown; variable?: unknown };
  if (typeof p !== 'string' || !p.trim() || typeof variable !== 'string' || !VARIABLE_NAME.test(variable.trim())) return null;
  return { path: path.resolve(p.trim()), variable: variable.trim() };
}

let cached: { file: string; mtimeMs: number; size: number; value: StoredSettings } | null = null;

function load(): StoredSettings {
  const file = settingsFilePath();
  let stat: fs.Stats | null = null;
  try {
    stat = fs.statSync(file);
  } catch {
    // No settings saved yet
  }
  if (!stat) {
    return { elevenLabs: freshKeys('elevenLabs'), openai: freshKeys('openai'), fal: freshKeys('fal'), defaults: { ...FACTORY_DEFAULTS } };
  }
  if (cached && cached.file === file && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.value;

  let raw: Partial<Record<ServiceId, { typedKey?: unknown; keyFile?: unknown }>> & { defaults?: Record<string, unknown> } = {};
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8')) ?? {};
  } catch {
    // A damaged file is treated as empty; the next save writes a good one.
    // The parser's own message may quote part of the file, which holds keys, so only the fact is logged.
    log.warn('settings.unreadable', { reason: 'the settings file is not valid JSON; it is treated as empty' });
  }
  const keysOf = (service: ServiceId): ServiceKeys => {
    const stored = raw[service] ?? {};
    const typedKey = typeof stored.typedKey === 'string' ? stored.typedKey.trim() : '';
    addLogSecret(typedKey);
    // Left out: the usual keys file. Saved as null: the person chose not to use one.
    const keyFile = stored.keyFile === undefined ? defaultKeyFile(service) : cleanKeyFile(stored.keyFile);
    if (stored.keyFile !== undefined && stored.keyFile !== null && !keyFile) {
      log.warn('settings.keyfile.invalid', { service, reason: 'the saved keys file setting is not a usable path and name; it is ignored' });
    }
    return { typedKey, keyFile };
  };
  const value: StoredSettings = {
    elevenLabs: keysOf('elevenLabs'),
    openai: keysOf('openai'),
    fal: keysOf('fal'),
    defaults: cleanDefaults(raw.defaults),
  };
  cached = { file, mtimeMs: stat.mtimeMs, size: stat.size, value };
  return value;
}

function save(next: StoredSettings): void {
  const file = settingsFilePath();
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temp, file);
  } catch (err) {
    log.error('settings.write.failed', err, { file: path.basename(file) });
    throw err;
  }
  cached = null;
}

// ---------------------------------------------------------------- defaults

export function getDefaults(): StudioDefaults {
  return load().defaults;
}

export function saveDefaults(patch: Partial<StudioDefaults>): StudioDefaults {
  const current = load();
  const defaults = cleanDefaults({ ...current.defaults, ...patch }, current.defaults);
  save({ ...current, defaults });
  log.info('settings.saved', { fields: Object.keys(patch) });
  return defaults;
}

/** Puts every default back. The key setup is left as it is. */
export function restoreDefaults(): StudioDefaults {
  save({ ...load(), defaults: { ...FACTORY_DEFAULTS } });
  log.info('settings.restored', { section: 'defaults' });
  return { ...FACTORY_DEFAULTS };
}

// ---------------------------------------------------------------- the key

const keyFileCache = new Map<string, { mtimeMs: number; size: number; key: string }>();

/** Reads the one named line from a keys file. Nothing else in the file is kept, returned or reported. */
function readKeyFile(ref: KeyFileRef): { key: string; state: Exclude<KeyFileState, 'in-use'> } {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(ref.path);
  } catch {
    // Expected when no keys file is set up; read on every key check, so not kept above debug
    log.debug('keyfile.missing', { variable: ref.variable });
    return { key: '', state: 'file-missing' };
  }
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024) {
    log.warn('keyfile.unreadable', { variable: ref.variable, reason: stat.isFile() ? 'the file is larger than 2 MB' : 'the path is not a file' });
    return { key: '', state: 'unreadable' };
  }
  const cacheKey = `${ref.path}\n${ref.variable}`;
  const hit = keyFileCache.get(cacheKey);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
    return hit.key ? { key: hit.key, state: 'ready' } : { key: '', state: 'variable-missing' };
  }

  let key = '';
  try {
    const raw = fs.readFileSync(ref.path, 'utf8');
    const candidates = [ref.variable];
    for (const candidate of candidates) {
      const name = candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const line = new RegExp(`^[ \\t]*(?:export[ \\t]+)?${name}[ \\t]*=[ \\t]*(.*)$`, 'm').exec(raw);
      let value = (line?.[1] ?? '').trim();
      const quoted = /^(["'`])(.*)\1$/.exec(value);
      if (quoted) value = quoted[2];
      else value = value.replace(/\s+#.*$/, '');
      if (value.trim()) {
        key = value.trim();
        break;
      }
    }
  } catch (err) {
    // The error names the file and the reason only; the file's text is never part of it
    log.warn('keyfile.unreadable', { variable: ref.variable, reason: 'the file could not be read' }, err);
    return { key: '', state: 'unreadable' };
  }
  addLogSecret(key);
  keyFileCache.set(cacheKey, { mtimeMs: stat.mtimeMs, size: stat.size, key });
  if (!key) log.debug('keyfile.variable-missing', { variable: ref.variable });
  return key ? { key, state: 'ready' } : { key: '', state: 'variable-missing' };
}

function isOnDesktop(filePath: string): boolean {
  const desktop = path.join(os.homedir(), 'Desktop') + path.sep;
  return path.resolve(filePath).toLowerCase().startsWith(desktop.toLowerCase());
}

function resolve(service: ServiceId = 'elevenLabs'): { key: string; setup: KeySetup } {
  const stored = load()[service];
  const envKey = (process.env[ENV_KEYS[service]] ?? '').trim();
  const fromFile = stored.keyFile ? readKeyFile(stored.keyFile) : null;

  // In this order: this computer's environment, a key typed into Settings, the keys file
  const source: KeySource | null = envKey ? 'environment' : stored.typedKey ? 'typed' : fromFile?.key ? 'key-file' : null;
  const key = source === 'environment' ? envKey : source === 'typed' ? stored.typedKey : source === 'key-file' ? fromFile!.key : '';
  // Every key in use is registered for redaction, whichever source it came from
  addLogSecret(key);

  return {
    key,
    setup: {
      source,
      keyEnding: key.length >= 12 ? key.slice(-4) : null,
      hasTypedKey: Boolean(stored.typedKey),
      keyFile: stored.keyFile && fromFile
        ? { ...stored.keyFile, state: source === 'key-file' ? 'in-use' : fromFile.state, onDesktop: isOnDesktop(stored.keyFile.path) }
        : null,
    },
  };
}

/** A service's key to use right now, or an empty string. Only the code that sends requests may call this. */
export function currentServiceKey(service: ServiceId): string {
  return resolve(service).key;
}

/** The ElevenLabs key to use right now, or an empty string. Only the request code may call this. */
export function currentElevenLabsKey(): string {
  return resolve('elevenLabs').key;
}

/** Where a service's key comes from, without the key. Safe to show. */
export function getKeySetup(service: ServiceId = 'elevenLabs'): KeySetup {
  return resolve(service).setup;
}

/** Keeps a key the person typed into Settings. It is used ahead of a keys file. */
export function setTypedKey(key: string, service: ServiceId = 'elevenLabs'): void {
  addLogSecret(key.trim());
  const current = load();
  save({ ...current, [service]: { ...current[service], typedKey: key.trim() } });
  log.info('settings.saved', { service, fields: ['typedKey'] });
}

export function forgetTypedKey(service: ServiceId = 'elevenLabs'): void {
  const current = load();
  save({ ...current, [service]: { ...current[service], typedKey: '' } });
  log.info('settings.saved', { service, fields: ['typedKey'], cleared: true });
}

export class KeyFileProblem extends Error {}

/** What is wrong with a keys file, as a sentence. The file's contents are never part of it. */
/** What is wrong with a keys file, as a sentence. With `fix`, also what to do, for when it was just chosen. */
export function keyFileProblem(ref: KeyFileRef, state: KeyFileState, fix = false): string | null {
  if (state === 'file-missing') return `There is no file at ${ref.path}.${fix ? ' Check the location and try again.' : ''}`;
  if (state === 'unreadable') return `The file at ${ref.path} could not be read. Check that it is a text file the studio is allowed to open.`;
  if (state === 'variable-missing') return `Your keys file has no line that starts with ${ref.variable}=.${fix ? ' Check the name and try again.' : ''}`;
  return null;
}

/** Points the studio at a keys file. Refused, with the reason, when the file or the named line is not there. */
export function setKeyFile(input: { path: string; variable: string }, service: ServiceId = 'elevenLabs'): void {
  if (!VARIABLE_NAME.test(input.variable.trim())) {
    log.warn('settings.keyfile.refused', { service, reason: 'the key name has characters other than letters, numbers and underscores' });
    throw new KeyFileProblem(`The name of the key can only have letters, numbers and underscores, such as ${ENV_KEYS[service]}.`);
  }
  const ref = cleanKeyFile(input);
  if (!ref) {
    log.warn('settings.keyfile.refused', { service, reason: 'the path or key name is missing' });
    throw new KeyFileProblem('Enter where the keys file is and the name of the key inside it.');
  }
  const problem = keyFileProblem(ref, readKeyFile(ref).state, true);
  if (problem) {
    log.warn('settings.keyfile.refused', { service, variable: ref.variable, reason: problem.slice(0, 120) });
    throw new KeyFileProblem(problem);
  }
  const current = load();
  save({ ...current, [service]: { ...current[service], keyFile: ref } });
  log.info('settings.keyfile.linked', { service, variable: ref.variable, onDesktop: isOnDesktop(ref.path) });
}

export function stopUsingKeyFile(service: ServiceId = 'elevenLabs'): void {
  const current = load();
  save({ ...current, [service]: { ...current[service], keyFile: null } });
  log.info('settings.keyfile.unlinked', { service });
}

/** What the Settings page shows about a service's key: where it comes from and what is wrong, never the key. */
export function describeKeySetup(service: ServiceId): KeySetup & { problem: string | null; variable: string } {
  const setup = getKeySetup(service);
  const file = setup.keyFile;
  return {
    ...setup,
    variable: ENV_KEYS[service],
    problem: !setup.source && file ? keyFileProblem(file, file.state) : null,
  };
}
