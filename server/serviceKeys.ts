// The OpenAI and fal.ai keys, as the Settings page sees them: where each comes from, whether the
// service took it, and the forms that change it. ElevenLabs has its own, richer version in audioEngine.
//
// No function here returns a key. A typed key arrives once, is checked where a check costs nothing,
// and is kept in the settings file beside the database (see settings.ts).

import {
  currentServiceKey,
  describeKeySetup,
  forgetTypedKey,
  getDefaults,
  setKeyFile,
  setTypedKey,
  stopUsingKeyFile,
  type KeySetup,
} from './settings';
import { addLogSecret, createLogger } from './logger';

const log = createLogger('keys');

export type KeyedService = 'openai' | 'fal';

export interface ServiceKeyStatus extends KeySetup {
  service: KeyedService;
  connected: boolean;
  /** The environment variable and usual keys-file name for this service. */
  variable: string;
  /** What is wrong with the keys file, as a sentence, when no key is found. */
  problem: string | null;
  /** Whether the service can be asked about the key without making anything. */
  canCheck: boolean;
  lastCheck: { result: 'accepted' | 'rejected' | 'unreachable'; message: string; at: number } | null;
}

export class ServiceKeyError extends Error {}

const lastChecks = new Map<KeyedService, ServiceKeyStatus['lastCheck']>();

const OPENAI_DEFAULT_BASE = 'https://api.openai.com/v1';

/** Where OpenAI requests go: the address in Settings, else the environment's, else OpenAI itself. */
export function openaiBaseUrl(): string {
  return (getDefaults().openaiBaseUrl || process.env.OPENAI_BASE_URL || OPENAI_DEFAULT_BASE).replace(/\/+$/, '');
}

export function getServiceKeyStatus(service: KeyedService): ServiceKeyStatus {
  const setup = describeKeySetup(service);
  return {
    ...setup,
    service,
    connected: Boolean(setup.source),
    canCheck: service === 'openai',
    lastCheck: setup.source ? (lastChecks.get(service) ?? null) : null,
  };
}

/**
 * Asks OpenAI whether it takes the key by listing the models the key can use. Nothing is made and
 * nothing is billed. https://platform.openai.com/docs/api-reference/models/list
 */
async function askOpenAI(key: string): Promise<NonNullable<ServiceKeyStatus['lastCheck']>> {
  const at = Date.now();
  addLogSecret(key);
  let res: Response;
  try {
    res = await fetch(`${openaiBaseUrl()}/models`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000) });
  } catch (err) {
    log.warn('openai.unreachable', { service: 'openai' }, err);
    return { result: 'unreachable', message: 'OpenAI could not be reached. Check the internet connection and the service address.', at };
  }
  if (res.ok) return { result: 'accepted', message: 'OpenAI accepted the key.', at };
  if (res.status === 401) {
    log.warn('openai.refused', { service: 'openai', status: 401 });
    return { result: 'rejected', message: 'OpenAI did not accept the key. Check that it was copied whole and has not been revoked.', at };
  }
  if (res.status === 403) {
    log.warn('openai.refused', { service: 'openai', status: 403 });
    return { result: 'rejected', message: 'OpenAI took the key, but it is not allowed to list models. Check the key’s permissions.', at };
  }
  log.warn('openai.failed', { service: 'openai', status: res.status });
  return { result: 'unreachable', message: `OpenAI answered with an error (${res.status}). Try again in a moment.`, at };
}

/** Read-only check of the key in use. fal.ai is not asked: it is only tried when a video is made. */
export async function checkServiceKey(service: KeyedService): Promise<ServiceKeyStatus> {
  const key = currentServiceKey(service);
  addLogSecret(key);
  if (!key) {
    log.warn('key.check.refused', { service, hasKey: false, reason: 'no key in use' });
    throw new ServiceKeyError('There is no key to check yet. Add one first.');
  }
  if (service === 'openai') lastChecks.set(service, await askOpenAI(key));
  const status = getServiceKeyStatus(service);
  log.info('key.checked', { service, hasKey: true, source: status.source, result: status.lastCheck?.result ?? 'not-asked' });
  return status;
}

/** Keeps a typed key. An OpenAI key is kept only once OpenAI takes it; a fal.ai key is kept as given. */
export async function replaceServiceKey(service: KeyedService, key: string): Promise<ServiceKeyStatus> {
  const clean = key.trim();
  addLogSecret(clean);
  if (clean.length < 12 || /\s/.test(clean)) {
    log.warn('key.refused', { service, reason: 'not a whole key' });
    throw new ServiceKeyError('That does not look like a whole key. Copy it again and paste it here.');
  }
  if (service === 'openai') {
    const check = await askOpenAI(clean);
    if (check.result !== 'accepted') {
      log.warn('key.refused', { service, reason: check.result });
      throw new ServiceKeyError(check.message);
    }
    lastChecks.set(service, check);
  } else {
    lastChecks.delete(service);
  }
  setTypedKey(clean, service);
  const status = getServiceKeyStatus(service);
  log.info('key.saved', { service, hasKey: true, source: 'typed' });
  return status;
}

export function forgetServiceKey(service: KeyedService): ServiceKeyStatus {
  forgetTypedKey(service);
  lastChecks.delete(service);
  const status = getServiceKeyStatus(service);
  log.info('key.forgotten', { service, hasKey: status.connected, source: status.source });
  return status;
}

export function useServiceKeyFile(service: KeyedService, ref: { path: string; variable: string }): ServiceKeyStatus {
  setKeyFile(ref, service);
  lastChecks.delete(service);
  const status = getServiceKeyStatus(service);
  log.info('key.file.linked', { service, variable: ref.variable, hasKey: status.connected, source: status.source });
  return status;
}

export function stopServiceKeyFile(service: KeyedService): ServiceKeyStatus {
  stopUsingKeyFile(service);
  lastChecks.delete(service);
  const status = getServiceKeyStatus(service);
  log.info('key.file.unlinked', { service, hasKey: status.connected, source: status.source });
  return status;
}
