import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  AUDIO_SAMPLE_RATE_HZ,
  buildPrecisionMeta,
  roundDb,
  roundSec,
  type ToolPrecisionMeta,
} from './audioPrecision';
import { inspectContainerTracks } from './containerTracks';
import { measureLoudnessFile } from './episodeLoudness';
import { createLogger } from './logger';
import { loadCut } from './sequence';
import { sourcePath } from './sequenceMedia';
import { auditSequenceWithCachedTranscripts } from './transcript';
import {
  analyzeVideoScopes,
  detectVideoCuts,
  roundMetric,
  type DetectedVideoSpan,
} from './videoScopes';

const log = createLogger('master-qc-gate');

export const preflightEpisodeMasterInput = z.object({
  path: z.string().min(1).describe('Studio-relative exported video path (e.g. exports/sequences/...mp4).'),
  cutId: z.string().uuid().optional().describe('Optional sequence cutId to cross-check cached STT dialogue cut guard.'),
  targetLufs: z
    .number()
    .min(-30)
    .max(-8)
    .default(-16)
    .describe('Broadcast/streaming integrated loudness target in LUFS (default -16).'),
  lufsToleranceLu: z
    .number()
    .min(0.2)
    .max(6)
    .default(1.5)
    .describe('Allowed ±LU deviation from targetLufs (default 1.5 LU).'),
  maxTruePeakDbtp: z
    .number()
    .min(-6)
    .max(0)
    .default(-0.9)
    .describe('Maximum true peak ceiling in dBTP (default -0.9 dBTP).'),
  maxLraLu: z
    .number()
    .min(2)
    .max(25)
    .default(11)
    .describe('Maximum loudness range LRA in LU (default 11 LU).'),
  sampleCount: z
    .number()
    .int()
    .min(3)
    .max(12)
    .default(5)
    .describe('Number of evenly spaced frames (across 8%..92% of runtime) to inspect with broadcast video scopes.'),
  maxClippedWhitePct: z
    .number()
    .min(0)
    .max(50)
    .default(3.0)
    .describe('Warn/fail threshold for pixels >240 luma (default 3.0%).'),
  maxCrushedBlackPct: z
    .number()
    .min(0)
    .max(80)
    .default(25.0)
    .describe('Warn threshold for pixels <16 luma on interior frames (default 25.0%).'),
  requireChapters: z
    .boolean()
    .default(false)
    .describe('Fail QC if the MP4 container has 0 embedded chapter markers.'),
  requireSoftSubtitles: z
    .boolean()
    .default(false)
    .describe('Fail QC if the MP4 container has 0 native soft-subtitle streams.'),
  checkContinuity: z
    .boolean()
    .default(false)
    .describe('When true, also runs full-file detectVideoCuts to flag long black or frozen spans.'),
});

export type PreflightEpisodeMasterInput = z.input<typeof preflightEpisodeMasterInput>;

export interface MasterQcCheck {
  id: string;
  name: string;
  status: 'pass' | 'warn' | 'fail';
  measured: string | number | boolean | null;
  target: string;
  detail: string;
}

export type MasterQcStatus = 'PASS' | 'PASS_WITH_WARNINGS' | 'FAIL';

export interface MasterQcScopeSample {
  index: number;
  atSec: number;
  frameNumber: number;
  avgIre: number;
  minIre: number;
  maxIre: number;
  saturationAvg: number;
  clippedWhitePct: number;
  crushedBlackPct: number;
  warnings: string[];
}

export interface MasterQcContinuitySummary {
  cutCount: number;
  blackSpanCount: number;
  freezeSpanCount: number;
  longestInteriorBlackSec: number;
  longestFreezeSec: number;
  blackSpans: DetectedVideoSpan[];
  freezeSpans: DetectedVideoSpan[];
}

