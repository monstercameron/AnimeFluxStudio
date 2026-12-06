// ElevenLabs API reference used for the calls in this file (read 2026-12-05):
//   API key header (xi-api-key)                     https://elevenlabs.io/docs/api-reference/authentication
//   List voices           GET    /v2/voices         https://elevenlabs.io/docs/api-reference/voices/search
//   Text to speech        POST   /v1/text-to-speech/{voice_id}
//                                                   https://elevenlabs.io/docs/api-reference/text-to-speech/convert
//   Design a voice        POST   /v1/text-to-voice/design
//                                                   https://elevenlabs.io/docs/api-reference/text-to-voice/design
//   Save a designed voice POST   /v1/text-to-voice  https://elevenlabs.io/docs/api-reference/text-to-voice/create
//   Instant voice clone   POST   /v1/voices/add     https://elevenlabs.io/docs/api-reference/voices/ivc/create
//   Delete a voice        DELETE /v1/voices/{voice_id}
//                                                   https://elevenlabs.io/docs/api-reference/voices/delete
//   Sound effects         POST   /v1/sound-generation
//                                                   https://elevenlabs.io/docs/api-reference/text-to-sound-effects/convert
//   Plan and usage        GET    /v1/user/subscription
//                                                   https://elevenlabs.io/docs/api-reference/user/subscription/get
//   Model ids                                       https://elevenlabs.io/docs/overview/models
//   Speed range (0.7 to 1.2)                        https://elevenlabs.io/docs/overview/capabilities/text-to-speech/best-practices
//   Error bodies                                    https://elevenlabs.io/docs/eleven-api/resources/errors
//
// The API key comes from server/settings.ts: the ELEVENLABS_API_KEY environment variable, a key typed into
// Settings, or a keys file read at the moment of use. Here it is only ever put in a request header. It is
// never written to the database, a URL, a log line, an error message or anything sent to the page.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type { AnimeBonesDB, AudioProviderKind, AudioTrackKind, AudioTrackRecord, CharacterVoiceRecord } from './db';
import { DRAMA3_VOICES, assertReferenceAudioExt, drama3Tags, getDrama3Status, saveCharacterVoiceAnchor, synthesizeWithDrama3 } from './drama3Engine';
import { loopbackUrl, studioMediaPath } from './safePaths';
import { generateWithStableAudio3, getStableAudioStatus } from './stableAudioEngine';
import {elevenLabsTakeWav} from './elevenLabsTake';
import { currentElevenLabsKey, getDefaults, getKeySetup, keyFileProblem, type KeySetup } from './settings';
import { addLogSecret, createLogger } from './logger';
import { runJob, updateJob, type JobHandle, type JobStart } from './jobs';
import type { JobService } from '../src/core/jobs';

const log = createLogger('audio');
const ELEVENLABS_API = 'https://api.elevenlabs.io';

/** Fixed speech settings the pages do not offer. A cast member's saved voice can still carry its own. */
const DEFAULT_STYLE = 0.25;
const DEFAULT_SPEED = 1.0;
const DEFAULT_LOCAL_TTS_URL = 'http://127.0.0.1:8880/v1';
const DEFAULT_OFFLINE_VOICE = 'Microsoft David Desktop';

export interface VoiceCatalogEntry {
  voiceId: string;
  name: string;
  provider: AudioProviderKind;
  /** ElevenLabs: premade, cloned, generated, professional. Otherwise where the voice comes from. */
  category: string;
  description: string;
  /** Descriptive labels as the service returns them, for example gender, accent, age, use_case. */
  labels: Record<string, string>;
  previewUrl: string | null;
}

export interface VoiceCatalog {
  /** Where the ElevenLabs part of the list came from. */
  source: 'elevenlabs-live' | 'offline-only';
  connected: boolean;
  voices: VoiceCatalogEntry[];
  /** True when the account has more voices than were fetched. */
  truncated: boolean;
  /** Why the ElevenLabs voices are missing, when a key is present but the list could not be read. */
  problem: string | null;
}

export interface VoiceServiceStatus {
  /** An API key is available to the server. */
  connected: boolean;
  /** Where the key in use comes from. The key itself is never part of this. */
  keySource: KeySetup['source'];
  /** The last four characters of the key in use. */
  keyEnding: string | null;
  hasTypedKey: boolean;
  keyFile: KeySetup['keyFile'];
  /** Why a keys file that is set up gives no key, when that is the case. */
  keyFileProblem: string | null;
  /** How ElevenLabs answered the most recent call: accepted, rejected (the key was refused) or failed. */
  lastCall: 'accepted' | 'rejected' | 'failed' | null;
  lastCallAt: number | null;
  lastProblem: string | null;
  /** The built-in voices of this computer can be used without ElevenLabs. */
  offlineVoices: boolean;
  /** Local GPU Stable Audio 3 is installed and ready for SFX/music without ElevenLabs. */
  localSfxAvailable: boolean;
  /** Local GPU Fish Audio Drama 3 is installed and ready for emotional character voices. */
  localDrama3Available: boolean;
}

export interface VoiceAccount {
  /** The plan as ElevenLabs names it, for example "creator". */
  plan: string;
  charactersUsed: number;
  charactersLimit: number;
  /** When the count starts again, in milliseconds, when ElevenLabs says. */
  resetsAt: number | null;
}

export class VoiceServiceError extends Error {
  constructor(
    message: string,
    public readonly kind: 'not-connected' | 'rejected' | 'failed'
  ) {
    super(message);
    this.name = 'VoiceServiceError';
  }
}

// ---------------------------------------------------------------- connection

let lastCall: { outcome: 'accepted' | 'rejected' | 'failed'; at: number; problem: string | null } | null = null;

const NOT_CONNECTED = 'ElevenLabs is not connected. Set it up in Settings, or use a voice built into this computer.';

function builtInVoicesOn(): boolean {
  return process.platform === 'win32' && getDefaults().builtInVoices;
}

export function getVoiceServiceStatus(): VoiceServiceStatus {
  const setup = getKeySetup();
  return {
    connected: setup.source !== null,
    keySource: setup.source,
    keyEnding: setup.keyEnding,
    hasTypedKey: setup.hasTypedKey,
    keyFile: setup.keyFile,
    keyFileProblem: setup.keyFile ? keyFileProblem(setup.keyFile, setup.keyFile.state) : null,
    lastCall: lastCall?.outcome ?? null,
    lastCallAt: lastCall?.at ?? null,
    lastProblem: lastCall?.problem ?? null,
    offlineVoices: builtInVoicesOn(),
    localSfxAvailable: getStableAudioStatus().available,
    localDrama3Available: getDrama3Status().ready,
  };
}

