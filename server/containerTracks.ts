import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { captionDocument } from '../src/core/captions';
import { clipFrames, markerFrame, type CutMarker, type Sequence } from '../src/core/sequence';
import { buildPrecisionMeta, roundSec } from './audioPrecision';
import { createLogger } from './logger';
import { loadCut } from './sequence';
import { probeMedia, sourcePath } from './sequenceMedia';
import { auditSequenceWithCachedTranscripts } from './transcript';

const log = createLogger('container-tracks');

export interface ContainerChapter {
  title: string;
  startSec: number;
  endSec: number;
  startFrame?: number;
  endFrame?: number;
}

export const chapterInputSchema = z.object({
  title: z.string().trim().min(1).max(160).describe('Chapter display title shown in VLC, QuickTime, YouTube, and players.'),
  startSec: z.number().nonnegative().describe('Chapter start timestamp in seconds.'),
  endSec: z.number().positive().optional().describe('Optional explicit chapter end timestamp in seconds (defaults to next chapter start or media duration).'),
});

export interface SrtCue {
  startSec: number;
  endSec: number;
  text: string;
}

function formatSrtTime(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const rem = ms % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(rem).padStart(3, '0')}`;
}

/** Formats arbitrary timed cues into a clean UTF-8 SubRip (.srt) document. */
export function buildSrtDocument(cues: SrtCue[]): string {
  const valid = cues
    .filter((c) => c.text.trim().length > 0 && c.endSec > c.startSec)
    .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  return valid
    .map((c, idx) => `${idx + 1}\n${formatSrtTime(c.startSec)} --> ${formatSrtTime(c.endSec)}\n${c.text.trim()}`)
    .join('\n\n') + (valid.length ? '\n' : '');
}

/**
 * Generates an SRT document for a sequence range `[startFrame, endFrame)` from its visible `subtitle` layers.
 * Shifts timestamps so the range starts at `00:00:00,000`.
 */
export function buildSequenceRangeSrt(
  seq: Sequence,
  range?: { startFrame: number; endFrame: number }
): { srt: string; cueCount: number } {
  const totalFrames = seq.clips.reduce((sum, c) => sum + clipFrames(c, seq.fps), 0);
  const startF = range?.startFrame ?? 0;
  const endF = range?.endFrame ?? totalFrames;
  const startSec = startF / seq.fps;
  const endSec = endF / seq.fps;

  const visibleSubs = seq.layers
    .filter(
      (l): l is Extract<(typeof seq.layers)[number], { kind: 'subtitle' }> =>
        l.kind === 'subtitle' && !l.hidden && l.end > startSec && l.start < endSec
    )
    .map((l) => ({
      startSec: Math.max(0, l.start - startSec),
      endSec: Math.min(endSec - startSec, l.end - startSec),
      text: l.text,
    }))
    .filter((c) => c.endSec > c.startSec);

  if (!range && visibleSubs.length > 0) {
    // Use canonical captionDocument when rendering the full sequence with visible subtitles
    const visibleOnly = seq.layers.filter((l) => l.kind !== 'subtitle' || !l.hidden);
    return { srt: captionDocument(visibleOnly, seq.fps, totalFrames, false), cueCount: visibleSubs.length };
  }
  return { srt: buildSrtDocument(visibleSubs), cueCount: visibleSubs.length };
}

function escapeFfmetaValue(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/=/g, '\\=')
    .replace(/;/g, '\\;')
    .replace(/#/g, '\\#')
    .replace(/\r?\n/g, ' ');
}

/**
 * Normalizes raw markers/chapters into contiguous non-overlapping `[startSec, endSec]` chapters
 * clamped to `[0, totalDurationSec]` with exact millisecond precision.
 */
export function normalizeChapters(
  rawChapters: Array<{ title: string; startSec: number; endSec?: number }>,
  totalDurationSec: number,
  fps?: number
): ContainerChapter[] {
  if (!rawChapters.length || totalDurationSec <= 0) return [];
  const sorted = rawChapters
    .filter((c) => c.title.trim().length > 0 && Number.isFinite(c.startSec) && c.startSec >= 0 && c.startSec < totalDurationSec)
    .sort((a, b) => a.startSec - b.startSec);

  // Deduplicate identical millisecond starts (keep latest label)
  const deduped: Array<{ title: string; startSec: number; endSec?: number }> = [];
  for (const ch of sorted) {
    const ms = Math.round(ch.startSec * 1000);
    const prev = deduped[deduped.length - 1];
    if (prev && Math.round(prev.startSec * 1000) === ms) {
      deduped[deduped.length - 1] = ch;
    } else {
      deduped.push(ch);
    }
  }

  return deduped
    .map((ch, idx) => {
      const nextStart = idx + 1 < deduped.length ? deduped[idx + 1].startSec : totalDurationSec;
      const startSec = roundSec(Math.max(0, ch.startSec));
      const rawEnd = ch.endSec !== undefined ? Math.min(ch.endSec, nextStart) : nextStart;
      const endSec = roundSec(Math.min(totalDurationSec, Math.max(startSec + 0.001, rawEnd)));
      return {
        title: ch.title.trim(),
        startSec,
        endSec,
        ...(fps ? { startFrame: Math.round(startSec * fps), endFrame: Math.round(endSec * fps) } : {}),
      };
    })
    .filter((c) => c.endSec > c.startSec);
}

/**
 * Extracts chapters from a sequence's timeline markers within `[startFrame, endFrame)`
 * (excluding unresolved review-note markers unless `includeNotes` is true).
 */
export function chaptersFromSequenceMarkers(
  seq: Sequence,
  range?: { startFrame: number; endFrame: number },
  includeNotes = false
): ContainerChapter[] {
  const totalFrames = seq.clips.reduce((sum, c) => sum + clipFrames(c, seq.fps), 0);
  const startF = range?.startFrame ?? 0;
  const endF = range?.endFrame ?? totalFrames;
  const rangeDur = Math.max(0, (endF - startF) / seq.fps);
  if (rangeDur <= 0) return [];

  const raw = seq.markers
    .filter((m: CutMarker) => (includeNotes || !m.note) && markerFrame(m, seq.fps) >= startF && markerFrame(m, seq.fps) < endF)
    .map((m) => ({
      title: m.label,
      startSec: (markerFrame(m, seq.fps) - startF) / seq.fps,
    }));

  return normalizeChapters(raw, rangeDur, seq.fps);
}

/**
 * Builds an FFmpeg `FFMETADATA1` chapter metadata file (`TIMEBASE=1/1000` millisecond precision).
 */
export function buildFfmetadataChapters(chapters: ContainerChapter[], title?: string): string {
  const lines = [';FFMETADATA1'];
  if (title?.trim()) {
    lines.push(`title=${escapeFfmetaValue(title.trim())}`);
  }
  for (const ch of chapters) {
    const startMs = Math.max(0, Math.round(ch.startSec * 1000));
    const endMs = Math.max(startMs + 1, Math.round(ch.endSec * 1000));
    lines.push('[CHAPTER]', 'TIMEBASE=1/1000', `START=${startMs}`, `END=${endMs}`, `title=${escapeFfmetaValue(ch.title)}`);
  }
  return lines.join('\n') + '\n';
}

function runExec(cmd: 'ffmpeg' | 'ffprobe', args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`${cmd} failed: ${String(stderr || err.message).slice(-500)}`));
      } else {
        resolve(stdout);
      }
    });
  });
}

export const inspectContainerTracksInput = z.object({
  path: z.string().min(1).describe('Studio-relative MP4/MOV/MKV video path (e.g. exports/sequences/...).'),
});

/**
 * Inspects native container chapter markers and embedded subtitle streams using `ffprobe`.
 */
export async function inspectContainerTracks(rawInput: z.input<typeof inspectContainerTracksInput>) {
  const { path: relPath } = inspectContainerTracksInput.parse(rawInput);
  const absFile = await sourcePath(relPath);
  const raw = await runExec('ffprobe', [
    '-v', 'error',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    '-show_chapters',
    absFile,
  ]);
  const parsed = JSON.parse(raw) as {
    format?: { duration?: string; format_name?: string; tags?: Record<string, string> };
    streams?: Array<{
      index: number;
      codec_type?: string;
      codec_name?: string;
      r_frame_rate?: string;
      avg_frame_rate?: string;
      tags?: Record<string, string>;
      disposition?: Record<string, number>;
    }>;
    chapters?: Array<{
      id: number;
      time_base?: string;
      start?: number;
      end?: number;
      start_time?: string;
      end_time?: string;
      tags?: Record<string, string>;
    }>;
  };

  const durationSec = roundSec(Number(parsed.format?.duration ?? 0));
  const vStream = (parsed.streams ?? []).find((s) => s.codec_type === 'video');
  let fps: number | undefined;
  const rateStr = vStream?.avg_frame_rate || vStream?.r_frame_rate;
  if (rateStr && rateStr.includes('/')) {
    const [num, den] = rateStr.split('/').map(Number);
    if (num > 0 && den > 0) fps = Number((num / den).toFixed(3));
  }

  const subtitleStreams = (parsed.streams ?? [])
    .filter((s) => s.codec_type === 'subtitle')
    .map((s) => ({
      streamIndex: s.index,
      codec: s.codec_name ?? 'unknown',
      language: s.tags?.language ?? null,
      title: s.tags?.title ?? s.tags?.handler_name ?? null,
      isDefault: Boolean(s.disposition?.default),
      isForced: Boolean(s.disposition?.forced),
    }));

  const chapters = (parsed.chapters ?? []).map((ch) => {
    const startSec = roundSec(Number(ch.start_time ?? 0));
    const endSec = roundSec(Number(ch.end_time ?? startSec));
    return {
      id: ch.id,
      title: ch.tags?.title ?? `Chapter ${ch.id + 1}`,
      startSec,
      endSec,
      durationSec: roundSec(Math.max(0, endSec - startSec)),
      ...(fps ? { startFrame: Math.round(startSec * fps), endFrame: Math.round(endSec * fps) } : {}),
    };
  });

  return {
    path: relPath,
    container: parsed.format?.format_name ?? 'unknown',
    title: parsed.format?.tags?.title ?? null,
    durationSeconds: durationSec,
    fps: fps ?? null,
    subtitleStreams,
    chapters,
    precision: buildPrecisionMeta({
      timeResolutionMs: 1,
      fps,
      uncertaintyNote: 'Container chapter timestamps use FFMETADATA1 1/1000s (1 ms) timebase; soft-subtitle cues use SRT millisecond timing.',
    }),
  };
}

export const exportSequenceSrtInput = z.object({
  cutId: z.string().uuid().optional().describe('Optional episode cut ID (omit for series default cut).'),
  source: z
    .enum(['layers', 'stt'])
    .default('layers')
    .describe('Export from sequence subtitle layers ("layers") or cached word-level STT transcripts ("stt").'),
  includeSpeakers: z.boolean().default(false).describe('When source="stt", prefix lines with speaker IDs if diarized.'),
  savePath: z
    .string()
    .trim()
    .optional()
    .describe('Optional studio-relative .srt path under exports/ or assets/ (e.g. "exports/sequences/ep1.srt") to write to disk.'),
});

/**
 * Exports a clean UTF-8 `.srt` subtitle file from either sequence subtitle layers or cached STT transcripts.
 */
export async function exportSequenceSrt(
  db: DatabaseSync,
  rawInput: z.input<typeof exportSequenceSrtInput>
) {
  const input = exportSequenceSrtInput.parse(rawInput);
  const saved = loadCut(db, input.cutId);
  const seq = saved.sequence;

  let srt = '';
  let cueCount = 0;

  if (input.source === 'stt') {
    const { audit } = auditSequenceWithCachedTranscripts(db, seq);
    const cues: SrtCue[] = audit.timelineSpans.map((sp) => ({
      startSec: sp.timelineStart,
      endSec: sp.timelineEnd,
      text: input.includeSpeakers && sp.speaker ? `[${sp.speaker}] ${sp.text}` : sp.text,
    }));
    srt = buildSrtDocument(cues);
    cueCount = cues.length;
  } else {
    const built = buildSequenceRangeSrt(seq);
    srt = built.srt;
    cueCount = built.cueCount;
  }

  let writtenPath: string | null = null;
  if (input.savePath) {
    const norm = input.savePath.replace(/\\/g, '/').replace(/^\/+/, '');
    const [root, ...rest] = norm.split('/');
    if (!['exports', 'assets'].includes(root) || !rest.length || !/\.srt$/i.test(norm) || rest.some((p) => p === '..' || p.startsWith('.'))) {
      throw new Error('savePath must be a .srt file inside exports/ or assets/.');
    }
    const absOut = path.resolve(root, ...rest);
    await fs.mkdir(path.dirname(absOut), { recursive: true });
    await fs.writeFile(absOut, srt, 'utf8');
    writtenPath = norm;
  }

  return {
    cutId: input.cutId ?? null,
    revision: saved.revision,
    source: input.source,
    cueCount,
    writtenPath,
    srt,
    precision: buildPrecisionMeta({
      timeResolutionMs: 1,
      fps: seq.fps,
      uncertaintyNote: 'SubRip (.srt) cue timestamps formatted to exact 1 ms resolution (HH:MM:SS,mmm).',
    }),
  };
}

export const muxContainerTracksInput = z.object({
  videoPath: z.string().min(1).describe('Studio-relative input MP4/MOV/MKV path inside exports/ or assets/.'),
  outputPath: z
    .string()
    .trim()
    .optional()
    .describe('Optional output studio-relative path under exports/. Omit to safely update videoPath in place (atomic replace).'),
  subtitleSrtText: z.string().optional().describe('Optional raw UTF-8 .srt content to mux as a native soft-subtitle track.'),
  subtitleSrtPath: z.string().optional().describe('Optional studio-relative .srt file path inside exports/ or assets/ to mux.'),
  subtitleLanguage: z.string().trim().min(2).max(3).default('eng').describe('ISO 639-2/B 3-letter subtitle language code (e.g. "eng", "jpn").'),
  subtitleTitle: z.string().trim().max(80).default('English').describe('Display track title shown in media players (e.g. "English", "Japanese").'),
  chapters: z.array(chapterInputSchema).optional().describe('Optional explicit chapter markers to embed in the container.'),
  cutId: z.string().uuid().optional().describe('Optional sequence cutId: when supplied and chapters/subtitles are omitted, reads markers/subtitles from that saved cut.'),
  containerTitle: z.string().trim().max(160).optional().describe('Optional MP4 container title metadata tag.'),
  emitSidecarSrt: z.boolean().default(true).describe('When subtitles are provided, also write a matching .srt sidecar file beside the output video.'),
});

/**
 * Losslessly muxes (`-c:v copy -c:a copy`) native soft-subtitle tracks (`mov_text` in MP4, `srt` in MKV)
 * and `FFMETADATA1` chapter markers directly into an existing video file, with zero re-encoding.
 */
export async function muxContainerTracks(
  db: DatabaseSync | null,
  rawInput: z.input<typeof muxContainerTracksInput>
) {
  const input = muxContainerTracksInput.parse(rawInput);
  const absIn = await sourcePath(input.videoPath);
  const probe = await probeMedia(absIn);

  let absOut = absIn;
  let relOut = input.videoPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (input.outputPath) {
    const norm = input.outputPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const [root, ...rest] = norm.split('/');
    if (root !== 'exports' || !rest.length || !/\.(mp4|mov|mkv)$/i.test(norm) || rest.some((p) => p === '..' || p.startsWith('.'))) {
      throw new Error('outputPath must be an .mp4, .mov, or .mkv file inside exports/.');
    }
    absOut = path.resolve(root, ...rest);
    relOut = norm;
  }

  let srtContent = input.subtitleSrtText?.trim() ? input.subtitleSrtText : '';
  if (!srtContent && input.subtitleSrtPath) {
    const absSrt = path.resolve(input.subtitleSrtPath.replace(/\\/g, '/').replace(/^\/+/, ''));
    const normSrt = input.subtitleSrtPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!/^(exports|assets)\//.test(normSrt) || normSrt.includes('..')) {
      throw new Error('subtitleSrtPath must be inside exports/ or assets/.');
    }
    srtContent = await fs.readFile(absSrt, 'utf8');
  }

  let chapters: ContainerChapter[] = [];
  if (input.chapters?.length) {
    chapters = normalizeChapters(input.chapters, probe.duration);
  }

  if (db && input.cutId !== undefined) {
    const saved = loadCut(db, input.cutId);
    if (!chapters.length) {
      chapters = chaptersFromSequenceMarkers(saved.sequence);
    }
    if (!srtContent) {
      const built = buildSequenceRangeSrt(saved.sequence);
      if (built.cueCount > 0) srtContent = built.srt;
    }
  }

  if (!srtContent && !chapters.length && !input.containerTitle) {
    throw new Error('Provide subtitleSrtText/subtitleSrtPath, chapters, containerTitle, or a cutId with subtitles/markers.');
  }

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'animeflux-mux-'));
  const ext = path.extname(absOut).toLowerCase() || '.mp4';
  const tempOut = path.join(path.dirname(absOut), `.${randomUUID()}${ext}`);

  try {
    const args: string[] = ['-y', '-v', 'error', '-i', absIn];
    let nextIdx = 1;
    let subIdx: number | null = null;
    let metaIdx: number | null = null;

    if (srtContent.trim()) {
      const srtFile = path.join(workDir, 'subtitles.srt');
      await fs.writeFile(srtFile, srtContent, 'utf8');
      args.push('-sub_charenc', 'UTF-8', '-i', srtFile);
      subIdx = nextIdx++;
    }

    if (chapters.length > 0 || input.containerTitle) {
      const metaFile = path.join(workDir, 'chapters.ffmeta');
      await fs.writeFile(metaFile, buildFfmetadataChapters(chapters, input.containerTitle), 'utf8');
      args.push('-f', 'ffmetadata', '-i', metaFile);
      metaIdx = nextIdx++;
    }

    args.push('-map', '0:v:0');
    if (probe.audio) args.push('-map', '0:a:0');
    if (subIdx !== null) args.push('-map', `${subIdx}:s:0`);
    if (metaIdx !== null) args.push('-map_metadata', String(metaIdx), '-map_chapters', String(metaIdx));

    args.push('-c:v', 'copy');
    if (probe.audio) args.push('-c:a', 'copy');
    if (subIdx !== null) {
      const subCodec = ext === '.mkv' ? 'srt' : 'mov_text';
      args.push(
        '-c:s', subCodec,
        '-metadata:s:s:0', `language=${input.subtitleLanguage}`,
        '-metadata:s:s:0', `title=${input.subtitleTitle}`,
        '-disposition:s:0', 'default'
      );
    }
    if (ext === '.mp4' || ext === '.mov') {
      args.push('-movie_timescale', '1000', '-movflags', '+faststart');
    }
    args.push(tempOut);

    await fs.mkdir(path.dirname(absOut), { recursive: true });
    await runExec('ffmpeg', args);
    await fs.rename(tempOut, absOut);

    let sidecarSrtPath: string | null = null;
    if (srtContent.trim() && input.emitSidecarSrt) {
      const sidecarAbs = absOut.replace(/\.[^.]+$/, '.srt');
      await fs.writeFile(sidecarAbs, srtContent, 'utf8');
      sidecarSrtPath = relOut.replace(/\.[^.]+$/, '.srt');
    }

    const inspected = await inspectContainerTracks({ path: relOut });
    log.info('container.muxed', {
      path: relOut,
      chapters: inspected.chapters.length,
      subtitleStreams: inspected.subtitleStreams.length,
      sidecarSrtPath,
    });

    return {
      ok: true,
      outputPath: relOut,
      sidecarSrtPath,
      chaptersEmbedded: inspected.chapters.length,
      subtitleStreamsEmbedded: inspected.subtitleStreams.length,
      chapters: inspected.chapters,
      subtitleStreams: inspected.subtitleStreams,
      precision: inspected.precision,
    };
  } catch (err) {
    await fs.rm(tempOut, { force: true }).catch(() => {});
    throw err;
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
