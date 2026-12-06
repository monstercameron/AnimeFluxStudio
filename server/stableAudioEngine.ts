import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { createLogger } from './logger';
import {cudaRuntimeDirectories} from './cudaRuntime';

const log = createLogger('stable-audio');

const DEFAULT_PYTHON_EXE =
  process.env.STABLE_AUDIO_PYTHON ||
  path.resolve(process.cwd(), 'local-stable-audio', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

const DEFAULT_HUB_DIR =
  process.env.STABLE_AUDIO_HUB_DIR ||
  path.resolve(process.cwd(), 'local-stable-audio', 'models', 'hub');

const WORKER_SCRIPT = path.resolve(process.cwd(), 'local-stable-audio', 'sa3_worker.py');
const WORKER_REPO = path.resolve(process.cwd(), 'local-stable-audio', 'repo');
const WORKER_PORT = Number(process.env.STABLE_AUDIO_PORT || 7864);
const WORKER_BASE_URL = process.env.STABLE_AUDIO_URL || `http://127.0.0.1:${WORKER_PORT}`;

export interface StableAudioStatus {
  available: boolean;
  running: boolean;
  loaded: boolean;
  pythonExe: string;
  workerScript: string;
  hubDir: string;
  baseUrl: string;
  model: string;
  problem: string | null;
}

export interface StableAudioGenerateOptions {
  prompt: string;
  negativePrompt?: string;
  durationSec?: number;
  steps?: number;
  cfgScale?: number;
  seed?: number;
  expectedRevision?: string;
}

export interface StableAudioGenerateResult {
  buffer: Buffer;
  ext: 'wav';
  durationSec: number;
  sampleRate: number;
  channels: number;
  seed: number;
  elapsedMs: number;
}

function hasLocalModelSnapshot(hubDir: string): boolean {
  const snaps = path.join(hubDir, 'models--stabilityai--stable-audio-3-medium', 'snapshots');
  if (!fs.existsSync(snaps)) return false;
  try {
    for (const entry of fs.readdirSync(snaps)) {
      const full = path.join(snaps, entry);
      if (
        fs.existsSync(path.join(full, 'model.safetensors')) &&
        fs.existsSync(path.join(full, 'model_config.json'))
      ) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

export function getStableAudioStatus(): StableAudioStatus {
  const missing: string[] = [];
  if (!fs.existsSync(DEFAULT_PYTHON_EXE)) missing.push(`python runtime (${DEFAULT_PYTHON_EXE})`);
  if (!fs.existsSync(WORKER_SCRIPT)) missing.push(`worker script (${WORKER_SCRIPT})`);
  if (!fs.existsSync(WORKER_REPO)) missing.push(`stable-audio-3 repo (${WORKER_REPO})`);
  if (!hasLocalModelSnapshot(DEFAULT_HUB_DIR)) {
    missing.push(`Stable-Audio-3 model weights (${DEFAULT_HUB_DIR})`);
  }
  return {
    available: missing.length === 0,
    running: workerProc !== null && workerProc.exitCode === null,
    loaded: lastKnownLoaded,
    pythonExe: DEFAULT_PYTHON_EXE,
    workerScript: WORKER_SCRIPT,
    hubDir: DEFAULT_HUB_DIR,
    baseUrl: WORKER_BASE_URL,
    model: 'stabilityai/stable-audio-3-medium',
    problem: missing.length ? `Missing local Stable Audio 3 files: ${missing.join(', ')}` : null,
  };
}

let workerProc: ChildProcess | null = null;
let startPromise: Promise<void> | null = null;
let lastKnownLoaded = false;

async function probeWorker(timeoutMs = 1500): Promise<{ ok: boolean; loaded?: boolean } | null> {
  try {
    const res = await fetch(`${WORKER_BASE_URL}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; loaded?: boolean };
    if (data.ok) {
      lastKnownLoaded = Boolean(data.loaded);
      return { ok: true, loaded: Boolean(data.loaded) };
    }
    return null;
  } catch {
    return null;
  }
}

async function ensureWorkerRunning(): Promise<void> {
  const alive = await probeWorker(1200);
  if (alive?.ok) return;

  if (startPromise) return startPromise;

  const status = getStableAudioStatus();
  if (!status.available) {
    throw new Error(status.problem || 'Local Stable Audio 3 engine is not available on this machine.');
  }

  startPromise = (async () => {
    log.info('worker.starting', { port: WORKER_PORT, pythonExe: DEFAULT_PYTHON_EXE });
    const runtime=await cudaRuntimeDirectories();
    const child = spawn(
      DEFAULT_PYTHON_EXE,
      ['-u', WORKER_SCRIPT, '--host', '127.0.0.1', '--port', String(WORKER_PORT)],
      {
        cwd: path.dirname(WORKER_SCRIPT),
        env: {
          ...process.env,
          ...(runtime.length?{PATH:[...runtime,process.env.PATH || ''].join(path.delimiter)}:{}),
          HF_HUB_CACHE: DEFAULT_HUB_DIR,
          HF_HUB_OFFLINE: '1',
          TRANSFORMERS_OFFLINE: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      }
    );
    workerProc = child;

    let stderrTail = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      const line = chunk.toString('utf8').trim();
      if (line) log.info('worker.stdout', { line: line.slice(0, 400) });
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stderrTail = (stderrTail + text).slice(-1500);
    });
    child.on('exit', (code) => {
      log.info('worker.exited', { code });
      if (workerProc === child) {
        workerProc = null;
        lastKnownLoaded = false;
      }
    });

    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(
          `Stable Audio 3 worker exited early (code ${child.exitCode}): ${stderrTail.slice(-400)}`
        );
      }
      const health = await probeWorker(1000);
      if (health?.ok) {
        log.info('worker.ready', { port: WORKER_PORT });
        return;
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    // A worker that never became ready is stopped, so it does not linger holding the port and video memory
    child.kill();
    throw new Error(`Timed out waiting for Stable Audio 3 worker on ${WORKER_BASE_URL}`);
  })().finally(() => {
    startPromise = null;
  });

  return startPromise;
}

export async function generateWithStableAudio3(
  opts: StableAudioGenerateOptions
): Promise<StableAudioGenerateResult> {
  await ensureWorkerRunning();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anime-bones-sa3-'));
  const outWav = path.join(tmpDir, 'out.wav');

  try {
    const dur = Math.max(0.5, Math.min(60, opts.durationSec ?? 4.0));
    const steps = Math.max(4, Math.min(50, Math.round(opts.steps ?? 8)));
    const cfgScale = Math.max(0, Math.min(15, opts.cfgScale ?? (opts.negativePrompt ? 3.0 : 1.0)));
    const seed = opts.seed ?? -1;

    const res = await log.span(
      'sa3.generate',
      { durationSec: dur, steps, cfgScale, promptChars: opts.prompt.length },
      () =>
        fetch(`${WORKER_BASE_URL}/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt: opts.prompt,
            negativePrompt: opts.negativePrompt,
            durationSec: dur,
            steps,
            cfgScale,
            seed,
            outputPath: outWav,
            expectedRevision: opts.expectedRevision,
          }),
          // First run loads 9.2 GB model (~15-30s) + generates (~2-5s).
          signal: AbortSignal.timeout(600_000),
        })
    );

    const body = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      durationSec?: number;
      sampleRate?: number;
      channels?: number;
      seed?: number;
      elapsedMs?: number;
    };

    if (!res.ok || !body.ok) {
      throw new Error(body.error || `Stable Audio 3 worker returned HTTP ${res.status}`);
    }
    if (!fs.existsSync(outWav)) {
      throw new Error('Stable Audio 3 reported success but did not write the WAV file.');
    }

    lastKnownLoaded = true;
    const buffer = fs.readFileSync(outWav);
    return {
      buffer,
      ext: 'wav',
      durationSec: body.durationSec ?? dur,
      sampleRate: body.sampleRate ?? 44100,
      channels: body.channels ?? 2,
      seed: body.seed ?? seed,
      elapsedMs: body.elapsedMs ?? 0,
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
  }
}