/** Asks ElevenLabs whether it accepts a key, without keeping it. Throws with the reason when it does not. */
export async function checkKey(apiKey: string): Promise<void> {
  const key = apiKey.trim();
  addLogSecret(key);
  if (!key) throw new VoiceServiceError('Paste an ElevenLabs API key first.', 'not-connected');
  await callElevenLabs('/v2/voices?page_size=1', { method: 'GET' }, 'list the voices in this account', { key });
  log.info('key.checked', { service: 'elevenLabs', hasKey: true, source: 'typed', result: 'accepted' });
}

/** Makes one small read-only call with the key in use, so the status says how ElevenLabs answers today. */
export async function checkVoiceService(): Promise<VoiceServiceStatus> {
  const setup = getKeySetup();
  try {
    await callElevenLabs('/v2/voices?page_size=1', { method: 'GET' }, 'list the voices in this account');
    log.info('key.checked', { service: 'elevenLabs', hasKey: setup.source !== null, source: setup.source, result: 'accepted' });
  } catch (err) {
    // The status carries what went wrong
    log.info('key.checked', { service: 'elevenLabs', hasKey: setup.source !== null, source: setup.source, result: err instanceof VoiceServiceError ? err.kind : 'failed' });
  }
  return getVoiceServiceStatus();
}

/** The plan and how much of this period's allowance is used. Read-only, and it does not count as a check. */
export async function getVoiceAccount(): Promise<VoiceAccount> {
  const res = await callElevenLabs('/v1/user/subscription', { method: 'GET' }, 'read the plan and usage', { quiet: true });
  const json = (await res.json()) as { tier?: string; character_count?: number; character_limit?: number; next_character_count_reset_unix?: number | null };
  return {
    plan: String(json.tier ?? ''),
    charactersUsed: Number(json.character_count ?? 0),
    charactersLimit: Number(json.character_limit ?? 0),
    resetsAt: json.next_character_count_reset_unix ? Number(json.next_character_count_reset_unix) * 1000 : null,
  };
}

function scrub(text: string, key: string): string {
  return key ? text.split(key).join('[key]') : text;
}

/** Pulls the human-readable part, and the short code, out of an ElevenLabs error body. */
function readDetail(body: unknown): { message: string; code: string } {
  const detail = (body as { detail?: unknown } | null)?.detail;
  if (typeof detail === 'string') return { message: detail, code: '' };
  if (Array.isArray(detail)) {
    const message = detail
      .map((d) => (d && typeof d === 'object' && 'msg' in d ? String((d as { msg: unknown }).msg) : ''))
      .filter(Boolean)
      .join('; ');
    return { message, code: '' };
  }
  if (detail && typeof detail === 'object') {
    const d = detail as { message?: unknown; code?: unknown; status?: unknown; type?: unknown };
    return { message: d.message ? String(d.message) : '', code: [d.code, d.status, d.type].filter((v) => typeof v === 'string').join(' ') };
  }
  return { message: '', code: '' };
}

async function explainFailure(res: Response, doing: string, key: string): Promise<{ problem: string; outcome: 'rejected' | 'failed' }> {
  let said = '';
  let code = '';
  try {
    const detail = readDetail(await res.json());
    said = scrub(detail.message, key).trim().slice(0, 240);
    code = detail.code;
  } catch {
    // Not a JSON body: the status code is all there is to go on
  }
  const failed = (problem: string) => ({ problem, outcome: 'failed' as const });
  const lacksPermission = /permission/i.test(code);
  if (res.status === 403 || (res.status === 401 && lacksPermission)) {
    return failed(`This API key is not allowed to ${doing}. Give the key that permission in your ElevenLabs account, or use a different key in Settings.`);
  }
  switch (res.status) {
    case 401:
      return { problem: 'ElevenLabs did not accept the API key. Check the key in Settings.', outcome: 'rejected' };
    case 402:
      return failed('The ElevenLabs account is out of credits. Add credits or wait for the plan to renew, then try again.');
    case 404:
      return failed('ElevenLabs could not find that voice. It may have been deleted from the account. Pick another voice.');
    case 429:
      return failed('ElevenLabs is busy or the account has reached a limit. Wait a moment and try again.');
    default:
      if (res.status >= 500) return failed('ElevenLabs is having trouble right now. Try again in a minute.');
      return failed(said ? `ElevenLabs could not ${doing}: ${said}` : `ElevenLabs could not ${doing}. Try again.`);
  }
}

async function callElevenLabs(
  pathAndQuery: string,
  init: { method: string; headers?: Record<string, string>; body?: string | FormData },
  doing: string,
  /** key: use this key instead of the one in Settings. quiet: do not count this call as a check of the key. */
  opts: { key?: string; quiet?: boolean } = {}
): Promise<Response> {
  const key = opts.key ?? currentElevenLabsKey();
  if (!key) {
    log.warn('elevenlabs.not-connected', { doing });
    throw new VoiceServiceError(NOT_CONNECTED, 'not-connected');
  }
  addLogSecret(key);
  const note = (outcome: 'accepted' | 'rejected' | 'failed', problem: string | null) => {
    if (!opts.quiet && !opts.key) lastCall = { outcome, at: Date.now(), problem };
  };

  let res: Response;
  try {
    res = await fetch(`${ELEVENLABS_API}${pathAndQuery}`, {
      method: init.method,
      headers: { ...init.headers, 'xi-api-key': key },
      body: init.body,
      signal: AbortSignal.timeout(120_000),
    });
  } catch (err) {
    const problem = 'Could not reach ElevenLabs. Check the internet connection and try again.';
    log.warn('elevenlabs.unreachable', { doing }, err);
    note('failed', problem);
    throw new VoiceServiceError(problem, 'failed');
  }

  if (res.ok) {
    note('accepted', null);
    return res;
  }
  const { problem, outcome } = await explainFailure(res, doing, key);
  log.warn('elevenlabs.refused', { doing, status: res.status, outcome });
  note(outcome, problem);
  throw new VoiceServiceError(problem, outcome);
}

// ---------------------------------------------------------------- voices

