import type { Sequence } from './sequence';
import { clipFrames, markerFrame } from './sequence';
import { auditSequenceDialogueCuts, type MediaTranscript } from './transcript';
import {
  pacingPresetIdSchema,
  pacingProfileSchema,
  type PacingPresetId,
  type PacingProfile,
} from './pacingSchema';

export { pacingPresetIdSchema, pacingProfileSchema, type PacingPresetId, type PacingProfile };

export interface PacingPresetSpec {
  id: Exclude<PacingPresetId, 'custom'>;
  name: string;
  summary: string;
  bestFor: string;
  targetRuntimeSec: number | null;
  minAslSec: number;
  maxAslSec: number;
  targetCpmRange: [number, number];
  minVarianceCv: number;
  maxFatigueWindowSec: number;
  maxExpositionWallSec: number;
  maxDeadSagSec: number;
  requireClimaxEscalation: boolean;
}

/**
 * Evidence-backed anime & cinema pacing presets derived from James Cutting's Cornell Cinemetrics
 * studies (ASL, right-skewed 1/f shot distributions, 4-act escalation) and Japanese TV anime structure.
 */
export const PACING_PRESETS: Record<Exclude<PacingPresetId, 'custom'>, PacingPresetSpec> = {
  thriller_dread: {
    id: 'thriller_dread',
    name: 'Thriller Dread (Elastic Suspense)',
    summary: 'Polarized elastic rhythm: lingering 5–10s dread holds snapped abruptly into 0.8–2.0s terror/survival bursts.',
    bestFor: 'Limit Breakers episodes, horror/survival ambushes, psychological tension',
    targetRuntimeSec: 1320,
    minAslSec: 3.0,
    maxAslSec: 6.5,
    targetCpmRange: [9.2, 20.0],
    minVarianceCv: 0.35,
    maxFatigueWindowSec: 26,
    maxExpositionWallSec: 42,
    maxDeadSagSec: 16,
    requireClimaxEscalation: true,
  },
  sakuga_action: {
    id: 'sakuga_action',
    name: 'Sakuga Action & Combat',
    summary: 'Hyperkinetic 1.4–2.8s ASL exchanges contrasted with brief 3-beat anticipation coils and hit-stop holds.',
    bestFor: 'Duel sequences, boxing/melee fights, chase climaxes',
    targetRuntimeSec: null,
    minAslSec: 1.4,
    maxAslSec: 3.0,
    targetCpmRange: [20.0, 42.9],
    minVarianceCv: 0.30,
    maxFatigueWindowSec: 32,
    maxExpositionWallSec: 30,
    maxDeadSagSec: 10,
    requireClimaxEscalation: true,
  },
  prestige_drama: {
    id: 'prestige_drama',
    name: 'Prestige Drama & Anime Ma (間)',
    summary: 'Deliberate 3.8–7.5s ASL prioritizing Kuleshov reaction holds, silent negative space, and emotional gravity.',
    bestFor: 'Character confrontations, flashbacks, tragic finales, quiet world-building',
    targetRuntimeSec: null,
    minAslSec: 3.8,
    maxAslSec: 7.8,
    targetCpmRange: [7.7, 15.8],
    minVarianceCv: 0.28,
    maxFatigueWindowSec: 22,
    maxExpositionWallSec: 55,
    maxDeadSagSec: 18,
    requireClimaxEscalation: false,
  },
  classic_22min_anime: {
    id: 'classic_22min_anime',
    name: 'Classic 22-Minute TV Anime',
    summary: 'Broadcast Cold Open -> OP -> Act A -> Eyecatch -> Act B Climax -> ED structure (~22m / 1320s) with balanced 2.6–5.5s ASL.',
    bestFor: 'Full broadcast anime episodes balancing setup, character beats, and Act B sakuga climax',
    targetRuntimeSec: 1320,
    minAslSec: 2.6,
    maxAslSec: 5.6,
    targetCpmRange: [10.7, 23.1],
    minVarianceCv: 0.32,
    maxFatigueWindowSec: 30,
    maxExpositionWallSec: 48,
    maxDeadSagSec: 14,
    requireClimaxEscalation: true,
  },
  short_film_showcase: {
    id: 'short_film_showcase',
    name: 'Theatrical Short Film (2–5 min)',
    summary: 'Tight zero-fat 2.4–5.2s ASL arc with fast hook, escalating midpoint, and decisive climax release.',
    bestFor: 'Anime shorts, proofs-of-concept, festival trailers (e.g. The Gate of Two Rains)',
    targetRuntimeSec: 220,
    minAslSec: 2.4,
    maxAslSec: 5.5,
    targetCpmRange: [10.9, 25.0],
    minVarianceCv: 0.30,
    maxFatigueWindowSec: 28,
    maxExpositionWallSec: 40,
    maxDeadSagSec: 14,
    requireClimaxEscalation: true,
  },
};

