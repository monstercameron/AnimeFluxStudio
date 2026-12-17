import { z } from 'zod';
import { clipFrames, type CutClip, type Sequence } from './sequence';
import type { AudioCue } from './sequenceAudio';

export const transcriptWordSchema = z.object({
  text: z.string().min(1),
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
  speaker: z.string().optional(),
  kind: z.enum(['word', 'audio_event']).default('word'),
});
export type TranscriptWord = z.infer<typeof transcriptWordSchema>;

export const transcriptSegmentSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
  speaker: z.string().optional(),
  words: z.array(transcriptWordSchema),
});
export type TranscriptSegment = z.infer<typeof transcriptSegmentSchema>;

export const mediaTranscriptSchema = z.object({
  path: z.string().min(1),
  fileSize: z.number().nonnegative(),
  fileMtimeMs: z.number().nonnegative(),
  durationSeconds: z.number().nonnegative(),
  provider: z.string().min(1),
  language: z.string().nullable(),
  fullText: z.string(),
  words: z.array(transcriptWordSchema),
  segments: z.array(transcriptSegmentSchema),
  createdAt: z.string(),
});
export type MediaTranscript = z.infer<typeof mediaTranscriptSchema>;

export type WordClipState = 'intact' | 'tight_head' | 'tight_tail' | 'clipped_head' | 'clipped_tail' | 'omitted';

export interface AuditedWord extends TranscriptWord {
  state: WordClipState;
  /** Mapped time on the sequence timeline (null when completely outside clip bounds). */
  timelineStart: number | null;
  timelineEnd: number | null;
}

export interface ClipDialogueViolation {
  edge: 'start' | 'end';
  severity: 'clipped' | 'tight';
  word: string;
  segmentText: string;
  wordStart: number;
  wordEnd: number;
  cutAt: number;
  /** Positive milliseconds of speech sliced off (0 for 'tight' warnings). */
  clippedMs: number;
  /** Gap in milliseconds between the word edge and the cut edge (negative when sliced). */
  marginMs: number;
  recommendedEdge: number;
  message: string;
}

export interface ClipDialogueAudit {
  targetKind: 'clip' | 'audio_cue';
  id: string;
  index: number;
  label: string;
  path: string;
  muted: boolean;
  hasTranscript: boolean;
  status: 'safe' | 'tight' | 'clipped' | 'muted' | 'no_speech' | 'untranscribed';
  sourceDuration: number;
  trimStart: number;
  trimEnd: number;
  timelineStart: number;
  timelineEnd: number;
  /** First spoken word inside or overlapping the trim window. */
  firstSpeechSec: number | null;
  /** Last spoken word inside or overlapping the trim window. */
  lastSpeechSec: number | null;
  /** Recommended safe source In point (seconds) preserving all overlapping/active lines + padding. */
  safeStart: number;
  /** Recommended safe source Out point (seconds) preserving all overlapping/active lines + padding. */
  safeEnd: number;
  headClipped: boolean;
  tailClipped: boolean;
  headTight: boolean;
  tailTight: boolean;
  clippedWords: string[];
  violations: ClipDialogueViolation[];
  words: AuditedWord[];
}

export interface TimelineTranscriptSpan {
  id: string;
  clipId: string;
  targetKind: 'clip' | 'audio_cue';
  clipLabel: string;
  path: string;
  text: string;
  speaker?: string;
  sourceStart: number;
  sourceEnd: number;
  timelineStart: number;
  timelineEnd: number;
  status: 'intact' | 'tight' | 'clipped';
}

export interface SequenceDialogueAudit {
  padSec: number;
  dialogueSafetyPass: boolean;
  summary: {
    totalItems: number;
    transcribedItems: number;
    untranscribedItems: number;
    clippedItems: number;
    tightItems: number;
    safeItems: number;
    noSpeechItems: number;
    mutedItems: number;
    totalViolations: number;
    totalClippedWords: number;
  };
  items: ClipDialogueAudit[];
  timelineSpans: TimelineTranscriptSpan[];
}

const r4 = (n: number) => Math.round(n * 10000) / 10000;
const r1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Groups flat word-level STT timestamps into natural sentence/phrase segments.
 * Splits on terminal punctuation, speaker change, or pause gaps > pauseGapSec.
 */