/** Voices served by a local OpenAI-compatible speech server (Kokoro, XTTS and similar), if one is running. */
const LOCAL_SERVER_VOICES: VoiceCatalogEntry[] = [
  { voiceId: 'af_bella', name: 'Bella', provider: 'local-openai-tts', category: 'Local speech server', description: 'Kokoro voice af_bella', labels: { gender: 'female' }, previewUrl: null },
  { voiceId: 'am_adam', name: 'Adam', provider: 'local-openai-tts', category: 'Local speech server', description: 'Kokoro voice am_adam', labels: { gender: 'male' }, previewUrl: null },
  { voiceId: 'am_michael', name: 'Michael', provider: 'local-openai-tts', category: 'Local speech server', description: 'Kokoro voice am_michael', labels: { gender: 'male' }, previewUrl: null },
];

function runPowerShell(script: string, env: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { env: { ...process.env, ...env }, timeout: 60_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => (err ? reject(err) : resolve(String(stdout)))
    );
  });
}

let offlineVoicesPromise: Promise<VoiceCatalogEntry[]> | null = null;

/** The speech voices installed on this computer. They need no account and no connection. */
export function listOfflineVoices(): Promise<VoiceCatalogEntry[]> {
  if (!builtInVoicesOn()) return Promise.resolve([]);
  offlineVoicesPromise ??= runPowerShell(
    `Add-Type -AssemblyName System.Speech
     (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() |
       Where-Object { $_.Enabled } | ForEach-Object { $_.VoiceInfo } |
       Select-Object Name, @{n='Gender';e={$_.Gender.ToString()}}, @{n='Age';e={$_.Age.ToString()}}, @{n='Language';e={$_.Culture.DisplayName}} |
       ConvertTo-Json -Compress`
  )
    .then((out) => {
      const parsed = JSON.parse(out.trim() || '[]') as unknown;
      const rows = (Array.isArray(parsed) ? parsed : [parsed]) as Array<{ Name?: string; Gender?: string; Age?: string; Language?: string }>;
      log.info('voices.offline.listed', { count: rows.length });
      return rows
        .filter((r) => r.Name)
        .map((r) => {
          const labels: Record<string, string> = {};
          if (r.Gender && r.Gender !== 'NotSet') labels.gender = r.Gender.toLowerCase();
          if (r.Age && r.Age !== 'NotSet') labels.age = r.Age.toLowerCase();
          if (r.Language) labels.language = r.Language;
          return {
            voiceId: String(r.Name),
            name: String(r.Name).replace(/^Microsoft\s+/, '').replace(/\s+Desktop$/, ''),
            provider: 'local-sapi' as const,
            category: 'Built into this computer',
            description: 'Windows speech voice. Works without ElevenLabs.',
            labels,
            previewUrl: null,
          };
        });
    })
    .catch((err) => {
      log.warn('voices.offline.fallback', { voice: DEFAULT_OFFLINE_VOICE, reason: 'Windows speech voices could not be listed' }, err);
      offlineVoicesPromise = null; // try again next time
      return [
        { voiceId: DEFAULT_OFFLINE_VOICE, name: 'David', provider: 'local-sapi' as const, category: 'Built into this computer', description: 'Windows speech voice. Works without ElevenLabs.', labels: { gender: 'male' }, previewUrl: null },
      ];
    });
  return offlineVoicesPromise;
}

interface ElevenLabsVoice {
  voice_id: string;
  name?: string;
  category?: string;
  description?: string | null;
  labels?: Record<string, string> | null;
  preview_url?: string | null;
}

function toCatalogEntry(v: ElevenLabsVoice): VoiceCatalogEntry {
  return {
    voiceId: v.voice_id,
    name: v.name || 'Unnamed voice',
    provider: 'elevenlabs',
    category: v.category || 'premade',
    description: v.description || '',
    labels: v.labels ?? {},
    previewUrl: v.preview_url || null,
  };
}

/**
 * The voices a cast member can be given: the ElevenLabs account's voices when it is connected, and the
 * voices of this computer either way. A failure to reach ElevenLabs is reported, not thrown, so casting
 * with an offline voice still works.
 */
export async function listVoiceCatalog(): Promise<VoiceCatalog> {
  const drama3Voices: VoiceCatalogEntry[] = getDrama3Status().ready
    ? DRAMA3_VOICES.map((v) => ({
        voiceId: v.voiceId,
        name: v.name,
        provider: 'fish-drama3' as const,
        category: 'Fish Audio Drama 3 (Local GPU)',
        description: v.description,
        labels: v.labels,
        previewUrl: null,
      }))
    : [];
  const others = [...drama3Voices, ...(await listOfflineVoices()), ...LOCAL_SERVER_VOICES];
  if (!currentElevenLabsKey()) {
    return { source: 'offline-only', connected: false, voices: others, truncated: false, problem: null };
  }

  const live: VoiceCatalogEntry[] = [];
  let nextToken: string | null = null;
  let hasMore = false;
  try {
    for (let page = 0; page < 5; page++) {
      const query = new URLSearchParams({ page_size: '100' });
      if (nextToken) query.set('next_page_token', nextToken);
      const res = await callElevenLabs(`/v2/voices?${query}`, { method: 'GET' }, 'list the voices in this account');
      const json = (await res.json()) as { voices?: ElevenLabsVoice[]; has_more?: boolean; next_page_token?: string | null };
      for (const v of json.voices ?? []) live.push(toCatalogEntry(v));
      hasMore = Boolean(json.has_more);
      nextToken = json.next_page_token ?? null;
      if (!hasMore || !nextToken) break;
    }
  } catch (err) {
    log.warn('voices.live.fallback', { reason: 'ElevenLabs voices could not be listed', offlineCount: others.length }, err);
    return {
      source: 'offline-only',
      connected: true,
      voices: others,
      truncated: false,
      problem: err instanceof Error ? err.message : 'The ElevenLabs voices could not be listed.',
    };
  }
  log.debug('voices.live.listed', { count: live.length, truncated: hasMore });
  return { source: 'elevenlabs-live', connected: true, voices: [...live, ...others], truncated: hasMore, problem: null };
}

/** Voice design: three or so candidate voices for a written description, each with a spoken sample. */
export function designVoicePreviews(opts: { description: string; sampleText?: string }): Promise<VoiceDesignResult> {
  return runJob(
    { service: 'elevenlabs', kind: 'voice-design', label: `Voice design: ${opts.description.replace(/\s+/g, ' ').trim().slice(0, 60)}` },
    () => makeVoicePreviews(opts)
  );
}

type VoiceDesignResult = {
  text: string;
  previews: Array<{ generatedVoiceId: string; audioBase64: string; mediaType: string; durationSec: number }>;
};

