import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rippleDelete } from '../../src/core/rippleEdit.ts';
import { audioCuesSchema, newCue, type AudioCue } from '../../src/core/sequenceAudio.ts';
import { blankSequence, clipFrames, type CutClip, type Sequence } from '../../src/core/sequence.ts';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A clip whose source runs from 0 to `seconds`, so it occupies seconds * 24 frames. */
function clip(n: number, seconds: number, extra: Partial<CutClip> = {}): CutClip {
  return { id: uuid(n), path: `gallery/clip-${n}.mp4`, duration: seconds, start: 0, end: seconds, effect: 'none', twos: false, mute: false, ...extra };
}

function sequence(clips: CutClip[], extra: Partial<Sequence> = {}): Sequence {
  return { ...blankSequence(), clips, ...extra };
}

function cue(n: number, at: number, length: number, extra: Partial<AudioCue> = {}): AudioCue {
  return {
    id: uuid(100 + n), role: 'sfx', label: `cue ${n}`, path: 'sounds/x.wav', sourceDuration: 10, at, sourceIn: 0,
    sourceOut: length, length, loop: false, fadeIn: 0, fadeOut: 0, ...extra,
  };
}

const totalFrames = (s: Sequence) => s.clips.reduce((n, c) => n + clipFrames(c, s.fps), 0);

test('a ripple delete of a whole clip closes the gap for every later clip', () => {
  const a = clip(1, 1), b = clip(2, 1), c = clip(3, 1);
  const out = rippleDelete(sequence([a, b, c]), 24, 48);
  assert.deepEqual(out.clips.map((x) => x.id), [a.id, c.id]);
  assert.equal(totalFrames(out), 48);
});

test('a ripple delete inside one clip splits it and keeps both outer pieces', () => {
  const s = sequence([clip(1, 2)]); // 48 frames
  const out = rippleDelete(s, 12, 24);
  assert.equal(out.clips.length, 2);
  assert.equal(out.clips[0].id, uuid(1));
  assert.equal(out.clips[0].end, 0.5);
  assert.equal(out.clips[1].start, 1);
  assert.equal(out.clips[1].end, 2);
  assert.equal(totalFrames(out), 36);
});

test('the surviving tail of a clip keeps the original clip ID when its head was deleted', () => {
  const s = sequence([clip(1, 2)]);
  const out = rippleDelete(s, 0, 24);
  assert.equal(out.clips.length, 1);
  assert.equal(out.clips[0].id, uuid(1));
  assert.equal(out.clips[0].start, 1);
});

test('clips that only touch the deleted range at a boundary are left alone', () => {
  const a = clip(1, 1), b = clip(2, 1), c = clip(3, 1);
  const out = rippleDelete(sequence([a, b, c]), 24, 48);
  const first = out.clips[0];
  assert.equal(first.id, a.id);
  assert.equal(first.end, 1);
  assert.equal(out.clips[1].id, c.id);
  assert.equal(out.clips[1].start, 0);
});

test('a ripple delete on an empty sequence is rejected because no frame range is inside it', () => {
  assert.throws(() => rippleDelete(sequence([]), 0, 1), /nonempty frame range/);
});

test('a ripple delete rejects empty, negative, fractional and out-of-range frame ranges', () => {
  const s = sequence([clip(1, 1)]); // 24 frames
  assert.throws(() => rippleDelete(s, 5, 5));
  assert.throws(() => rippleDelete(s, -1, 4));
  assert.throws(() => rippleDelete(s, 1.5, 4));
  assert.throws(() => rippleDelete(s, 0, 25));
});

test('a sound cue after the deleted range moves earlier by the deleted length', () => {
  const s = sequence([clip(1, 4)], { audioCues: [cue(1, 3, 1)] });
  const out = rippleDelete(s, 0, 24); // remove 1 second
  assert.equal(out.audioCues[0].at, 2);
  assert.equal(out.audioCues[0].id, uuid(101));
});