export interface MasterQcDialogueSummary {
  cutId: string;
  revision: number;
  dialogueSafetyPass: boolean;
  totalItems: number;
  transcribedItems: number;
  untranscribedItems: number;
  clippedItems: number;
  tightItems: number;
  totalClippedWords: number;
}

export interface MasterQcResult {
  status: MasterQcStatus;
  broadcastReady: boolean;
  summary: string;
  counts: {
    total: number;
    pass: number;
    warn: number;
    fail: number;
  };
  media: {
    path: string;
    container: string;
    title: string | null;
    durationSeconds: number;
    fps: number;
    width: number;
    height: number;
    frameCount: number;
    pixelFormat: string;
    colorSpace: string;
  };
  audio: {
    hasAudio: boolean;
    sampleRateHz: number;
    integratedLufs: number | null;
    truePeakDbtp: number | null;
    loudnessRangeLu: number | null;
    gainAdvice: {
      targetLufs: number;
      ceilingDbtp: number;
      gainDb: number;
      peakLimited: boolean;
      predictedLufs: number;
      predictedPeakDbtp: number;
    } | null;
  };
  videoScopes: {
    sampleCount: number;
    maxClippedWhitePct: number;
    maxCrushedBlackPct: number;
    minAvgIre: number;
    maxAvgIre: number;
    ireSpread: number;
  };
  checks: MasterQcCheck[];
  scopeSamples: MasterQcScopeSample[];
  chapters: Awaited<ReturnType<typeof inspectContainerTracks>>['chapters'];
  subtitleStreams: Awaited<ReturnType<typeof inspectContainerTracks>>['subtitleStreams'];
  continuity: MasterQcContinuitySummary | null;
  dialogueAudit: MasterQcDialogueSummary | null;
  precision: ToolPrecisionMeta;
}

function buildInteriorTimestamps(durationSeconds: number, sampleCount: number): number[] {
  const safeMax = Math.max(0, durationSeconds - 0.01);
  if (sampleCount <= 1) {
    return [roundSec(Math.min(safeMax, durationSeconds * 0.5))];
  }
  const timestamps: number[] = [];
  for (let i = 0; i < sampleCount; i++) {
    const frac = 0.08 + (0.84 * i) / (sampleCount - 1);
    const t = Math.max(0, Math.min(safeMax, durationSeconds * frac));
    timestamps.push(roundSec(t));
  }
  return timestamps;
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, () => next())
  );
  return results;
}

function interiorOverlapSec(span: DetectedVideoSpan, interiorStart: number, interiorEnd: number): number {
  const start = Math.max(span.startSeconds, interiorStart);
  const end = Math.min(span.endSeconds, interiorEnd);
  return roundSec(Math.max(0, end - start));
}

/**
 * End-to-end Broadcast Master QC Preflight Gate (`preflight_episode_master`).
 * Audits an exported episode MP4 across container metadata, EBU R128 loudness & true peak,
 * multi-point interior broadcast video scopes, optional cut/black/freeze continuity, and
 * optional cached STT dialogue cut guard, returning a single `PASS | PASS_WITH_WARNINGS | FAIL` scorecard.
 */
