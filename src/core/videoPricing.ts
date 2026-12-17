/**
 * Published per-second USD rate table for video generation backends.
 * Used for pre-render cost previews, per-clip cost tracking in SQLite,
 * and studio-wide spend summaries. Actual fal.ai billing overrides the
 * estimate whenever returned by the provider.
 */
export type PricingBackendId =
  | 'minimax-h3-local'
  | 'seedance-2.0'
  | 'seedance-2.0-fast'
  | 'seedance-2.5-us'
  | 'seedance-2.5-flash'
  | 'kling-4.5-i2v'
  | 'kling-4.5-t2v'
  | 'kling-4.0-r2v'
  | 'kling-4.0-flash-r2v'
  | 'muse-video-2-v2v'
  | 'muse-video-2-r2v'
  | 'muse-video-2-i2v'
  | 'muse-video-2-continue';

const RATE_PER_SEC_USD: Record<PricingBackendId, Record<'480p' | '720p' | '1080p', number>> = {
  'minimax-h3-local': { '480p': 0, '720p': 0, '1080p': 0 },
  'kling-4.5-i2v': { '480p': 0.049, '720p': 0.197, '1080p': 0.197 },
  'kling-4.5-t2v': { '480p': 0.049, '720p': 0.197, '1080p': 0.197 },
  'kling-4.0-r2v': { '480p': 0.188, '720p': 0.188, '1080p': 0.282 },
  'kling-4.0-flash-r2v': { '480p': 0.126, '720p': 0.126, '1080p': 0.126 },
  'seedance-2.5-us': { '480p': 0.2205, '720p': 0.473, '1080p': 1.164 },
  'seedance-2.5-flash': { '480p': 0.1345, '720p': 0.3024, '1080p': 0.45 },
  'seedance-2.0': { '480p': 0.136, '720p': 0.303, '1080p': 0.68 },
  'seedance-2.0-fast': { '480p': 0.1, '720p': 0.22, '1080p': 0.45 },
  'muse-video-2-v2v': { '480p': 0.16, '720p': 0.16, '1080p': 0.16 },
  'muse-video-2-r2v': { '480p': 0.08, '720p': 0.08, '1080p': 0.08 },
  'muse-video-2-i2v': { '480p': 0.08, '720p': 0.08, '1080p': 0.08 },
  'muse-video-2-continue': { '480p': 0.08, '720p': 0.08, '1080p': 0.08 },
};

/** Published per-image USD cost for Meta Muse Image 2 edit (`meta/muse-image-2/edit`). */
export const MUSE_IMAGE_2_EDIT_COST_USD = 0.01;

export function ratePerSecondUsd(backend: string, resolution: string): number {
  const table = RATE_PER_SEC_USD[backend as PricingBackendId];
  if (!table) return 0;
  const res = resolution === '1080p' ? '1080p' : resolution === '720p' ? '720p' : '480p';
  return table[res];
}

export function estimateVideoCostUsd(backend: string, resolution: string, durationSec: number): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 0;
  const rate = ratePerSecondUsd(backend, resolution);
  return Number((rate * durationSec).toFixed(4));
}

/**
 * Estimates total USD cost for a style-locked Meta Muse Video 2 shot:
 * video passes (`1 + retries`) at the chosen Muse Video 2 backend rate plus optional
 * $0.01 Muse Image 2 2D-cel first-frame anchor repaint (reused across retries).
 */
export function estimateMuse2ShotCostUsd(
  durationSec: number,
  opts?: { backend?: string; repaintFirstFrame?: boolean; retries?: number }
): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 0;
  const backend = opts?.backend ?? 'muse-video-2-v2v';
  const rate = ratePerSecondUsd(backend, '720p');
  const retries =
    typeof opts?.retries === 'number' && Number.isFinite(opts.retries)
      ? Math.max(0, Math.floor(opts.retries))
      : 0;
  const passes = 1 + retries;
  const repaintCost = (opts?.repaintFirstFrame ?? true) ? MUSE_IMAGE_2_EDIT_COST_USD : 0;
  return Number((rate * durationSec * passes + repaintCost).toFixed(4));
}

export function formatUsd(amount: number | null | undefined): string {
  const n = typeof amount === 'number' && Number.isFinite(amount) ? amount : 0;
  if (n === 0) return '$0.00';
  // The sign goes before the dollar sign; the magnitude is formatted as the positive amount would be
  const sign = n < 0 ? '-' : '';
  const magnitude = Math.abs(n);
  return `${sign}${magnitude < 0.01 ? `$${magnitude.toFixed(4)}` : `$${magnitude.toFixed(2)}`}`;
}