async function makeVoicePreviews(opts: { description: string; sampleText?: string }): Promise<VoiceDesignResult> {
  const sample = opts.sampleText?.trim() ?? '';
  // The API only takes sample text of 100 to 1000 characters; otherwise it writes a fitting sample itself
  const useOwnText = sample.length >= 100 && sample.length <= 1000;
  const res = await log.span('voice.design', { promptChars: opts.description.trim().length, ownSampleText: useOwnText }, () =>
    callElevenLabs(
      '/v1/text-to-voice/design',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          voice_description: opts.description.trim(),
          model_id: getDefaults().voiceDesignModel,
          ...(useOwnText ? { text: sample } : { auto_generate_text: true }),
        }),
      },
      'design a voice'
    )
  );
  const json = (await res.json()) as {
    text?: string;
    previews?: Array<{ generated_voice_id: string; audio_base_64: string; media_type?: string; duration_secs?: number }>;
  };
  log.info('voice.design.previews', { count: (json.previews ?? []).length });
  return {
    text: json.text ?? '',
    previews: (json.previews ?? []).map((p) => ({
      generatedVoiceId: p.generated_voice_id,
      audioBase64: p.audio_base_64,
      mediaType: p.media_type || 'audio/mpeg',
      durationSec: Number(p.duration_secs ?? 0),
    })),
  };
}

/** Saves one designed preview to the ElevenLabs account as a voice that can be cast. */
export async function saveDesignedVoice(opts: {
  name: string;
  description: string;
  generatedVoiceId: string;
  playedNotSelected?: string[];
}): Promise<VoiceCatalogEntry> {
  const res = await log.span('voice.save', { generatedVoiceId: opts.generatedVoiceId, playedNotSelected: opts.playedNotSelected?.length ?? 0 }, () =>
    callElevenLabs(
      '/v1/text-to-voice',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          voice_name: opts.name.trim(),
          voice_description: opts.description.trim(),
          generated_voice_id: opts.generatedVoiceId,
          ...(opts.playedNotSelected?.length ? { played_not_selected_voice_ids: opts.playedNotSelected } : {}),
        }),
      },
      'save the designed voice'
    )
  );
  const json = (await res.json()) as ElevenLabsVoice;
  log.info('voice.saved', { voiceId: json.voice_id, provider: 'elevenlabs', category: 'generated' });
  return toCatalogEntry({ ...json, name: json.name || opts.name.trim(), category: json.category || 'generated', description: json.description ?? opts.description.trim() });
}

/** Instant voice clone from recordings the person uploaded and confirmed they may use. */
export async function cloneVoiceFromSamples(opts: {
  name: string;
  samples: Array<{ fileName: string; mediaType: string; buffer: Buffer }>;
}): Promise<VoiceCatalogEntry> {
  const form = new FormData();
  form.append('name', opts.name.trim());
  for (const s of opts.samples) {
    form.append('files', new Blob([new Uint8Array(s.buffer)], { type: s.mediaType }), s.fileName);
  }
  const res = await log.span('voice.clone', { samples: opts.samples.length, bytes: opts.samples.reduce((n, s) => n + s.buffer.length, 0) }, () =>
    callElevenLabs('/v1/voices/add', { method: 'POST', body: form }, 'clone a voice')
  );
  const json = (await res.json()) as { voice_id: string; requires_verification?: boolean };
  log.info('voice.cloned', { voiceId: json.voice_id, samples: opts.samples.length, requiresVerification: Boolean(json.requires_verification) });
  return {
    voiceId: json.voice_id,
    name: opts.name.trim(),
    provider: 'elevenlabs',
    category: 'cloned',
    description: '',
    labels: {},
    previewUrl: null,
  };
}

/** Deletes a voice from the ElevenLabs account and from any cast member who was using it. */
export async function deleteAccountVoice(db: AnimeBonesDB, voiceId: string): Promise<{ unassigned: string[] }> {
  await log.span('voice.delete', { voiceId }, () =>
    callElevenLabs(`/v1/voices/${encodeURIComponent(voiceId)}`, { method: 'DELETE' }, 'delete the voice')
  );
  const unassigned = db
    .listCharacterVoices()
    .filter((v) => v.provider === 'elevenlabs' && v.voiceId === voiceId)
    .map((v) => v.characterId);
  for (const characterId of unassigned) db.deleteCharacterVoice(characterId);
  log.info('voice.deleted', { voiceId, unassigned: unassigned.length });
  return { unassigned };
}

// ---------------------------------------------------------------- render queue

/** Which queue service speaks with a voice from this provider. */
function serviceForProvider(provider: AudioProviderKind): JobService {
  return provider === 'elevenlabs' ? 'elevenlabs' : provider === 'local-openai-tts' ? 'local-speech' : 'windows-voice';
}

/**
 * Who will speak a cast member's line, for the queue. Mirrors speechOptionsFor: a cast member with no
 * voice (or a half-set one) is spoken by the built-in Windows voice.
 */
export function voiceServiceFor(db: AnimeBonesDB, characterId: string, overrides: { provider?: AudioProviderKind; voiceId?: string } = {}): JobService {
  const assigned = db.listCharacterVoices().find((v) => v.characterId === characterId);
  const provider = overrides.provider ?? assigned?.provider;
  const voiceId = overrides.voiceId ?? assigned?.voiceId;
  return provider && voiceId ? serviceForProvider(provider) : 'windows-voice';
}

/** "Kuro: You came alone." The cast member's name when it can be looked up, else the id. */
export function voiceJobLabel(db: AnimeBonesDB, characterId: string, text: string): string {
  let name = characterId;
  try {
    const row = db.raw.prepare('SELECT name FROM character_roster WHERE id = ?').get(characterId) as { name?: string } | undefined;
    if (row?.name) name = row.name;
  } catch {
    // The id will do
  }
  return `${name}: ${text.replace(/\s+/g, ' ').trim().slice(0, 60)}`;
}

/**
 * Runs work as a queue job. With an existing job id (a line the caller already put in the queue as
 * waiting) that job is moved to running and then finished, instead of a new one being made.
 * The work's result and errors pass through unchanged.
 */
