import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captionDocument, importCaptions } from '../../src/core/captions.ts';
import type { CutLayer } from '../../src/core/sequence.ts';

/** A subtitle layer; start and end are in seconds, as the timeline stores them. */
function sub(id: string, start: number, end: number, text: string, cueId?: string): CutLayer {
  return cueId ? { kind: 'subtitle', id, start, end, text, cueId } : { kind: 'subtitle', id, start, end, text };
}

/** The caption text of a layer, or undefined for a layer without text (an image layer). */
const textOf = (l: CutLayer): string | undefined => (l as { text?: string }).text;

const FPS = 10;
const TOTAL = 1000; // frames: 100 seconds at 10 fps

test('captionDocument writes numbered SRT cues with comma milliseconds', () => {
  const doc = captionDocument([sub('a', 1, 2, 'Hello')], FPS, TOTAL, false);
  assert.equal(doc, '1\n00:00:01,000 --> 00:00:02,000\nHello\n');
});

test('captionDocument writes a WEBVTT header and dot milliseconds', () => {
  const doc = captionDocument([sub('a', 1, 2.5, 'Hello')], FPS, TOTAL, true);
  assert.equal(doc, 'WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.500\nHello\n');
});

test('captionDocument orders cues by start time and leaves out other kinds of layer', () => {
  const layers: CutLayer[] = [
    sub('late', 5, 6, 'Second'),
    { kind: 'title', id: 't', start: 0, end: 10, text: 'Not a caption' },
    sub('early', 1, 2, 'First'),
  ];
  const doc = captionDocument(layers, FPS, TOTAL, false);
  assert.equal(doc, '1\n00:00:01,000 --> 00:00:02,000\nFirst\n\n2\n00:00:05,000 --> 00:00:06,000\nSecond\n');
});

test('captionDocument drops a cue that starts at the picture end and clamps one that runs past it', () => {
  const total = 50; // frames, 5 seconds at 10 fps
  const layers = [sub('in', 4.5, 7, 'Clamped'), sub('out', 5, 6, 'Dropped')];
  const doc = captionDocument(layers, FPS, total, false);
  assert.equal(doc, '1\n00:00:04,500 --> 00:00:05,000\nClamped\n');
});

test('captionDocument escapes &, < and > only in WEBVTT, and keeps quotes and newlines readable', () => {
  const text = 'Tom & Jerry <3 "yes"\n\n\nnext line';
  const vtt = captionDocument([sub('a', 0, 1, text)], FPS, TOTAL, true);
  assert.ok(vtt.includes('Tom &amp; Jerry &lt;3 "yes"\nnext line'), vtt);
  const srt = captionDocument([sub('a', 0, 1, text)], FPS, TOTAL, false);
  assert.ok(srt.includes('Tom & Jerry <3 "yes"\nnext line'), srt);
});

test('importCaptions reads SRT cues into timeline seconds at the given frame rate', () => {
  const srt = '1\n00:00:01,000 --> 00:00:02,500\nHello there\n\n2\n00:00:03,000 --> 00:00:04,000\nBye';
  const r = importCaptions([], FPS, TOTAL, srt);
  assert.equal(r.added, 2);
  assert.equal(r.duplicates, 0);
  const [first, second] = r.layers as CutLayer[];
  assert.deepEqual([first.start, first.end, textOf(first)], [1, 2.5, 'Hello there']);
  assert.deepEqual([second.start, second.end, textOf(second)], [3, 4, 'Bye']);
});

test('importCaptions accepts CRLF line endings and a byte order mark', () => {
  const srt = '﻿1\r\n00:00:01,000 --> 00:00:02,000\r\nHello\r\n';
  const r = importCaptions([], FPS, TOTAL, srt);
  assert.equal(textOf(r.layers[0]), 'Hello');
});

test('importCaptions reads WEBVTT voice names and strips formatting tags', () => {
  const vtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v Kuro><i>Hi</i>\n';
  const r = importCaptions([], FPS, TOTAL, vtt);
  assert.equal(textOf(r.layers[0]), 'Kuro: Hi');
});

