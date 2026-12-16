import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { adjustmentFields, hasBasicGrade, hasFinishing, hasGrade, stereoGains } from '../../src/core/outputControls.ts';

const near = (actual: readonly number[], expected: number[], message?: string) => {
  assert.equal(actual.length, expected.length, message);
  actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 1e-9, `${message ?? ''} [${i}] ${v} != ${expected[i]}`));
};

test('hasGrade is false for neutral picture settings, and for audio-only changes', () => {
  assert.equal(hasGrade({}), false);
  assert.equal(hasGrade({ brightness: 0, contrast: 1, saturation: 1 }), false);
  assert.equal(hasGrade({ gainDb: 6, balance: 0.5 }), false);
});

test('hasGrade is true as soon as brightness, contrast or saturation moves off neutral', () => {
  assert.equal(hasGrade({ brightness: 0.1 }), true);
  assert.equal(hasGrade({ contrast: 1.2 }), true);
  assert.equal(hasGrade({ saturation: 0 }), true, 'full grayscale is still a grade');
});

test('stereoGains leaves both channels at unity for neutral settings', () => {
  near(stereoGains({}, {}), [1, 1]);
});

test('stereoGains applies clip and master gain together in decibels', () => {
  const expected = 10 ** (6 / 20);
  near(stereoGains({ gainDb: 3 }, { gainDb: 3 }), [expected, expected], 'gain sum');
  near(stereoGains({ gainDb: -6 }, {}), [10 ** (-6 / 20), 10 ** (-6 / 20)], 'negative gain');
});

test('stereoGains silences the far channel at the extremes of balance', () => {
  near(stereoGains({ balance: 1 }, {}), [0, 1], 'right only');
  near(stereoGains({ balance: -1 }, {}), [1, 0], 'left only');
  near(stereoGains({ balance: 0.5 }, {}), [0.5, 1], 'half right');
});

test('stereoGains combines the clip balance with the master balance', () => {
  near(stereoGains({ balance: -0.5 }, { balance: 0.5 }), [0.5, 0.5], 'opposite balances cancel');
  near(stereoGains({ balance: 0.5 }, { balance: 0.5 }), [0.25, 1], 'two right balances stack');
});

test('the adjustment fields accept their limits and reject values beyond them', () => {
  const schema = z.object(adjustmentFields);
  assert.equal(schema.safeParse({ contrast: 0, saturation: 2, brightness: -1, gainDb: -60, balance: 1 }).success, true);
  assert.equal(schema.safeParse({
    temperature: -1, tint: 1, shadows: -0.5, highlights: 0.75,
    vignette: 0.4, bloom: 0.3, grain: 0.2, lutPath: 'assets/luts/film.cube',
  }).success, true);
  assert.equal(schema.safeParse({ contrast: 2.5 }).success, false);
  assert.equal(schema.safeParse({ saturation: -0.1 }).success, false);
  assert.equal(schema.safeParse({ gainDb: 12.5 }).success, false);
  assert.equal(schema.safeParse({ balance: 1.5 }).success, false);
  assert.equal(schema.safeParse({ temperature: 1.5 }).success, false);
  assert.equal(schema.safeParse({ tint: -1.5 }).success, false);
  assert.equal(schema.safeParse({ shadows: 1.1 }).success, false);
  assert.equal(schema.safeParse({ highlights: -1.1 }).success, false);
  assert.equal(schema.safeParse({ vignette: -0.1 }).success, false);
  assert.equal(schema.safeParse({ bloom: 1.2 }).success, false);
  assert.equal(schema.safeParse({ grain: -0.05 }).success, false);
  assert.equal(schema.safeParse({ lutPath: '' }).success, false);
});

test('hasGrade and hasFinishing detect anime finishing controls while staying false at neutral', () => {
  assert.equal(hasFinishing({}), false);
  assert.equal(hasFinishing({ temperature: 0, tint: 0, shadows: 0, highlights: 0, vignette: 0, bloom: 0, grain: 0 }), false);
  assert.equal(hasGrade({ temperature: 0, tint: 0, shadows: 0, highlights: 0, vignette: 0, bloom: 0, grain: 0 }), false);
  assert.equal(hasBasicGrade({ bloom: 0.4 }), false);
  assert.equal(hasFinishing({ temperature: 0.25 }), true);
  assert.equal(hasGrade({ tint: -0.2 }), true);
  assert.equal(hasGrade({ shadows: 0.3 }), true);
  assert.equal(hasGrade({ highlights: -0.3 }), true);
  assert.equal(hasGrade({ vignette: 0.5 }), true);
  assert.equal(hasGrade({ bloom: 0.25 }), true);
  assert.equal(hasGrade({ grain: 0.15 }), true);
  assert.equal(hasGrade({ lutPath: 'assets/luts/anime.cube' }), true);
});
