import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchingItems, timelineIndex } from '../../src/core/timelineIndex.ts';
import { blankSequence, type CutClip, type CutMarker, type Sequence } from '../../src/core/sequence.ts';
import { type AudioCue } from '../../src/core/sequenceAudio.ts';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function clip(n: number, seconds: number, extra: Partial<CutClip> = {}): CutClip {
  return { id: uuid(n), path: `gallery/clip-${n}.mp4`, duration: seconds, start: 0, end: seconds, effect: 'none', twos: false, mute: false, ...extra };
}

function cue(n: number, at: number, length: number, extra: Partial<AudioCue> = {}): AudioCue {
  return {
    id: uuid(100 + n), role: 'sfx', label: `cue ${n}`, path: 'sounds/hit.wav', sourceDuration: 10, at, sourceIn: 0,
    sourceOut: length, length, loop: false, fadeIn: 0, fadeOut: 0, ...extra,
  };
}

const kinds = (rows: ReturnType<typeof timelineIndex>) => rows.map((r) => r.kind);

test('the timeline index lists clips, cues, markers and layers sorted by their start frame', () => {
  const seq: Sequence = {
    ...blankSequence(),
    clips: [clip(1, 1), clip(2, 1)],
    audioCues: [cue(1, 0.5, 1)],
    markers: [{ id: uuid(200), label: 'mark', seconds: 0.75 }],
    layers: [{ id: uuid(300), kind: 'title', text: 'Title', start: 0.25, end: 0.5 }],
  };
  const rows = timelineIndex(seq);
  assert.deepEqual(rows.map((r) => r.startFrame), [...rows.map((r) => r.startFrame)].sort((a, b) => a - b));
  assert.deepEqual(kinds(rows), ['clip', 'layer', 'audio', 'marker', 'clip']);
});

test('clip rows cover consecutive frame ranges with no gaps', () => {
  const seq: Sequence = { ...blankSequence(), clips: [clip(1, 1), clip(2, 0.5), clip(3, 2)] };
  const rows = timelineIndex(seq);
  assert.deepEqual(rows.map((r) => [r.startFrame, r.endFrame]), [[0, 24], [24, 36], [36, 84]]);
});

test('an audio cue covers every frame it touches, starting at the frame it begins in and ending at the frame after it stops', () => {
  const seq: Sequence = { ...blankSequence(), audioCues: [cue(1, 0.5, 1)] };
  const [row] = timelineIndex(seq);
  assert.deepEqual([row.startFrame, row.endFrame], [12, 36]);
});

test('a marker with no duration occupies one frame and a marker with a duration spans it', () => {
  const plain: CutMarker = { id: uuid(200), label: 'plain', seconds: 1 };
  const held: CutMarker = { id: uuid(201), label: 'held', seconds: 2, note: { area: 'sfx', text: 'hold it', status: 'open', duration: 0.5 } };
  const rows = timelineIndex({ ...blankSequence(), markers: [plain, held] });
  assert.deepEqual([rows[0].startFrame, rows[0].endFrame], [24, 25]);
  assert.deepEqual([rows[1].startFrame, rows[1].endFrame], [48, 60]);
});

test('image layers are labelled with their file name and text layers with their text', () => {
  const seq: Sequence = {
    ...blankSequence(),
    layers: [
      { id: uuid(300), kind: 'image', path: 'gallery/0f1e2d3c-1111-4222-8333-444455556666-logo.png', start: 0, end: 1 },
      { id: uuid(301), kind: 'title', text: 'Chapter One', start: 1, end: 2 },
    ],
  };
  const [image, title] = timelineIndex(seq);
  assert.equal(image.label, 'logo.png');
  assert.equal(title.label, 'Chapter One');
});

test('a frame window includes entries that overlap it and excludes entries that only touch its edge', () => {
  const seq: Sequence = { ...blankSequence(), clips: [clip(1, 1), clip(2, 1)] };
  const index = timelineIndex(seq);
  const hits = matchingItems(index, { startFrame: 24, endFrame: 48 });
  assert.deepEqual(hits.map((h) => h.item.id), [uuid(2)]);
});

test('an empty query with no kind filter returns every entry, and a kind filter keeps only that kind', () => {
  const seq: Sequence = { ...blankSequence(), clips: [clip(1, 1)], audioCues: [cue(1, 0, 1)] };
  const index = timelineIndex(seq);
  assert.equal(matchingItems(index, {}).length, 2);
  assert.deepEqual(kinds(matchingItems(index, { kind: 'audio' })), ['audio']);
});

test('a text query is case-insensitive, trims spaces, and every word must match', () => {
  const seq: Sequence = { ...blankSequence(), audioCues: [cue(1, 0, 1, { label: 'Thunder Rolling' }), cue(2, 2, 1, { label: 'Rain Falling' })] };
  const index = timelineIndex(seq);
  assert.deepEqual(matchingItems(index, { query: '  THUNDER  ' }).map((h) => h.item.id), [uuid(101)]);
  assert.deepEqual(matchingItems(index, { query: 'thunder falling' }), []);
  assert.deepEqual(matchingItems(index, { query: 'rain falling' }).map((h) => h.item.id), [uuid(102)]);
});

test('results with an exact label match rank above partial matches', () => {
  const seq: Sequence = { ...blankSequence(), audioCues: [cue(1, 0, 1, { label: 'door slam big' }), cue(2, 2, 1, { label: 'door' })] };
  const hits = matchingItems(timelineIndex(seq), { query: 'door' });
  assert.deepEqual(hits.map((h) => h.item.id), [uuid(102), uuid(101)]);
});

test('a query of at least eight characters that matches the start of an ID finds that item', () => {
  const seq: Sequence = { ...blankSequence(), audioCues: [cue(1, 0, 1, { label: 'unrelated' })] };
  const index = timelineIndex(seq);
  assert.equal(matchingItems(index, { query: '00000000-0000-4000-8000-000000000101'.slice(0, 13) }).length, 1);
  assert.deepEqual(matchingItems(index, { query: '0000000' }), []);
});

test('a clip is searchable by its effect, transition and placeholder state', () => {
  const seq: Sequence = {
    ...blankSequence(),
    clips: [clip(1, 1, { effect: 'ink', transition: { kind: 'wipe', seconds: 0.5 } }), clip(2, 1, { placeholder: true })],
  };
  const index = timelineIndex(seq);
  assert.deepEqual(matchingItems(index, { query: 'ink' }).map((h) => h.item.id), [uuid(1)]);
  assert.deepEqual(matchingItems(index, { query: 'wipe' }).map((h) => h.item.id), [uuid(1)]);
  assert.deepEqual(matchingItems(index, { query: 'placeholder' }).map((h) => h.item.id), [uuid(2)]);
});

test('a review note on a marker is searchable by its area and text', () => {
  const marker: CutMarker = { id: uuid(200), label: 'beat', seconds: 1, note: { area: 'music', text: 'swell too late', status: 'open' } };
  const index = timelineIndex({ ...blankSequence(), markers: [marker] });
  assert.equal(matchingItems(index, { query: 'swell' }).length, 1);
  assert.equal(matchingItems(index, { query: 'soundtrack' }).length, 1);
});

test('an audio cue ending exactly on a frame boundary does not spill into the next frame', () => {
  const seq: Sequence = { ...blankSequence(), audioCues: [cue(1, 1 / 24, 1 / 24)] };
  const [row] = timelineIndex(seq);
  assert.equal(row.endFrame, 2);
});