async function withJob<T>(
  existingId: string | undefined,
  start: JobStart,
  work: (job: JobHandle) => Promise<T>,
  output: (result: T) => { outputPath?: string | null; refId?: string | null }
): Promise<T> {
  if (!existingId) return runJob(start, work, output);
  const id = existingId;
  const handle: JobHandle = {
    id,
    progress: (value, detail) => updateJob(id, { progress: value, ...(detail !== undefined ? { detail } : {}) }),
    detail: (text) => updateJob(id, { detail: text }),
    waiting: (detail) => updateJob(id, { status: 'queued', detail }),
    running: (detail) => updateJob(id, { status: 'running', ...(detail !== undefined ? { detail } : {}) }),
    ref: (refId) => updateJob(id, { refId }),
  };
  updateJob(id, { status: 'running' });
  try {
    const result = await work(handle);
    let out: { outputPath?: string | null; refId?: string | null } = {};
    try {
      out = output(result);
    } catch (outErr) {
      // The finished work still counts as done; only the link to its output is lost, so log why
      log.warn('audio.job.output_failed', { jobId: id }, outErr);
      out = {};
    }
    updateJob(id, { status: 'done', ...out });
    return result;
  } catch (err) {
    updateJob(id, { status: 'failed', error: (err instanceof Error ? err.message : String(err)).split('\n')[0].slice(0, 600) });
    throw err;
  }
}

// ---------------------------------------------------------------- speech

/** Speaks text with a Windows voice into a WAV file. Text and paths travel as environment values, never as script text. */
async function synthesizeWithWindowsVoice(text: string, voiceName: string, rate: number): Promise<Buffer> {
  if (process.platform !== 'win32') {
    throw new Error('The built-in voices are only available when the studio runs on Windows. Connect ElevenLabs to use its voices.');
  }
  const outPath = path.join(os.tmpdir(), `anime-bones-voice-${process.pid}-${Date.now()}-${Math.round(Math.random() * 1e6)}.wav`);
  try {
    await runPowerShell(
      `Add-Type -AssemblyName System.Speech
       $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
       # If the named voice is not installed, Windows uses its default voice; the line still speaks.
       try { $s.SelectVoice($env:ANIME_BONES_VOICE) } catch {}
       $s.Rate = [int]$env:ANIME_BONES_RATE
       $s.SetOutputToWaveFile($env:ANIME_BONES_OUT)
       $s.Speak($env:ANIME_BONES_TEXT)
       $s.Dispose()`,
      {
        ANIME_BONES_VOICE: voiceName,
        ANIME_BONES_RATE: String(Math.max(-6, Math.min(6, Math.round(rate)))),
        ANIME_BONES_OUT: outPath,
        ANIME_BONES_TEXT: text,
      }
    );
    return fs.readFileSync(outPath);
  } catch (err) {
    log.warn('tts.sapi.failed', { provider: 'local-sapi', voice: voiceName }, err);
    throw new Error('The built-in voice could not speak this line. Check that Windows speech is installed, then try again.');
  } finally {
    fs.rmSync(outPath, { force: true });
  }
}

export interface SpeechOptions {
  provider: AudioProviderKind;
  voiceId: string;
  text: string;
  modelId?: string;
  stability?: number;
  similarityBoost?: number;
  style?: number;
  speed?: number;
  localBaseUrl?: string;
  speaker?: string;
  direction?: string;
  referenceAudioPath?: string | null;
  referenceText?: string | null;
}

type SpokenLine = { buffer: Buffer; ext: 'mp3' | 'wav'; mediaType: string; providerLabel: string };

function speak(opts: SpeechOptions): Promise<SpokenLine> {
  return log.span('tts', { provider: opts.provider, voiceId: opts.voiceId, chars: opts.text.length }, () => speakLine(opts));
}

/** Turns one line into audio with the given voice. Nothing is saved. Shows in the queue as a voice test. */
export function synthesizeSpeech(opts: SpeechOptions): Promise<SpokenLine> {
  return runJob(
    { service: serviceForProvider(opts.provider), kind: 'voice', label: `Voice test: ${opts.text.replace(/\s+/g, ' ').trim().slice(0, 60)}` },
    () => speak(opts)
  );
}

export function usesElevenAudioTags(model: string) {
  return model === 'eleven_v4' || model === 'eleven_v3';
}

export function elevenPerformanceText(text: string, direction?: string) {
  if (!direction?.trim() || text.includes('[')) return text;
  const note = direction.trim();
  const cueStart = note.indexOf('[');
  if (cueStart >= 0) {
    const tagLine = note.slice(cueStart);
    const words = tagLine.replace(/\[[^\]]+\]\s*/g, '').trim();
    if (words === text.trim()) return tagLine;
    const opening = tagLine.match(/^\[[^\]]+\]/)?.[0];
    return opening ? opening + ' ' + text : text;
  }
  return '[' + note + '] ' + text;
}