export interface PacingShotSpan {
  index: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  startFrame: number;
  endFrame: number;
  label: string;
  source: 'clip' | 'internal_cut';
}

export interface PacingBucket {
  index: number;
  startSec: number;
  endSec: number;
  startFrame: number;
  endFrame: number;
  cutCount: number;
  localCpm: number;
  cutEnergy: number; // 0..100
  audioEnergy: number | null; // 0..100 when audio peaks provided
  dialogueDensity: number; // 0..100
  tension: number; // 0..100 composite energy
}

export interface PacingActSummary {
  title: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  shotCount: number;
  aslSec: number;
  cutsPerMinute: number;
  avgTension: number;
}

export type PacingRuleId =
  | 'asl_too_slow'
  | 'asl_too_fast'
  | 'metronome_monotony'
  | 'low_rhythm_variance'
  | 'fatigue_zone'
  | 'dead_sag'
  | 'exposition_wall'
  | 'flatline_climax'
  | 'runtime_over_target'
  | 'runtime_under_target';

export interface PacingViolation {
  rule: PacingRuleId;
  severity: 'warn' | 'error';
  startSec: number;
  endSec: number;
  startFrame: number;
  endFrame: number;
  measured: number;
  target: string;
  message: string;
  fixHint: string;
}

export interface PacingAnalysisResult {
  profile: {
    presetId: PacingPresetId;
    name: string;
    targetRuntimeSec: number | null;
    minAslSec: number;
    maxAslSec: number;
    minVarianceCv: number;
    maxFatigueWindowSec: number;
    maxExpositionWallSec: number;
    notes: string | null;
  };
  fps: number;
  totalSeconds: number;
  totalFrames: number;
  shotCount: number;
  usesInternalCuts: boolean;
  metrics: {
    aslSec: number;
    medianShotSec: number;
    minShotSec: number;
    maxShotSec: number;
    cutsPerMinute: number;
    shotLengthCv: number;
    skewRatio: number;
    dialogueWpm: number | null;
    speechCoveragePct: number | null;
    runtimeDeltaSec: number | null;
  };
  overallPacingScore: number;
  status: 'on_target' | 'needs_tuning' | 'off_target';
  tensionCurve: PacingBucket[];
  acts: PacingActSummary[];
  violations: PacingViolation[];
  /** Compact 1-object summary designed to remind an AI editor of pacing rules on every edit. */
  modelReminder: {
    preset: string;
    status: 'on_target' | 'needs_tuning' | 'off_target';
    score: number;
    asl: string;
    varianceCv: number;
    runtimeDelta: string | null;
    topIssues: string[];
  };
}

const r4 = (n: number) => Math.round(n * 10000) / 10000;
const r2 = (n: number) => Math.round(n * 100) / 100;
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

export function resolveEffectivePacingRules(profile?: PacingProfile | null) {
  const presetKey: Exclude<PacingPresetId, 'custom'> =
    profile?.presetId && profile.presetId !== 'custom' ? profile.presetId : 'classic_22min_anime';
  const base = PACING_PRESETS[presetKey];
  return {
    presetId: profile?.presetId ?? 'classic_22min_anime',
    name: profile?.presetId === 'custom' ? 'Custom Pacing Profile' : base.name,
    targetRuntimeSec: profile?.targetRuntimeSec ?? base.targetRuntimeSec,
    minAslSec: profile?.minAslSec ?? base.minAslSec,
    maxAslSec: profile?.maxAslSec ?? base.maxAslSec,
    minVarianceCv: profile?.minVarianceCv ?? base.minVarianceCv,
    maxFatigueWindowSec: profile?.maxFatigueWindowSec ?? base.maxFatigueWindowSec,
    maxExpositionWallSec: profile?.maxExpositionWallSec ?? base.maxExpositionWallSec,
    maxDeadSagSec: base.maxDeadSagSec,
    requireClimaxEscalation: base.requireClimaxEscalation,
    notes: profile?.notes ?? null,
  };
}

