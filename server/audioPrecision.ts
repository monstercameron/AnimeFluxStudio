/**
 * Uniform measurement precision and sample-rate constants across all audio analysis,
 * transient detection, loudness metering, silence/beat detection, video scopes,
 * STT transcription, and mix diagnostics.
 */
export const AUDIO_SAMPLE_RATE_HZ = 48000;
export const STT_PCM_SAMPLE_RATE_HZ = 16000;

/** Round time values in seconds to 0.1 ms (4 decimal places). */
export const roundSec = (value: number): number => Number(value.toFixed(4));

/** Round decibel / loudness / LU values to 0.01 dB/LU (2 decimal places). */
export const roundDb = (value: number): number => Number(value.toFixed(2));

/** Round normalized [0, 1] amplitudes, confidence, and strength to 4 decimal places. */
export const roundUnit = (value: number): number => Number(value.toFixed(4));

/** Round tempo readings to 0.01 BPM (2 decimal places). */
export const roundBpm = (value: number): number => Number(value.toFixed(2));

/** Convert a linear sample amplitude (> 0) to dBFS at uniform 0.01 dB precision. */
export const toDbfs = (amplitude: number): number | null =>
  amplitude > 0 ? roundDb(20 * Math.log10(amplitude)) : null;

export interface ToolPrecisionMeta {
  timeUnit: 'seconds';
  timeDecimals: 4;
  timeResolutionMs: number;
  sampleRateHz?: number;
  codecDelayMs?: number;
  fps?: number;
  frameDurationMs?: number;
  amplitudePrecisionDb?: number;
  bpmPrecision?: number;
  lumaIrePrecision?: number;
  uncertaintyNote: string;
}

export function buildPrecisionMeta(opts: {
  timeResolutionMs: number;
  sampleRateHz?: number;
  codecDelayMs?: number;
  fps?: number;
  amplitudePrecisionDb?: number;
  bpmPrecision?: number;
  lumaIrePrecision?: number;
  uncertaintyNote: string;
}): ToolPrecisionMeta {
  const frameDurationMs =
    opts.fps && opts.fps > 0 ? Number((1000 / opts.fps).toFixed(4)) : undefined;
  return {
    timeUnit: 'seconds',
    timeDecimals: 4,
    timeResolutionMs: Number(opts.timeResolutionMs.toFixed(4)),
    ...(opts.sampleRateHz !== undefined ? { sampleRateHz: opts.sampleRateHz } : {}),
    ...(opts.codecDelayMs !== undefined ? { codecDelayMs: opts.codecDelayMs } : {}),
    ...(opts.fps !== undefined ? { fps: Number(opts.fps.toFixed(3)), frameDurationMs } : {}),
    ...(opts.amplitudePrecisionDb !== undefined ? { amplitudePrecisionDb: opts.amplitudePrecisionDb } : {}),
    ...(opts.bpmPrecision !== undefined ? { bpmPrecision: opts.bpmPrecision } : {}),
    ...(opts.lumaIrePrecision !== undefined ? { lumaIrePrecision: opts.lumaIrePrecision } : {}),
    uncertaintyNote: opts.uncertaintyNote,
  };
}
