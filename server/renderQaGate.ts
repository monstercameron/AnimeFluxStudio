import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { z } from 'zod';
import {
  AUDIO_SAMPLE_RATE_HZ,
  STT_PCM_SAMPLE_RATE_HZ,
  buildPrecisionMeta,
  roundDb,
  roundSec,
  roundUnit,
  type ToolPrecisionMeta,
} from './audioPrecision';
import { measureLoudnessFile } from './episodeLoudness';
import { createLogger } from './logger';
import { studioMediaPath } from './safePaths';
import { probeMedia, sourcePath } from './sequenceMedia';
import { getCachedMediaTranscript, transcribeMedia } from './transcript';
import {
  analyzeVideoScopes,
  detectVideoCuts,
  lumaToIre,
  roundMetric,
  type DetectedVideoSpan,
  type VideoChromaTelemetry,
  type VideoLumaTelemetry,
  type VideoSaturationTelemetry,
} from './videoScopes';

const execFileAsync = promisify(execFile);
const log = createLogger('render-qa-gate');

export const auditV2vTakeInput = z.object({
  path: z.string().min(1).describe('Studio-relative video path inside exports/ or assets/ to audit.'),
  expectedDialogue: z
    .array(z.string())
    .optional()
    .describe('Optional expected scripted dialogue lines for STT script fidelity verification.'),
  masterStyleKeyframePath: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Optional studio-relative path to the Episode Master 2D Style Keyframe image (PNG/JPG) for visual style-drift comparison.'
    ),
  runSttIfMissing: z
    .boolean()
    .default(false)
    .describe('When true, runs lossless 16 kHz PCM STT if no cached SQLite transcript exists (default false).'),
  minLufs: z
    .number()
    .min(-70)
    .max(0)
    .default(-28)
    .describe('Minimum acceptable integrated loudness in LUFS; flags dead-silence plunges below this floor (default -28).'),
  maxTruePeakDbtp: z
    .number()
    .min(-20)
    .max(3)
    .default(-0.5)
    .describe('Maximum acceptable true peak in dBTP; flags audio clipping above this ceiling (default -0.5).'),
  maxFreezeTailSec: z
    .number()
    .positive()
    .max(30)
    .default(1.2)
    .describe('Maximum acceptable trailing frozen/stalled tail duration in seconds; flags dead AI stall tails (default 1.2).'),
});

export type AuditV2vTakeInput = z.input<typeof auditV2vTakeInput>;

export interface ScriptFidelityResult {
  status: 'pass' | 'warn' | 'fail' | 'not_checked';
  expectedText: string;
  transcribedText: string;
  expectedWordCount: number;
  transcribedWordCount: number;
  matchedWordCount: number;
  lcsMatchCount: number;
  wordRecall: number;
  orderedMatchRatio: number;
  fidelityScore: number;
  missingWords: string[];
}

export interface StyleFingerprint {
  avgIre: number;
  satAvg: number;
  uAvg: number;
  vAvg: number;
  edgeDensity: number;
}

export interface StyleDriftResult {
  status: 'pass' | 'warn' | 'fail';
  driftScore: number;
  ireDelta: number;
  satDelta: number;
  uDelta: number;
  vDelta: number;
  chromaDelta: number;
  edgeRatio: number;
  takeFingerprint: StyleFingerprint;
  refFingerprint: StyleFingerprint;
  reasons: string[];
}

export type QaIssueCategory = 'continuity' | 'video_scopes' | 'loudness' | 'style_drift' | 'script';
export type QaIssueSeverity = 'error' | 'warn';

export interface QaIssue {
  category: QaIssueCategory;
  severity: QaIssueSeverity;
  message: string;
  fixHint: string;
}

export interface SafeTrimSuggestion {
  start: number;
  end: number;
  trimmedHeadSec: number;
  trimmedTailSec: number;
  speechProtected: boolean;
  reason: string;
}

export interface AuditV2vTakeResult {
  path: string;
  verdict: 'pass' | 'warn' | 'reject';
  overallScore: number;
  issues: QaIssue[];
  safeTrimSuggestion: SafeTrimSuggestion;
  videoCuts: {
    width: number;
    height: number;
    fps: number;
    durationSeconds: number;
    frameCount: number;
    shotCount: number;
    cutCount: number;
    blackSpans: DetectedVideoSpan[];
    freezeSpans: DetectedVideoSpan[];
    totalBlackSec: number;
    totalFreezeSec: number;
    trailingFreezeTailSec: number;
  };
  videoScopes: {
    atSec: number;
    frameNumber: number;
    luma: VideoLumaTelemetry;
    saturation: VideoSaturationTelemetry;
    chroma: VideoChromaTelemetry;
    warnings: string[];
  };
  loudness: {
    hasAudio: boolean;
    sampleRateHz: number;
    integratedLufs: number | null;
    truePeakDbtp: number | null;
    loudnessRangeLu: number | null;
    minLufsThreshold: number;
    maxTruePeakThresholdDbtp: number;
  };
  styleDrift: (StyleDriftResult & { masterStyleKeyframePath: string; sampledAtSec: number }) | null;
  scriptFidelity: ScriptFidelityResult & {
    transcriptAvailable: boolean;
    transcriptCached: boolean;
    transcriptProvider: string | null;
    sttError?: string;
  };
  precision: ToolPrecisionMeta;
}