/**
 * Core quantitative pacing analyzer working identically on both:
 * 1) Live Sequence timelines (clip boundaries + optional internal detected cuts + cached STT + markers)
 * 2) Rendered MP4 files (detected video shot spans + audio RMS envelope + chapters)
 */
export function analyzePacingFromShots(opts: {
  shots: PacingShotSpan[];
  totalSeconds: number;
  fps: number;
  profile?: PacingProfile | null;
  usesInternalCuts?: boolean;
  /** Optional spoken spans mapped to timeline seconds (from STT or subtitle layers). */
  speechSpans?: Array<{ startSec: number; endSec: number; wordCount: number }>;
  /** Optional normalized [0..1] audio RMS buckets spanning [0, totalSeconds]. */
  audioRmsBins?: number[];
  /** Optional act/chapter markers mapped to timeline seconds. */
  actMarkers?: Array<{ title: string; startSec: number }>;
  bucketCount?: number;
}): PacingAnalysisResult {
  const rules = resolveEffectivePacingRules(opts.profile);
  const fps = Math.max(1, opts.fps || 24);
  const totalSeconds = r4(Math.max(0, opts.totalSeconds));
  const totalFrames = Math.max(0, Math.round(totalSeconds * fps));
  const shots = opts.shots.filter((s) => s.durationSec > 0.01);
  const shotCount = shots.length;

  const durations = shots.map((s) => s.durationSec);
  const sortedDur = [...durations].sort((a, b) => a - b);
  const aslSec = shotCount > 0 ? r2(durations.reduce((a, b) => a + b, 0) / shotCount) : 0;
  const medianShotSec =
    shotCount > 0
      ? r2(
          shotCount % 2 === 1
            ? sortedDur[Math.floor(shotCount / 2)]
            : (sortedDur[shotCount / 2 - 1] + sortedDur[shotCount / 2]) / 2
        )
      : 0;
  const minShotSec = shotCount > 0 ? r2(sortedDur[0]) : 0;
  const maxShotSec = shotCount > 0 ? r2(sortedDur[sortedDur.length - 1]) : 0;
  const cutsPerMinute = totalSeconds > 0 ? r2((shotCount / totalSeconds) * 60) : 0;

  let shotLengthCv = 0;
  if (shotCount >= 2 && aslSec > 0) {
    const variance = durations.reduce((acc, d) => acc + (d - aslSec) ** 2, 0) / shotCount;
    shotLengthCv = r2(Math.sqrt(variance) / aslSec);
  }
  const skewRatio = medianShotSec > 0 ? r2(aslSec / medianShotSec) : 1;

  // Dialogue metrics from STT / subtitles
  const speech = opts.speechSpans ?? [];
  const totalWords = speech.reduce((sum, s) => sum + s.wordCount, 0);
  const totalSpeechSec = speech.reduce((sum, s) => sum + Math.max(0, s.endSec - s.startSec), 0);
  const dialogueWpm = totalSeconds > 0 && speech.length > 0 ? r2((totalWords / totalSeconds) * 60) : null;
  const speechCoveragePct = totalSeconds > 0 && speech.length > 0 ? r2(clamp((totalSpeechSec / totalSeconds) * 100, 0, 100)) : null;

  const runtimeDeltaSec =
    rules.targetRuntimeSec !== null && totalSeconds > 0
      ? r2(totalSeconds - rules.targetRuntimeSec)
      : null;

  // Build rolling Tension Curve buckets
  const bucketCount = clamp(opts.bucketCount ?? (totalSeconds >= 300 ? 40 : 24), 4, 64);
  const bucketDur = totalSeconds > 0 ? totalSeconds / bucketCount : 1;
  const tensionCurve: PacingBucket[] = [];

  for (let i = 0; i < bucketCount; i++) {
    const bStart = i * bucketDur;
    const bEnd = (i + 1) * bucketDur;
    // Count shot starts falling inside this bucket
    const cutsInBucket = shots.filter((s) => s.startSec >= bStart && s.startSec < bEnd).length;
    const localCpm = bucketDur > 0 ? (cutsInBucket / bucketDur) * 60 : 0;
    // Map local CPM [0..40] -> 0..100 visual cut energy
    const cutEnergy = r2(clamp((localCpm / 36) * 100, 0, 100));

    // Speech density in this bucket
    let speechOverlap = 0;
    for (const sp of speech) {
      const ov = Math.min(bEnd, sp.endSec) - Math.max(bStart, sp.startSec);
      if (ov > 0) speechOverlap += ov;
    }
    const dialogueDensity = bucketDur > 0 ? r2(clamp((speechOverlap / bucketDur) * 100, 0, 100)) : 0;

    // Optional audio energy from normalized RMS bins
    let audioEnergy: number | null = null;
    if (opts.audioRmsBins && opts.audioRmsBins.length > 0 && totalSeconds > 0) {
      const i0 = Math.floor((bStart / totalSeconds) * opts.audioRmsBins.length);
      const i1 = Math.max(i0 + 1, Math.ceil((bEnd / totalSeconds) * opts.audioRmsBins.length));
      const slice = opts.audioRmsBins.slice(i0, Math.min(opts.audioRmsBins.length, i1));
      if (slice.length) {
        const avgRms = slice.reduce((a, b) => a + b, 0) / slice.length;
        // Typical broadcast RMS [0.02..0.35] mapped nonlinearly to 0..100
        audioEnergy = r2(clamp(Math.sqrt(avgRms / 0.32) * 100, 0, 100));
      }
    }

    const tension =
      audioEnergy !== null
        ? r2(clamp(cutEnergy * 0.55 + audioEnergy * 0.35 + dialogueDensity * 0.1, 0, 100))
        : r2(clamp(cutEnergy * 0.72 + dialogueDensity * 0.28, 0, 100));

    tensionCurve.push({
      index: i,
      startSec: r4(bStart),
      endSec: r4(bEnd),
      startFrame: Math.round(bStart * fps),
      endFrame: Math.round(bEnd * fps),
      cutCount: cutsInBucket,
      localCpm: r2(localCpm),
      cutEnergy,
      audioEnergy,
      dialogueDensity,
      tension,
    });
  }

  // Evaluate quantitative Pacing Rules!
  const violations: PacingViolation[] = [];

  if (shotCount >= 3) {
    // 1. ASL Bounds
    if (aslSec > rules.maxAslSec) {
      violations.push({
        rule: 'asl_too_slow',
        severity: aslSec > rules.maxAslSec * 1.45 ? 'error' : 'warn',
        startSec: 0,
        endSec: totalSeconds,
        startFrame: 0,
        endFrame: totalFrames,
        measured: aslSec,
        target: `${rules.minAslSec}–${rules.maxAslSec}s ASL`,
        message: `Average Shot Length (${aslSec}s, ${cutsPerMinute} CPM) is slower than "${rules.name}" target (${rules.minAslSec}–${rules.maxAslSec}s).`,
        fixHint: 'Tighten reaction holds, trim dead AI tails, or split long static takes with reaction cutaways.',
      });
    } else if (aslSec < rules.minAslSec) {
      violations.push({
        rule: 'asl_too_fast',
        severity: aslSec < rules.minAslSec * 0.6 ? 'error' : 'warn',
        startSec: 0,
        endSec: totalSeconds,
        startFrame: 0,
        endFrame: totalFrames,
        measured: aslSec,
        target: `${rules.minAslSec}–${rules.maxAslSec}s ASL`,
        message: `Average Shot Length (${aslSec}s, ${cutsPerMinute} CPM) is faster than "${rules.name}" target (${rules.minAslSec}–${rules.maxAslSec}s).`,
        fixHint: 'Insert deliberate anime Ma breathing holds (3–5s) so emotional beats and geography register.',
      });
    }

    // 2. Global Rhythmic Variance (James Cutting 1/f non-uniformity!)
    if (shotCount >= 5 && shotLengthCv < rules.minVarianceCv) {
      violations.push({
        rule: 'low_rhythm_variance',
        severity: shotLengthCv < 0.14 ? 'error' : 'warn',
        startSec: 0,
        endSec: totalSeconds,
        startFrame: 0,
        endFrame: totalFrames,
        measured: shotLengthCv,
        target: `CV >= ${rules.minVarianceCv}`,
        message: `Shot-length variance (CV=${shotLengthCv}) is too flat — cuts feel uniform/mechanical instead of organic.`,
        fixHint: 'Contrast short 1–2s impact/reaction bursts against longer 5–8s establishing or emotional Ma holds.',
      });
    }

    // 3. Local Metronome Streak Detector (4+ consecutive shots with CV < 0.15)
    for (let i = 0; i <= shots.length - 4; i++) {
      const win = shots.slice(i, i + 4);
      const mean = win.reduce((s, x) => s + x.durationSec, 0) / 4;
      if (mean <= 0) continue;
      const sd = Math.sqrt(win.reduce((s, x) => s + (x.durationSec - mean) ** 2, 0) / 4);
      const localCv = sd / mean;
      if (localCv < 0.12) {
        const st = win[0].startSec;
        const en = win[win.length - 1].endSec;
        violations.push({
          rule: 'metronome_monotony',
          severity: 'warn',
          startSec: r4(st),
          endSec: r4(en),
          startFrame: Math.round(st * fps),
          endFrame: Math.round(en * fps),
          measured: r2(localCv),
          target: 'Local CV >= 0.15 across 4 consecutive shots',
          message: `Metronome streak (${st.toFixed(1)}–${en.toFixed(1)}s): 4 consecutive shots are nearly identical in length (~${mean.toFixed(1)}s each, CV=${localCv.toFixed(2)}).`,
          fixHint: 'Vary one of these shots sharply (tighten a reaction cut or extend an emotional hold) to break slideshow rhythm.',
        });
        i += 3; // skip past this streak
      }
    }

    // 4. Cognitive Fatigue Zone (sustained rapid cutting < 1.8s avg for > maxFatigueWindowSec without a >= 3s Ma breath)
    let streakStart = -1;
    let streakDur = 0;
    let streakShots = 0;
    for (const s of shots) {
      if (s.durationSec < 2.6) {
        if (streakStart < 0) streakStart = s.startSec;
        streakDur += s.durationSec;
        streakShots++;
      } else {
        if (streakShots >= 8 && streakDur > rules.maxFatigueWindowSec && streakDur / streakShots < 1.9) {
          violations.push({
            rule: 'fatigue_zone',
            severity: 'warn',
            startSec: r4(streakStart),
            endSec: r4(streakStart + streakDur),
            startFrame: Math.round(streakStart * fps),
            endFrame: Math.round((streakStart + streakDur) * fps),
            measured: r2(streakDur),
            target: `<= ${rules.maxFatigueWindowSec}s sustained rapid cutting`,
            message: `Cognitive fatigue zone (${streakStart.toFixed(1)}–${(streakStart + streakDur).toFixed(1)}s): ${streakDur.toFixed(1)}s of nonstop sub-2s cutting with no Ma breather.`,
            fixHint: 'Insert a 2.5–4.0s stillness/reaction hold (Three-Beat Escalation) so the next burst hits harder.',
          });
        }
        streakStart = -1;
        streakDur = 0;
        streakShots = 0;
      }
    }
    if (streakShots >= 8 && streakDur > rules.maxFatigueWindowSec && streakDur / streakShots < 1.9) {
      violations.push({
        rule: 'fatigue_zone',
        severity: 'warn',
        startSec: r4(streakStart),
        endSec: r4(streakStart + streakDur),
        startFrame: Math.round(streakStart * fps),
        endFrame: Math.round((streakStart + streakDur) * fps),
        measured: r2(streakDur),
        target: `<= ${rules.maxFatigueWindowSec}s sustained rapid cutting`,
        message: `Cognitive fatigue zone (${streakStart.toFixed(1)}–${(streakStart + streakDur).toFixed(1)}s): ${streakDur.toFixed(1)}s of nonstop sub-2s cutting with no Ma breather.`,
        fixHint: 'Insert a 2.5–4.0s stillness/reaction hold (Three-Beat Escalation) so the next burst hits harder.',
      });
    }

    // 5. Dead Sag Detector (long single interior shot > maxDeadSagSec with zero dialogue)
    for (let i = 1; i < shots.length - 1; i++) {
      const s = shots[i];
      if (s.durationSec <= rules.maxDeadSagSec) continue;
      const hasSpeech = speech.some((sp) => sp.endSec > s.startSec && sp.startSec < s.endSec);
      if (!hasSpeech) {
        violations.push({
          rule: 'dead_sag',
          severity: 'warn',
          startSec: r4(s.startSec),
          endSec: r4(s.endSec),
          startFrame: s.startFrame,
          endFrame: s.endFrame,
          measured: r2(s.durationSec),
          target: `<= ${rules.maxDeadSagSec}s uninterrupted silent interior shot`,
          message: `Potential dead sag (${s.startSec.toFixed(1)}–${s.endSec.toFixed(1)}s): ${s.durationSec.toFixed(1)}s interior shot "${s.label}" has no cuts or spoken dialogue.`,
          fixHint: 'Verify this hold is intentional anime Ma; otherwise tighten the tail or cut to a detail/reaction insert.',
        });
      }
    }
  }

  // 6. Exposition Wall Detector (continuous dense speech > maxExpositionWallSec with no >= 2.0s breathing pause)
  if (speech.length >= 4) {
    const sortedSpeech = [...speech].sort((a, b) => a.startSec - b.startSec);
    let wallStart = sortedSpeech[0].startSec;
    let wallEnd = sortedSpeech[0].endSec;
    let wallWords = sortedSpeech[0].wordCount;
    const flushWall = () => {
      const span = wallEnd - wallStart;
      if (span > rules.maxExpositionWallSec && (wallWords / span) * 60 >= 100) {
        const cutsInside = shots.filter((s) => s.startSec > wallStart && s.startSec < wallEnd).length;
        if (cutsInside < Math.max(2, Math.floor(span / 16))) {
          violations.push({
            rule: 'exposition_wall',
            severity: 'warn',
            startSec: r4(wallStart),
            endSec: r4(wallEnd),
            startFrame: Math.round(wallStart * fps),
            endFrame: Math.round(wallEnd * fps),
            measured: r2(span),
            target: `<= ${rules.maxExpositionWallSec}s dense dialogue without breathing pause or cutaways`,
            message: `Exposition wall (${wallStart.toFixed(1)}–${wallEnd.toFixed(1)}s): ${span.toFixed(1)}s of dense dialogue (${Math.round((wallWords / span) * 60)} WPM) with only ${cutsInside} cut(s).`,
            fixHint: 'Add L-cut reaction shots, environmental cutaways, or a 1.5–2.5s silent emotional beat.',
          });
        }
      }
    };
    for (let i = 1; i < sortedSpeech.length; i++) {
      const cur = sortedSpeech[i];
      if (cur.startSec - wallEnd <= 2.2) {
        wallEnd = Math.max(wallEnd, cur.endSec);
        wallWords += cur.wordCount;
      } else {
        flushWall();
        wallStart = cur.startSec;
        wallEnd = cur.endSec;
        wallWords = cur.wordCount;
      }
    }
    flushWall();
  }

  // 7. Macro-Arc Climax Escalation (Cutting's 4-act curve: Climax peak energy should beat Setup average)
  if (rules.requireClimaxEscalation && totalSeconds >= 60 && tensionCurve.length >= 8) {
    const q1 = tensionCurve.slice(0, Math.max(2, Math.floor(tensionCurve.length * 0.25)));
    const qClimax = tensionCurve.slice(
      Math.floor(tensionCurve.length * 0.65),
      Math.max(Math.floor(tensionCurve.length * 0.92), Math.floor(tensionCurve.length * 0.65) + 2)
    );
    const setupAvg = q1.reduce((s, b) => s + b.tension, 0) / q1.length;
    const climaxPeak = Math.max(...qClimax.map((b) => b.tension));
    if (setupAvg > 20 && climaxPeak < setupAvg * 0.85) {
      violations.push({
        rule: 'flatline_climax',
        severity: 'warn',
        startSec: qClimax[0].startSec,
        endSec: qClimax[qClimax.length - 1].endSec,
        startFrame: qClimax[0].startFrame,
        endFrame: qClimax[qClimax.length - 1].endFrame,
        measured: r2(climaxPeak),
        target: `Climax peak tension >= setup baseline (${r2(setupAvg)})`,
        message: `Flatline climax: climax peak energy (${r2(climaxPeak)}) falls below Act 1 setup average (${r2(setupAvg)}).`,
        fixHint: 'Tighten climax cut rhythm, layer rising score/SFX, or add sakuga impact beats in the final third.',
      });
    }
  }

  // 8. Broadcast Runtime Clock Rule
  if (rules.targetRuntimeSec !== null && runtimeDeltaSec !== null) {
    const tol = Math.max(10, rules.targetRuntimeSec * 0.05);
    if (runtimeDeltaSec > tol) {
      violations.push({
        rule: 'runtime_over_target',
        severity: runtimeDeltaSec > tol * 2 ? 'error' : 'warn',
        startSec: 0,
        endSec: totalSeconds,
        startFrame: 0,
        endFrame: totalFrames,
        measured: r2(totalSeconds),
        target: `${rules.targetRuntimeSec}s ± ${Math.round(tol)}s`,
        message: `Sequence is +${runtimeDeltaSec.toFixed(1)}s over target runtime (${rules.targetRuntimeSec}s).`,
        fixHint: 'Trim dead tails and tighten middle exposition beats to hit the broadcast clock.',
      });
    } else if (runtimeDeltaSec < -tol) {
      violations.push({
        rule: 'runtime_under_target',
        severity: 'warn',
        startSec: 0,
        endSec: totalSeconds,
        startFrame: 0,
        endFrame: totalFrames,
        measured: r2(totalSeconds),
        target: `${rules.targetRuntimeSec}s ± ${Math.round(tol)}s`,
        message: `Sequence is ${runtimeDeltaSec.toFixed(1)}s under target runtime (${rules.targetRuntimeSec}s).`,
        fixHint: 'Add establishing Ma holds, reaction cutaways, or additional story scenes to hit target runtime.',
      });
    }
  }

  // Act / Chapter Breakdown
  const acts: PacingActSummary[] = [];
  const markers = (opts.actMarkers ?? [])
    .filter((m) => m.startSec >= 0 && m.startSec < totalSeconds)
    .sort((a, b) => a.startSec - b.startSec);
  const actDefs =
    markers.length >= 2
      ? markers.map((m, i) => ({
          title: m.title,
          startSec: m.startSec,
          endSec: i + 1 < markers.length ? markers[i + 1].startSec : totalSeconds,
        }))
      : totalSeconds > 0
        ? [
            { title: 'Act 1 (Setup)', startSec: 0, endSec: totalSeconds * 0.3 },
            { title: 'Act 2 (Escalation)', startSec: totalSeconds * 0.3, endSec: totalSeconds * 0.7 },
            { title: 'Act 3 (Climax & Release)', startSec: totalSeconds * 0.7, endSec: totalSeconds },
          ]
        : [];

  for (const act of actDefs) {
    const dur = Math.max(0.01, act.endSec - act.startSec);
    const inAct = shots.filter((s) => s.endSec > act.startSec && s.startSec < act.endSec);
    const bucketsInAct = tensionCurve.filter((b) => b.endSec > act.startSec && b.startSec < act.endSec);
    const avgTension = bucketsInAct.length
      ? r2(bucketsInAct.reduce((sum, b) => sum + b.tension, 0) / bucketsInAct.length)
      : 0;
    acts.push({
      title: act.title,
      startSec: r4(act.startSec),
      endSec: r4(act.endSec),
      durationSec: r2(dur),
      shotCount: inAct.length,
      aslSec: inAct.length > 0 ? r2(dur / inAct.length) : r2(dur),
      cutsPerMinute: r2((inAct.length / dur) * 60),
      avgTension,
    });
  }

  // Score (0..100)
  let score = 100;
  for (const v of violations) {
    score -= v.severity === 'error' ? 20 : 10;
  }
  const overallPacingScore = clamp(Math.round(score), 0, 100);
  const hasErrors = violations.some((v) => v.severity === 'error');
  const status: PacingAnalysisResult['status'] =
    !hasErrors && overallPacingScore >= 82
      ? 'on_target'
      : hasErrors || overallPacingScore < 60
        ? 'off_target'
        : 'needs_tuning';

  return {
    profile: {
      presetId: rules.presetId,
      name: rules.name,
      targetRuntimeSec: rules.targetRuntimeSec,
      minAslSec: rules.minAslSec,
      maxAslSec: rules.maxAslSec,
      minVarianceCv: rules.minVarianceCv,
      maxFatigueWindowSec: rules.maxFatigueWindowSec,
      maxExpositionWallSec: rules.maxExpositionWallSec,
      notes: rules.notes,
    },
    fps,
    totalSeconds,
    totalFrames,
    shotCount,
    usesInternalCuts: Boolean(opts.usesInternalCuts),
    metrics: {
      aslSec,
      medianShotSec,
      minShotSec,
      maxShotSec,
      cutsPerMinute,
      shotLengthCv,
      skewRatio,
      dialogueWpm,
      speechCoveragePct,
      runtimeDeltaSec,
    },
    overallPacingScore,
    status,
    tensionCurve,
    acts,
    violations,
    modelReminder: {
      preset: `${rules.name} (target ${rules.minAslSec}–${rules.maxAslSec}s ASL, CV >= ${rules.minVarianceCv})`,
      status,
      score: overallPacingScore,
      asl: `${aslSec}s (${cutsPerMinute} CPM)`,
      varianceCv: shotLengthCv,
      runtimeDelta:
        runtimeDeltaSec !== null
          ? `${runtimeDeltaSec >= 0 ? '+' : ''}${runtimeDeltaSec.toFixed(1)}s vs ${rules.targetRuntimeSec}s target`
          : null,
      topIssues: violations.slice(0, 3).map((v) => `${v.rule}: ${v.message}`),
    },
  };
}