export async function preflightEpisodeMaster(
  db: DatabaseSync | null,
  rawInput: PreflightEpisodeMasterInput
): Promise<MasterQcResult> {
  const input = preflightEpisodeMasterInput.parse(rawInput);
  const done = log.time('master_qc.preflight', {
    path: input.path,
    cutId: input.cutId ?? null,
    sampleCount: input.sampleCount,
    requireChapters: input.requireChapters,
    requireSoftSubtitles: input.requireSoftSubtitles,
    checkContinuity: input.checkContinuity,
  });

  const absFile = await sourcePath(input.path);

  // 1. Inspect container tracks (format, duration, fps, chapters, soft subtitles)
  const container = await inspectContainerTracks({ path: input.path });
  if (!Number.isFinite(container.durationSeconds) || container.durationSeconds <= 0) {
    throw new Error(`Video has invalid duration (${container.durationSeconds}s): ${input.path}`);
  }

  // 2. EBU R128 loudness measurement at 48 kHz
  let hasAudio = true;
  let audioError: string | null = null;
  let loudness: Awaited<ReturnType<typeof measureLoudnessFile>> | null = null;
  try {
    loudness = await measureLoudnessFile(absFile, {
      targetLufs: input.targetLufs,
      ceilingDbtp: input.maxTruePeakDbtp,
    });
  } catch (err) {
    hasAudio = false;
    audioError = err instanceof Error ? err.message : String(err);
    log.warn('master_qc.loudness_unavailable', { path: input.path, error: audioError });
  }

  // 3. Multi-point broadcast video scopes across 8%..92% of runtime (skipping head/tail fade cards)
  const sampleTimestamps = buildInteriorTimestamps(container.durationSeconds, input.sampleCount);
  const rawScopes = await runWithConcurrency(sampleTimestamps, 3, (atSec) =>
    analyzeVideoScopes({ path: input.path, atSec, width: 640 })
  );

  const scopeSamples: MasterQcScopeSample[] = rawScopes.map((s, idx) => ({
    index: idx,
    atSec: s.atSec,
    frameNumber: s.frameNumber,
    avgIre: s.luma.avgIre,
    minIre: s.luma.minIre,
    maxIre: s.luma.maxIre,
    saturationAvg: s.saturation.avg,
    clippedWhitePct: s.luma.clippedWhitePct,
    crushedBlackPct: s.luma.crushedBlackPct,
    warnings: s.warnings,
  }));

  const firstScope = rawScopes[0];
  const maxClippedWhitePct = roundMetric(Math.max(...scopeSamples.map((s) => s.clippedWhitePct)));
  const maxCrushedBlackPct = roundMetric(Math.max(...scopeSamples.map((s) => s.crushedBlackPct)));
  const minAvgIre = roundMetric(Math.min(...scopeSamples.map((s) => s.avgIre)));
  const maxAvgIre = roundMetric(Math.max(...scopeSamples.map((s) => s.avgIre)));
  const ireSpread = roundMetric(maxAvgIre - minAvgIre);

  // 4. Optional full-file continuity check (black spans & frozen spans)
  let continuity: MasterQcContinuitySummary | null = null;
  if (input.checkContinuity) {
    const cutsRes = await detectVideoCuts({ path: input.path });
    const interiorStart = roundSec(container.durationSeconds * 0.08);
    const interiorEnd = roundSec(container.durationSeconds * 0.92);
    const longestInteriorBlackSec = cutsRes.blackSpans.reduce(
      (max, span) => Math.max(max, interiorOverlapSec(span, interiorStart, interiorEnd)),
      0
    );
    const longestFreezeSec = cutsRes.freezeSpans.reduce(
      (max, span) => Math.max(max, span.durationSeconds),
      0
    );
    continuity = {
      cutCount: cutsRes.cuts.length,
      blackSpanCount: cutsRes.blackSpans.length,
      freezeSpanCount: cutsRes.freezeSpans.length,
      longestInteriorBlackSec: roundSec(longestInteriorBlackSec),
      longestFreezeSec: roundSec(longestFreezeSec),
      blackSpans: cutsRes.blackSpans,
      freezeSpans: cutsRes.freezeSpans,
    };
  }

  // 5. Optional cached STT dialogue cut guard cross-check
  let dialogueAudit: MasterQcDialogueSummary | null = null;
  if (input.cutId && db) {
    const saved = loadCut(db, input.cutId);
    const { audit } = auditSequenceWithCachedTranscripts(db, saved.sequence);
    dialogueAudit = {
      cutId: input.cutId,
      revision: saved.revision,
      dialogueSafetyPass: audit.dialogueSafetyPass,
      totalItems: audit.summary.totalItems,
      transcribedItems: audit.summary.transcribedItems,
      untranscribedItems: audit.summary.untranscribedItems,
      clippedItems: audit.summary.clippedItems,
      tightItems: audit.summary.tightItems,
      totalClippedWords: audit.summary.totalClippedWords,
    };
  }

  // Evaluate structured QC checks
  const checks: MasterQcCheck[] = [];

  // 5a. Integrated loudness
  const integratedLufs = loudness?.integratedLufs ?? null;
  const targetLufsStr = `${roundDb(input.targetLufs)} ± ${roundDb(input.lufsToleranceLu)} LUFS`;
  if (!hasAudio || integratedLufs === null) {
    checks.push({
      id: 'loudness_integrated',
      name: 'Integrated Loudness (EBU R128)',
      status: 'fail',
      measured: null,
      target: targetLufsStr,
      detail: !hasAudio
        ? `Audio loudness measurement unavailable (${audioError ?? 'no audio stream'}).`
        : 'Audio track is silent (integrated loudness <= -70 LUFS).',
    });
  } else {
    const delta = roundDb(Math.abs(integratedLufs - input.targetLufs));
    const status: MasterQcCheck['status'] =
      delta <= input.lufsToleranceLu
        ? 'pass'
        : delta <= input.lufsToleranceLu * 2
          ? 'warn'
          : 'fail';
    checks.push({
      id: 'loudness_integrated',
      name: 'Integrated Loudness (EBU R128)',
      status,
      measured: integratedLufs,
      target: targetLufsStr,
      detail:
        status === 'pass'
          ? `Integrated loudness ${integratedLufs} LUFS is within ±${roundDb(input.lufsToleranceLu)} LU of ${roundDb(input.targetLufs)} LUFS (Δ ${delta} LU).`
          : `Integrated loudness ${integratedLufs} LUFS deviates by ${delta} LU from target ${roundDb(input.targetLufs)} LUFS (allowed ±${roundDb(input.lufsToleranceLu)} LU).`,
    });
  }

  // 5b. True peak ceiling
  const truePeakDbtp = loudness?.truePeakDbtp ?? null;
  const truePeakTarget = `<= ${roundDb(input.maxTruePeakDbtp)} dBTP`;
  if (!hasAudio) {
    checks.push({
      id: 'true_peak_ceiling',
      name: 'True Peak Ceiling',
      status: 'fail',
      measured: null,
      target: truePeakTarget,
      detail: 'No audio track available to verify true peak ceiling.',
    });
  } else if (truePeakDbtp === null) {
    checks.push({
      id: 'true_peak_ceiling',
      name: 'True Peak Ceiling',
      status: 'pass',
      measured: null,
      target: truePeakTarget,
      detail: 'True peak is -inf dBTP (silent signal; below ceiling).',
    });
  } else {
    const status: MasterQcCheck['status'] = truePeakDbtp > input.maxTruePeakDbtp ? 'fail' : 'pass';
    checks.push({
      id: 'true_peak_ceiling',
      name: 'True Peak Ceiling',
      status,
      measured: truePeakDbtp,
      target: truePeakTarget,
      detail:
        status === 'pass'
          ? `True peak ${truePeakDbtp} dBTP stays under ceiling ${roundDb(input.maxTruePeakDbtp)} dBTP.`
          : `True peak ${truePeakDbtp} dBTP exceeds ceiling ${roundDb(input.maxTruePeakDbtp)} dBTP by ${roundDb(truePeakDbtp - input.maxTruePeakDbtp)} dB.`,
    });
  }

  // 5c. Loudness range (LRA)
  const loudnessRangeLu = loudness?.loudnessRangeLu ?? null;
  const lraTarget = `<= ${roundDb(input.maxLraLu)} LU`;
  if (!hasAudio) {
    checks.push({
      id: 'loudness_range',
      name: 'Loudness Range (LRA)',
      status: 'warn',
      measured: null,
      target: lraTarget,
      detail: 'No audio track available to measure loudness range.',
    });
  } else if (loudnessRangeLu === null) {
    checks.push({
      id: 'loudness_range',
      name: 'Loudness Range (LRA)',
      status: 'pass',
      measured: null,
      target: lraTarget,
      detail: 'Loudness range is 0 / n/a (uniform or silent audio).',
    });
  } else {
    const status: MasterQcCheck['status'] = loudnessRangeLu > input.maxLraLu ? 'warn' : 'pass';
    checks.push({
      id: 'loudness_range',
      name: 'Loudness Range (LRA)',
      status,
      measured: loudnessRangeLu,
      target: lraTarget,
      detail:
        status === 'pass'
          ? `Loudness range ${loudnessRangeLu} LU is within broadcast dynamic limit (${roundDb(input.maxLraLu)} LU).`
          : `Loudness range ${loudnessRangeLu} LU exceeds ${roundDb(input.maxLraLu)} LU (dynamic swings may require gentle bus compression).`,
    });
  }

  // 5d. Video clipped whites (>240 luma)
  const clipFailThresh = roundMetric(input.maxClippedWhitePct * 2);
  const clipStatus: MasterQcCheck['status'] =
    maxClippedWhitePct > clipFailThresh
      ? 'fail'
      : maxClippedWhitePct > input.maxClippedWhitePct
        ? 'warn'
        : 'pass';
  checks.push({
    id: 'video_clipped_whites',
    name: 'Video Highlight Clipping (>240 Luma)',
    status: clipStatus,
    measured: maxClippedWhitePct,
    target: `<= ${roundMetric(input.maxClippedWhitePct)}% (fail > ${clipFailThresh}%)`,
    detail:
      clipStatus === 'pass'
        ? `Peak clipped whites ${maxClippedWhitePct}% across ${scopeSamples.length} interior frames (within ${roundMetric(input.maxClippedWhitePct)}%).`
        : `Peak clipped whites ${maxClippedWhitePct}% exceeds ${clipStatus === 'fail' ? `fail ceiling ${clipFailThresh}%` : `warn threshold ${roundMetric(input.maxClippedWhitePct)}%`}.`,
  });

  // 5e. Video crushed blacks (<16 luma)
  const crushStatus: MasterQcCheck['status'] =
    maxCrushedBlackPct > input.maxCrushedBlackPct ? 'warn' : 'pass';
  checks.push({
    id: 'video_crushed_blacks',
    name: 'Video Crushed Blacks (<16 Luma)',
    status: crushStatus,
    measured: maxCrushedBlackPct,
    target: `<= ${roundMetric(input.maxCrushedBlackPct)}%`,
    detail:
      crushStatus === 'pass'
        ? `Peak crushed blacks ${maxCrushedBlackPct}% across ${scopeSamples.length} interior frames (within ${roundMetric(input.maxCrushedBlackPct)}%).`
        : `Peak crushed blacks ${maxCrushedBlackPct}% exceeds ${roundMetric(input.maxCrushedBlackPct)}% on at least one interior frame.`,
  });

  // 5f. Container chapter markers
  const chapterCount = container.chapters.length;
  const chapterStatus: MasterQcCheck['status'] =
    input.requireChapters && chapterCount === 0 ? 'fail' : 'pass';
  checks.push({
    id: 'container_chapters',
    name: 'Container Chapter Markers',
    status: chapterStatus,
    measured: chapterCount,
    target: input.requireChapters ? '>= 1 embedded chapter marker' : 'Optional (>= 0 chapters)',
    detail:
      chapterStatus === 'fail'
        ? 'Container has 0 embedded chapter markers, but requireChapters=true.'
        : chapterCount > 0
          ? `${chapterCount} embedded chapter marker(s) verified via ffprobe.`
          : '0 embedded chapter markers (optional; set requireChapters=true to enforce).',
  });

  // 5g. Container native soft-subtitle streams
  const subCount = container.subtitleStreams.length;
  const subStatus: MasterQcCheck['status'] =
    input.requireSoftSubtitles && subCount === 0 ? 'fail' : 'pass';
  checks.push({
    id: 'container_soft_subtitles',
    name: 'Container Soft-Subtitle Streams',
    status: subStatus,
    measured: subCount,
    target: input.requireSoftSubtitles ? '>= 1 native soft-subtitle stream' : 'Optional (>= 0 streams)',
    detail:
      subStatus === 'fail'
        ? 'Container has 0 native soft-subtitle streams, but requireSoftSubtitles=true.'
        : subCount > 0
          ? `${subCount} native soft-subtitle stream(s) verified (${container.subtitleStreams.map((s) => `${s.codec}${s.language ? `/${s.language}` : ''}`).join(', ')}).`
          : '0 native soft-subtitle streams (optional; set requireSoftSubtitles=true to enforce).',
  });

  // 5h. Optional continuity checks
  if (continuity) {
    const blackStatus: MasterQcCheck['status'] =
      continuity.longestInteriorBlackSec > 2.0
        ? 'fail'
        : continuity.longestInteriorBlackSec > 0.5
          ? 'warn'
          : 'pass';
    checks.push({
      id: 'continuity_black_spans',
      name: 'Interior Black Span Continuity',
      status: blackStatus,
      measured: continuity.longestInteriorBlackSec,
      target: '<= 0.5s interior black (fail > 2.0s)',
      detail:
        blackStatus === 'pass'
          ? `No excessive interior black spans detected (longest ${continuity.longestInteriorBlackSec}s across ${continuity.blackSpanCount} black span(s)).`
          : `Detected ${continuity.longestInteriorBlackSec}s interior black span (${continuity.blackSpanCount} total black span(s)).`,
    });

    const freezeStatus: MasterQcCheck['status'] =
      continuity.longestFreezeSec > 6.0
        ? 'fail'
        : continuity.longestFreezeSec > 2.0
          ? 'warn'
          : 'pass';
    checks.push({
      id: 'continuity_freeze_spans',
      name: 'Frozen/Held Frame Continuity',
      status: freezeStatus,
      measured: continuity.longestFreezeSec,
      target: '<= 2.0s freeze span (fail > 6.0s)',
      detail:
        freezeStatus === 'pass'
          ? `No excessive frozen spans detected (longest ${continuity.longestFreezeSec}s across ${continuity.freezeSpanCount} freeze span(s)).`
          : `Detected ${continuity.longestFreezeSec}s frozen/static frame span (${continuity.freezeSpanCount} total freeze span(s)).`,
    });
  }

  // 5i. Optional cached STT dialogue cut guard
  if (input.cutId) {
    if (dialogueAudit) {
      const dlgStatus: MasterQcCheck['status'] = dialogueAudit.dialogueSafetyPass ? 'pass' : 'fail';
      checks.push({
        id: 'dialogue_cut_guard',
        name: 'Cached STT Dialogue Cut Guard',
        status: dlgStatus,
        measured: dialogueAudit.dialogueSafetyPass,
        target: 'dialogueSafetyPass === true (0 clipped items)',
        detail:
          dlgStatus === 'pass'
            ? `Dialogue safety passed for cut ${input.cutId} (rev ${dialogueAudit.revision}): 0 clipped items (${dialogueAudit.transcribedItems}/${dialogueAudit.totalItems} transcribed, ${dialogueAudit.tightItems} tight).`
            : `Dialogue safety FAILED for cut ${input.cutId} (rev ${dialogueAudit.revision}): ${dialogueAudit.clippedItems} clipped item(s), ${dialogueAudit.totalClippedWords} clipped word(s).`,
      });
    } else {
      checks.push({
        id: 'dialogue_cut_guard',
        name: 'Cached STT Dialogue Cut Guard',
        status: 'warn',
        measured: null,
        target: 'dialogueSafetyPass === true (0 clipped items)',
        detail: `cutId ${input.cutId} was provided without an active studio database connection; dialogue cut guard skipped.`,
      });
    }
  }

  const failCount = checks.filter((c) => c.status === 'fail').length;
  const warnCount = checks.filter((c) => c.status === 'warn').length;
  const passCount = checks.filter((c) => c.status === 'pass').length;
  const status: MasterQcStatus =
    failCount > 0 ? 'FAIL' : warnCount > 0 ? 'PASS_WITH_WARNINGS' : 'PASS';
  const broadcastReady = status !== 'FAIL';

  const resolvedFps = container.fps ?? firstScope.fps;
  const frameDurationMs = resolvedFps > 0 ? Number((1000 / resolvedFps).toFixed(4)) : 41.6667;

  const precision = buildPrecisionMeta({
    timeResolutionMs: frameDurationMs,
    sampleRateHz: AUDIO_SAMPLE_RATE_HZ,
    fps: resolvedFps,
    amplitudePrecisionDb: 0.01,
    lumaIrePrecision: 0.01,
    uncertaintyNote:
      'EBU R128 loudness measured at 48 kHz (0.01 LU/dBTP); broadcast scopes sampled across interior 8%..92% runtime at 0.01 IRE precision; container chapters and soft subtitles inspected via ffprobe at 1 ms timebase.',
  });

  const failedIds = checks.filter((c) => c.status === 'fail').map((c) => c.id);
  const warnedIds = checks.filter((c) => c.status === 'warn').map((c) => c.id);
  const summaryParts = [
    `BROADCAST_READY: ${status}`,
    `${passCount}/${checks.length} passed`,
    ...(warnCount > 0 ? [`${warnCount} warn (${warnedIds.join(', ')})`] : []),
    ...(failCount > 0 ? [`${failCount} fail (${failedIds.join(', ')})`] : []),
    `audio=${integratedLufs !== null ? `${integratedLufs} LUFS` : 'n/a'} / ${truePeakDbtp !== null ? `${truePeakDbtp} dBTP` : 'n/a'}`,
    `scopes=clip ${maxClippedWhitePct}% / crush ${maxCrushedBlackPct}% / IRE ${minAvgIre}..${maxAvgIre}`,
    `chapters=${chapterCount}`,
    `softSubs=${subCount}`,
  ];
  const summary = summaryParts.join(' | ');

  done({
    path: input.path,
    status,
    broadcastReady,
    passCount,
    warnCount,
    failCount,
    integratedLufs,
    truePeakDbtp,
    loudnessRangeLu,
    maxClippedWhitePct,
    maxCrushedBlackPct,
    chapters: chapterCount,
    subtitleStreams: subCount,
  });

  return {
    status,
    broadcastReady,
    summary,
    counts: {
      total: checks.length,
      pass: passCount,
      warn: warnCount,
      fail: failCount,
    },
    media: {
      path: container.path,
      container: container.container,
      title: container.title,
      durationSeconds: container.durationSeconds,
      fps: resolvedFps,
      width: firstScope.width,
      height: firstScope.height,
      frameCount: firstScope.frameCount,
      pixelFormat: firstScope.pixelFormat,
      colorSpace: firstScope.colorSpace,
    },
    audio: {
      hasAudio,
      sampleRateHz: AUDIO_SAMPLE_RATE_HZ,
      integratedLufs,
      truePeakDbtp,
      loudnessRangeLu,
      gainAdvice: loudness?.gainAdvice ?? null,
    },
    videoScopes: {
      sampleCount: scopeSamples.length,
      maxClippedWhitePct,
      maxCrushedBlackPct,
      minAvgIre,
      maxAvgIre,
      ireSpread,
    },
    checks,
    scopeSamples,
    chapters: container.chapters,
    subtitleStreams: container.subtitleStreams,
    continuity,
    dialogueAudit,
    precision,
  };
}
