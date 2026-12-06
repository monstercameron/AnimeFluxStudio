import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createLogger } from './logger';
import {cudaRuntimeDirectories} from './cudaRuntime';
import {embedAudioRecipe} from './audioRecipe';

const log = createLogger('drama3');
const execFileAsync = promisify(execFile);

export interface Drama3Paths {
  root: string;
  executable: string;
  launcher: string;
  checkpoint: string;
}

export interface Drama3VoicePreset {
  voiceId: string;
  name: string;
  seed: number;
  description: string;
  labels: Record<string, string>;
}

/** Deterministic seed presets for local Fish Audio Drama 3 emotional acting. */
export const DRAMA3_VOICES: Drama3VoicePreset[] = [
  {
    voiceId: 'drama3-ronin',
    name: 'Fish Drama 3 · Ronin (Seed 101)',
    seed: 101,
    description: 'Local Fish Audio Drama 3 CUDA voice (seed 101). Supports emotion tags like (angry), (whispering), (shouting), (sighing), (laughing), (panting).',
    labels: { engine: 'fish-drama3', seed: '101', style: 'dramatic' },
  },
  {
    voiceId: 'drama3-swordsman',
    name: 'Fish Drama 3 · Swordsman (Seed 202)',
    seed: 202,
    description: 'Local Fish Audio Drama 3 CUDA voice (seed 202). Supports inline emotion tags for anime dialogue.',
    labels: { engine: 'fish-drama3', seed: '202', style: 'composed' },
  },
  {
    voiceId: 'drama3-hero',
    name: 'Fish Drama 3 · Shonen Lead (Seed 303)',
    seed: 303,
    description: 'Local Fish Audio Drama 3 CUDA voice (seed 303). Energetic dramatic delivery with inline emotion tags.',
    labels: { engine: 'fish-drama3', seed: '303', style: 'heroic' },
  },
  {
    voiceId: 'drama3-strategist',
    name: 'Fish Drama 3 · Tactician (Seed 404)',
    seed: 404,
    description: 'Local Fish Audio Drama 3 CUDA voice (seed 404). Controlled expressive delivery with inline emotion tags.',
    labels: { engine: 'fish-drama3', seed: '404', style: 'tactical' },
  },
  {
    voiceId: 'drama3-warrior',
    name: 'Fish Drama 3 · Fierce Duelist (Seed 505)',
    seed: 505,
    description: 'Local Fish Audio Drama 3 CUDA voice (seed 505). High-intensity combat and emotional dialogue.',
    labels: { engine: 'fish-drama3', seed: '505', style: 'fierce' },
  },
  {
    voiceId: 'drama3-sensei',
    name: 'Fish Drama 3 · Elder Sensei (Seed 606)',
    seed: 606,
    description: 'Local Fish Audio Drama 3 CUDA voice (seed 606). Grounded, resonant dramatic narration and dialogue.',
    labels: { engine: 'fish-drama3', seed: '606', style: 'mentor' },
  },
];

export function getDrama3Paths(): Drama3Paths {
  const root =
    process.env.ANIME_BONES_DRAMA3_ROOT ||
    path.resolve(process.cwd(), 'local-drama3');
  return {
    root,
    executable: path.join(root, 'engines', 'drama3', 'bin', 'audiocpp_cli.exe'),
    launcher: path.join(root, 'engines', 'drama3', 'bin', 'forge-drama3-launcher.exe'),
    checkpoint: path.join(root, 'models', 'Drama-3-GGUF-Q4', 'drama-3-backbone-4bit-experts-Q4_K_S.gguf'),
  };
}

function isRegularNonEmptyFile(filePath: string): boolean {
  try {
    const st = fs.lstatSync(filePath);
    return st.isFile() && !st.isSymbolicLink() && st.size > 0;
  } catch {
    // An unreadable or missing path is simply "not there": this is a probe, not a failure to report
    return false;
  }
}

export function getDrama3Status() {
  const p = getDrama3Paths();
  const executable = isRegularNonEmptyFile(p.executable);
  const launcher = isRegularNonEmptyFile(p.launcher);
  const checkpoint = isRegularNonEmptyFile(p.checkpoint);
  const ready = executable && launcher && checkpoint;
  return {
    ready,
    root: p.root,
    executable,
    launcher,
    checkpoint,
    problem: ready
      ? null
      : 'Fish Audio Drama 3 CUDA engine or Q4 checkpoint not found. Install it under local-drama3/ or set ANIME_BONES_DRAMA3_ROOT to its folder.',
  };
}