/**
 * Pure sequence-level pacing analyzer (runs instantaneously in both Browser UI & Node server/MCP!).
 * Optionally merges internal V2V cuts (`internalCutsByPath`, from `detectVideoCuts`) so 15–23s
 * multi-shot AI clips report their TRUE internal camera cut rhythm!
 */
export function analyzeSequencePacing(
  seq: Sequence,
  opts?: {
    transcriptsByPath?: Record<string, MediaTranscript | null | undefined>;
    internalCutsByPath?: Record<string, number[]>;
    profileOverride?: PacingProfile | null;
    bucketCount?: number;
  }
): PacingAnalysisResult {
  const fps = seq.fps;
  const shots: PacingShotSpan[] = [];
  let cursorFrames = 0;
  let usedInternal = false;

  seq.clips.forEach((clip, idx) => {
    const frames = clipFrames(clip, fps);
    const clipStartSec = cursorFrames / fps;
    const clipEndSec = (cursorFrames + frames) / fps;
    const speed = clip.speed ?? 1;
    const freezeStart = clip.freezeStart ?? 0;
    const label = clip.label ?? clip.path.split('/').pop() ?? `Clip ${idx + 1}`;

    const internalSrcCuts = (opts?.internalCutsByPath?.[clip.path] ?? [])
      .filter((t) => t > clip.start + 0.25 && t < clip.end - 0.25)
      .sort((a, b) => a - b);

    if (internalSrcCuts.length > 0) {
      usedInternal = true;
      const boundaries = [
        clipStartSec,
        ...internalSrcCuts.map((srcSec) => clipStartSec + freezeStart + (srcSec - clip.start) / speed),
        clipEndSec,
      ];
      for (let j = 0; j < boundaries.length - 1; j++) {
        const s = boundaries[j];
        const e = boundaries[j + 1];
        if (e - s < 0.05) continue;
        shots.push({
          index: shots.length,
          startSec: r4(s),
          endSec: r4(e),
          durationSec: r4(e - s),
          startFrame: Math.round(s * fps),
          endFrame: Math.round(e * fps),
          label: `${label} #${j + 1}`,
          source: j === 0 ? 'clip' : 'internal_cut',
        });
      }
    } else {
      shots.push({
        index: shots.length,
        startSec: r4(clipStartSec),
        endSec: r4(clipEndSec),
        durationSec: r4(clipEndSec - clipStartSec),
        startFrame: cursorFrames,
        endFrame: cursorFrames + frames,
        label,
        source: 'clip',
      });
    }
    cursorFrames += frames;
  });

  const totalSeconds = cursorFrames / fps;

  // Gather speech spans from cached STT transcripts (falling back to subtitle layers if no STT)
  let speechSpans: Array<{ startSec: number; endSec: number; wordCount: number }> = [];
  if (opts?.transcriptsByPath && Object.keys(opts.transcriptsByPath).length > 0) {
    const audit = auditSequenceDialogueCuts(seq, opts.transcriptsByPath);
    speechSpans = audit.timelineSpans.map((sp) => ({
      startSec: sp.timelineStart,
      endSec: sp.timelineEnd,
      wordCount: sp.text.trim().split(/\s+/).filter(Boolean).length,
    }));
  } else {
    speechSpans = seq.layers
      .filter((l): l is Extract<(typeof seq.layers)[number], { kind: 'subtitle' }> => l.kind === 'subtitle' && !l.hidden)
      .map((l) => ({
        startSec: l.start,
        endSec: l.end,
        wordCount: l.text.trim().split(/\s+/).filter(Boolean).length,
      }));
  }

  const actMarkers = seq.markers
    .filter((m) => !m.note)
    .map((m) => ({ title: m.label, startSec: markerFrame(m, fps) / fps }));

  return analyzePacingFromShots({
    shots,
    totalSeconds,
    fps,
    profile: opts?.profileOverride !== undefined ? opts.profileOverride : seq.pacingProfile,
    usesInternalCuts: usedInternal,
    speechSpans,
    actMarkers,
    bucketCount: opts?.bucketCount,
  });
}
