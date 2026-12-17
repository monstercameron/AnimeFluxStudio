import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { newCue, reverbPresets, samples } from '../src/core/sequenceAudio';
import { clipFrames } from '../src/core/sequence';
import { AUDIO_SAMPLE_RATE_HZ, buildPrecisionMeta, roundDb, roundSec } from './audioPrecision';
import { measureLoudnessFile } from './episodeLoudness';
import { createLogger } from './logger';
import { loadCut, saveCut } from './sequence';
import { probeMedia, sourcePath } from './sequenceMedia';
import { buildAudioFxFilters, writeMixWindow, type MediaCache } from './sequenceMix';

const log = createLogger('audio-mastering-pro');

function runExec(cmd: 'ffmpeg' | 'ffprobe', args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 25 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`${cmd} failed: ${String(stderr || err.message).slice(-600)}`));
      } else {
        resolve(stdout);
      }
    });
  });
}

async function probeAudioStream(absFile: string) {
  const raw = await runExec('ffprobe', [
    '-v', 'error',
    '-print_format', 'json',
    '-show_streams',
    '-show_format',
    absFile,
  ]);
  const parsed = JSON.parse(raw) as {
    format?: { duration?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      channels?: number;
      channel_layout?: string;
      sample_rate?: string;
      bit_rate?: string;
    }>;
  };
  const a = (parsed.streams ?? []).find((s) => s.codec_type === 'audio');
  const v = (parsed.streams ?? []).find((s) => s.codec_type === 'video');
  return {
    durationSeconds: roundSec(Number(parsed.format?.duration ?? 0)),
    hasVideo: Boolean(v),
    codec: a?.codec_name ?? null,
    channels: a?.channels ?? 0,
    channelLayout: a?.channel_layout ?? null,
    sampleRateHz: Number(a?.sample_rate ?? 0),
    bitrateKbps: a?.bit_rate ? Math.round(Number(a.bit_rate) / 1000) : null,
  };
}

export const cleanAudioAssetInput = z.object({
  path: z.string().min(1).describe('Studio-relative audio or video path inside assets/ or exports/.'),
  denoiseMode: z
    .enum(['fft', 'nlmeans', 'off'])
    .default('fft')
    .describe('Noise reduction engine: "fft" (afftdn spectral, default), "nlmeans" (anlmdn broadband), or "off".'),
  denoiseStrengthDb: z
    .number()
    .min(0)
    .max(30)
    .default(12)
    .describe('Noise reduction attenuation in dB (0–30, default 12).'),
  noiseFloorDb: z
    .number()
    .min(-80)
    .max(-20)
    .default(-50)
    .describe('Estimated background noise floor in dBFS (-80 to -20, default -50).'),
  declip: z.boolean().default(true).describe('Repair digitally clipped peaks via adeclip before filtering.'),
  declick: z.boolean().default(true).describe('Remove impulsive clicks/pops via adeclick.'),
  highpassHz: z
    .number()
    .min(0)
    .max(500)
    .default(85)
    .describe('Sub-rumble high-pass filter cutoff in Hz (0 to disable, default 85 Hz).'),
  deesser: z
    .number()
    .min(0)
    .max(1)
    .default(0.25)
    .describe('Vocal sibilance taming intensity (0 off to 1 max, default 0.25).'),
  dialoguePresenceDb: z
    .number()
    .min(-6)
    .max(6)
    .default(1.5)
    .describe('Optional vocal presence boost at 2.6 kHz in dB (default +1.5 dB).'),
  normalizeTargetLufs: z
    .number()
    .min(-30)
    .max(-10)
    .optional()
    .describe('Optional EBU R128 normalization target (e.g. -16 LUFS; omit to preserve original loudness).'),
  ceilingDbtp: z.number().min(-6).max(-0.5).default(-1.5).describe('True-peak limiter ceiling in dBTP (default -1.5).'),
  outputName: z.string().trim().max(120).optional().describe('Optional output base name under assets/edit-media/cleaned/.'),
});

/**
 * Runs broadcast-grade audio restoration & noise reduction at 48 kHz floating-point precision,
 * reporting exact before/after EBU R128 loudness and true peak.
 */