const DRAMA3_TAG_WORDS: Array<[RegExp, string]> = [
  [/\b(shout|yell|scream|cr(y|ies|ying) out|roar)/i, '(shouting)'],
  [/\b(angr|furious|rage|bitter|snarl)/i, '(angry)'],
  [/\b(whisper|quiet|soft|under (his|her|their) breath|barely|hushed|murmur)/i, '(whispering)'],
  [/\b(pant|breathless|gasp|wounded|dying|out of breath|strained)/i, '(panting)'],
  [/\b(sigh|weary|tired|resigned)/i, '(sighing)'],
  [/\b(laugh|chuckl|amused|grin)/i, '(laughing)'],
  [/\b(nervous|hesitant|afraid|uneasy)/i, '(nervous)'],
];

/** Turns a script direction ("quietly, wounded") into Drama 3 emotion tags ("(whispering) (panting)"). At most two. */
export function drama3Tags(direction?: string | null): string {
  if (!direction) return '';
  return DRAMA3_TAG_WORDS.filter(([re]) => re.test(direction))
    .slice(0, 2)
    .map(([, tag]) => tag)
    .join(' ');
}

/** Resolve any voiceId ("drama3-ronin", "seed:42", "42", or arbitrary character name) to a deterministic seed. */
export function resolveDrama3Seed(voiceId?: string): number {
  if (!voiceId) return 101;
  const preset = DRAMA3_VOICES.find((v) => v.voiceId === voiceId);
  if (preset) return preset.seed;
  const seedMatch = /^(?:seed[:=_-]?)?(\d+)$/i.exec(voiceId.trim());
  if (seedMatch) {
    return Math.max(0, Math.min(2147483647, Number(seedMatch[1])));
  }
  // Stable FNV-1a hash so any custom voiceId maps consistently to the same Drama 3 seed
  let h = 2166136261;
  for (let i = 0; i < voiceId.length; i++) {
    h ^= voiceId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 1_000_000;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    // Missing or unreadable: the caller only needs a yes or no
    return false;
  }
}