function normalizeMediaKey(relPath: string): string {
  return relPath.replace(/\\/g, '/').replace(/^\/+/, '');
}

/**
 * Tokenizes text into lowercased alphanumeric words, stripping apostrophes inside contractions
 * and all surrounding punctuation.
 */
function tokenizeWords(text: string): string[] {
  const cleaned = text.toLowerCase().replace(/['’]/g, '');
  const matches = cleaned.match(/[\p{L}\p{N}]+/gu);
  return matches ? matches : [];
}

/**
 * Computes Longest Common Subsequence (LCS) length between two token arrays in O(M*N) time
 * and O(N) memory.
 */
function computeLcsLength(a: string[], b: string[]): number {
  const m = a.length;
  const n = b.length;
  if (m === 0 || n === 0) return 0;

  let prev = new Int32Array(n + 1);
  let curr = new Int32Array(n + 1);

  for (let i = 1; i <= m; i++) {
    const ai = a[i - 1];
    curr[0] = 0;
    for (let j = 1; j <= n; j++) {
      if (ai === b[j - 1]) {
        curr[j] = prev[j - 1] + 1;
      } else {
        const up = prev[j];
        const left = curr[j - 1];
        curr[j] = up >= left ? up : left;
      }
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  return prev[n];
}

/**
 * Scores spoken STT transcript fidelity against expected scripted dialogue lines.
 * - >= 0.85: 'pass'
 * - 0.65..0.85: 'warn'
 * - < 0.65: 'fail'
 * - empty expectedLines: 'not_checked'
 */
export function scoreScriptFidelity(expectedLines: string[], transcribedText: string): ScriptFidelityResult {
  const expectedText = expectedLines.map((l) => l.trim()).filter(Boolean).join(' ');
  const expectedTokens = tokenizeWords(expectedText);
  const actualTokens = tokenizeWords(transcribedText);

  if (expectedTokens.length === 0) {
    return {
      status: 'not_checked',
      expectedText,
      transcribedText: transcribedText.trim(),
      expectedWordCount: 0,
      transcribedWordCount: actualTokens.length,
      matchedWordCount: 0,
      lcsMatchCount: 0,
      wordRecall: 0,
      orderedMatchRatio: 0,
      fidelityScore: 0,
      missingWords: [],
    };
  }

  const remainingCounts = new Map<string, number>();
  for (const tok of actualTokens) {
    remainingCounts.set(tok, (remainingCounts.get(tok) ?? 0) + 1);
  }

  let matchedWordCount = 0;
  const missingWords: string[] = [];
  for (const tok of expectedTokens) {
    const avail = remainingCounts.get(tok) ?? 0;
    if (avail > 0) {
      matchedWordCount++;
      remainingCounts.set(tok, avail - 1);
    } else {
      missingWords.push(tok);
    }
  }

  const lcsMatchCount = computeLcsLength(expectedTokens, actualTokens);
  const wordRecall = roundUnit(matchedWordCount / expectedTokens.length);
  const orderedMatchRatio = roundUnit(lcsMatchCount / expectedTokens.length);
  const fidelityScore = roundUnit(0.5 * wordRecall + 0.5 * orderedMatchRatio);

  const status: ScriptFidelityResult['status'] =
    fidelityScore >= 0.85 ? 'pass' : fidelityScore >= 0.65 ? 'warn' : 'fail';

  return {
    status,
    expectedText,
    transcribedText: transcribedText.trim(),
    expectedWordCount: expectedTokens.length,
    transcribedWordCount: actualTokens.length,
    matchedWordCount,
    lcsMatchCount,
    wordRecall,
    orderedMatchRatio,
    fidelityScore,
    missingWords,
  };
}

/**
 * Compares visual exposure (IRE), saturation, UV chroma cast, and Sobel edge density
 * between a rendered V2V take frame and the Episode Master 2D Style Keyframe.
 * - driftScore: 0..100 (0 = identical, > 35 = warn, > 60 = fail)
 */
export function scoreStyleDrift(takeStats: StyleFingerprint, refStats: StyleFingerprint): StyleDriftResult {
  const ireDelta = roundMetric(takeStats.avgIre - refStats.avgIre);
  const satDelta = roundMetric(takeStats.satAvg - refStats.satAvg);
  const uDelta = roundMetric(takeStats.uAvg - refStats.uAvg);
  const vDelta = roundMetric(takeStats.vAvg - refStats.vAvg);
  const chromaDelta = roundMetric(Math.hypot(takeStats.uAvg - refStats.uAvg, takeStats.vAvg - refStats.vAvg));

  let edgeRatio: number;
  if (refStats.edgeDensity > 0.05) {
    edgeRatio = roundMetric(takeStats.edgeDensity / refStats.edgeDensity);
  } else if (takeStats.edgeDensity <= 0.05) {
    edgeRatio = 1;
  } else {
    edgeRatio = roundMetric(Math.min(10, takeStats.edgeDensity / 0.05));
  }

  const irePenalty = Math.min(35, Math.max(0, Math.abs(ireDelta) - 3) * 1.4);
  const satPenalty = Math.min(20, Math.max(0, Math.abs(satDelta) - 4) * 0.8);
  const chromaPenalty = Math.min(20, Math.max(0, chromaDelta - 3) * 1.0);
  let edgePenalty = 0;
  if (edgeRatio < 0.85) {
    edgePenalty = Math.min(40, (0.85 - edgeRatio) * 80);
  } else if (edgeRatio > 1.35) {
    edgePenalty = Math.min(30, (edgeRatio - 1.35) * 35);
  }

  const driftScore = roundMetric(Math.min(100, irePenalty + satPenalty + chromaPenalty + edgePenalty));
  const status: StyleDriftResult['status'] = driftScore > 60 ? 'fail' : driftScore > 35 ? 'warn' : 'pass';

  const reasons: string[] = [];
  if (Math.abs(ireDelta) >= 8) {
    reasons.push(
      ireDelta > 0
        ? `Exposure +${ireDelta.toFixed(1)} IRE brighter than Master Style Keyframe`
        : `Exposure ${ireDelta.toFixed(1)} IRE darker than Master Style Keyframe`
    );
  }
  if (Math.abs(satDelta) >= 10) {
    reasons.push(
      satDelta > 0
        ? `Saturation +${satDelta.toFixed(1)} more vivid than Master Style Keyframe`
        : `Saturation ${satDelta.toFixed(1)} more washed-out than Master Style Keyframe`
    );
  }
  if (chromaDelta >= 8) {
    reasons.push(
      `Color cast shifted ${chromaDelta.toFixed(1)} UV units from Master Style Keyframe (ΔU ${uDelta >= 0 ? '+' : ''}${uDelta.toFixed(1)}, ΔV ${vDelta >= 0 ? '+' : ''}${vDelta.toFixed(1)})`
    );
  }
  if (edgeRatio < 0.72) {
    reasons.push(`Edge crispness ${edgeRatio.toFixed(2)}x of 2D Master Keyframe — likely 3D CG shading drift`);
  } else if (edgeRatio > 1.5) {
    reasons.push(`Edge density ${edgeRatio.toFixed(2)}x of 2D Master Keyframe — excessive noise or over-sharpening`);
  }

  return {
    status,
    driftScore,
    ireDelta,
    satDelta,
    uDelta,
    vDelta,
    chromaDelta,
    edgeRatio,
    takeFingerprint: {
      avgIre: roundMetric(takeStats.avgIre),
      satAvg: roundMetric(takeStats.satAvg),
      uAvg: roundMetric(takeStats.uAvg),
      vAvg: roundMetric(takeStats.vAvg),
      edgeDensity: roundMetric(takeStats.edgeDensity),
    },
    refFingerprint: {
      avgIre: roundMetric(refStats.avgIre),
      satAvg: roundMetric(refStats.satAvg),
      uAvg: roundMetric(refStats.uAvg),
      vAvg: roundMetric(refStats.vAvg),
      edgeDensity: roundMetric(refStats.edgeDensity),
    },
    reasons,
  };
}

function parseSignalstatsFirstFrame(text: string): Record<string, number> {
  const stats: Record<string, number> = {};
  let sawFrame = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('frame:')) {
      if (sawFrame && Object.keys(stats).length > 0) break;
      sawFrame = true;
      continue;
    }
    const match = /^lavfi\.signalstats\.([A-Z0-9]+)=([-\d.]+)$/.exec(line);
    if (match) {
      const val = Number(match[2]);
      if (Number.isFinite(val)) stats[match[1]] = val;
    }
  }
  return stats;
}

async function runSingleFrameFilterStats(
  absPath: string,
  vf: string,
  atSec?: number
): Promise<Record<string, number>> {
  if (atSec !== undefined && atSec > 0) {
    const fastArgs = [
      '-hide_banner',
      '-v',
      'error',
      '-nostdin',
      '-ss',
      atSec.toFixed(4),
      '-i',
      absPath,
      '-frames:v',
      '1',
      '-vf',
      vf,
      '-f',
      'null',
      '-',
    ];
    const fastOut = await execFileAsync('ffmpeg', fastArgs, { windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
    const parsedFast = parseSignalstatsFirstFrame(fastOut.stdout);
    if (parsedFast.YAVG !== undefined) return parsedFast;

    const fallbackSec = Math.max(0, atSec - 0.08);
    const accArgs = [
      '-hide_banner',
      '-v',
      'error',
      '-nostdin',
      '-i',
      absPath,
      '-ss',
      fallbackSec.toFixed(4),
      '-frames:v',
      '1',
      '-vf',
      vf,
      '-f',
      'null',
      '-',
    ];
    const accOut = await execFileAsync('ffmpeg', accArgs, { windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
    const parsedAcc = parseSignalstatsFirstFrame(accOut.stdout);
    if (parsedAcc.YAVG === undefined) {
      throw new Error(`Could not measure FFmpeg signalstats at ${atSec.toFixed(4)}s.`);
    }
    return parsedAcc;
  }

  const directArgs = [
    '-hide_banner',
    '-v',
    'error',
    '-nostdin',
    '-i',
    absPath,
    '-frames:v',
    '1',
    '-vf',
    vf,
    '-f',
    'null',
    '-',
  ];
  const out = await execFileAsync('ffmpeg', directArgs, { windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  const parsed = parseSignalstatsFirstFrame(out.stdout);
  if (parsed.YAVG === undefined) {
    throw new Error('Could not measure FFmpeg signalstats for style fingerprint.');
  }
  return parsed;
}

/**
 * Extracts a resolution-normalized style fingerprint (`avgIre`, `satAvg`, `uAvg`, `vAvg`, `edgeDensity`)
 * at uniform 0.01 precision from either a still Master Style Keyframe image (PNG/JPG) or a video timestamp.
 */
export async function measureImageStyleFingerprint(filePath: string, atSec?: number): Promise<StyleFingerprint> {
  const absPath = studioMediaPath(filePath, 'Style reference media');
  const baseVf = 'scale=640:-2:flags=lanczos,format=yuv444p,signalstats,metadata=print:file=-';
  const sobelVf = 'scale=640:-2:flags=lanczos,format=yuv444p,sobel=planes=1,signalstats,metadata=print:file=-';

  const [baseStats, sobelStats] = await Promise.all([
    runSingleFrameFilterStats(absPath, baseVf, atSec),
    runSingleFrameFilterStats(absPath, sobelVf, atSec),
  ]);

  return {
    avgIre: lumaToIre(baseStats.YAVG ?? 0),
    satAvg: roundMetric(baseStats.SATAVG ?? 0),
    uAvg: roundMetric(baseStats.UAVG ?? 128),
    vAvg: roundMetric(baseStats.VAVG ?? 128),
    edgeDensity: roundMetric(sobelStats.YAVG ?? 0),
  };
}

/**
 * Automated Post-V2V Render QA Gate:
 * Objectively audits a fresh V2V clip for continuity (cuts, black frames, dead AI freeze tails),
 * broadcast video scopes, EBU R128 audio loudness / clipping, optional Master Style Keyframe drift,
 * and optional STT dialogue script fidelity.
 */
export async function auditV2vTake(db: DatabaseSync, rawInput: AuditV2vTakeInput): Promise<AuditV2vTakeResult> {
  const parsed = auditV2vTakeInput.parse(rawInput);
  const relPath = normalizeMediaKey(parsed.path);
  const done = log.time('qa.audit_v2v_take', {
    path: relPath,
    hasExpectedDialogue: Boolean(parsed.expectedDialogue?.length),
    hasMasterStyleKeyframe: Boolean(parsed.masterStyleKeyframePath),
    runSttIfMissing: parsed.runSttIfMissing,
  });

  const absPath = await sourcePath(relPath, 'video');
  const fileStat = await fs.stat(absPath);
  const probe = await probeMedia(absPath, 'video');

  let refRelPath: string | null = null;
  let absRefPath: string | null = null;
  if (parsed.masterStyleKeyframePath) {
    refRelPath = normalizeMediaKey(parsed.masterStyleKeyframePath);
    absRefPath = await sourcePath(refRelPath, 'image');
  }

  // Run independent FFmpeg analysis passes in parallel
  const [cutsRes, scopesRes, loudnessRes] = await Promise.all([
    detectVideoCuts({ path: relPath }),
    analyzeVideoScopes({ path: relPath }),
    probe.audio
      ? measureLoudnessFile(absPath)
      : Promise.resolve({
          sampleRateHz: AUDIO_SAMPLE_RATE_HZ,
          integratedLufs: null,
          truePeakDbtp: null,
          loudnessRangeLu: null,
          gainAdvice: null,
        }),
  ]);

  // Optional Master Style Keyframe drift comparison (sampled at scopes midpoint)
  let styleDrift: AuditV2vTakeResult['styleDrift'] = null;
  if (absRefPath && refRelPath) {
    const [refFingerprint, takeFingerprint] = await Promise.all([
      measureImageStyleFingerprint(absRefPath),
      measureImageStyleFingerprint(absPath, scopesRes.atSec),
    ]);
    const drift = scoreStyleDrift(takeFingerprint, refFingerprint);
    styleDrift = {
      ...drift,
      masterStyleKeyframePath: refRelPath,
      sampledAtSec: scopesRes.atSec,
    };
  }

  // Cached STT transcript lookup (and optional live STT if requested)
  let transcript = getCachedMediaTranscript(db, relPath, {
    size: fileStat.size,
    mtimeMs: fileStat.mtimeMs,
  });
  let transcriptCached = Boolean(transcript);
  let sttError: string | undefined;

  if (!transcript && parsed.runSttIfMissing && probe.audio) {
    try {
      const sttRes = await transcribeMedia(db, { path: relPath });
      transcript = sttRes.transcript;
      transcriptCached = sttRes.cached;
    } catch (err) {
      sttError = err instanceof Error ? err.message : String(err);
      log.warn('qa.stt_failed', { path: relPath, error: sttError });
    }
  }

  const expectedLines = parsed.expectedDialogue ?? [];
  const rawScriptFidelity =
    expectedLines.length > 0 && transcript
      ? scoreScriptFidelity(expectedLines, transcript.fullText)
      : scoreScriptFidelity([], transcript?.fullText ?? '');

  // Continuity metrics
  const endToleranceSec = Math.max(0.15, 2 / Math.max(1, cutsRes.fps));
  const totalBlackSec = roundSec(cutsRes.blackSpans.reduce((sum, s) => sum + s.durationSeconds, 0));
  const totalFreezeSec = roundSec(cutsRes.freezeSpans.reduce((sum, s) => sum + s.durationSeconds, 0));
  const trailingFreeze = cutsRes.freezeSpans.find(
    (span) => cutsRes.durationSeconds - span.endSeconds <= endToleranceSec
  );
  const trailingFreezeTailSec = trailingFreeze ? roundSec(trailingFreeze.durationSeconds) : 0;
  const midClipFreezes = cutsRes.freezeSpans.filter(
    (span) => span !== trailingFreeze && span.durationSeconds >= 1.0
  );
  const leadingBlack = cutsRes.blackSpans.find((span) => span.startSeconds <= 0.08);
  const trailingBlack = cutsRes.blackSpans.find(
    (span) => cutsRes.durationSeconds - span.endSeconds <= endToleranceSec
  );

  // Compute safeTrimSuggestion (trim leading/trailing black and trailing dead freeze while respecting STT speech)
  let trimStart = 0;
  let trimEnd = cutsRes.durationSeconds;
  const trimReasons: string[] = [];

  if (leadingBlack && leadingBlack.endSeconds < cutsRes.durationSeconds * 0.5) {
    trimStart = Math.max(trimStart, leadingBlack.endSeconds);
    trimReasons.push(`trimmed ${leadingBlack.durationSeconds.toFixed(2)}s leading black`);
  }
  if (trailingBlack && trailingBlack.startSeconds > trimStart + 0.1) {
    trimEnd = Math.min(trimEnd, trailingBlack.startSeconds);
    trimReasons.push(`trimmed ${trailingBlack.durationSeconds.toFixed(2)}s trailing black`);
  }
  if (trailingFreeze && trailingFreezeTailSec > parsed.maxFreezeTailSec) {
    const holdMargin = Math.min(0.25, parsed.maxFreezeTailSec / 2);
    const candidateEnd = Math.min(cutsRes.durationSeconds, trailingFreeze.startSeconds + holdMargin);
    if (candidateEnd > trimStart + 0.1 && candidateEnd < trimEnd) {
      trimEnd = candidateEnd;
      trimReasons.push(`trimmed dead freeze tail after ${trailingFreeze.startSeconds.toFixed(2)}s`);
    }
  }

  let speechProtected = false;
  if (transcript) {
    const spokenWords = transcript.words.filter((w) => w.kind === 'word' && w.text.trim().length > 0);
    if (spokenWords.length > 0) {
      const speechPadSec = 0.15;
      const firstSpeechStart = Math.min(...spokenWords.map((w) => w.start));
      const lastSpeechEnd = Math.max(...spokenWords.map((w) => w.end));
      const safeSpeechStart = Math.max(0, firstSpeechStart - speechPadSec);
      const safeSpeechEnd = Math.min(cutsRes.durationSeconds, lastSpeechEnd + speechPadSec);

      if (trimStart > safeSpeechStart) {
        trimStart = safeSpeechStart;
        speechProtected = true;
        trimReasons.push(`clamped head trim to ${safeSpeechStart.toFixed(2)}s to protect opening speech`);
      }
      if (trimEnd < safeSpeechEnd) {
        trimEnd = safeSpeechEnd;
        speechProtected = true;
        trimReasons.push(`extended tail trim to ${safeSpeechEnd.toFixed(2)}s to protect closing speech`);
      }
    }
  }

  trimStart = roundSec(Math.max(0, Math.min(trimStart, cutsRes.durationSeconds)));
  trimEnd = roundSec(Math.max(trimStart, Math.min(trimEnd, cutsRes.durationSeconds)));
  if (trimEnd <= trimStart) {
    trimStart = 0;
    trimEnd = roundSec(cutsRes.durationSeconds);
  }

  const safeTrimSuggestion: SafeTrimSuggestion = {
    start: trimStart,
    end: trimEnd,
    trimmedHeadSec: roundSec(trimStart),
    trimmedTailSec: roundSec(Math.max(0, cutsRes.durationSeconds - trimEnd)),
    speechProtected,
    reason:
      trimReasons.length > 0
        ? trimReasons.join('; ')
        : 'Full clip bounds are clean; no trim adjustment required.',
  };

  // Assemble prioritized QA issues & calculate overallScore (0..100)
  const issues: QaIssue[] = [];
  let score = 100;

  // 1. Continuity issues
  if (cutsRes.blackSpans.length > 0) {
    const severeBlack = totalBlackSec >= 0.25 || cutsRes.blackSpans.some((b) => b.durationSeconds >= 0.25);
    issues.push({
      category: 'continuity',
      severity: severeBlack ? 'error' : 'warn',
      message: `Detected ${cutsRes.blackSpans.length} black span(s) totaling ${totalBlackSec.toFixed(2)}s.`,
      fixHint: 'Trim black head/tail frames using safeTrimSuggestion or re-render if black frames occur mid-shot.',
    });
    score -= Math.min(30, totalBlackSec * 40 + (severeBlack ? 10 : 4));
  }

  if (trailingFreezeTailSec > parsed.maxFreezeTailSec) {
    const severeFreeze =
      trailingFreezeTailSec > parsed.maxFreezeTailSec * 2 ||
      trailingFreezeTailSec > cutsRes.durationSeconds * 0.5;
    issues.push({
      category: 'continuity',
      severity: severeFreeze ? 'error' : 'warn',
      message: `Dead trailing freeze tail of ${trailingFreezeTailSec.toFixed(2)}s exceeds limit (${parsed.maxFreezeTailSec.toFixed(2)}s).`,
      fixHint: `Trim clip Out to ${safeTrimSuggestion.end.toFixed(2)}s (respecting speech bounds) before placing in sequence.`,
    });
    score -= Math.min(25, (trailingFreezeTailSec - parsed.maxFreezeTailSec) * 12 + 8);
  }

  if (midClipFreezes.length > 0) {
    const longest = Math.max(...midClipFreezes.map((f) => f.durationSeconds));
    issues.push({
      category: 'continuity',
      severity: 'warn',
      message: `Detected ${midClipFreezes.length} mid-clip frozen span(s) (longest ${longest.toFixed(2)}s).`,
      fixHint: 'Inspect frozen frames with inspect_video_frames; consider cutting around the stall or re-rendering.',
    });
    score -= Math.min(15, midClipFreezes.length * 7);
  }

  if (cutsRes.cuts.length > 0) {
    issues.push({
      category: 'continuity',
      severity: 'warn',
      message: `Detected ${cutsRes.cuts.length} internal hard cut(s) (${cutsRes.shots.length} shots) inside a single V2V take.`,
      fixHint: 'Verify whether the cut is intentional or split the take at the detected cut timestamps.',
    });
    score -= Math.min(15, cutsRes.cuts.length * 5);
  }

  // 2. Broadcast video scope issues
  if (scopesRes.luma.clippedWhitePct > 2) {
    issues.push({
      category: 'video_scopes',
      severity: scopesRes.luma.clippedWhitePct > 10 ? 'error' : 'warn',
      message: `Clipped highlights: ${scopesRes.luma.clippedWhitePct}% of pixels exceed 240 luma (max ${scopesRes.luma.maxIre} IRE).`,
      fixHint: 'Lower exposure/highlights or re-render with less bright lighting prompt to recover highlight detail.',
    });
    score -= Math.min(20, (scopesRes.luma.clippedWhitePct - 2) * 1.5 + 4);
  }

  if (scopesRes.luma.crushedBlackPct > 15) {
    issues.push({
      category: 'video_scopes',
      severity: scopesRes.luma.crushedBlackPct > 40 ? 'error' : 'warn',
      message: `Crushed blacks: ${scopesRes.luma.crushedBlackPct}% of pixels fall below 16 luma (min ${scopesRes.luma.minIre} IRE).`,
      fixHint: 'Lift shadows or check studio-swing black level to prevent crushed shadow detail.',
    });
    score -= Math.min(20, (scopesRes.luma.crushedBlackPct - 15) * 0.5 + 4);
  }

  if (scopesRes.luma.avg < 18) {
    issues.push({
      category: 'video_scopes',
      severity: 'error',
      message: `Midpoint frame is near-black (avg luma ${scopesRes.luma.avg}, ${scopesRes.luma.avgIre} IRE).`,
      fixHint: 'Inspect frames with inspect_video_frames; this take likely failed to render usable imagery.',
    });
    score -= 25;
  }

  // 3. EBU R128 Audio loudness issues
  if (!probe.audio) {
    const missingForDialogue = expectedLines.length > 0;
    issues.push({
      category: 'loudness',
      severity: missingForDialogue ? 'error' : 'warn',
      message: missingForDialogue
        ? 'Expected scripted dialogue was provided, but this V2V take has no audio track.'
        : 'V2V take has no audio track.',
      fixHint: missingForDialogue
        ? 'Re-render with audio synthesis enabled or attach a dialogue audio cue.'
        : 'Confirm whether silent video is expected; otherwise add SFX/dialogue audio stems.',
    });
    score -= missingForDialogue ? 35 : 8;
  } else {
    const lufs = loudnessRes.integratedLufs;
    const peak = loudnessRes.truePeakDbtp;
    if (lufs === null || lufs < parsed.minLufs) {
      const plungeDepth = lufs === null ? 40 : parsed.minLufs - lufs;
      const severePlunge = lufs === null || plungeDepth >= 8;
      issues.push({
        category: 'loudness',
        severity: severePlunge ? 'error' : 'warn',
        message:
          lufs === null
            ? `Dead-silence audio track detected (below -70 LUFS; floor is ${parsed.minLufs} LUFS).`
            : `Audio loudness plunge: integrated loudness ${lufs} LUFS is below minimum floor (${parsed.minLufs} LUFS).`,
        fixHint:
          'Verify V2V audio synthesis or normalize/replace the dialogue stem toward -16..-14 LUFS before entering the cut.',
      });
      score -= Math.min(35, plungeDepth * 2 + 8);
    }
    if (peak !== null && peak > parsed.maxTruePeakDbtp) {
      const severeClip = peak > 0;
      issues.push({
        category: 'loudness',
        severity: severeClip ? 'error' : 'warn',
        message: `Audio true peak ${peak} dBTP exceeds ceiling (${parsed.maxTruePeakDbtp} dBTP).`,
        fixHint: `Apply a true-peak limiter (<= ${parsed.maxTruePeakDbtp} dBTP) or attenuate clip gain before mastering.`,
      });
      score -= Math.min(25, (peak - parsed.maxTruePeakDbtp) * 15 + 8);
    }
  }

  // 4. Master Style Keyframe drift issues
  if (styleDrift) {
    if (styleDrift.status === 'fail' || styleDrift.status === 'warn') {
      const detail = styleDrift.reasons.length > 0 ? styleDrift.reasons.join('; ') : `drift score ${styleDrift.driftScore}/100`;
      issues.push({
        category: 'style_drift',
        severity: styleDrift.status === 'fail' ? 'error' : 'warn',
        message: `Visual style drift (${styleDrift.driftScore}/100 vs Master Style Keyframe): ${detail}.`,
        fixHint:
          styleDrift.status === 'fail'
            ? 'Re-render V2V take with stronger Master 2D Style Keyframe anchoring and explicit 2D cel-ink prompt constraints.'
            : 'Check exposure/color balance against the Master Style Keyframe or apply corrective grading.',
      });
    }
    if (styleDrift.driftScore > 20) {
      score -= Math.min(40, (styleDrift.driftScore - 20) * 0.65);
    }
  }

  // 5. STT script fidelity issues
  if (expectedLines.length > 0) {
    if (!transcript) {
      issues.push({
        category: 'script',
        severity: 'warn',
        message: sttError
          ? `Could not run STT script check: ${sttError}`
          : 'Expected dialogue lines provided, but no cached STT transcript exists for this take.',
        fixHint: 'Run audit_v2v_take with runSttIfMissing: true (with FAL_KEY or OPENAI_API_KEY configured) or call transcribe_media first.',
      });
      score -= 10;
    } else if (rawScriptFidelity.status === 'fail' || rawScriptFidelity.status === 'warn') {
      const missingPreview = rawScriptFidelity.missingWords.slice(0, 8).join(', ');
      issues.push({
        category: 'script',
        severity: rawScriptFidelity.status === 'fail' ? 'error' : 'warn',
        message: `Script fidelity ${(rawScriptFidelity.fidelityScore * 100).toFixed(1)}% (word recall ${(rawScriptFidelity.wordRecall * 100).toFixed(1)}%, ordered ${(rawScriptFidelity.orderedMatchRatio * 100).toFixed(1)}%)${missingPreview ? `; missing: ${missingPreview}` : ''}.`,
        fixHint:
          rawScriptFidelity.status === 'fail'
            ? 'Reject take or re-generate dialogue audio — spoken words diverge significantly from the script.'
            : 'Inspect transcribed dialogue against the script; minor dropped or mispronounced words detected.',
      });
    }
    if (transcript && rawScriptFidelity.fidelityScore < 0.95) {
      score -= Math.min(45, (0.95 - rawScriptFidelity.fidelityScore) * 75);
    }
  }

  // Prioritize errors above warnings
  issues.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1));

  const overallScore = roundMetric(Math.max(0, Math.min(100, score)));
  const hasError = issues.some((i) => i.severity === 'error');
  const hasWarn = issues.some((i) => i.severity === 'warn');
  const verdict: AuditV2vTakeResult['verdict'] =
    hasError || overallScore < 60 ? 'reject' : hasWarn || overallScore < 85 ? 'warn' : 'pass';

  const precision = buildPrecisionMeta({
    timeResolutionMs: cutsRes.fps > 0 ? 1000 / cutsRes.fps : 0.1,
    sampleRateHz: AUDIO_SAMPLE_RATE_HZ,
    codecDelayMs: 0,
    fps: cutsRes.fps,
    amplitudePrecisionDb: 0.01,
    lumaIrePrecision: 0.01,
    uncertaintyNote: `Frame-exact FFmpeg cuts/scopes at ${cutsRes.fps} fps (${(1000 / Math.max(1, cutsRes.fps)).toFixed(2)} ms/frame), studio-swing IRE (0.01 IRE), Sobel 8-bit edge density (0.01), EBU R128 loudness at ${AUDIO_SAMPLE_RATE_HZ} Hz (0.01 dB/LU), and lossless ${STT_PCM_SAMPLE_RATE_HZ} Hz PCM STT word alignment.`,
  });

  done({
    path: relPath,
    verdict,
    overallScore,
    issueCount: issues.length,
    errorCount: issues.filter((i) => i.severity === 'error').length,
    integratedLufs: loudnessRes.integratedLufs,
    styleDriftScore: styleDrift?.driftScore ?? null,
    scriptFidelityStatus: rawScriptFidelity.status,
  });

  return {
    path: relPath,
    verdict,
    overallScore,
    issues,
    safeTrimSuggestion,
    videoCuts: {
      width: cutsRes.width,
      height: cutsRes.height,
      fps: cutsRes.fps,
      durationSeconds: cutsRes.durationSeconds,
      frameCount: cutsRes.frameCount,
      shotCount: cutsRes.shots.length,
      cutCount: cutsRes.cuts.length,
      blackSpans: cutsRes.blackSpans,
      freezeSpans: cutsRes.freezeSpans,
      totalBlackSec,
      totalFreezeSec,
      trailingFreezeTailSec,
    },
    videoScopes: {
      atSec: scopesRes.atSec,
      frameNumber: scopesRes.frameNumber,
      luma: scopesRes.luma,
      saturation: scopesRes.saturation,
      chroma: scopesRes.chroma,
      warnings: scopesRes.warnings,
    },
    loudness: {
      hasAudio: probe.audio,
      sampleRateHz: loudnessRes.sampleRateHz,
      integratedLufs: loudnessRes.integratedLufs !== null ? roundDb(loudnessRes.integratedLufs) : null,
      truePeakDbtp: loudnessRes.truePeakDbtp !== null ? roundDb(loudnessRes.truePeakDbtp) : null,
      loudnessRangeLu: loudnessRes.loudnessRangeLu !== null ? roundDb(loudnessRes.loudnessRangeLu) : null,
      minLufsThreshold: roundDb(parsed.minLufs),
      maxTruePeakThresholdDbtp: roundDb(parsed.maxTruePeakDbtp),
    },
    styleDrift,
    scriptFidelity: {
      ...rawScriptFidelity,
      transcriptAvailable: Boolean(transcript),
      transcriptCached,
      transcriptProvider: transcript?.provider ?? null,
      ...(sttError ? { sttError } : {}),
    },
    precision,
  };
}
