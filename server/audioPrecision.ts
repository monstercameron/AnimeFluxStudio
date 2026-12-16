/**
 * Uniform measurement precision and sample-rate constants across all audio analysis,
 * transient detection, loudness metering, silence/beat detection, and mix diagnostics.
 */
export const AUDIO_SAMPLE_RATE_HZ = 48000;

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
