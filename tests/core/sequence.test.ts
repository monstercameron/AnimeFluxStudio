import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  blankSequence, captionDialogue, clipAtFrame, clipFrames, clipName, clipUrl, editAtMarker, exactRate, layerFrames,
  markerEndFrame, outputDimensions, rateFraction, rateLabel, splitClip, splitSound, syncDialogueCaptions, timecode,
  type CutClip, type CutMarker, type Sequence,
} from '../../src/core/sequence.ts';
import { type AudioCue } from '../../src/core/sequenceAudio.ts';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NTSC_30 = 30000 / 1001;

function clip(n: number, start: number, end: number, extra: Partial<CutClip> = {}): CutClip {
  return { id: uuid(n), path: `gallery/clip-${n}.mp4`, duration: end - start, start, end, effect: 'none', twos: false, mute: false, ...extra };
}

function dialogue(n: number, at: number, length: number, extra: Partial<AudioCue> = {}): AudioCue {
  return {
    id: uuid(100 + n), role: 'dialogue', label: `line ${n}`, path: 'voice/line.wav', sourceDuration: 10, at, sourceIn: 0,
    sourceOut: length, length, loop: false, fadeIn: 0, fadeOut: 0, ...extra,
  };
}

test('output dimensions follow the aspect ratio and resolution, and halve for preview', () => {
  assert.deepEqual(outputDimensions({ ratio: '16:9' }), [1280, 720]);
  assert.deepEqual(outputDimensions({ ratio: '16:9', resolution: 1080 }), [1920, 1080]);
  assert.deepEqual(outputDimensions({ ratio: '16:9', resolution: 1080 }, true), [960, 540]);
});

test('output dimensions are always even numbers, even when the preview scale is fractional', () => {
  for (const ratio of ['16:9', '9:16', '1:1', '4:3'] as const) {
    for (const resolution of [480, 720, 1080, 1440, 2160] as const) {
      for (const preview of [false, true]) {
        for (const d of outputDimensions({ ratio, resolution }, preview)) {
          assert.equal(d % 2, 0, `${ratio} ${resolution} preview=${preview} gave ${d}`);
        }
      }
    }
  }
  assert.deepEqual(outputDimensions({ ratio: '9:16', resolution: 480 }, true), [240, 426]);
});

test('clip length rounds to the nearest frame at 24 fps and a clip never occupies less than one frame', () => {
  assert.equal(clipFrames(clip(1, 0, 1), 24), 24);
  assert.equal(clipFrames(clip(2, 0, 1.03), 24), 25);
  assert.equal(clipFrames(clip(3, 5, 5), 24), 1);
  assert.equal(clipFrames(clip(4, 5, 4), 24), 1);
});

test('splitting a clip at a frame gives two halves that meet exactly, with a new ID on the right', () => {
  const [left, right] = splitClip(clip(1, 2, 3), 5, 24);
  assert.equal(left.end, 2 + 5 / 24);
  assert.equal(right.start, left.end);
  assert.equal(right.end, 3);
  assert.equal(left.id, uuid(1));
  assert.notEqual(right.id, uuid(1));
});

test('splitting a clip drops the transition from the right half only', () => {
  const withTransition = clip(1, 0, 2, { transition: { kind: 'dissolve', seconds: 0.5 } });
  const [left, right] = splitClip(withTransition, 12, 24);
  assert.ok(left.transition);
  assert.equal(right.transition, undefined);
});

test('a split must land strictly inside the clip on a whole frame', () => {
  assert.throws(() => splitClip(clip(1, 0, 1), 0, 24), /inside the clip/);
  assert.throws(() => splitClip(clip(2, 0, 1), 24, 24), /inside the clip/);
  assert.throws(() => splitClip(clip(3, 0, 1), 1.5, 24), /inside the clip/);
});

test('splitting an impact flash keeps one frame of flash on the right when the cut is early, and clears it when late', () => {
  const impact = clip(1, 0, 2, { effect: 'impact' });
  const [, early] = splitClip(impact, 1, 24);
  assert.equal(early.effect, 'impact');
  assert.equal(early.impactFrames, 1);
  const [, late] = splitClip(impact, 5, 24);
  assert.equal(late.effect, 'none');
  assert.equal(late.impactFrames, undefined);
});

test('editing at a marker splits the clip under it and applies the effect only to the new right half', () => {
  const seq: Sequence = { ...blankSequence(), clips: [clip(1, 0, 2)] };
  const marker: CutMarker = { id: uuid(200), label: 'hit', seconds: 1 };
  const out = editAtMarker(seq, marker, 'cel');
  assert.equal(out.clips.length, 2);
  assert.equal(out.clips[0].effect, 'none');
  assert.equal(out.clips[1].effect, 'cel');
  assert.equal(out.clips[1].start, 1);
});

test('editing at a marker with no offset and no effect returns the same sequence, and a marker outside the cut throws', () => {
  const seq: Sequence = { ...blankSequence(), clips: [clip(1, 0, 1)] };
  assert.equal(editAtMarker(seq, { id: uuid(201), label: 'start', seconds: 0 }), seq);
  assert.throws(() => editAtMarker(seq, { id: uuid(202), label: 'late', seconds: 5 }), /outside the cut/);
});