export async function cleanAudioAsset(rawInput: z.input<typeof cleanAudioAssetInput>) {
  const input = cleanAudioAssetInput.parse(rawInput);
  const absIn = await sourcePath(input.path, 'audio-analysis');
  const beforeLoud = await measureLoudnessFile(absIn);

  const steps: string[] = ['aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=stereo'];
  if (input.declip) steps.push('adeclip');
  if (input.declick) steps.push('adeclick');
  if (input.denoiseMode !== 'off' && input.denoiseStrengthDb > 0) {
    if (input.denoiseMode === 'nlmeans') {
      const s = Math.max(0.0001, Math.min(0.04, 0.0005 * (input.denoiseStrengthDb / 10)));
      steps.push(`anlmdn=s=${s.toFixed(5)}:p=0.002:r=0.006`);
    } else {
      steps.push(`afftdn=nr=${input.denoiseStrengthDb.toFixed(2)}:nf=${input.noiseFloorDb.toFixed(2)}:tn=1`);
    }
  }
  if (input.highpassHz > 0) steps.push(`highpass=f=${input.highpassHz.toFixed(1)}`);
  if (input.deesser > 0) steps.push(`deesser=i=${input.deesser.toFixed(3)}:m=0.5:f=0.5:s=o`);
  if (input.dialoguePresenceDb !== 0) {
    steps.push(`equalizer=f=2600:t=q:w=1.2:g=${input.dialoguePresenceDb.toFixed(2)}`);
  }
  if (input.normalizeTargetLufs !== undefined) {
    steps.push(`loudnorm=I=${input.normalizeTargetLufs.toFixed(1)}:TP=${input.ceilingDbtp.toFixed(1)}:LRA=7`);
  } else {
    const linLimit = Math.pow(10, input.ceilingDbtp / 20);
    steps.push(`alimiter=limit=${linLimit.toFixed(6)}:level=disabled`);
  }

  const base = (input.outputName ?? path.basename(input.path, path.extname(input.path)))
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .slice(0, 72);
  const fileName = `${base}-cleaned-${randomUUID().slice(0, 8)}.wav`;
  const relativePath = `assets/edit-media/cleaned/${fileName}`;
  const absOut = path.resolve(relativePath);
  await fs.mkdir(path.dirname(absOut), { recursive: true });

  await runExec('ffmpeg', [
    '-y', '-v', 'error',
    '-i', absIn,
    '-vn',
    '-af', steps.join(','),
    '-ar', String(AUDIO_SAMPLE_RATE_HZ),
    '-ac', '2',
    '-c:a', 'pcm_f32le',
    absOut,
  ]);

  const [afterLoud, info] = await Promise.all([
    measureLoudnessFile(absOut),
    probeAudioStream(absOut),
  ]);

  log.info('audio.cleaned', {
    source: input.path,
    output: relativePath,
    denoiseMode: input.denoiseMode,
    beforeLufs: beforeLoud.integratedLufs,
    afterLufs: afterLoud.integratedLufs,
  });

  return {
    ok: true,
    sourcePath: input.path,
    outputPath: relativePath,
    durationSeconds: info.durationSeconds,
    filterChain: steps,
    before: {
      integratedLufs: beforeLoud.integratedLufs === null ? null : roundDb(beforeLoud.integratedLufs),
      truePeakDbtp: beforeLoud.truePeakDbtp === null ? null : roundDb(beforeLoud.truePeakDbtp),
      loudnessRangeLu: beforeLoud.loudnessRangeLu === null ? null : roundDb(beforeLoud.loudnessRangeLu),
    },
    after: {
      integratedLufs: afterLoud.integratedLufs === null ? null : roundDb(afterLoud.integratedLufs),
      truePeakDbtp: afterLoud.truePeakDbtp === null ? null : roundDb(afterLoud.truePeakDbtp),
      loudnessRangeLu: afterLoud.loudnessRangeLu === null ? null : roundDb(afterLoud.loudnessRangeLu),
    },
    precision: buildPrecisionMeta({
      timeResolutionMs: 0.1,
      sampleRateHz: AUDIO_SAMPLE_RATE_HZ,
      amplitudePrecisionDb: 0.01,
      uncertaintyNote: '48 kHz 32-bit float restoration WAV; EBU R128 loudness and true peak measured to 0.01 dB.',
    }),
  };
}

