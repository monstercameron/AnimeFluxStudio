import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyEasing, clonePose, evaluatePoseAtTime, quantizeAnimeTime } from '../../src/core/timing.ts';
import { BONE_LIST, type AnimeCadence, type EasingType, type Keyframe, type PoseData, type Vec3 } from '../../src/core/types.ts';

const EASINGS: EasingType[] = ['linear', 'snapOut', 'overshoot', 'easeIn', 'easeInOut', 'hold'];

/** A pose whose root sits at x and every bone rotates by (x, 0, 0). */
function pose(x: number): PoseData {
  const bones = Object.fromEntries(BONE_LIST.map((b) => [b.name, [x, 0, 0] as Vec3]));
  return { rootPos: [x, 0, 0], bones } as unknown as PoseData;
}

function key(id: string, time: number, x: number, easing: EasingType = 'linear'): Keyframe {
  return { id, time, label: id, easing, pose: pose(x) };
}

const rootX = (p: PoseData) => p.rootPos[0];

test('quantize keeps a time that already sits on a frame boundary', () => {
  assert.equal(quantizeAnimeTime(7 / 24, 24, 1), 7 / 24);
});

test('quantize moves a time inside a frame back to the start of that frame at 24 fps', () => {
  assert.equal(quantizeAnimeTime(0.06, 24, 1), 1 / 24);
  assert.equal(quantizeAnimeTime(0.99, 24, 1), 23 / 24);
});

test('quantize treats a time a hair below a frame boundary as that frame', () => {
  const almostThree = 3 / 24 - 1e-9;
  assert.equal(quantizeAnimeTime(almostThree, 24, 1), 3 / 24);
});

test('quantize holds each drawing for two frames when cadence is 2 ("on 2s")', () => {
  const cadence: AnimeCadence = 2;
  assert.equal(quantizeAnimeTime(0.05, 24, cadence), 0);
  assert.equal(quantizeAnimeTime(0.1, 24, cadence), 1 / 12);
  assert.equal(quantizeAnimeTime(0.16, 24, cadence), 1 / 12);
});

test('quantize clamps a negative time to zero', () => {
  assert.equal(quantizeAnimeTime(-3, 24, 1), 0);
});

test('every easing is 0 at the start and 1 at the end, and clamps its input', () => {
  for (const e of EASINGS) {
    assert.ok(Math.abs(applyEasing(0, e)) < 1e-9, `${e} at 0`);
    assert.ok(Math.abs(applyEasing(1, e) - 1) < 1e-9, `${e} at 1`);
    assert.ok(Math.abs(applyEasing(-0.5, e) - applyEasing(0, e)) < 1e-12, `${e} below 0 clamps`);
    assert.ok(Math.abs(applyEasing(1.5, e) - applyEasing(1, e)) < 1e-12, `${e} above 1 clamps`);
  }
});

test('hold stays at the start value until the segment is complete', () => {
  assert.equal(applyEasing(0.99, 'hold'), 0);
  assert.equal(applyEasing(0.5, 'linear'), 0.5);
});

test('easeInOut is point-symmetric around the middle of the segment', () => {
  assert.ok(Math.abs(applyEasing(0.25, 'easeInOut') + applyEasing(0.75, 'easeInOut') - 1) < 1e-12);
  assert.equal(applyEasing(0.5, 'easeInOut'), 0.5);
});

test('overshoot passes the target before settling on it', () => {
  const peak = Math.max(...Array.from({ length: 100 }, (_, i) => applyEasing(i / 100, 'overshoot')));
  assert.ok(peak > 1, `expected overshoot above 1, got ${peak}`);
});

test('an empty keyframe list gives a rest pose at the origin', () => {
  const p = evaluatePoseAtTime([], 2, 24, 1);
  assert.deepEqual(p.rootPos, [0, 0, 0]);
  assert.ok(BONE_LIST.every((b) => p.bones[b.name].every((v) => v === 0)));
});

test('evaluation holds the first pose before the first key and the last pose after the last key', () => {
  const keys = [key('a', 1, 10), key('b', 2, 20)];
  assert.equal(rootX(evaluatePoseAtTime(keys, 0, 24, 1, false)), 10);
  assert.equal(rootX(evaluatePoseAtTime(keys, 9, 24, 1, false)), 20);
});

test('keyframes given out of order are sorted by time before evaluation', () => {
  const keys = [key('late', 2, 20), key('early', 0, 0)];
  assert.equal(rootX(evaluatePoseAtTime(keys, 1, 24, 1, false)), 10);
});

test('a linear segment interpolates halfway at the midpoint in smooth mode', () => {
  const keys = [key('a', 0, 0), key('b', 1, 10)];
  assert.equal(rootX(evaluatePoseAtTime(keys, 0.5, 24, 1, false)), 5);
});

test('stepped playback holds the pose on the drawing grid', () => {
  const keys = [key('a', 0, 0), key('b', 1, 10)];
  // 0.52 s at 24 fps is inside drawing 12, which starts at 0.5 s
  assert.equal(rootX(evaluatePoseAtTime(keys, 0.52, 24, 1)), 5);
  assert.notEqual(rootX(evaluatePoseAtTime(keys, 0.52, 24, 1, false)), 5);
});

test('a hold segment keeps the earlier pose until the next key', () => {
  const keys = [key('a', 0, 0, 'hold'), key('b', 1, 10)];
  assert.equal(rootX(evaluatePoseAtTime(keys, 0.9, 24, 1, false)), 0);
  assert.equal(rootX(evaluatePoseAtTime(keys, 1, 24, 1, false)), 10);
});

test('an easeInOut spline between keys does not overshoot its neighbours', () => {
  const keys = [key('a', 0, 0, 'easeInOut'), key('b', 1, 10, 'easeInOut'), key('c', 2, 10)];
  for (let i = 0; i <= 40; i++) {
    const x = rootX(evaluatePoseAtTime(keys, i / 20, 24, 1, false));
    assert.ok(x >= -1e-9 && x <= 10 + 1e-9, `t=${i / 20} gave ${x}`);
  }
});

test('two keys at the same time evaluate to finite values', () => {
  const keys = [key('a', 1, 0, 'easeInOut'), key('b', 1, 10, 'easeInOut'), key('c', 2, 5)];
  const x = rootX(evaluatePoseAtTime(keys, 1, 24, 1, false));
  assert.ok(Number.isFinite(x), `got ${x}`);
});

test('clonePose makes a deep copy that can be edited without touching the source', () => {
  const original = pose(3);
  const copy = clonePose(original);
  copy.rootPos[0] = 99;
  copy.bones.head[0] = 99;
  assert.equal(original.rootPos[0], 3);
  assert.equal(original.bones.head[0], 3);
});

test('evaluated poses do not share arrays with the keyframes they came from', () => {
  const keys = [key('a', 0, 4), key('b', 1, 8)];
  const result = evaluatePoseAtTime(keys, 0, 24, 1, false);
  result.rootPos[0] = 123;
  assert.equal(keys[0].pose.rootPos[0], 4);
});