export function groupWordsIntoSegments(
  words: TranscriptWord[],
  opts?: { pauseGapSec?: number; maxWordsPerSegment?: number }
): TranscriptSegment[] {
  const pauseGapSec = opts?.pauseGapSec ?? 0.65;
  const maxWords = opts?.maxWordsPerSegment ?? 24;
  const spoken = words.filter((w) => w.kind === 'word' && w.text.trim().length > 0);
  if (!spoken.length) return [];

  const segments: TranscriptSegment[] = [];
  let bucket: TranscriptWord[] = [];

  const flush = () => {
    if (!bucket.length) return;
    const text = bucket
      .map((w) => w.text.trim())
      .join(' ')
      .replace(/\s+([,.;:!?])/g, '$1');
    segments.push({
      id: `seg-${segments.length + 1}`,
      text,
      start: r4(bucket[0].start),
      end: r4(Math.max(bucket[bucket.length - 1].end, bucket[0].start)),
      speaker: bucket[0].speaker,
      words: bucket,
    });
    bucket = [];
  };

  for (const w of spoken) {
    const prev = bucket[bucket.length - 1];
    if (prev) {
      const gap = w.start - prev.end;
      const speakerChanged = prev.speaker && w.speaker && prev.speaker !== w.speaker;
      const endedSentence = /[.!?…]["'”’)]*$/.test(prev.text.trim());
      if (gap > pauseGapSec || speakerChanged || endedSentence || bucket.length >= maxWords) {
        flush();
      }
    }
    bucket.push(w);
  }
  flush();
  return segments;
}

/**
 * Maps a source timestamp inside a video clip to absolute sequence timeline seconds,
 * honoring clip speed and start freeze frames.
 */
export function sourceToTimelineSec(
  sourceSec: number,
  clip: Pick<CutClip, 'start' | 'end' | 'speed' | 'freezeStart'>,
  clipTimelineStart: number
): number {
  const speed = clip.speed ?? 1;
  const freezeStart = clip.freezeStart ?? 0;
  return r4(clipTimelineStart + freezeStart + (sourceSec - clip.start) / speed);
}

/**
 * Audits a single media trim window `[trimStart, trimEnd]` against its word-level STT transcript.
 * Flags both:
 * 1) Mid-word cuts (`word.start < edge < word.end`)
 * 2) Mid-sentence / mid-utterance cuts where a spoken phrase straddles the cut edge
 * 3) Tight cuts where the trim edge leaves less than `padSec` (default 150ms) of breath room
 */
export function auditTrimWindowDialogue(opts: {
  targetKind: 'clip' | 'audio_cue';
  id: string;
  index: number;
  label: string;
  path: string;
  muted: boolean;
  sourceDuration: number;
  trimStart: number;
  trimEnd: number;
  timelineStart: number;
  timelineEnd: number;
  speed?: number;
  freezeStart?: number;
  transcript: MediaTranscript | null | undefined;
  padSec?: number;
}): { audit: ClipDialogueAudit; spans: TimelineTranscriptSpan[] } {
  const padSec = Math.max(0, opts.padSec ?? 0.15);
  const speed = opts.speed ?? 1;
  const freezeStart = opts.freezeStart ?? 0;
  const { trimStart, trimEnd, sourceDuration, timelineStart, timelineEnd } = opts;

  const mapTime = (src: number) =>
    r4(timelineStart + freezeStart + (src - trimStart) / speed);

  const base: ClipDialogueAudit = {
    targetKind: opts.targetKind,
    id: opts.id,
    index: opts.index,
    label: opts.label,
    path: opts.path,
    muted: opts.muted,
    hasTranscript: Boolean(opts.transcript),
    status: opts.muted ? 'muted' : !opts.transcript ? 'untranscribed' : 'no_speech',
    sourceDuration: r4(sourceDuration),
    trimStart: r4(trimStart),
    trimEnd: r4(trimEnd),
    timelineStart: r4(timelineStart),
    timelineEnd: r4(timelineEnd),
    firstSpeechSec: null,
    lastSpeechSec: null,
    safeStart: r4(trimStart),
    safeEnd: r4(trimEnd),
    headClipped: false,
    tailClipped: false,
    headTight: false,
    tailTight: false,
    clippedWords: [],
    violations: [],
    words: [],
  };

  if (opts.muted || !opts.transcript) {
    return { audit: base, spans: [] };
  }

  const spokenWords = opts.transcript.words.filter((w) => w.kind === 'word' && w.text.trim().length > 0);
  if (!spokenWords.length) {
    return { audit: base, spans: [] };
  }

  const segments = opts.transcript.segments.length
    ? opts.transcript.segments
    : groupWordsIntoSegments(spokenWords);

  const eps = 0.015; // 15ms tolerance for floating-point/frame rounding
  const violations: ClipDialogueViolation[] = [];
  const clippedWordSet = new Set<string>();

  let safeStart = trimStart;
  let safeEnd = trimEnd;
  let headClipped = false;
  let tailClipped = false;
  let headTight = false;
  let tailTight = false;

  // Map each word to its parent segment for clean error messages and mid-utterance checks
  const wordSegmentMap = new Map<TranscriptWord, TranscriptSegment>();
  for (const seg of segments) {
    for (const w of seg.words) {
      wordSegmentMap.set(w, seg);
    }
  }

  // First inspect phrase/segment-level straddling (catching cases where a cut lands in a tiny gap mid-sentence!)
  for (const seg of segments) {
    const overlapsWindow = seg.end > trimStart + eps && seg.start < trimEnd - eps;
    if (!overlapsWindow) continue;

    // Does trimStart cut into the middle of this spoken sentence?
    if (seg.start < trimStart - eps) {
      const cutWords = seg.words.filter((w) => w.start < trimStart - eps);
      const firstCutWord = cutWords[0] ?? seg.words[0];
      const recommended = Math.max(0, r4(seg.start - padSec));
      safeStart = Math.min(safeStart, recommended);
      headClipped = true;
      for (const cw of cutWords) clippedWordSet.add(cw.text);
      const clippedMs = r1((trimStart - seg.start) * 1000);
      violations.push({
        edge: 'start',
        severity: 'clipped',
        word: cutWords.map((w) => w.text).join(' '),
        segmentText: seg.text,
        wordStart: r4(firstCutWord.start),
        wordEnd: r4((cutWords[cutWords.length - 1] ?? firstCutWord).end),
        cutAt: r4(trimStart),
        clippedMs,
        marginMs: r1(-clippedMs),
        recommendedEdge: recommended,
        message: `In-cut at ${trimStart.toFixed(3)}s clips head of "${seg.text}" (${clippedMs.toFixed(0)}ms cut; set In <= ${recommended.toFixed(3)}s).`,
      });
    } else if (seg.start - trimStart < padSec - eps && trimStart > eps) {
      // Intact, but very tight breath margin at head
      const marginMs = r1((seg.start - trimStart) * 1000);
      const recommended = Math.max(0, r4(seg.start - padSec));
      safeStart = Math.min(safeStart, recommended);
      headTight = true;
      violations.push({
        edge: 'start',
        severity: 'tight',
        word: seg.words[0]?.text ?? seg.text,
        segmentText: seg.text,
        wordStart: r4(seg.start),
        wordEnd: r4(seg.words[0]?.end ?? seg.end),
        cutAt: r4(trimStart),
        clippedMs: 0,
        marginMs,
        recommendedEdge: recommended,
        message: `In-cut at ${trimStart.toFixed(3)}s leaves only ${marginMs.toFixed(0)}ms before "${seg.text}" (recommend <= ${recommended.toFixed(3)}s).`,
      });
    }

    // Does trimEnd cut off the tail of this spoken sentence?
    if (seg.end > trimEnd + eps) {
      const cutWords = seg.words.filter((w) => w.end > trimEnd + eps);
      const lastCutWord = cutWords[cutWords.length - 1] ?? seg.words[seg.words.length - 1];
      const recommended = Math.min(sourceDuration, r4(seg.end + padSec));
      safeEnd = Math.max(safeEnd, recommended);
      tailClipped = true;
      for (const cw of cutWords) clippedWordSet.add(cw.text);
      const clippedMs = r1((seg.end - trimEnd) * 1000);
      violations.push({
        edge: 'end',
        severity: 'clipped',
        word: cutWords.map((w) => w.text).join(' '),
        segmentText: seg.text,
        wordStart: r4((cutWords[0] ?? lastCutWord).start),
        wordEnd: r4(lastCutWord.end),
        cutAt: r4(trimEnd),
        clippedMs,
        marginMs: r1(-clippedMs),
        recommendedEdge: recommended,
        message: `Out-cut at ${trimEnd.toFixed(3)}s clips tail of "${seg.text}" (${clippedMs.toFixed(0)}ms cut; set Out >= ${recommended.toFixed(3)}s).`,
      });
    } else if (trimEnd - seg.end < padSec - eps && trimEnd < sourceDuration - eps) {
      // Intact, but tight breath tail
      const marginMs = r1((trimEnd - seg.end) * 1000);
      const recommended = Math.min(sourceDuration, r4(seg.end + padSec));
      safeEnd = Math.max(safeEnd, recommended);
      tailTight = true;
      violations.push({
        edge: 'end',
        severity: 'tight',
        word: seg.words[seg.words.length - 1]?.text ?? seg.text,
        segmentText: seg.text,
        wordStart: r4(seg.words[seg.words.length - 1]?.start ?? seg.start),
        wordEnd: r4(seg.end),
        cutAt: r4(trimEnd),
        clippedMs: 0,
        marginMs,
        recommendedEdge: recommended,
        message: `Out-cut at ${trimEnd.toFixed(3)}s leaves only ${marginMs.toFixed(0)}ms after "${seg.text}" (recommend >= ${recommended.toFixed(3)}s).`,
      });
    }
  }

  // Classify every word for UI highlighting
  const auditedWords: AuditedWord[] = spokenWords.map((w) => {
    const seg = wordSegmentMap.get(w);
    const segOverlaps = seg ? seg.end > trimStart + eps && seg.start < trimEnd - eps : false;

    let state: WordClipState = 'intact';
    if (w.end <= trimStart + eps) {
      state = segOverlaps ? 'clipped_head' : 'omitted';
    } else if (w.start >= trimEnd - eps) {
      state = segOverlaps ? 'clipped_tail' : 'omitted';
    } else if (w.start < trimStart - eps) {
      state = 'clipped_head';
    } else if (w.end > trimEnd + eps) {
      state = 'clipped_tail';
    } else if (w.start - trimStart < padSec - eps && trimStart > eps) {
      state = 'tight_head';
    } else if (trimEnd - w.end < padSec - eps && trimEnd < sourceDuration - eps) {
      state = 'tight_tail';
    }

    const visible = w.end > trimStart && w.start < trimEnd;
    const clampedStart = Math.max(trimStart, w.start);
    const clampedEnd = Math.min(trimEnd, w.end);

    return {
      ...w,
      state,
      timelineStart: visible ? mapTime(clampedStart) : null,
      timelineEnd: visible ? mapTime(clampedEnd) : null,
    };
  });

  // Build timeline spans for overlapping spoken segments
  const spans: TimelineTranscriptSpan[] = [];
  let firstSpeechSec: number | null = null;
  let lastSpeechSec: number | null = null;

  for (const seg of segments) {
    if (seg.end <= trimStart + eps || seg.start >= trimEnd - eps) continue;
    if (firstSpeechSec === null || seg.start < firstSpeechSec) firstSpeechSec = seg.start;
    if (lastSpeechSec === null || seg.end > lastSpeechSec) lastSpeechSec = seg.end;

    const segClipped = seg.start < trimStart - eps || seg.end > trimEnd + eps;
    const segTight =
      !segClipped &&
      ((seg.start - trimStart < padSec - eps && trimStart > eps) ||
        (trimEnd - seg.end < padSec - eps && trimEnd < sourceDuration - eps));

    const visStart = Math.max(trimStart, seg.start);
    const visEnd = Math.min(trimEnd, seg.end);
    spans.push({
      id: `${opts.id}:${seg.id}`,
      clipId: opts.id,
      targetKind: opts.targetKind,
      clipLabel: opts.label,
      path: opts.path,
      text: seg.text,
      speaker: seg.speaker,
      sourceStart: r4(seg.start),
      sourceEnd: r4(seg.end),
      timelineStart: mapTime(visStart),
      timelineEnd: Math.max(mapTime(visStart) + 0.04, mapTime(visEnd)),
      status: segClipped ? 'clipped' : segTight ? 'tight' : 'intact',
    });
  }

  const status: ClipDialogueAudit['status'] =
    headClipped || tailClipped
      ? 'clipped'
      : headTight || tailTight
        ? 'tight'
        : firstSpeechSec !== null
          ? 'safe'
          : 'no_speech';

  return {
    audit: {
      ...base,
      status,
      firstSpeechSec: firstSpeechSec === null ? null : r4(firstSpeechSec),
      lastSpeechSec: lastSpeechSec === null ? null : r4(lastSpeechSec),
      safeStart: r4(safeStart),
      safeEnd: r4(safeEnd),
      headClipped,
      tailClipped,
      headTight,
      tailTight,
      clippedWords: Array.from(clippedWordSet),
      violations,
      words: auditedWords,
    },
    spans,
  };
}

/**
 * Audits an entire sequence (every video clip + every dialogue audio cue) against cached STT transcripts.
 */
export function auditSequenceDialogueCuts(
  seq: Sequence,
  transcriptsByPath: Record<string, MediaTranscript | null | undefined>,
  padSec = 0.15
): SequenceDialogueAudit {
  const items: ClipDialogueAudit[] = [];
  const timelineSpans: TimelineTranscriptSpan[] = [];

  let cursorFrames = 0;
  seq.clips.forEach((clip, i) => {
    const frames = clipFrames(clip, seq.fps);
    const tlStart = cursorFrames / seq.fps;
    const tlEnd = (cursorFrames + frames) / seq.fps;
    cursorFrames += frames;

    const { audit, spans } = auditTrimWindowDialogue({
      targetKind: 'clip',
      id: clip.id,
      index: i,
      label: clip.label ?? clip.path.split('/').pop() ?? clip.path,
      path: clip.path,
      muted: clip.mute,
      sourceDuration: clip.duration,
      trimStart: clip.start,
      trimEnd: clip.end,
      timelineStart: tlStart,
      timelineEnd: tlEnd,
      speed: clip.speed ?? 1,
      freezeStart: clip.freezeStart ?? 0,
      transcript: transcriptsByPath[clip.path],
      padSec,
    });
    items.push(audit);
    timelineSpans.push(...spans);
  });

  // Also audit dialogue audio cues on the sound timeline!
  seq.audioCues.forEach((cue: AudioCue, idx: number) => {
    if (cue.role !== 'dialogue') return;
    const sourceDuration = cue.sourceDuration ?? Math.max(cue.length, cue.sourceOut ?? cue.length);
    const trimStart = cue.sourceIn ?? 0;
    const trimEnd = cue.sourceOut ?? Math.min(sourceDuration, trimStart + cue.length);
    const { audit, spans } = auditTrimWindowDialogue({
      targetKind: 'audio_cue',
      id: cue.id,
      index: idx,
      label: cue.label,
      path: cue.path,
      muted: Boolean(cue.mute),
      sourceDuration,
      trimStart,
      trimEnd,
      timelineStart: cue.at,
      timelineEnd: cue.at + cue.length,
      transcript: transcriptsByPath[cue.path],
      padSec,
    });
    items.push(audit);
    timelineSpans.push(...spans);
  });

  timelineSpans.sort((a, b) => a.timelineStart - b.timelineStart);

  const summary = {
    totalItems: items.length,
    transcribedItems: items.filter((it) => it.hasTranscript).length,
    untranscribedItems: items.filter((it) => it.status === 'untranscribed').length,
    clippedItems: items.filter((it) => it.status === 'clipped').length,
    tightItems: items.filter((it) => it.status === 'tight').length,
    safeItems: items.filter((it) => it.status === 'safe').length,
    noSpeechItems: items.filter((it) => it.status === 'no_speech').length,
    mutedItems: items.filter((it) => it.status === 'muted').length,
    totalViolations: items.reduce((sum, it) => sum + it.violations.length, 0),
    totalClippedWords: items.reduce((sum, it) => sum + it.clippedWords.length, 0),
  };

  return {
    padSec: r4(padSec),
    dialogueSafetyPass: summary.clippedItems === 0,
    summary,
    items,
    timelineSpans,
  };
}

/**
 * Pure helper: checks whether dragging a single clip edge (`start` or `end`) to `candidateSec`
 * slices into a spoken word/phrase. Used for real-time drag warnings in the Video Editor!
 */
export function checkEdgeAgainstTranscript(
  clip: Pick<CutClip, 'start' | 'end' | 'duration' | 'mute'>,
  edge: 'start' | 'end',
  candidateSec: number,
  transcript: MediaTranscript | null | undefined,
  padSec = 0.15
): ClipDialogueViolation | null {
  if (clip.mute || !transcript) return null;
  const trimStart = edge === 'start' ? candidateSec : clip.start;
  const trimEnd = edge === 'end' ? candidateSec : clip.end;
  if (trimEnd <= trimStart) return null;
  const { audit } = auditTrimWindowDialogue({
    targetKind: 'clip',
    id: 'preview',
    index: 0,
    label: 'preview',
    path: transcript.path,
    muted: false,
    sourceDuration: clip.duration,
    trimStart,
    trimEnd,
    timelineStart: 0,
    timelineEnd: trimEnd - trimStart,
    transcript,
    padSec,
  });
  const matching = audit.violations.filter((v) => v.edge === edge);
  return matching.find((v) => v.severity === 'clipped') ?? matching[0] ?? null;
}

/**
 * Pure helper: returns a new Sequence where every clipped (or optionally tight) clip's
 * `start` / `end` (and dialogue cue `sourceIn`/`sourceOut`/`length`) is expanded outward
 * to `safeStart` / `safeEnd` so zero lines are cut.
 */
export function applySafeDialogueTrims(
  seq: Sequence,
  audit: SequenceDialogueAudit,
  opts?: { includeTight?: boolean; clipIds?: string[] }
): { sequence: Sequence; changedClipIds: string[]; changedCueIds: string[] } {
  const includeTight = opts?.includeTight ?? false;
  const allowedIds = opts?.clipIds ? new Set(opts.clipIds) : null;
  const auditByClip = new Map(
    audit.items
      .filter((it) => it.targetKind === 'clip')
      .map((it) => [it.id, it])
  );
  const auditByCue = new Map(
    audit.items
      .filter((it) => it.targetKind === 'audio_cue')
      .map((it) => [it.id, it])
  );

  const changedClipIds: string[] = [];
  const changedCueIds: string[] = [];

  const clips = seq.clips.map((c) => {
    const it = auditByClip.get(c.id);
    if (!it || (allowedIds && !allowedIds.has(c.id))) return c;
    const fixStart = it.headClipped || (includeTight && it.headTight);
    const fixEnd = it.tailClipped || (includeTight && it.tailTight);
    if (!fixStart && !fixEnd) return c;
    const nextStart = fixStart ? Math.min(c.start, it.safeStart) : c.start;
    const nextEnd = fixEnd ? Math.max(c.end, it.safeEnd) : c.end;
    if (nextStart === c.start && nextEnd === c.end) return c;
    changedClipIds.push(c.id);
    return { ...c, start: r4(nextStart), end: r4(nextEnd) };
  });

  const audioCues = seq.audioCues.map((cue) => {
    const it = auditByCue.get(cue.id);
    if (!it || (allowedIds && !allowedIds.has(cue.id))) return cue;
    const fixStart = it.headClipped || (includeTight && it.headTight);
    const fixEnd = it.tailClipped || (includeTight && it.tailTight);
    if (!fixStart && !fixEnd) return cue;
    const curStart = cue.sourceIn ?? 0;
    const curEnd = cue.sourceOut ?? curStart + cue.length;
    const nextStart = fixStart ? Math.min(curStart, it.safeStart) : curStart;
    const nextEnd = fixEnd ? Math.max(curEnd, it.safeEnd) : curEnd;
    if (nextStart === curStart && nextEnd === curEnd) return cue;
    changedCueIds.push(cue.id);
    const deltaStart = curStart - nextStart;
    return {
      ...cue,
      at: r4(Math.max(0, cue.at - deltaStart)),
      sourceIn: r4(nextStart),
      sourceOut: r4(nextEnd),
      length: r4(Math.max(0.05, nextEnd - nextStart)),
    };
  });

  return {
    sequence: { ...seq, clips, audioCues },
    changedClipIds,
    changedCueIds,
  };
}

export interface SafeCutPoint {
  /** Recommended safe split/cut timestamp in source seconds. */
  at: number;
  gapStart: number;
  gapEnd: number;
  gapSec: number;
  kind: 'lead_in' | 'between_lines' | 'lead_out';
  afterText: string | null;
  beforeText: string | null;
}

/**
 * Computes clean pause timestamps in a media file where cutting or splitting will NEVER slice a spoken word.
 */
export function computeSafeCutPoints(
  transcript: MediaTranscript,
  minGapSec = 0.25
): SafeCutPoint[] {
  const segs = transcript.segments.length
    ? transcript.segments
    : groupWordsIntoSegments(transcript.words);
  const points: SafeCutPoint[] = [];
  if (!segs.length) {
    if (transcript.durationSeconds > 0) {
      points.push({
        at: r4(transcript.durationSeconds / 2),
        gapStart: 0,
        gapEnd: r4(transcript.durationSeconds),
        gapSec: r4(transcript.durationSeconds),
        kind: 'lead_in',
        afterText: null,
        beforeText: null,
      });
    }
    return points;
  }

  // Lead-in before first line
  if (segs[0].start >= minGapSec) {
    points.push({
      at: r4(Math.max(0, segs[0].start - Math.min(0.18, segs[0].start / 2))),
      gapStart: 0,
      gapEnd: r4(segs[0].start),
      gapSec: r4(segs[0].start),
      kind: 'lead_in',
      afterText: null,
      beforeText: segs[0].text,
    });
  }

  // Gaps between spoken segments
  for (let i = 0; i < segs.length - 1; i++) {
    const a = segs[i];
    const b = segs[i + 1];
    const gap = b.start - a.end;
    if (gap >= minGapSec) {
      points.push({
        at: r4(a.end + gap / 2),
        gapStart: r4(a.end),
        gapEnd: r4(b.start),
        gapSec: r4(gap),
        kind: 'between_lines',
        afterText: a.text,
        beforeText: b.text,
      });
    }
  }

  // Lead-out after last line
  const last = segs[segs.length - 1];
  const tailGap = transcript.durationSeconds - last.end;
  if (tailGap >= minGapSec) {
    points.push({
      at: r4(Math.min(transcript.durationSeconds, last.end + Math.min(0.22, tailGap / 2))),
      gapStart: r4(last.end),
      gapEnd: r4(transcript.durationSeconds),
      gapSec: r4(tailGap),
      kind: 'lead_out',
      afterText: last.text,
      beforeText: null,
    });
  }

  return points;
}

export interface SequenceDialogueMatch {
  clipId: string;
  targetKind: 'clip' | 'audio_cue';
  clipLabel: string;
  path: string;
  text: string;
  speaker?: string;
  status: 'intact' | 'tight' | 'clipped';
  sourceStart: number;
  sourceEnd: number;
  timelineStart: number;
  timelineEnd: number;
  timelineStartFrame: number;
  timelineEndFrame: number;
  safeCutBeforeSec: number;
  safeCutAfterSec: number;
}

/**
 * Searches spoken dialogue lines across a sequence, returning exact source/timeline timestamps,
 * frame numbers, and safe pre/post cut timestamps so an AI editor can cut cleanly around any line.
 */
export function findDialogueInSequence(
  seq: Sequence,
  transcriptsByPath: Record<string, MediaTranscript | null | undefined>,
  query: string,
  padSec = 0.15
): SequenceDialogueMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const audit = auditSequenceDialogueCuts(seq, transcriptsByPath, padSec);
  const clipDurById = new Map(seq.clips.map((c) => [c.id, c.duration]));

  return audit.timelineSpans
    .filter((sp) => sp.text.toLowerCase().includes(needle) || (sp.speaker ?? '').toLowerCase().includes(needle))
    .map((sp) => {
      const maxDur = clipDurById.get(sp.clipId) ?? sp.sourceEnd + padSec;
      return {
        clipId: sp.clipId,
        targetKind: sp.targetKind,
        clipLabel: sp.clipLabel,
        path: sp.path,
        text: sp.text,
        speaker: sp.speaker,
        status: sp.status,
        sourceStart: sp.sourceStart,
        sourceEnd: sp.sourceEnd,
        timelineStart: sp.timelineStart,
        timelineEnd: sp.timelineEnd,
        timelineStartFrame: Math.max(0, Math.round(sp.timelineStart * seq.fps)),
        timelineEndFrame: Math.max(1, Math.round(sp.timelineEnd * seq.fps)),
        safeCutBeforeSec: r4(Math.max(0, sp.sourceStart - padSec)),
        safeCutAfterSec: r4(Math.min(maxDur, sp.sourceEnd + padSec)),
      };
    });
}