const sfxLayerSchema = z.object({
  path: z.string().min(1).describe('Studio-relative audio path in assets/ or exports/.'),
  offsetSec: z.number().min(0).max(60).default(0).describe('Layer start offset in seconds (0.1 ms precision).'),
  trimStartSec: z.number().min(0).optional().describe('Optional source trim-in seconds.'),
  trimDurationSec: z.number().positive().optional().describe('Optional max duration from source in seconds.'),
  gainDb: z.number().min(-48).max(18).default(0).describe('Layer gain in dB.'),
  pan: z.number().min(-1).max(1).default(0).describe('Stereo pan (-1 full left, 0 center, +1 full right).'),
  pitchSemitones: z.number().min(-12).max(12).default(0).describe('Optional varispeed pitch shift in semitones (-12 to +12).'),
  highpassHz: z.number().min(20).max(4000).optional(),
  lowpassHz: z.number().min(400).max(22000).optional(),
  reverbPreset: z.enum(reverbPresets).optional(),
  reverbWet: z.number().min(0).max(1).default(0.35),
  fadeInSec: z.number().min(0).max(5).default(0.005),
  fadeOutSec: z.number().min(0).max(5).default(0.05),
});

export const layerSfxDesignInput = z.object({
  name: z.string().trim().min(1).max(120).describe('Descriptive SFX name (e.g. "breaker-impact-slam", "katana-clash-layered").'),
  layers: z.array(sfxLayerSchema).min(1).max(8).describe('1 to 8 studio SFX stems to stack, time-align, pitch, pan, and shape.'),
  subDrop: z
    .object({
      atSec: z.number().min(0).default(0).describe('Sub-bass impact hit timestamp in seconds.'),
      freqHz: z.number().min(32).max(110).default(58).describe('Sub-bass fundamental frequency in Hz (default 58 Hz).'),
      durationSec: z.number().min(0.1).max(3).default(0.55).describe('Sub-bass decay duration in seconds.'),
      gainDb: z.number().min(-30).max(0).default(-6).describe('Sub-bass layer gain in dB (default -6 dB).'),
    })
    .optional()
    .describe('Optional synthesized theatrical sub-bass boom layer for anime impacts & clashes.'),
  stereoWidth: z.number().min(0).max(2).default(1.15).describe('Final composite stereo width (default 1.15).'),
  ceilingDbtp: z.number().min(-6).max(-0.5).default(-1.5).describe('True-peak ceiling in dBTP (default -1.5).'),
  placeInSequence: z
    .object({
      cutId: z.string().uuid().optional(),
      revision: z.number().int().nonnegative(),
      atSec: z.number().nonnegative().describe('Exact timeline placement timestamp in seconds.'),
      role: z.enum(['sfx', 'music', 'dialogue']).default('sfx'),
    })
    .optional()
    .describe('Optional: place the composite SFX WAV straight onto the sequence timeline.'),
});

/**
 * Stacks, time-aligns (0.1 ms), pitches, pans, shapes, and optionally adds a sub-bass drop
 * to produce a single cinema-grade composite 48 kHz SFX WAV asset.
 */
