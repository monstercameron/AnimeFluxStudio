import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateVideoCostUsd, formatUsd, ratePerSecondUsd } from '../../src/core/videoPricing.ts';
import { VIDEO_MODELS } from '../../src/core/studioSettings.ts';

test('every video model and resolution has the published per-second rate', () => {
  const rates: Array<[string, Record<'480p' | '720p' | '1080p', number>]> = [
    ['minimax-h3-local', { '480p': 0, '720p': 0, '1080p': 0 }],
    ['kling-4.5-i2v', { '480p': 0.049, '720p': 0.197, '1080p': 0.197 }],
    ['kling-4.5-t2v', { '480p': 0.049, '720p': 0.197, '1080p': 0.197 }],
    ['kling-4.0-r2v', { '480p': 0.188, '720p': 0.188, '1080p': 0.282 }],
    ['kling-4.0-flash-r2v', { '480p': 0.126, '720p': 0.126, '1080p': 0.126 }],
    ['seedance-2.5-us', { '480p': 0.2205, '720p': 0.473, '1080p': 1.164 }],
    ['seedance-2.5-flash', { '480p': 0.1345, '720p': 0.3024, '1080p': 0.45 }],
    ['seedance-2.0', { '480p': 0.136, '720p': 0.303, '1080p': 0.68 }],
    ['seedance-2.0-fast', { '480p': 0.1, '720p': 0.22, '1080p': 0.45 }],
  ];
  for (const [backend, byRes] of rates) {
    for (const res of ['480p', '720p', '1080p'] as const) {
      assert.equal(ratePerSecondUsd(backend, res), byRes[res], `${backend} ${res}`);
    }
  }
});

test('the rate rises with resolution for every paid backend', () => {
  for (const { id } of VIDEO_MODELS) {
    const low = ratePerSecondUsd(id, '480p');
    const mid = ratePerSecondUsd(id, '720p');
    const high = ratePerSecondUsd(id, '1080p');
    assert.ok(low <= mid && mid <= high, `${id}: ${low} ${mid} ${high}`);
  }
});

test('every model offered in Settings has a rate, and only the local model is free', () => {
  for (const { id } of VIDEO_MODELS) {
    const rate = ratePerSecondUsd(id, '480p');
    assert.equal(typeof rate, 'number', id);
    if (id === 'minimax-h3-local') assert.equal(rate, 0);
    else assert.ok(rate > 0, `${id} has no rate`);
  }
});

test('the cost of a clip is its rate times its length, for each paid tier', () => {
  assert.equal(estimateVideoCostUsd('seedance-2.5-us', '1080p', 10), 11.64);
  assert.equal(estimateVideoCostUsd('seedance-2.5-flash', '720p', 5), 1.512);
  assert.equal(estimateVideoCostUsd('seedance-2.0', '720p', 4), 1.212);
  assert.equal(estimateVideoCostUsd('seedance-2.0-fast', '480p', 15), 1.5);
  assert.equal(estimateVideoCostUsd('kling-4.5-i2v', '480p', 10), 0.49);
  assert.equal(estimateVideoCostUsd('kling-4.5-i2v', '1080p', 10), 1.97);
  assert.equal(estimateVideoCostUsd('kling-4.5-t2v', '720p', 10), 1.97);
  assert.equal(estimateVideoCostUsd('kling-4.0-r2v', '720p', 10), 1.88);
  assert.equal(estimateVideoCostUsd('kling-4.0-r2v', '1080p', 10), 2.82);
  assert.equal(estimateVideoCostUsd('kling-4.0-flash-r2v', '720p', 10), 1.26);
});

test('an estimate is rounded to four decimal places', () => {
  // 0.1345 USD per second times 1/3 of a second is 0.04483...
  assert.equal(estimateVideoCostUsd('seedance-2.5-flash', '480p', 1 / 3), 0.0448);
  assert.equal(estimateVideoCostUsd('seedance-2.5-flash', '480p', 3), 0.4035);
});

test('a zero, negative, NaN or infinite length costs nothing', () => {
  for (const duration of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(estimateVideoCostUsd('seedance-2.5-us', '1080p', duration), 0, String(duration));
  }
});

test('the local MiniMax model costs nothing at any resolution or length', () => {
  for (const res of ['480p', '720p', '1080p']) {
    assert.equal(estimateVideoCostUsd('minimax-h3-local', res, 60), 0, res);
  }
});

test('an unrecognised resolution is priced at the 480p rate', () => {
  assert.equal(ratePerSecondUsd('seedance-2.0', '4k'), ratePerSecondUsd('seedance-2.0', '480p'));
});

test('formatUsd shows whole cents from one cent up, and four places below one cent', () => {
  assert.equal(formatUsd(0), '$0.00');
  assert.equal(formatUsd(0.0045), '$0.0045');
  assert.equal(formatUsd(0.0099), '$0.0099');
  assert.equal(formatUsd(0.01), '$0.01');
  assert.equal(formatUsd(0.5), '$0.50');
  assert.equal(formatUsd(1234.5), '$1234.50');
});

test('formatUsd treats a missing or non-finite amount as zero', () => {
  assert.equal(formatUsd(null), '$0.00');
  assert.equal(formatUsd(undefined), '$0.00');
  assert.equal(formatUsd(Number.NaN), '$0.00');
  assert.equal(formatUsd(Number.POSITIVE_INFINITY), '$0.00');
});

test('formatUsd pins the positive outputs: sub-cent amounts to four places, the rest to two', () => {
  assert.equal(formatUsd(0.0001), '$0.0001');
  assert.equal(formatUsd(0.001), '$0.0010');
  assert.equal(formatUsd(0.1), '$0.10');
  assert.equal(formatUsd(12.345), '$12.35');
});

test('formatUsd writes a negative amount with its sign before the dollar sign', () => {
  assert.equal(formatUsd(-0.5), '-$0.50');
  assert.equal(formatUsd(-0.005), '-$0.0050');
  assert.equal(formatUsd(-1234.5), '-$1234.50');
});

test('formatUsd prints a negative sub-cent amount with four places after the sign', () => {
  assert.equal(formatUsd(-0.0045), '-$0.0045');
});

test('formatUsd prints negative zero as unsigned zero', () => {
  assert.equal(formatUsd(-0), '$0.00');
});