test('a WEBVTT caption that was exported with escapes imports back to the original text', () => {
  const original = 'Tom & Jerry <3';
  const exported = captionDocument([sub('a', 1, 2, original)], FPS, TOTAL, true);
  const r = importCaptions([], FPS, TOTAL, exported);
  assert.equal(textOf(r.layers[0]), original);
});

test('importCaptions shifts every cue by the offset and skips cues that end before zero', () => {
  const srt = '1\n00:00:01,000 --> 00:00:02,000\nKept\n\n2\n00:00:00,200 --> 00:00:00,400\nGone\n\n3\n00:00:00,400 --> 00:00:01,000\nClipped';
  const r = importCaptions([], FPS, TOTAL, srt, 'append', -0.5);
  assert.equal(r.skippedBeforeZero, 1);
  assert.equal(r.added, 2);
  const [kept, clipped] = r.layers as CutLayer[];
  assert.deepEqual([kept.start, kept.end], [0.5, 1.5]);
  assert.deepEqual([clipped.start, clipped.end], [0, 0.5]);
});

test('importCaptions in append mode reports a cue already on the timeline as a duplicate and adds nothing', () => {
  const existing = [sub('old', 1, 2, 'Hello there')];
  const srt = '1\n00:00:01,000 --> 00:00:02,000\nHello there\n';
  const r = importCaptions(existing, FPS, TOTAL, srt, 'append');
  assert.equal(r.added, 0);
  assert.equal(r.duplicates, 1);
  assert.equal(r.layers.length, 1);
});

test('importCaptions in replace mode removes unlinked captions the file does not have and keeps linked ones and titles', () => {
  const layers: CutLayer[] = [
    { kind: 'title', id: 't', start: 0, end: 5, text: 'Title card' },
    sub('unlinked-old', 1, 2, 'Stale line'),
    sub('linked', 3, 4, 'Dialogue cue', 'cue-1'),
  ];
  const srt = '1\n00:00:06,000 --> 00:00:07,000\nFresh line\n';
  const r = importCaptions(layers, FPS, TOTAL, srt, 'replace_unlinked');
  assert.equal(r.removed, 1);
  assert.deepEqual(
    r.layers.map((l) => (l.kind === 'title' ? l.text : textOf(l))),
    ['Title card', 'Dialogue cue', 'Fresh line']
  );
});

test('importCaptions names the block and the problem when a cue has no timing or a reversed range', () => {
  assert.throws(() => importCaptions([], FPS, TOTAL, '1\nHello there'), /Missing caption timing in block 1\./);
  assert.throws(
    () => importCaptions([], FPS, TOTAL, '1\n00:00:02,000 --> 00:00:01,000\nBackwards'),
    /Invalid caption time range in block 1\./
  );
});

test('importCaptions refuses an empty caption text and one over 4000 characters, but accepts exactly 4000', () => {
  assert.throws(() => importCaptions([], FPS, TOTAL, '1\n00:00:01,000 --> 00:00:02,000\n   \n'), /must contain 1–4000 characters/);
  const long = 'x'.repeat(4001);
  assert.throws(() => importCaptions([], FPS, TOTAL, `1\n00:00:01,000 --> 00:00:02,000\n${long}`), /must contain 1–4000 characters/);
  const exact = 'x'.repeat(4000);
  const r = importCaptions([], FPS, TOTAL, `1\n00:00:01,000 --> 00:00:02,000\n${exact}`);
  assert.equal((textOf(r.layers[0]) ?? '').length, 4000);
});

test('importCaptions refuses a document over 2 MiB and a non-finite offset', () => {
  const huge = 'x'.repeat(2 * 1024 * 1024 + 1);
  assert.throws(() => importCaptions([], FPS, TOTAL, huge), /under 2 MiB/);
  assert.throws(() => importCaptions([], FPS, TOTAL, '1\n00:00:01,000 --> 00:00:02,000\nHi', 'append', Number.NaN), /finite time offset/);
});

test('importCaptions refuses a document whose every caption falls before the timeline start', () => {
  const srt = '1\n00:00:00,100 --> 00:00:00,900\nToo early';
  assert.throws(() => importCaptions([], FPS, TOTAL, srt, 'append', -5), /no captions on or after the timeline start/);
});