export async function layerSfxDesign(
  db: DatabaseSync | null,
  rawInput: z.input<typeof layerSfxDesignInput>
) {
  const input = layerSfxDesignInput.parse(rawInput);
  const resolved = await Promise.all(
    input.layers.map(async (layer) => {
      const abs = await sourcePath(layer.path, 'audio-analysis');
      const meta = await probeMedia(abs, 'audio');
      return { layer, abs, meta };
    })
  );

  const args: string[] = ['-y', '-v', 'error'];
  const chains: string[] = [];
  const mixLabels: string[] = [];
  let inIdx = 0;

  for (let i = 0; i < resolved.length; i++) {
    const { layer, abs } = resolved[i];
    args.push('-i', abs);
    const filters: string[] = ['aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=stereo'];
    if (layer.trimStartSec !== undefined || layer.trimDurationSec !== undefined) {
      const st = layer.trimStartSec ?? 0;
      const parts = [`start=${st.toFixed(4)}`];
      if (layer.trimDurationSec !== undefined) parts.push(`duration=${layer.trimDurationSec.toFixed(4)}`);
      filters.push(`atrim=${parts.join(':')}`, 'asetpts=PTS-STARTPTS');
    }
    if (layer.pitchSemitones !== 0) {
      const rateFactor = Math.pow(2, layer.pitchSemitones / 12);
      const targetRate = Math.round(AUDIO_SAMPLE_RATE_HZ * rateFactor);
      filters.push(`asetrate=${targetRate}`, 'aresample=48000');
    }
    const fx = buildAudioFxFilters({
      ...(layer.highpassHz || layer.lowpassHz ? { eq: { highpassHz: layer.highpassHz, lowpassHz: layer.lowpassHz } } : {}),
      ...(layer.reverbPreset ? { reverb: { preset: layer.reverbPreset, wet: layer.reverbWet } } : {}),
    });
    filters.push(...fx);
    if (layer.gainDb !== 0) filters.push(`volume=${layer.gainDb.toFixed(2)}dB`);
    if (layer.pan !== 0) {
      const l = Math.min(1, 1 - Math.max(0, layer.pan));
      const r = Math.min(1, 1 + Math.min(0, layer.pan));
      filters.push(`pan=stereo|c0=${l.toFixed(4)}*c0|c1=${r.toFixed(4)}*c1`);
    }
    if (layer.fadeInSec > 0) filters.push(`afade=t=in:st=0:d=${layer.fadeInSec.toFixed(4)}`);
    if (layer.offsetSec > 0) {
      const delaySamples = Math.round(layer.offsetSec * AUDIO_SAMPLE_RATE_HZ);
      filters.push(`adelay=${delaySamples}S:all=1`);
    }
    const lbl = `sfx${i}`;
    chains.push(`[${inIdx}:a]${filters.join(',')}[${lbl}]`);
    mixLabels.push(`[${lbl}]`);
    inIdx++;
  }

  if (input.subDrop) {
    const sd = input.subDrop;
    args.push('-f', 'lavfi', '-i', `sine=frequency=${sd.freqHz.toFixed(1)}:sample_rate=48000:duration=${sd.durationSec.toFixed(4)}`);
    const delaySamples = Math.round(sd.atSec * AUDIO_SAMPLE_RATE_HZ);
    const sdFilters = [
      'aformat=sample_fmts=fltp:channel_layouts=stereo',
      `afade=t=in:st=0:d=0.008`,
      `afade=t=out:st=0.02:d=${Math.max(0.05, sd.durationSec - 0.02).toFixed(4)}:curve=exp`,
      `volume=${sd.gainDb.toFixed(2)}dB`,
      ...(delaySamples > 0 ? [`adelay=${delaySamples}S:all=1`] : []),
    ];
    chains.push(`[${inIdx}:a]${sdFilters.join(',')}[subdrop]`);
    mixLabels.push('[subdrop]');
    inIdx++;
  }

  const linLimit = Math.pow(10, input.ceilingDbtp / 20);
  const masterSteps = [
    mixLabels.length > 1
      ? `${mixLabels.join('')}amix=inputs=${mixLabels.length}:normalize=0:duration=longest`
      : `${mixLabels[0]}anull`,
    ...(input.stereoWidth !== 1 ? [`stereotools=mlev=1:slev=${input.stereoWidth.toFixed(4)}`] : []),
    `aresample=192000`,
    `alimiter=limit=${linLimit.toFixed(6)}:level=disabled`,
    `aresample=48000`,
  ];
  chains.push(`${masterSteps.join(',')}[out]`);

  const slug = input.name.toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'sfx';
  const relativePath = `assets/edit-media/sfx-designed/${slug}-${randomUUID().slice(0, 8)}.wav`;
  const absOut = path.resolve(relativePath);
  await fs.mkdir(path.dirname(absOut), { recursive: true });

  await runExec('ffmpeg', [
    ...args,
    '-filter_complex', chains.join(';'),
    '-map', '[out]',
    '-ar', String(AUDIO_SAMPLE_RATE_HZ),
    '-ac', '2',
    '-c:a', 'pcm_f32le',
    absOut,
  ]);

  const [info, loud] = await Promise.all([probeAudioStream(absOut), measureLoudnessFile(absOut)]);

  let placement: { cutId: string | null; revision: number; cueId: string; atSec: number; atFrame: number } | null = null;
  let seqFps: number | undefined;
  if (input.placeInSequence && db) {
    const p = input.placeInSequence;
    const saved = loadCut(db, p.cutId);
    if (saved.revision !== p.revision) {
      throw new Error(
        `Stale revision: expected ${p.revision}, current is ${saved.revision}. Designed SFX WAV was still saved at ${relativePath}.`
      );
    }
    seqFps = saved.sequence.fps;
    const cue = newCue(relativePath, Math.max(0.05, info.durationSeconds), p.role, roundSec(p.atSec), input.name);
    const nextSeq = { ...saved.sequence, audioCues: [...saved.sequence.audioCues, cue] };
    const next = saveCut(db, p.revision, nextSeq, p.cutId);
    placement = {
      cutId: p.cutId ?? null,
      revision: next.revision,
      cueId: cue.id,
      atSec: roundSec(p.atSec),
      atFrame: Math.round(p.atSec * saved.sequence.fps),
    };
  }

  return {
    ok: true,
    name: input.name,
    outputPath: relativePath,
    layerCount: input.layers.length + (input.subDrop ? 1 : 0),
    durationSeconds: info.durationSeconds,
    loudness: {
      integratedLufs: loud.integratedLufs === null ? null : roundDb(loud.integratedLufs),
      truePeakDbtp: loud.truePeakDbtp === null ? null : roundDb(loud.truePeakDbtp),
    },
    placement,
    precision: buildPrecisionMeta({
      timeResolutionMs: 0.1,
      sampleRateHz: AUDIO_SAMPLE_RATE_HZ,
      fps: seqFps,
      amplitudePrecisionDb: 0.01,
      uncertaintyNote: '48 kHz 32-bit float layered SFX with 192 kHz oversampled true-peak limiting.',
    }),
  };
}