test('clipAtFrame finds the clip and offset for each frame, and returns nothing past the end', () => {
  const seq: Sequence = { ...blankSequence(), clips: [clip(1, 0, 1), clip(2, 0, 2)] };
  assert.equal(clipAtFrame(seq, 0)?.index, 0);
  assert.equal(clipAtFrame(seq, 24)?.index, 1);
  assert.equal(clipAtFrame(seq, 25)?.offset, 1);
  assert.equal(clipAtFrame(seq, 72), undefined);
});

test('a note-less marker covers one frame, and a marker with a duration covers that many frames', () => {
  const plain: CutMarker = { id: uuid(300), label: 'a', seconds: 1 };
  const held: CutMarker = { id: uuid(301), label: 'b', seconds: 1, note: { area: 'sfx', text: 'hold', status: 'open', duration: 0.5 } };
  assert.equal(markerEndFrame(plain, 24), 25);
  assert.equal(markerEndFrame(held, 24), 36);
});

test('timecode counts frames at non-drop rates and clamps negative times to zero', () => {
  assert.equal(timecode(61, 24), '01:01:00');
  assert.equal(timecode(-3, 24), '00:00:00');
  assert.equal(timecode(10.5, 24), '00:10:12');
});

test('drop-frame timecode skips the first two frame numbers of every minute except each tenth', () => {
  assert.equal(timecode(1800 / NTSC_30, NTSC_30), '01:00;02');
  assert.equal(timecode(1798 / NTSC_30, NTSC_30), '00:59;28');
});

test('rate helpers name NTSC rates as fractions and round the label to three decimals', () => {
  assert.equal(exactRate(29.97), 30000 / 1001);
  assert.equal(exactRate(25), 25);
  assert.equal(rateFraction(23.976), '24000/1001');
  assert.equal(rateFraction(25), '25');
  assert.equal(rateLabel(NTSC_30), '29.97');
  assert.equal(rateLabel(24), '24');
});

test('clip names drop the folder and the leading UUID, and clip URLs encode each path segment', () => {
  assert.equal(clipName('gallery/0f1e2d3c-1111-4222-8333-444455556666-shot one.mp4'), 'shot one.mp4');
  assert.equal(clipUrl('gallery/my clip#1.mp4'), '/gallery-file/gallery/my%20clip%231.mp4');
});

test('a subtitle tied to a dialogue cue follows that cue to its new timing and text', () => {
  const cueA = dialogue(1, 1, 2, { text: '  Hi there  ' });
  const cueB = dialogue(2, 4, 1);
  const layer = { id: uuid(400), kind: 'subtitle' as const, cueId: cueA.id, text: 'old', start: 0, end: 1 };
  const seq: Sequence = { ...blankSequence(), audioCues: [cueA, cueB], layers: [layer] };
  const out = syncDialogueCaptions(seq);
  const subtitle = out.layers[0];
  assert.equal(subtitle.kind, 'subtitle');
  assert.equal(subtitle.start, 1);
  assert.equal(subtitle.end, 3);
  assert.equal(subtitle.kind === 'subtitle' ? subtitle.text : undefined, 'Hi there');
});

test('syncing captions returns the same sequence object when nothing has changed', () => {
  const cueA = dialogue(1, 1, 2, { text: 'Hi' });
  const layer = { id: uuid(400), kind: 'subtitle' as const, cueId: cueA.id, text: 'Hi', start: 1, end: 3 };
  const seq: Sequence = { ...blankSequence(), audioCues: [cueA], layers: [layer] };
  assert.equal(syncDialogueCaptions(seq), seq);
});

test('captioning dialogue adds one subtitle per line, using the label when there is no text, and never adds duplicates', () => {
  const line = dialogue(1, 0.5, 1, { text: undefined, label: 'Line A' });
  const seq: Sequence = { ...blankSequence(), audioCues: [line] };
  const once = captionDialogue(seq);
  assert.equal(once.layers.length, 1);
  assert.equal(once.layers[0].kind, 'subtitle');
  assert.equal(once.layers[0].text, 'Line A');
  assert.equal(once.layers[0].start, 0.5);
  assert.equal(once.layers[0].end, 1.5);
  assert.equal(captionDialogue(once).layers.length, 1);
});

test('splitting a sound cue makes two cues that meet at the split and moves the subtitle onto the right half', () => {
  const line = dialogue(1, 0, 4, { text: 'Long line' });
  const layer = { id: uuid(400), kind: 'subtitle' as const, cueId: line.id, text: 'Long line', start: 0, end: 4 };
  const seq: Sequence = { ...blankSequence(), audioCues: [line], layers: [layer] };
  const { sequence, right } = splitSound(seq, line.id, 1.5);
  assert.equal(sequence.audioCues.length, 2);
  assert.equal(sequence.audioCues[0].length, 1.5);
  assert.equal(right.at, 1.5);
  assert.equal(right.length, 2.5);
  const subs = sequence.layers.filter((l) => l.kind === 'subtitle');
  assert.deepEqual(subs.map((l) => l.cueId), [line.id, right.id]);
  assert.equal(subs[1].start, 1.5);
  assert.equal(subs[1].end, 4);
  assert.throws(() => splitSound(seq, uuid(999), 1), /Choose a sound cue/);
});

test('a layer always covers at least one frame, and layer frames round to the nearest frame', () => {
  assert.deepEqual(layerFrames({ kind: 'title', text: 'x', start: 1, end: 1 }, 24), { start: 24, end: 25 });
  assert.deepEqual(layerFrames({ kind: 'title', text: 'x', start: 0.02, end: 1.02 }, 24), { start: 0, end: 24 });
});