test('a sound cue before the deleted range does not move', () => {
  const s = sequence([clip(1, 4)], { audioCues: [cue(1, 0.25, 0.5)] });
  const out = rippleDelete(s, 48, 72);
  assert.equal(out.audioCues[0].at, 0.25);
  assert.equal(out.audioCues[0].length, 0.5);
});

test('a sound cue spanning the deleted range becomes two pieces that meet at the cut', () => {
  const s = sequence([clip(1, 4)], { audioCues: [cue(1, 0.5, 2, { sourceOut: 3, sourceDuration: 3 })] });
  const out = rippleDelete(s, 24, 48); // cut from 1.0 s to 2.0 s
  assert.equal(out.audioCues.length, 2);
  const [left, right] = out.audioCues;
  assert.equal(left.id, uuid(101));
  assert.equal(left.at, 0.5);
  assert.equal(left.length, 0.5);
  assert.equal(right.at, 1);
  assert.equal(right.length, 0.5);
  assert.notEqual(right.id, left.id);
  assert.equal(right.sourceIn, 1.5);
  assert.ok(audioCuesSchema.safeParse(out.audioCues).success);
});

test('a marker after the deleted range moves earlier and a marker inside it is removed', () => {
  const inside = { id: uuid(200), label: 'inside', seconds: 1.5 };
  const after = { id: uuid(201), label: 'after', seconds: 3 };
  const s = sequence([clip(1, 4)], { markers: [inside, after] });
  const out = rippleDelete(s, 24, 48);
  assert.deepEqual(out.markers.map((m) => m.id), [uuid(201)]);
  assert.equal(out.markers[0].seconds, 2);
});

test('a title layer after the deleted range shifts while one fully inside is dropped', () => {
  const inside = { id: uuid(300), kind: 'title' as const, text: 'gone', start: 1.2, end: 1.8 };
  const after = { id: uuid(301), kind: 'title' as const, text: 'kept', start: 3, end: 4 };
  const s = sequence([clip(1, 4)], { layers: [inside, after] });
  const out = rippleDelete(s, 24, 48);
  assert.deepEqual(out.layers.map((l) => l.id), [uuid(301)]);
  assert.equal(out.layers[0].start, 2);
  assert.equal(out.layers[0].end, 3);
});

test('a subtitle linked to a dialogue cue that is deleted entirely is removed with it', () => {
  const dialogue = cue(1, 1.2, 0.5, { role: 'dialogue', text: 'hello' });
  const subtitle = { id: uuid(400), kind: 'subtitle' as const, cueId: dialogue.id, text: 'hello', start: 1.2, end: 1.7 };
  const s = sequence([clip(1, 4)], { audioCues: [dialogue], layers: [subtitle] });
  const out = rippleDelete(s, 24, 48);
  assert.equal(out.audioCues.length, 0);
  assert.deepEqual(out.layers.filter((l) => l.kind === 'subtitle'), []);
});

test('a subtitle cut in two follows its dialogue cue onto the new right piece', () => {
  const dialogue = cue(1, 0.5, 2, { role: 'dialogue', text: 'long line', sourceOut: 3, sourceDuration: 3 });
  const subtitle = { id: uuid(400), kind: 'subtitle' as const, cueId: dialogue.id, text: 'long line', start: 0.5, end: 2.5 };
  const s = sequence([clip(1, 4)], { audioCues: [dialogue], layers: [subtitle] });
  const out = rippleDelete(s, 24, 48);
  const subs = out.layers.filter((l) => l.kind === 'subtitle');
  assert.equal(subs.length, 2);
  assert.deepEqual(subs.map((l) => l.cueId), [dialogue.id, out.audioCues[1].id]);
  assert.equal(subs[1].start, 1);
  assert.equal(subs[1].end, 1.5);
});

test('the result of a ripple delete keeps every audio cue valid', () => {
  const s = sequence([clip(1, 4)], { audioCues: [cue(1, 0.5, 2, { sourceOut: 3, sourceDuration: 3 }), cue(2, 3, 0.5)] });
  const out = rippleDelete(s, 30, 60);
  assert.ok(audioCuesSchema.safeParse(out.audioCues).success);
});