export const masterAudioStereoOrSurroundInput = z.object({
  path: z
    .string()
    .min(1)
    .optional()
    .describe('Studio-relative audio WAV or video MP4/MOV/MKV path to master. Provide either path or cutId.'),
  cutId: z
    .string()
    .uuid()
    .optional()
    .describe('Saved sequence cut ID to render with discrete 4-bus stereo or 5.1 spatial routing. Provide either path or cutId.'),
  layout: z
    .enum(['stereo', 'surround_5_1'])
    .default('stereo')
    .describe('Target delivery channel layout: "stereo" (2.0 streaming/YouTube) or "surround_5_1" (theatrical 6-channel 5.1 FL/FR/FC/LFE/BL/BR).'),
  targetLufs: z
    .number()
    .min(-28)
    .max(-10)
    .optional()
    .describe('EBU R128 loudness target in LUFS (defaults to -16 LUFS for stereo streaming, -24 LUFS for 5.1 cinema/broadcast).'),
  ceilingDbtp: z.number().min(-6).max(-0.5).default(-1.0).describe('True-peak ceiling in dBTP (default -1.0 dBTP).'),
  stereoWidth: z.number().min(0).max(2).default(1.12).describe('M/S stereo imaging width before surround/limiting (default 1.12).'),
  denoiseStrengthDb: z
    .number()
    .min(0)
    .max(24)
    .default(0)
    .describe('Optional gentle master spectral noise reduction in dB (0 off, default 0).'),
  glueCompression: z.boolean().default(true).describe('Apply subtle master-bus glue compression (ratio 1.8:1) for cohesive anime polish.'),
  audioCodec: z
    .enum(['aac', 'ac3', 'eac3', 'wav'])
    .optional()
    .describe('Output audio codec: "aac" (default for MP4), "ac3" / "eac3" (Dolby Digital 5.1), or "wav" (uncompressed 48 kHz master WAV).'),
  outputPath: z
    .string()
    .trim()
    .optional()
    .describe('Optional studio-relative output path under exports/.'),
});