async function speakLine(opts: SpeechOptions): Promise<{ buffer: Buffer; ext: 'mp3' | 'wav'; mediaType: string; providerLabel: string }> {
  const speed = opts.speed ?? DEFAULT_SPEED;

  if (opts.provider === 'elevenlabs') {
    const defaults = getDefaults();
    const modelId = opts.modelId || defaults.speechModel;
    const res = await callElevenLabs(
      `/v1/text-to-speech/${encodeURIComponent(opts.voiceId)}?output_format=${encodeURIComponent(defaults.audioFormat)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: usesElevenAudioTags(modelId) ? elevenPerformanceText(opts.text, opts.direction) : opts.text,
          model_id: modelId,
          voice_settings: {
            stability: opts.stability ?? defaults.stability,
            similarity_boost: opts.similarityBoost ?? defaults.similarity,
            ...(usesElevenAudioTags(modelId) ? {} : {style: opts.style ?? DEFAULT_STYLE, use_speaker_boost: true}),
            // The documented range for speed
            speed: Math.min(1.2, Math.max(0.7, speed)),
          },
        }),
      },
      'speak this line'
    );
    return { buffer: Buffer.from(await res.arrayBuffer()), ext: 'mp3', mediaType: 'audio/mpeg', providerLabel: `elevenlabs:${modelId}` };
  }

  if (opts.provider === 'fish-drama3') {
    const { buffer, seed, cloned } = await synthesizeWithDrama3({
      text: opts.text,
      voiceId: opts.voiceId,
      speaker: opts.speaker,
      direction: opts.direction,
      referenceAudioPath: opts.referenceAudioPath,
      referenceText: opts.referenceText,
      temperature: opts.style !== undefined ? Math.max(0.2, Math.min(1.5, 0.7 + opts.style * 0.6)) : 0.9,
    });
    return {
      buffer,
      ext: 'wav',
      mediaType: 'audio/wav',
      providerLabel: cloned ? `fish-drama3:cloned` : `fish-drama3:seed-${seed}`,
    };
  }

  if (opts.provider === 'local-openai-tts') {
    // A caller-named address must point at this computer; the environment value and the default are trusted
    const baseUrl = (opts.localBaseUrl ? loopbackUrl(opts.localBaseUrl, 'Local speech address') : process.env.LOCAL_TTS_URL || DEFAULT_LOCAL_TTS_URL).replace(/\/+$/, '');
    let res: Response;
    try {
      res = await fetch(`${baseUrl}/audio/speech`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: opts.modelId || 'kokoro', input: opts.text, voice: opts.voiceId, speed, response_format: 'mp3' }),
        signal: AbortSignal.timeout(120_000),
      });
    } catch (err) {
      log.warn('tts.local.unreachable', { provider: 'local-openai-tts', voice: opts.voiceId }, err);
      throw new Error(`The local speech server at ${baseUrl} is not answering. Start it, or give this cast member a different voice.`);
    }
    if (!res.ok) {
      log.warn('tts.local.refused', { provider: 'local-openai-tts', voice: opts.voiceId, status: res.status });
      throw new Error(`The local speech server at ${baseUrl} could not speak this line (status ${res.status}). Check that it has the voice "${opts.voiceId}".`);
    }
    return { buffer: Buffer.from(await res.arrayBuffer()), ext: 'mp3', mediaType: 'audio/mpeg', providerLabel: `local-tts:${baseUrl}` };
  }

  const buffer = await synthesizeWithWindowsVoice(opts.text, opts.voiceId, (speed - 1) * 5);
  return { buffer, ext: 'wav', mediaType: 'audio/wav', providerLabel: 'local-sapi' };
}

/**
 * What a cast member's saved voice needs to speak a line. Someone with no voice speaks with a voice built
 * into this computer, unless those are switched off in Settings.
 */
function speechOptionsFor(assigned: CharacterVoiceRecord | undefined, text: string, overrides: Partial<SpeechOptions> = {}): SpeechOptions {
  const provider = overrides.provider ?? assigned?.provider;
  const voiceId = overrides.voiceId ?? assigned?.voiceId;
  if ((!provider || !voiceId) && !builtInVoicesOn()) {
    log.warn('tts.refused', { reason: 'no voice assigned and built-in voices are off', characterId: assigned?.characterId });
    throw new Error('This cast member has no voice yet. Give them one on the Voices page, then add the line again.');
  }
  if (!provider || !voiceId) {
    log.warn('tts.fallback', { reason: 'no voice assigned', to: 'local-sapi', voice: DEFAULT_OFFLINE_VOICE, characterId: assigned?.characterId });
  }
  return {
    provider: provider ?? 'local-sapi',
    voiceId: voiceId ?? DEFAULT_OFFLINE_VOICE,
    text,
    // An empty model means "the speech model chosen in Settings"
    modelId: overrides.modelId || assigned?.modelId || undefined,
    stability: overrides.stability ?? assigned?.stability,
    similarityBoost: overrides.similarityBoost ?? assigned?.similarityBoost,
    style: overrides.style ?? assigned?.style,
    speed: overrides.speed ?? assigned?.speed,
    localBaseUrl: overrides.localBaseUrl ?? assigned?.localBaseUrl,
    referenceAudioPath: overrides.referenceAudioPath !== undefined ? overrides.referenceAudioPath : (assigned?.referenceAudioPath ?? null),
    referenceText: overrides.referenceText !== undefined ? overrides.referenceText : (assigned?.referenceText ?? null),
  };
}

/**
 * High-level helper to lock a character's permanent Fish Audio Drama 3 voice anchor from:
 * - an uploaded base64 audio data URL
 * - an existing audio track ID in the DB
 * - or a local WAV/audio file path
 */
export async function lockDrama3VoiceAnchor(
  db: AnimeBonesDB,
  opts: {
    characterId: string;
    voiceName: string;
    referenceText: string;
    audioDataUrl?: string;
    audioTrackId?: string;
    sourcePath?: string;
    seed?: number;
  }
): Promise<{ voice: CharacterVoiceRecord; audioUrl: string }> {
  let buffer: Buffer | null = null;
  let ext = 'wav';
  let refText = opts.referenceText.trim();

  if (opts.audioDataUrl) {
    const m = opts.audioDataUrl.match(/^data:audio\/([a-z0-9.+-]+);base64,(.+)$/i);
    if (!m) throw new Error('Invalid audio data URL for voice anchor.');
    const mimeExt = m[1].toLowerCase();
    ext = mimeExt.includes('wav') ? 'wav' : mimeExt.includes('mpeg') || mimeExt.includes('mp3') ? 'mp3' : mimeExt.includes('ogg') ? 'ogg' : mimeExt.includes('webm') ? 'webm' : 'wav';
    buffer = Buffer.from(m[2], 'base64');
  } else if (opts.audioTrackId) {
    const track = db.getAudioTrack(opts.audioTrackId);
    if (!track || !fs.existsSync(track.filePath)) {
      throw new Error(`Audio track "${opts.audioTrackId}" not found on disk.`);
    }
    buffer = fs.readFileSync(track.filePath);
    ext = path.extname(track.filePath).replace(/^\./, '') || 'wav';
    if (!refText) refText = track.textOrPrompt;
  } else if (opts.sourcePath) {
    // Only files in the studio's assets or exports folder; the file is then read and copied into assets/voices
    const abs = studioMediaPath(opts.sourcePath, 'Reference audio');
    ext = path.extname(abs).replace(/^\./, '').toLowerCase() || 'wav';
    assertReferenceAudioExt(ext);
    buffer = fs.readFileSync(abs);
  } else {
    throw new Error('Provide audioDataUrl, audioTrackId, or sourcePath to lock a voice anchor.');
  }

  const saved = await saveCharacterVoiceAnchor({
    characterId: opts.characterId,
    buffer,
    ext,
    referenceText: refText,
  });

  const existing = db.listCharacterVoices().find((v) => v.characterId === opts.characterId);
  const defaults = getDefaults();
  const rec: CharacterVoiceRecord = {
    characterId: opts.characterId,
    provider: 'fish-drama3',
    voiceId: `anchor:${opts.characterId}`,
    voiceName: opts.voiceName.trim() || `${opts.characterId} (Locked Drama 3)`,
    modelId: 'drama-3-clone',
    stability: existing?.stability ?? defaults.stability,
    similarityBoost: existing?.similarityBoost ?? defaults.similarity,
    style: existing?.style ?? DEFAULT_STYLE,
    speed: existing?.speed ?? DEFAULT_SPEED,
    localBaseUrl: existing?.localBaseUrl ?? DEFAULT_LOCAL_TTS_URL,
    referenceAudioPath: saved.filePath,
    referenceText: saved.referenceText,
    updatedAt: Date.now(),
  };
  db.upsertCharacterVoice(rec);
  return { voice: rec, audioUrl: saved.audioUrl };
}

// ---------------------------------------------------------------- shot audio

export function getAudioAssetDir(): string {
  const dir = path.resolve(process.cwd(), 'assets', 'audio');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function saveAudioBuffer(
  db: AnimeBonesDB,
  opts: {
    shotId: string;
    kind: AudioTrackKind;
    characterId: string | null;
    label: string;
    textOrPrompt: string;
    provider: string;
    voiceId: string | null;
    startTime: number;
    durationSec: number;
    volume: number;
    buffer: Buffer;
    ext: 'mp3' | 'wav' | 'ogg';
    /** The script line this take voices, when it is made from a scene's script. */
    scriptLineId?: string | null;
  }
): AudioTrackRecord {
  const dir = getAudioAssetDir();
  const slug = `${opts.kind}-${(opts.characterId || 'scene').replace(/[^a-z0-9_-]+/gi, '_')}`;
  const id = `aud-${slug}-${Date.now()}`;
  const fileName = `${id}.${opts.ext}`;
  const filePath = path.join(dir, fileName);
  fs.writeFileSync(filePath, opts.buffer);
  log.debug('track.file.written', { file: fileName, bytes: opts.buffer.length });

  const rec: AudioTrackRecord = {
    id,
    shotId: opts.shotId,
    kind: opts.kind,
    characterId: opts.characterId,
    label: opts.label,
    textOrPrompt: opts.textOrPrompt,
    provider: opts.provider,
    voiceId: opts.voiceId,
    startTime: opts.startTime,
    durationSec: opts.durationSec,
    volume: opts.volume,
    audioUrl: `/assets/audio/${fileName}`,
    filePath,
    createdAt: Date.now(),
    scriptLineId: opts.scriptLineId ?? null,
  };
  db.saveAudioTrack(rec);
  log.info('track.saved', { trackId: id, shotId: opts.shotId, kind: opts.kind, provider: opts.provider, characterId: opts.characterId, durationSec: opts.durationSec });
  return rec;
}

export class AudioTrackError extends Error {}

/**
 * Moves a sound, changes how loud it is, renames it, or records how long it really is. The audio
 * itself is not touched. Only the fields given change.
 */
export function updateAudioTrack(
  db: AnimeBonesDB,
  id: string,
  patch: { startTime?: number; volume?: number; label?: string; durationSec?: number }
): AudioTrackRecord {
  const track = db.getAudioTrack(id);
  const refuse = (reason: string) => {
    log.warn('track.update.refused', { trackId: id, fields: Object.keys(patch), reason });
    return new AudioTrackError(reason);
  };
  if (!track) throw refuse('There is no such sound in the shot. It may have been removed.');
  const next: AudioTrackRecord = { ...track };
  if (patch.startTime !== undefined) {
    if (!Number.isFinite(patch.startTime) || patch.startTime < 0 || patch.startTime > 3600) throw refuse('A sound starts between 0 and 3,600 seconds into the shot.');
    next.startTime = Math.round(patch.startTime * 1000) / 1000;
  }
  if (patch.volume !== undefined) {
    if (!Number.isFinite(patch.volume) || patch.volume < 0 || patch.volume > 1.5) throw refuse('Volume goes from 0 to 1.5, where 1 is as recorded.');
    next.volume = Math.round(patch.volume * 100) / 100;
  }
  if (patch.durationSec !== undefined) {
    if (!Number.isFinite(patch.durationSec) || patch.durationSec <= 0 || patch.durationSec > 3600) throw refuse('A length is a number of seconds above 0.');
    next.durationSec = Math.round(patch.durationSec * 1000) / 1000;
  }
  if (patch.label !== undefined) {
    const label = patch.label.trim();
    if (!label) throw refuse('Give the sound a name.');
    next.label = label.slice(0, 200);
  }
  db.saveAudioTrack(next);
  log.info('track.updated', { trackId: id, fields: Object.keys(patch) });
  return next;
}

/** Removes a track from its shot, along with the audio file the studio saved for it. */
export function deleteAudioTrack(db: AnimeBonesDB, id: string): void {
  const track = db.getAudioTrack(id);
  db.deleteAudioTrack(id);
  if (!track) {
    log.warn('track.delete.missing', { trackId: id });
    return;
  }
  const dir = getAudioAssetDir();
  const filePath = path.join(dir, path.basename(track.filePath));
  const fileRemoved = path.resolve(track.filePath) === filePath;
  if (fileRemoved) fs.rmSync(filePath, { force: true });
  else log.warn('track.file.kept', { trackId: id, reason: 'file is outside the audio folder' });
  log.info('track.deleted', { trackId: id, kind: track.kind, fileRemoved });
}

/** Speaks a line with a cast member's voice and places it in a shot. */
export async function generateVoiceLine(
  db: AnimeBonesDB,
  opts: {
    shotId: string;
    characterId: string;
    text: string;
    label?: string;
    startTime: number;
    volume?: number;
    provider?: AudioProviderKind;
    voiceId?: string;
    modelId?: string;
    stability?: number;
    similarityBoost?: number;
    style?: number;
    speed?: number;
    localBaseUrl?: string;
    /** Links the take to the script line it voices. */
    scriptLineId?: string | null;
    /** A queue job the caller already made (waiting) for this line; it is moved on instead of a new one made. */
    jobId?: string;
    /** How the line is said, from the script's direction. Fish Drama 3 hears it as emotion tags; the stored words stay clean. */
    direction?: string;
  }
): Promise<AudioTrackRecord> {
  const assigned = db.listCharacterVoices().find((v) => v.characterId === opts.characterId);
  let spokeDetail = '';
  let jobId = opts.jobId;
  const track = await withJob(
    opts.jobId,
    {
      service: voiceServiceFor(db, opts.characterId, opts),
      kind: 'voice',
      label: voiceJobLabel(db, opts.characterId, opts.text),
      shotId: opts.shotId,
    },
    async (job) => {
      jobId = job.id;
      const speech = speechOptionsFor(assigned, opts.text, opts);
      speech.speaker = opts.characterId;
      speech.direction = opts.direction;
      const tags = speech.provider === 'fish-drama3' ? drama3Tags(opts.direction) : '';
      if (tags) speech.text = `${tags} ${speech.text}`;
      // Without a chosen voice the built-in one speaks; the queue says so
      if (!(opts.provider ?? assigned?.provider) || !(opts.voiceId ?? assigned?.voiceId)) {
        spokeDetail = 'No voice chosen, the built-in voice spoke';
        job.detail(spokeDetail);
      }
      // Resolve the recipe before the request so later preference changes cannot alter its record.
      const defaults = getDefaults();
      const recipe = speech.provider === 'elevenlabs' ? {
        schema: 'anime-studio/audio-generation/v1' as const, provider: 'elevenlabs' as const,
        model: speech.modelId || defaults.speechModel, speaker: opts.characterId,
        voiceId: speech.voiceId, voiceName: assigned?.voiceId === speech.voiceId ? assigned.voiceName : speech.voiceId,
        prompt: usesElevenAudioTags(speech.modelId || defaults.speechModel) ? elevenPerformanceText(speech.text, opts.direction) : speech.text,
        scriptText: speech.text, scriptDirection: opts.direction, stability: speech.stability ?? defaults.stability,
        similarityBoost: speech.similarityBoost ?? defaults.similarity,
        style: usesElevenAudioTags(speech.modelId || defaults.speechModel) ? 0 : speech.style ?? DEFAULT_STYLE,
        speed: Math.min(1.2, Math.max(.7, speech.speed ?? DEFAULT_SPEED)), useSpeakerBoost: !usesElevenAudioTags(speech.modelId || defaults.speechModel),
      } : null;
      if (recipe) Object.assign(speech, {modelId:recipe.model, stability:recipe.stability,
        similarityBoost:recipe.similarityBoost, style:recipe.style, speed:recipe.speed});
      const audio = await speak(speech);
      const buffer = recipe ? await elevenLabsTakeWav(audio.buffer, recipe) : audio.buffer;
      return saveAudioBuffer(db, {
        shotId: opts.shotId,
        kind: 'dialogue',
        characterId: opts.characterId,
        label: opts.label || `${opts.characterId}: "${opts.text.slice(0, 28)}"`,
        textOrPrompt: opts.text,
        provider: audio.providerLabel,
        voiceId: speech.voiceId,
        startTime: opts.startTime,
        durationSec: Math.max(1.0, Number((opts.text.split(/\s+/).length * 0.42).toFixed(1))),
        volume: opts.volume ?? 1.0,
        buffer,
        ext: recipe ? 'wav' : audio.ext,
        scriptLineId: opts.scriptLineId ?? null,
      });
    },
    (t) => ({ outputPath: t.filePath, refId: t.id })
  );
  // Finishing a job clears its detail; keep the note about which voice spoke
  if (spokeDetail && jobId) updateJob(jobId, { detail: spokeDetail });
  return track;
}

export type SfxProviderKind = 'stable-audio-3' | 'elevenlabs';

type SoundOptions = {
  shotId: string;
  kind: 'sfx' | 'music';
  prompt: string;
  label?: string;
  startTime: number;
  durationSec?: number;
  promptInfluence?: number;
  volume?: number;
  provider?: SfxProviderKind;
  negativePrompt?: string;
  steps?: number;
  cfgScale?: number;
  seed?: number;
};

function resolveSfxProvider(requested?: SfxProviderKind): SfxProviderKind {
  if (requested) return requested;
  return getStableAudioStatus().available ? 'stable-audio-3' : 'elevenlabs';
}

export function generateSoundEffectOrMusic(db: AnimeBonesDB, opts: SoundOptions): Promise<AudioTrackRecord> {
  const provider = resolveSfxProvider(opts.provider);
  return runJob(
    {
      service: provider === 'stable-audio-3' ? 'local-gpu' : 'elevenlabs',
      kind: opts.kind === 'music' ? 'music' : 'sound',
      label: opts.label || opts.prompt.replace(/\s+/g, ' ').trim().slice(0, 60),
      shotId: opts.shotId,
    },
    () => makeSoundEffectOrMusic(db, { ...opts, provider }),
    (t) => ({ outputPath: t.filePath, refId: t.id })
  );
}

async function makeSoundEffectOrMusic(
  db: AnimeBonesDB,
  opts: SoundOptions & { provider: SfxProviderKind }
): Promise<AudioTrackRecord> {
  const defaults = getDefaults();

  if (opts.provider === 'stable-audio-3') {
    const dur = Math.max(0.5, Math.min(60, opts.durationSec ?? (opts.kind === 'music' ? defaults.musicLengthSec : defaults.effectLengthSec)));
    const generated = await log.span(
      opts.kind === 'music' ? 'music.generate.sa3' : 'sfx.generate.sa3',
      { shotId: opts.shotId, durationSec: dur, promptChars: opts.prompt.length, model: 'stable-audio-3-medium' },
      () =>
        generateWithStableAudio3({
          prompt: opts.prompt,
          negativePrompt: opts.negativePrompt,
          durationSec: dur,
          steps: opts.steps,
          cfgScale: opts.cfgScale,
          seed: opts.seed,
        })
    );
    return saveAudioBuffer(db, {
      shotId: opts.shotId,
      kind: opts.kind,
      characterId: null,
      label: opts.label || opts.prompt.slice(0, 60),
      textOrPrompt: opts.prompt,
      provider: 'stable-audio-3',
      voiceId: null,
      startTime: opts.startTime,
      durationSec: generated.durationSec,
      volume: opts.volume ?? (opts.kind === 'music' ? 0.55 : 0.9),
      buffer: generated.buffer,
      ext: generated.ext,
    });
  }

  const dur = Math.max(0.5, Math.min(30, opts.durationSec ?? (opts.kind === 'music' ? defaults.musicLengthSec : defaults.effectLengthSec)));
  const res = await log.span(opts.kind === 'music' ? 'music.generate' : 'sfx.generate', { shotId: opts.shotId, durationSec: dur, promptChars: opts.prompt.length, model: defaults.soundModel }, () =>
    callElevenLabs(
      `/v1/sound-generation?output_format=${encodeURIComponent(defaults.audioFormat)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: opts.prompt,
          duration_seconds: dur,
          prompt_influence: opts.promptInfluence ?? defaults.promptInfluence,
          model_id: defaults.soundModel,
        }),
      },
      opts.kind === 'music' ? 'make this music' : 'make this sound effect'
    )
  );
  const buffer = Buffer.from(await res.arrayBuffer());
  return saveAudioBuffer(db, {
    shotId: opts.shotId,
    kind: opts.kind,
    characterId: null,
    label: opts.label || opts.prompt.slice(0, 60),
    textOrPrompt: opts.prompt,
    provider: 'elevenlabs-sfx',
    voiceId: null,
    startTime: opts.startTime,
    durationSec: dur,
    volume: opts.volume ?? (opts.kind === 'music' ? 0.55 : 0.9),
    buffer,
    ext: 'mp3',
  });
}
