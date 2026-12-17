import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  auditSequenceDialogueCuts,
  groupWordsIntoSegments,
  mediaTranscriptSchema,
  type MediaTranscript,
  type SequenceDialogueAudit,
  type TranscriptWord,
} from '../src/core/transcript';
import type { Sequence } from '../src/core/sequence';
import { sourcePath, probeMedia } from './sequenceMedia';
import { currentServiceKey } from './settings';
import { openaiBaseUrl } from './serviceKeys';
import { addLogSecret, createLogger } from './logger';
import { scrubText } from '../src/core/logShape';

const log = createLogger('transcript');

export const sttProviderSchema = z.enum(['auto', 'fal-scribe-v2', 'fal-whisper', 'openai-whisper']);
export type SttProvider = z.infer<typeof sttProviderSchema>;

export const transcribeMediaInput = z.object({
  path: z.string().min(1).describe('Studio-relative media path (e.g. exports/... or assets/...).'),
  provider: sttProviderSchema.default('auto'),
  language: z.string().trim().min(2).max(16).optional().describe('Optional ISO language code (e.g. en, ja).'),
  keyterms: z.array(z.string().trim().min(1).max(80)).max(50).optional().describe('Optional character/proper-noun terms to boost recognition accuracy.'),
  force: z.boolean().default(false).describe('Bypass SQLite cache and re-run STT.'),
});

export const auditDialogueInput = z.object({
  padSec: z.number().min(0).max(2).default(0.15).describe('Minimum safe breath margin in seconds before/after spoken words (default 0.15s).'),
});

export function initTranscriptTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS media_transcripts (
      path TEXT PRIMARY KEY,
      file_size INTEGER NOT NULL,
      file_mtime_ms REAL NOT NULL,
      duration_seconds REAL NOT NULL,
      provider TEXT NOT NULL,
      language TEXT,
      data TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
}

function normalizeMediaKey(relPath: string): string {
  return relPath.replace(/\\/g, '/').replace(/^\/+/, '');
}

function r4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('ffmpeg', args, { windowsHide: true, maxBuffer: 10 * 1024 * 1024 }, (err, _stdout, stderr) => {
      if (err) {
        reject(new Error(`ffmpeg audio extract failed: ${String(stderr || err.message).slice(-400)}`));
      } else {
        resolve();
      }
    });
  });
}

async function extractSpeechWav(mediaFile: string): Promise<{ tempPath: string; cleanup: () => Promise<void> }> {
  const tempPath = path.join(os.tmpdir(), `animeflux-stt-${randomUUID()}.wav`);
  await runFfmpeg([
    '-y',
    '-v', 'error',
    '-i', mediaFile,
    '-vn',
    '-ac', '1',
    '-ar', '16000',
    '-c:a', 'pcm_s16le',
    tempPath,
  ]);
  return {
    tempPath,
    cleanup: async () => {
      await fs.rm(tempPath, { force: true }).catch(() => {});
    },
  };
}