/**
 * Broadcast Stereo (2.0) and Theatrical 5.1 Surround (FL/FR/FC/LFE/BL/BR) mastering engine.
 * - For a `cutId` + `surround_5_1`: renders true discrete 4-bus 5.1 spatial stems
 *   (dialogue anchored to Center FC, music wide across FL/FR/BL/BR, sfx enveloping + <90 Hz LFE!).
 * - For an existing `path` (MP4 or WAV): applies optional denoise, M/S stereo imaging, glue compression,
 *   5.1 theatrical surround upmix (`surround`), EBU R128 loudness normalization + 192 kHz oversampled limiter,
 *   and losslessly re-muxes video (`-c:v copy`) while preserving embedded chapters & soft subtitles!
 */
export async function masterAudioStereoOrSurround(
  db: DatabaseSync | null,
  rawInput: z.input<typeof masterAudioStereoOrSurroundInput>
) {
  const input = masterAudioStereoOrSurroundInput.parse(rawInput);
  if (Boolean(input.path) === Boolean(input.cutId)) {
    throw new Error('Provide exactly one of path or cutId.');
  }

  const isSurround = input.layout === 'surround_5_1';
  const targetLufs = input.targetLufs ?? (isSurround ? -24 : -16);
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'animeflux-master-'));

  try {
    let sourceAudioFile: string;
    let sourceVideoFile: string | null = null;
    let seqFps: number | undefined;
    let defaultName = 'master';
    let beforeLoud: { integratedLufs: number | null; truePeakDbtp: number | null; loudnessRangeLu: number | null };

    if (input.cutId) {
      if (!db) throw new Error('Database connection required to master a saved sequence cutId.');
      const saved = loadCut(db, input.cutId);
      const seq = saved.sequence;
      seqFps = seq.fps;
      const totalFrames = seq.clips.reduce((sum, c) => sum + clipFrames(c, seq.fps), 0);
      if (!totalFrames) throw new Error('Sequence has no picture clips to master.');
      const totalSamples = samples(totalFrames / seq.fps);
      const cache: MediaCache = new Map();
      defaultName = (seq.name || 'episode').replace(/[^a-zA-Z0-9-_]+/g, '-').slice(0, 60);

      if (isSurround) {
        // True discrete 4-bus 5.1 spatial routing!
        const dlgWav = path.join(workDir, 'bus-dialogue.wav');
        const musWav = path.join(workDir, 'bus-music.wav');
        const sfxWav = path.join(workDir, 'bus-sfx.wav');
        const prodWav = path.join(workDir, 'bus-production.wav');
        const dirs = ['w-dlg', 'w-mus', 'w-sfx', 'w-prod'].map((d) => path.join(workDir, d));
        await Promise.all(dirs.map((d) => fs.mkdir(d, { recursive: true })));
        await Promise.all([
          writeMixWindow(seq, 0, totalSamples, dlgWav, dirs[0], cache, 'dialogue'),
          writeMixWindow(seq, 0, totalSamples, musWav, dirs[1], cache, 'music'),
          writeMixWindow(seq, 0, totalSamples, sfxWav, dirs[2], cache, 'sfx'),
          writeMixWindow(seq, 0, totalSamples, prodWav, dirs[3], cache, 'production'),
        ]);
        const discrete51 = path.join(workDir, 'discrete-51.wav');
        // Route:
        // [0] dialogue -> Center (FC=0.85*(c0+c1)/2) + subtle L/R width (0.18)
        // [1] music -> wide FL/FR (0.85) + surround BL/BR (0.42) + gentle LFE (<85Hz @ 0.25)
        // [2] sfx -> enveloping FL/FR (0.80) + surround BL/BR (0.55) + Center (0.25) + LFE (<95Hz @ 0.70)
        // [3] production -> balanced FL/FR (0.65) + Center (0.45) + subtle BL/BR (0.20)
        const graph = [
          '[0:a]pan=5.1|FL=0.18*c0|FR=0.18*c1|FC=0.45*c0+0.45*c1|LFE=0*c0|BL=0.05*c0|BR=0.05*c1[b0]',
          '[1:a]asplit=2[m_main][m_lfe]',
          '[m_lfe]lowpass=f=85,pan=mono|c0=0.25*c0+0.25*c1[mlfe_m]',
          '[m_main]pan=5.1|FL=0.85*c0|FR=0.85*c1|FC=0.12*c0+0.12*c1|LFE=0*c0|BL=0.42*c0|BR=0.42*c1[m51]',
          '[2:a]asplit=2[s_main][s_lfe]',
          '[s_lfe]lowpass=f=95,pan=mono|c0=0.55*c0+0.55*c1[slfe_m]',
          '[s_main]pan=5.1|FL=0.80*c0|FR=0.80*c1|FC=0.15*c0+0.15*c1|LFE=0*c0|BL=0.55*c0|BR=0.55*c1[s51]',
          '[3:a]pan=5.1|FL=0.65*c0|FR=0.65*c1|FC=0.25*c0+0.25*c1|LFE=0*c0|BL=0.20*c0|BR=0.20*c1[b3]',
          '[mlfe_m][slfe_m]amix=inputs=2:normalize=0,pan=5.1|FL=0*c0|FR=0*c0|FC=0*c0|LFE=1.0*c0|BL=0*c0|BR=0*c0[lfe51]',
          '[b0][m51][s51][b3][lfe51]amix=inputs=5:normalize=0:duration=first[out51]',
        ].join(';');
        await runExec('ffmpeg', [
          '-y', '-v', 'error',
          '-i', dlgWav, '-i', musWav, '-i', sfxWav, '-i', prodWav,
          '-filter_complex', graph,
          '-map', '[out51]',
          '-ar', String(AUDIO_SAMPLE_RATE_HZ),
          '-c:a', 'pcm_f32le',
          discrete51,
        ]);
        sourceAudioFile = discrete51;
      } else {
        const mixWav = path.join(workDir, 'mix-stereo.wav');
        const mixDir = path.join(workDir, 'w-mix');
        await fs.mkdir(mixDir, { recursive: true });
        await writeMixWindow(seq, 0, totalSamples, mixWav, mixDir, cache);
        sourceAudioFile = mixWav;
      }
      beforeLoud = await measureLoudnessFile(sourceAudioFile);
    } else {
      const absIn = await sourcePath(input.path!, 'audio-analysis');
      const info = await probeAudioStream(absIn);
      if (info.channels <= 0) throw new Error(`File "${input.path}" contains no audio stream.`);
      sourceAudioFile = absIn;
      if (info.hasVideo) sourceVideoFile = absIn;
      defaultName = path.basename(input.path!, path.extname(input.path!));
      beforeLoud = await measureLoudnessFile(absIn);
    }

    const codec = input.audioCodec ?? (sourceVideoFile ? 'aac' : 'wav');
    const outExt =
      codec === 'wav'
        ? '.wav'
        : sourceVideoFile
          ? path.extname(sourceVideoFile).toLowerCase() || '.mp4'
          : codec === 'ac3'
            ? '.ac3'
            : codec === 'eac3'
              ? '.eac3'
              : '.m4a';

    let relOut: string;
    if (input.outputPath) {
      const norm = input.outputPath.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!norm.startsWith('exports/') || norm.includes('..')) {
        throw new Error('outputPath must be inside exports/.');
      }
      relOut = norm;
    } else {
      const tag = isSurround ? '5.1-Master' : 'Stereo-Master';
      relOut = `exports/sequences/${defaultName}-${tag}-${randomUUID().slice(0, 6)}${outExt}`;
    }
    const absOut = path.resolve(relOut);
    await fs.mkdir(path.dirname(absOut), { recursive: true });

    // Build mastering DSP chain
    const masterSteps: string[] = ['aresample=48000'];
    if (input.denoiseStrengthDb > 0) {
      masterSteps.push(`afftdn=nr=${input.denoiseStrengthDb.toFixed(2)}:nf=-52:tn=1`);
    }
    if (!isSurround || !input.cutId) {
      // M/S stereo imaging before optional surround upmix
      if (input.stereoWidth !== 1) {
        masterSteps.push(`stereotools=mlev=1:slev=${input.stereoWidth.toFixed(4)}`);
      }
    }
    if (input.glueCompression) {
      masterSteps.push('acompressor=threshold=0.14:ratio=1.8:attack=15:release=160:makeup=1');
    }
    if (isSurround && !input.cutId) {
      masterSteps.push('surround=chl_out=5.1:lfe_low=90:lfe_high=120');
    }
    masterSteps.push(`loudnorm=I=${targetLufs.toFixed(1)}:TP=${input.ceilingDbtp.toFixed(1)}:LRA=8`);
    const linLimit = Math.pow(10, (input.ceilingDbtp - 0.15) / 20);
    masterSteps.push(`aresample=192000`, `alimiter=limit=${linLimit.toFixed(6)}:level=disabled`, `aresample=48000`);

    const codecArgs: string[] =
      codec === 'wav'
        ? ['-c:a', 'pcm_f32le', '-rf64', 'auto']
        : codec === 'ac3'
          ? ['-c:a', 'ac3', '-b:a', isSurround ? '448k' : '256k']
          : codec === 'eac3'
            ? ['-c:a', 'eac3', '-b:a', isSurround ? '640k' : '320k']
            : ['-c:a', 'aac', '-profile:a', 'aac_low', '-b:a', isSurround ? '448k' : '256k'];

    const ffmpegArgs: string[] = ['-y', '-v', 'error', '-i', sourceAudioFile];
    if (sourceVideoFile && codec !== 'wav') {
      // Lossless video + chapter + soft-subtitle preservation while upgrading audio!
      ffmpegArgs.push(
        '-map', '0:v:0',
        '-map', '0:a:0',
        '-map', '0:s?',
        '-map_chapters', '0',
        '-map_metadata', '0',
        '-c:v', 'copy',
        '-c:s', 'copy',
        '-af', masterSteps.join(','),
        ...codecArgs,
        '-ar', String(AUDIO_SAMPLE_RATE_HZ),
        '-ac', isSurround ? '6' : '2',
        '-movie_timescale', '1000',
        '-movflags', '+faststart',
        absOut
      );
    } else {
      ffmpegArgs.push(
        '-vn',
        '-map', '0:a:0',
        '-af', masterSteps.join(','),
        ...codecArgs,
        '-ar', String(AUDIO_SAMPLE_RATE_HZ),
        '-ac', isSurround ? '6' : '2',
        absOut
      );
    }

    await runExec('ffmpeg', ffmpegArgs);

    const [afterLoud, outInfo] = await Promise.all([
      measureLoudnessFile(absOut),
      probeAudioStream(absOut),
    ]);

    log.info('audio.mastered', {
      output: relOut,
      layout: input.layout,
      channels: outInfo.channels,
      codec: outInfo.codec,
      afterLufs: afterLoud.integratedLufs,
      afterTruePeak: afterLoud.truePeakDbtp,
    });

    return {
      ok: true,
      outputPath: relOut,
      layout: input.layout,
      discreteBusRouting: Boolean(input.cutId && isSurround),
      channels: outInfo.channels,
      channelLayout: outInfo.channelLayout,
      codec: outInfo.codec,
      bitrateKbps: outInfo.bitrateKbps,
      durationSeconds: outInfo.durationSeconds,
      targetLufs,
      ceilingDbtp: input.ceilingDbtp,
      before: {
        integratedLufs: beforeLoud.integratedLufs === null ? null : roundDb(beforeLoud.integratedLufs),
        truePeakDbtp: beforeLoud.truePeakDbtp === null ? null : roundDb(beforeLoud.truePeakDbtp),
        loudnessRangeLu: beforeLoud.loudnessRangeLu === null ? null : roundDb(beforeLoud.loudnessRangeLu),
      },
      after: {
        integratedLufs: afterLoud.integratedLufs === null ? null : roundDb(afterLoud.integratedLufs),
        truePeakDbtp: afterLoud.truePeakDbtp === null ? null : roundDb(afterLoud.truePeakDbtp),
        loudnessRangeLu: afterLoud.loudnessRangeLu === null ? null : roundDb(afterLoud.loudnessRangeLu),
      },
      precision: buildPrecisionMeta({
        timeResolutionMs: 0.1,
        sampleRateHz: AUDIO_SAMPLE_RATE_HZ,
        fps: seqFps,
        amplitudePrecisionDb: 0.01,
        uncertaintyNote: `48 kHz mastering with 192 kHz oversampled true-peak limiting (${isSurround ? '6-channel 5.1 FL/FR/FC/LFE/BL/BR' : '2.0 Stereo'}).`,
      }),
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