async function visualStudioDirectory(env: NodeJS.ProcessEnv): Promise<string | null> {
  if (env.VSINSTALLDIR) return env.VSINSTALLDIR;
  const programFiles = env['ProgramFiles(x86)'] || path.join(path.parse(env.SystemRoot || 'C:\\Windows').root, 'Program Files (x86)');
  const vswhere = path.join(programFiles, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (!(await fileExists(vswhere))) return null;
  try {
    const { stdout } = await execFileAsync(
      vswhere,
      ['-latest', '-products', '*', '-property', 'installationPath'],
      { windowsHide: true, timeout: 5000 }
    );
    return stdout.trim() || null;
  } catch (err) {
    // Without this folder the CUDA run may fail with an unclear DLL error, so note why it was skipped
    log.warn('drama3.vswhere.failed', {}, err);
    return null;
  }
}

async function drama3ChildEnvironment(env: NodeJS.ProcessEnv = process.env): Promise<NodeJS.ProcessEnv> {
  if (process.platform !== 'win32') return { ...env };
  const directories: string[] = [];
  for (const entry of (env.FORGE_DRAMA3_DLL_DIRS || '').split(path.delimiter).filter(Boolean)) {
    directories.push(entry);
  }
  directories.push(...await cudaRuntimeDirectories(env));
  const studio = await visualStudioDirectory(env);
  if (studio) {
    const msvcRoot = path.join(studio, 'VC', 'Redist', 'MSVC');
    try {
      const versions = (await fsp.readdir(msvcRoot)).sort((a, b) =>
        b.localeCompare(a, undefined, { numeric: true })
      );
      for (const version of versions) {
        const dir = path.join(msvcRoot, version, 'debug_nonredist', 'arm64', 'Microsoft.VC143.OpenMP.LLVM');
        if (await fileExists(path.join(dir, 'libomp140.aarch64.dll'))) {
          directories.push(dir);
          break;
        }
      }
    } catch {
      // ignore if MSVC redistributable folder is absent
    }
  }
  return { ...env, PATH: [...directories, env.PATH || env.Path || ''].join(path.delimiter) };
}

export function getVoiceAnchorDir(): string {
  const dir = path.resolve(process.cwd(), 'assets', 'voices');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const REFERENCE_AUDIO_EXTS = ['wav', 'mp3', 'ogg', 'flac', 'm4a', 'webm'];

/** Throws unless the file extension is one a voice reference may have. Takes the extension with or without its dot. */
export function assertReferenceAudioExt(ext: string): void {
  const clean = ext.toLowerCase().replace(/^\./, '');
  if (!REFERENCE_AUDIO_EXTS.includes(clean)) {
    throw new Error('Reference audio must be a WAV, MP3, OGG, FLAC, M4A or WebM file.');
  }
}

/** True when the buffer starts with a RIFF (or RF64) header whose form type is WAVE. */
export function isWavBuffer(buffer: Buffer): boolean {
  if (buffer.length < 12) return false;
  const magic = buffer.toString('ascii', 0, 4);
  return (magic === 'RIFF' || magic === 'RF64') && buffer.toString('ascii', 8, 12) === 'WAVE';
}

/**
 * Persists a character's voice anchor clip as a clean 44.1 kHz mono/stereo WAV under assets/voices/.
 * Converts MP3/WebM/OGG/M4A automatically via FFmpeg if needed.
 */
export async function saveCharacterVoiceAnchor(opts: {
  characterId: string;
  buffer: Buffer;
  ext?: string;
  referenceText: string;
}): Promise<{ filePath: string; audioUrl: string; referenceText: string }> {
  const ext = (opts.ext || 'wav').toLowerCase().replace(/^\./, '');
  assertReferenceAudioExt(ext);
  if (ext === 'wav' && !isWavBuffer(opts.buffer)) {
    throw new Error('The reference audio is not a valid WAV file.');
  }
  const safeId = opts.characterId.replace(/[^a-z0-9_-]+/gi, '_').slice(0, 64) || 'character';
  const dir = getVoiceAnchorDir();
  const fileName = `${safeId}_anchor.wav`;
  const filePath = path.join(dir, fileName);

  if (ext === 'wav') {
    await fsp.writeFile(filePath, opts.buffer);
  } else {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'anime-bones-anchor-'));
    const rawPath = path.join(tmpDir, `input.${ext}`);
    try {
      await fsp.writeFile(rawPath, opts.buffer);
      await execFileAsync(
        'ffmpeg',
        ['-hide_banner', '-loglevel', 'error', '-y', '-protocol_whitelist', 'file', '-i', rawPath, '-ar', '44100', '-ac', '1', '-c:a', 'pcm_s16le', filePath],
        { timeout: 30_000, windowsHide: true }
      );
    } finally {
      // Best-effort cleanup of our own temp folder: a leftover folder does no harm and must not hide the result above
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  return {
    filePath,
    audioUrl: `/assets/voices/${encodeURIComponent(fileName)}?v=${Date.now()}`,
    referenceText: opts.referenceText.trim(),
  };
}

/**
 * Runs one isolated CUDA Fish Audio Drama 3 synthesis job and returns the WAV buffer.
 * Supports Fish Audio inline emotion tags in `text`, e.g.:
 *   "(whispering) Don't move... (shouting) Draw your blade!"
 * When `referenceAudioPath` is provided, runs native `--task clon --voice-ref` zero-shot cloning
 * so the character's exact voice timbre stays locked across every line and emotion.
 */
export async function synthesizeWithDrama3(opts: {
  text: string;
  voiceId?: string;
  seed?: number;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  speaker?: string;
  direction?: string;
  referenceAudioPath?: string | null;
  referenceText?: string | null;
}): Promise<{ buffer: Buffer; seed: number; cloned: boolean }> {
  const status = getDrama3Status();
  if (!status.ready) {
    throw new Error(status.problem || 'Fish Audio Drama 3 is not installed on this computer.');
  }
  const text = opts.text.trim();
  if (!text || text.length > 1000) {
    throw new Error('Fish Audio Drama 3 text must be 1 to 1,000 characters.');
  }

  const paths = getDrama3Paths();
  const seed = opts.seed !== undefined ? Math.max(0, Math.min(2147483647, Math.round(opts.seed))) : resolveDrama3Seed(opts.voiceId);
  const maxTokens = Math.max(32, Math.min(2048, Math.round(opts.maxTokens ?? 500)));
  const temperature = Math.max(0, Math.min(2, opts.temperature ?? 0.9));
  const topP = Math.max(0.05, Math.min(1, opts.topP ?? 0.9));
  const refPath = opts.referenceAudioPath && isRegularNonEmptyFile(opts.referenceAudioPath) ? opts.referenceAudioPath : null;
  const refText = (opts.referenceText || '').trim();
  const cloned = Boolean(refPath);

  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'anime-bones-drama3-'));
  const inputPath = path.join(tempDir, 'request.json');
  const outDir = path.join(tempDir, 'output');
  const wavPath = path.join(outDir, 'render.wav');

  try {
    await fsp.mkdir(outDir, { recursive: true });
    const args: string[] = [];

    const lowVram = process.env.ANIME_BONES_DRAMA3_DISK_EXPERTS === '1';
    const sessionArgs = lowVram
      ? [
          '--session-option', 'fish_drama3.cpu_expert_layers=0',
          '--session-option', 'fish_drama3.disk_experts=true',
          '--session-option', 'fish_drama3.expert_cache_size=32',
          '--session-option', 'fish_drama3.context_length=2048',
          '--session-option', 'fish_drama3.backbone_prefill_cache_mb=0',
          '--session-option', 'fish_drama3.tower_prefill_cache_mb=0',
        ]
      : [
          '--session-option', 'fish_drama3.cpu_expert_layers=0',
          '--session-option', 'fish_drama3.perf_mode=cuda_perf',
          '--session-option', 'fish_drama3.context_length=2048',
        ];

    if (refPath) {
      // Native zero-shot voice cloning mode (--task clon --voice-ref <anchor.wav>)
      args.push(
        '--task', 'clon',
        '--family', 'fish_drama3',
        '--backend', 'cuda',
        '--mode', 'offline',
        '--model', paths.checkpoint,
        '--voice-ref', refPath,
        '--text', text,
        '--out', wavPath,
        '--request-option', `seed=${seed}`,
        '--request-option', `max_tokens=${maxTokens}`,
        '--request-option', `temperature=${temperature}`,
        '--request-option', `top_p=${topP}`,
      );
      if (refText) {
        args.push('--request-option', `reference_text=${refText}`);
      }
      args.push(...sessionArgs);
    } else {
      await fsp.writeFile(
        inputPath,
        JSON.stringify({
          requests: [
            {
              id: 'render',
              text,
              seed,
              max_tokens: maxTokens,
              temperature,
              top_p: topP,
            },
          ],
        }),
        'utf8'
      );

      args.push(
        '--task', 'tts',
        '--family', 'fish_drama3',
        '--backend', 'cuda',
        '--mode', 'offline',
        '--model', paths.checkpoint,
        '--request-sequence', inputPath,
        '--out-dir', outDir,
        ...sessionArgs,
      );
    }

    const childEnv = await drama3ChildEnvironment();
    const startedAt = Date.now();
    log.info('drama3.started', { seed, cloned, chars: text.length, maxTokens, temperature });

    await new Promise<void>((resolve, reject) => {
      const child = spawn(paths.launcher, [paths.executable, ...args], {
        env: childEnv,
        windowsHide: true,
        signal: AbortSignal.timeout(10 * 60 * 1000),
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let stderrTail = '';
      child.stderr?.on('data', (chunk) => {
        stderrTail = (stderrTail + chunk.toString()).slice(-2000);
      });
      child.once('error', (err) => reject(err));
      child.once('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`Fish Audio Drama 3 exited with code ${code}: ${stderrTail.slice(-500)}`));
      });
    });

    if (!(await fileExists(wavPath))) {
      throw new Error('Fish Audio Drama 3 completed but did not produce render.wav.');
    }
    const buffer = embedAudioRecipe(await fsp.readFile(wavPath), {
      schema: 'anime-studio/audio-generation/v1', provider: 'fish-drama3',
      model: path.basename(paths.checkpoint), prompt: text,
      voiceId: cloned ? `anchor:${path.basename(refPath!)}` : (opts.voiceId || 'seed:' + seed),
      speaker: opts.speaker, direction: opts.direction, seed, temperature, topP, maxTokens,
    });
    log.info('drama3.finished', { seed, cloned, bytes: buffer.length, durationMs: Date.now() - startedAt });
    return { buffer, seed, cloned };
  } finally {
    // Best-effort cleanup of our own temp folder: the render result is already in hand, so a leftover folder is harmless
    await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}