async function uploadAudioToFal(falKey: string, filePath: string): Promise<string> {
  addLogSecret(falKey);
  const buf = await fs.readFile(filePath);
  const fileName = path.basename(filePath);
  const initRes = await fetch('https://rest.alpha.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3', {
    method: 'POST',
    headers: {
      Authorization: `Key ${falKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ file_name: fileName, content_type: 'audio/wav' }),
    signal: AbortSignal.timeout(30000),
  });
  if (!initRes.ok) {
    const why = await initRes.text().catch(() => '');
    throw new Error(`fal.ai storage initiate failed [${initRes.status}]: ${scrubText(why).slice(0, 240)}`);
  }
  const { upload_url, file_url } = (await initRes.json()) as { upload_url: string; file_url: string };
  const putRes = await fetch(upload_url, {
    method: 'PUT',
    headers: { 'Content-Type': 'audio/wav' },
    body: buf,
    signal: AbortSignal.timeout(60000),
  });
  if (!putRes.ok) {
    throw new Error(`fal.ai audio upload PUT failed [${putRes.status}]`);
  }
  return file_url;
}

interface RawSttResult {
  provider: string;
  language: string | null;
  fullText: string;
  words: TranscriptWord[];
}

async function runFalScribeV2(
  falKey: string,
  audioUrl: string,
  opts: { language?: string; keyterms?: string[] }
): Promise<RawSttResult> {
  addLogSecret(falKey);
  const body: Record<string, unknown> = {
    audio_url: audioUrl,
    diarize: true,
    tag_audio_events: true,
  };
  if (opts.language) body.language_code = opts.language;
  if (opts.keyterms?.length) body.keyterms = opts.keyterms;

  const res = await fetch('https://fal.run/fal-ai/elevenlabs/speech-to-text/scribe-v2', {
    method: 'POST',
    headers: {
      Authorization: `Key ${falKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180000),
  });
  if (!res.ok) {
    const why = await res.text().catch(() => '');
    throw new Error(`fal-ai/elevenlabs/speech-to-text/scribe-v2 failed [${res.status}]: ${scrubText(why).slice(0, 300)}`);
  }
  const json = (await res.json()) as {
    text?: string;
    language_code?: string;
    words?: Array<{
      text?: string;
      start?: number;
      end?: number;
      type?: string;
      speaker_id?: string | null;
    }>;
  };

  const words: TranscriptWord[] = [];
  for (const w of json.words ?? []) {
    const text = (w.text ?? '').trim();
    if (!text || w.type === 'spacing') continue;
    const start = Number(w.start ?? 0);
    const end = Math.max(start, Number(w.end ?? start));
    const kind: 'word' | 'audio_event' = w.type === 'audio_event' ? 'audio_event' : 'word';
    words.push({
      text,
      start: r4(Math.max(0, start)),
      end: r4(Math.max(0, end)),
      ...(w.speaker_id ? { speaker: String(w.speaker_id) } : {}),
      kind,
    });
  }

  return {
    provider: 'fal-scribe-v2',
    language: json.language_code ?? null,
    fullText: (json.text ?? '').trim(),
    words,
  };
}

async function runFalWhisper(
  falKey: string,
  audioUrl: string,
  opts: { language?: string; keyterms?: string[] }
): Promise<RawSttResult> {
  addLogSecret(falKey);
  const body: Record<string, unknown> = {
    audio_url: audioUrl,
    chunk_level: 'word',
    task: 'transcribe',
    diarize: true,
  };
  if (opts.language) body.language = opts.language;
  if (opts.keyterms?.length) body.prompt = opts.keyterms.join(', ');

  const res = await fetch('https://fal.run/fal-ai/whisper', {
    method: 'POST',
    headers: {
      Authorization: `Key ${falKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180000),
  });
  if (!res.ok) {
    const why = await res.text().catch(() => '');
    throw new Error(`fal-ai/whisper failed [${res.status}]: ${scrubText(why).slice(0, 300)}`);
  }
  const json = (await res.json()) as {
    text?: string;
    inferred_languages?: string[];
    chunks?: Array<{
      text?: string;
      timestamp?: [number | null, number | null];
      speaker?: string | null;
    }>;
  };

  const words: TranscriptWord[] = [];
  for (const ch of json.chunks ?? []) {
    const text = (ch.text ?? '').trim();
    if (!text) continue;
    const rawStart = ch.timestamp?.[0];
    const rawEnd = ch.timestamp?.[1];
    const start = typeof rawStart === 'number' && Number.isFinite(rawStart) ? rawStart : (words[words.length - 1]?.end ?? 0);
    const end = typeof rawEnd === 'number' && Number.isFinite(rawEnd) ? Math.max(start, rawEnd) : start + 0.25;
    words.push({
      text,
      start: r4(Math.max(0, start)),
      end: r4(Math.max(0, end)),
      ...(ch.speaker ? { speaker: String(ch.speaker) } : {}),
      kind: 'word',
    });
  }

  return {
    provider: 'fal-whisper',
    language: json.inferred_languages?.[0] ?? null,
    fullText: (json.text ?? '').trim(),
    words,
  };
}

async function runOpenAiWhisper(
  openaiKey: string,
  wavPath: string,
  opts: { language?: string; keyterms?: string[] }
): Promise<RawSttResult> {
  addLogSecret(openaiKey);
  const buf = await fs.readFile(wavPath);
  const form = new FormData();
  form.append('file', new Blob([buf], { type: 'audio/wav' }), 'audio.wav');
  form.append('model', 'whisper-1');
  form.append('response_format', 'verbose_json');
  form.append('timestamp_granularities[]', 'word');
  if (opts.language) form.append('language', opts.language);
  if (opts.keyterms?.length) form.append('prompt', opts.keyterms.join(', '));

  const res = await fetch(`${openaiBaseUrl()}/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${openaiKey}` },
    body: form,
    signal: AbortSignal.timeout(180000),
  });
  if (!res.ok) {
    const why = await res.text().catch(() => '');
    throw new Error(`OpenAI whisper-1 failed [${res.status}]: ${scrubText(why).slice(0, 300)}`);
  }
  const json = (await res.json()) as {
    text?: string;
    language?: string;
    words?: Array<{ word?: string; start?: number; end?: number }>;
  };

  const words: TranscriptWord[] = (json.words ?? [])
    .filter((w) => (w.word ?? '').trim().length > 0)
    .map((w) => {
      const start = Math.max(0, Number(w.start ?? 0));
      const end = Math.max(start, Number(w.end ?? start));
      return {
        text: (w.word ?? '').trim(),
        start: r4(start),
        end: r4(end),
        kind: 'word' as const,
      };
    });

  return {
    provider: 'openai-whisper',
    language: json.language ?? null,
    fullText: (json.text ?? '').trim(),
    words,
  };
}

export function saveMediaTranscript(db: DatabaseSync, transcript: MediaTranscript): MediaTranscript {
  initTranscriptTables(db);
  const parsed = mediaTranscriptSchema.parse({
    ...transcript,
    path: normalizeMediaKey(transcript.path),
  });
  db.prepare(`
    INSERT INTO media_transcripts (path, file_size, file_mtime_ms, duration_seconds, provider, language, data, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(path) DO UPDATE SET
      file_size = excluded.file_size,
      file_mtime_ms = excluded.file_mtime_ms,
      duration_seconds = excluded.duration_seconds,
      provider = excluded.provider,
      language = excluded.language,
      data = excluded.data,
      created_at = excluded.created_at
  `).run(
    parsed.path,
    parsed.fileSize,
    parsed.fileMtimeMs,
    parsed.durationSeconds,
    parsed.provider,
    parsed.language,
    JSON.stringify(parsed),
    parsed.createdAt
  );
  return parsed;
}

export function getCachedMediaTranscript(
  db: DatabaseSync,
  relativePath: string,
  statCheck?: { size: number; mtimeMs: number }
): MediaTranscript | null {
  initTranscriptTables(db);
  const key = normalizeMediaKey(relativePath);
  const row = db
    .prepare('SELECT file_size, file_mtime_ms, data FROM media_transcripts WHERE path = ?')
    .get(key) as { file_size: number; file_mtime_ms: number; data: string } | undefined;
  if (!row) return null;
  if (
    statCheck &&
    (Number(row.file_size) !== statCheck.size || Math.abs(Number(row.file_mtime_ms) - statCheck.mtimeMs) > 2000)
  ) {
    return null;
  }
  try {
    return mediaTranscriptSchema.parse(JSON.parse(row.data));
  } catch {
    return null;
  }
}

export function getTranscriptsForPaths(
  db: DatabaseSync,
  paths: string[]
): Record<string, MediaTranscript> {
  initTranscriptTables(db);
  const result: Record<string, MediaTranscript> = {};
  const unique = Array.from(new Set(paths.map(normalizeMediaKey).filter(Boolean)));
  if (!unique.length) return result;
  const stmt = db.prepare('SELECT path, data FROM media_transcripts WHERE path = ?');
  for (const p of unique) {
    const row = stmt.get(p) as { path: string; data: string } | undefined;
    if (!row) continue;
    try {
      const parsed = mediaTranscriptSchema.parse(JSON.parse(row.data));
      result[p] = parsed;
    } catch {
      // Ignore malformed cache row
    }
  }
  return result;
}

/**
 * Transcribes a studio media file (video or audio) into word-level & phrase-level timestamps,
 * persisted in SQLite `media_transcripts` and auto-invalidated when the file changes on disk.
 */
export async function transcribeMedia(
  db: DatabaseSync,
  input: z.input<typeof transcribeMediaInput>
): Promise<{ transcript: MediaTranscript; cached: boolean }> {
  const opts = transcribeMediaInput.parse(input);
  const key = normalizeMediaKey(opts.path);
  const absFile = await sourcePath(key);
  const st = await fs.stat(absFile);

  if (!opts.force) {
    const cached = getCachedMediaTranscript(db, key, { size: st.size, mtimeMs: st.mtimeMs });
    if (cached) {
      log.info('transcript.cache_hit', { path: key, words: cached.words.length });
      return { transcript: cached, cached: true };
    }
  }

  const probe = await probeMedia(absFile);
  if (!probe.audio) {
    const empty: MediaTranscript = {
      path: key,
      fileSize: st.size,
      fileMtimeMs: Math.floor(st.mtimeMs),
      durationSeconds: r4(probe.duration),
      provider: 'no-audio-track',
      language: null,
      fullText: '',
      words: [],
      segments: [],
      createdAt: new Date().toISOString(),
    };
    return { transcript: saveMediaTranscript(db, empty), cached: false };
  }

  const startedAt = Date.now();
  const falKey = currentServiceKey('fal');
  const openaiKey = currentServiceKey('openai');
  if (opts.provider === 'openai-whisper' && !openaiKey) {
    throw new Error('OpenAI API key is not configured. Configure it in Settings or use fal.ai STT.');
  }
  if ((opts.provider === 'fal-scribe-v2' || opts.provider === 'fal-whisper') && !falKey) {
    throw new Error('fal.ai API key is not configured. Add FAL_KEY in Settings.');
  }
  if (opts.provider === 'auto' && !falKey && !openaiKey) {
    throw new Error('No STT provider key found. Configure a fal.ai or OpenAI API key in Settings.');
  }

  const { tempPath, cleanup } = await extractSpeechWav(absFile);
  try {
    let raw: RawSttResult;
    if (opts.provider === 'openai-whisper' || (opts.provider === 'auto' && !falKey && openaiKey)) {
      raw = await runOpenAiWhisper(openaiKey!, tempPath, { language: opts.language, keyterms: opts.keyterms });
    } else {
      const audioUrl = await uploadAudioToFal(falKey!, tempPath);
      if (opts.provider === 'fal-whisper') {
        raw = await runFalWhisper(falKey!, audioUrl, { language: opts.language, keyterms: opts.keyterms });
      } else {
        try {
          raw = await runFalScribeV2(falKey!, audioUrl, { language: opts.language, keyterms: opts.keyterms });
        } catch (primaryErr) {
          if (opts.provider === 'fal-scribe-v2') throw primaryErr;
          log.warn('transcript.scribe_fallback', { path: key }, primaryErr);
          raw = await runFalWhisper(falKey!, audioUrl, { language: opts.language, keyterms: opts.keyterms });
        }
      }
    }

    const segments = groupWordsIntoSegments(raw.words);
    const transcript: MediaTranscript = {
      path: key,
      fileSize: st.size,
      fileMtimeMs: Math.floor(st.mtimeMs),
      durationSeconds: r4(probe.duration),
      provider: raw.provider,
      language: raw.language,
      fullText: raw.fullText || segments.map((s) => s.text).join(' '),
      words: raw.words,
      segments,
      createdAt: new Date().toISOString(),
    };
    const saved = saveMediaTranscript(db, transcript);
    log.info('transcript.created', {
      path: key,
      provider: saved.provider,
      words: saved.words.length,
      segments: saved.segments.length,
      durationMs: Date.now() - startedAt,
    });
    return { transcript: saved, cached: false };
  } finally {
    await cleanup();
  }
}

/**
 * Audits a sequence using already-cached SQLite transcripts (zero network calls).
 */
export function auditSequenceWithCachedTranscripts(
  db: DatabaseSync,
  seq: Sequence,
  padSec = 0.15
): { audit: SequenceDialogueAudit; transcripts: Record<string, MediaTranscript> } {
  const paths = [
    ...seq.clips.filter((c) => !c.mute).map((c) => c.path),
    ...seq.audioCues.filter((c) => c.role === 'dialogue' && !c.mute).map((c) => c.path),
  ];
  const transcripts = getTranscriptsForPaths(db, paths);
  const audit = auditSequenceDialogueCuts(seq, transcripts, padSec);
  return { audit, transcripts };
}

/**
 * Transcribes all unique unmuted video clips and dialogue audio cues in a sequence
 * (with bounded concurrency = 3, reusing SQLite cache unless `force: true`), then audits every cut edge.
 */
export async function transcribeSequenceMedia(
  db: DatabaseSync,
  seq: Sequence,
  opts?: {
    provider?: SttProvider;
    language?: string;
    keyterms?: string[];
    force?: boolean;
    padSec?: number;
  }
): Promise<{
  audit: SequenceDialogueAudit;
  transcripts: Record<string, MediaTranscript>;
  newlyTranscribed: number;
  cachedCount: number;
  errors: Array<{ path: string; error: string }>;
}> {
  const uniquePaths = Array.from(
    new Set([
      ...seq.clips.filter((c) => !c.mute).map((c) => normalizeMediaKey(c.path)),
      ...seq.audioCues.filter((c) => c.role === 'dialogue' && !c.mute).map((c) => normalizeMediaKey(c.path)),
    ])
  );

  const transcripts: Record<string, MediaTranscript> = {};
  const errors: Array<{ path: string; error: string }> = [];
  let newlyTranscribed = 0;
  let cachedCount = 0;

  const concurrency = 3;
  let cursor = 0;
  async function worker() {
    while (cursor < uniquePaths.length) {
      const idx = cursor++;
      const p = uniquePaths[idx];
      try {
        const res = await transcribeMedia(db, {
          path: p,
          provider: opts?.provider ?? 'auto',
          language: opts?.language,
          keyterms: opts?.keyterms,
          force: opts?.force ?? false,
        });
        transcripts[p] = res.transcript;
        if (res.cached) cachedCount++;
        else newlyTranscribed++;
      } catch (err) {
        errors.push({ path: p, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, uniquePaths.length) }, () => worker()));

  const audit = auditSequenceDialogueCuts(seq, transcripts, opts?.padSec ?? 0.15);
  return { audit, transcripts, newlyTranscribed, cachedCount, errors };
}
