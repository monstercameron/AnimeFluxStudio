import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  audioCuesSchema, audioFxSchema, automationDb, automationPan, busAudible, busSchema, crossfadeCues, crossfadeOverlap,
  cueEnvelope, cueProblem, cueSchema, cueSourceAt, dialogueRegions, duckGain, hasAudioFx, mixGains, newCue, panPoint,
  reverbPresets, samples, sampleRate, trimCue, windowGainPoints, windowPanPoints,
  type AudioCue, type AudioFx, type GainPoint, type PanPoint,
} from '../../src/core/sequenceAudio.ts';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A one-shot cue that plays 0..length seconds of a 10 s source. */
function cue(n: number, extra: Partial<AudioCue> = {}): AudioCue {
  return {
    id: uuid(n), role: 'sfx', label: `cue ${n}`, path: 'sounds/hit.wav', sourceDuration: 10, at: 0,
    sourceIn: 0, sourceOut: 2, length: 2, loop: false, fadeIn: 0, fadeOut: 0, ...extra,
  };
}

test('samples converts seconds to 48 kHz sample counts and rounds to whole samples', () => {
  assert.equal(sampleRate, 48000);
  assert.equal(samples(0.5), 24000);
  assert.equal(samples(1 / 48000), 1);
  assert.equal(samples(0.4 / 48000), 0);
});

test('gain accepts the documented -60 dB and +12 dB limits and rejects anything beyond them', () => {
  assert.ok(cueSchema.safeParse(cue(1, { gainPoints: [{ at: 0, gainDb: -60 }] })).success);
  assert.ok(cueSchema.safeParse(cue(2, { gainPoints: [{ at: 0, gainDb: 12 }] })).success);
  assert.equal(cueSchema.safeParse(cue(3, { gainPoints: [{ at: 0, gainDb: -60.5 }] })).success, false);
  assert.equal(cueSchema.safeParse(cue(4, { gainPoints: [{ at: 0, gainDb: 12.5 }] })).success, false);
  assert.equal(cueSchema.safeParse(cue(5, { gainDb: 13 })).success, false);
});

test('a cue accepts up to 256 gain points and rejects 257', () => {
  const points = (count: number): GainPoint[] => Array.from({ length: count }, (_, i) => ({ at: i * 0.001, gainDb: 0 }));
  assert.ok(cueSchema.safeParse(cue(1, { gainPoints: points(256) })).success);
  assert.equal(cueSchema.safeParse(cue(2, { gainPoints: points(257) })).success, false);
});

test('a source range must hold audio and stay inside the media file', () => {
  assert.equal(cueProblem(cue(1, { sourceIn: 9, sourceOut: 11, length: 2 })), 'The source range must contain audio and end within the media file.');
  assert.ok(cueProblem(cue(2, { sourceIn: 1, sourceOut: 1, length: 1 })));
});

test('a non-looping cue longer than its source range is rejected, and a looping one is accepted', () => {
  assert.equal(cueProblem(cue(1, { sourceOut: 2, length: 3 })), 'A cue longer than its source range must loop.');
  assert.equal(cueProblem(cue(2, { sourceOut: 2, length: 3, loop: true })), undefined);
});

test('a fade longer than its cue is rejected, but a fade equal to the cue or within a retained fade window is fine', () => {
  assert.ok(cueProblem(cue(1, { fadeIn: 2.5 })));
  assert.equal(cueProblem(cue(2, { fadeIn: 2, fadeOut: 2 })), undefined);
  assert.equal(cueProblem(cue(3, { length: 1, sourceOut: 2, fadeIn: 2, fadeWindow: { head: 0, tail: 0, originalLength: 2 } })), undefined);
});

test('gain points must increase in time and stay inside the cue', () => {
  assert.ok(cueProblem(cue(1, { gainPoints: [{ at: 1, gainDb: 0 }, { at: 0.5, gainDb: 0 }] })), 'out of order');
  assert.ok(cueProblem(cue(2, { gainPoints: [{ at: 0.5, gainDb: 0 }, { at: 0.5, gainDb: -3 }] })), 'same time');
  assert.ok(cueProblem(cue(3, { gainPoints: [{ at: 2.5, gainDb: 0 }] })), 'after the cue ends');
  assert.equal(cueProblem(cue(4, { gainPoints: [{ at: 0, gainDb: 0 }, { at: 2, gainDb: -6 }] })), undefined);
});

test('loop offsets are only allowed on a looping cue and must lie inside its source range', () => {
  assert.ok(cueProblem(cue(1, { loopOffset: 0.5 })));
  assert.ok(cueProblem(cue(2, { loop: true, sourceOut: 2, length: 4, loopOffset: 2 })));
  assert.equal(cueProblem(cue(3, { loop: true, sourceOut: 2, length: 4, loopOffset: 1.5 })), undefined);
});

test('an audio cue list with two cues sharing an ID is rejected', () => {
  assert.equal(audioCuesSchema.safeParse([cue(1), cue(1)]).success, false);
});

test('automation interpolates linearly in dB between gain points and holds the ends', () => {
  const points: GainPoint[] = [{ at: 1, gainDb: 0 }, { at: 3, gainDb: -10 }];
  assert.equal(automationDb(points, 0), 0);
  assert.equal(automationDb(points, 2), -5);
  assert.equal(automationDb(points, 9), -10);
  assert.equal(automationDb(undefined, 1), 0);
});

test('fade curves shape the envelope, it is silent outside the cue, and gain points scale it in dB', () => {
  const linear = cue(1, { length: 4, fadeIn: 2 });
  assert.ok(Math.abs(cueEnvelope(linear, 1) - 0.5) < 1e-12);
  assert.equal(cueEnvelope(linear, 3), 1);
  const power = cue(2, { length: 4, fadeIn: 2, fadeInCurve: 'equal_power' });
  assert.ok(Math.abs(cueEnvelope(power, 1) - Math.SQRT1_2) < 1e-9);
  assert.equal(cueEnvelope(linear, -0.1), 0);
  assert.equal(cueEnvelope(linear, 4), 0);
  const quiet = cue(3, { length: 2, gainPoints: [{ at: 0, gainDb: -6 }] });
  assert.ok(Math.abs(cueEnvelope(quiet, 1) - 10 ** (-6 / 20)) < 1e-12);
});

test('trimming the start of a faded-in cue keeps the rest of its fade-in', () => {
  const original = cue(1, { length: 4, fadeIn: 2 });
  const trimmed = trimCue(original, 1, 4);
  assert.ok(Math.abs(cueEnvelope(trimmed, 0) - cueEnvelope(original, 1)) < 1e-9);
  assert.equal(trimmed.length, 3);
  assert.equal(trimmed.at, 1);
});

test('trimCue narrows a cue to a sub-range, returns an equal cue for the full range, and rejects empty windows', () => {
  const c = cue(1, { at: 5, length: 4, sourceOut: 4 });
  const t = trimCue(c, 1, 3);
  assert.equal(t.at, 6);
  assert.equal(t.length, 2);
  assert.equal(t.sourceIn, 1);
  assert.equal(t.sourceOut, 3);
  assert.deepEqual(trimCue(c, 0, 4), c);
  assert.throws(() => trimCue(c, 1, 1), /nonempty/);
  assert.throws(() => trimCue(c, 3, 1), /nonempty/);
  assert.throws(() => trimCue(c, -0.5, 1), /nonempty/);
  assert.throws(() => trimCue(c, 0, 4.5), /nonempty/);
});

test('a looping cue keeps its source position across a trim, and the position wraps around the source range', () => {
  const looping = cue(1, { loop: true, sourceIn: 1, sourceOut: 3, length: 10 });
  assert.ok(Math.abs(cueSourceAt(looping, 0.5) - 1.5) < 1e-9);
  assert.ok(Math.abs(cueSourceAt(looping, 2.5) - 1.5) < 1e-9);
  const trimmed = trimCue(cue(2, { loop: true, length: 6, sourceOut: 2 }), 1, 6);
  assert.equal(trimmed.sourceIn, 0);
  assert.equal(trimmed.loopOffset, 1);
});

test('overlapping cues crossfade with a shared fade length, while touching or reversed cues cannot', () => {
  const out = cue(1, { at: 0, length: 2 });
  const inc = cue(2, { at: 1.5, length: 2 });
  assert.ok(Math.abs(crossfadeOverlap(out, inc) - 0.5) < 1e-9);
  const result = crossfadeCues(out, inc, 'linear');
  assert.equal(result.outgoing.fadeOut, result.incoming.fadeIn);
  assert.equal(result.outgoing.fadeOutCurve, 'linear');
  assert.equal(result.incoming.fadeInCurve, 'linear');
  assert.equal(crossfadeOverlap(out, cue(3, { at: 2, length: 2 })), 0);
  assert.throws(() => crossfadeCues(out, cue(3, { at: 2, length: 2 })), /Overlap/);
  assert.equal(crossfadeOverlap(cue(4, { at: 2, length: 2 }), cue(5, { at: 1, length: 2 })), 0);
});

test('dialogue cues close together merge into one ducking region, and muted or disabled ducking gives none', () => {
  const settings = { enabled: true, reductionDb: 9, attack: 0.2, release: 0.5 };
  const dialogue = [
    cue(1, { role: 'dialogue', at: 1, length: 1 }),
    cue(2, { role: 'dialogue', at: 2.5, length: 1 }),
    cue(3, { role: 'dialogue', at: 6, length: 1 }),
  ];
  assert.deepEqual(dialogueRegions(dialogue, {}, settings), [{ start: 1, end: 3.5 }, { start: 6, end: 7 }]);
  assert.deepEqual(dialogueRegions([cue(4, { role: 'dialogue', at: 1, length: 1, mute: true })], {}, settings), []);
  assert.deepEqual(dialogueRegions(dialogue, {}, { ...settings, enabled: false }), []);
});

test('duck gain drops by the reduction inside a region and eases back over the attack and release', () => {
  const settings = { enabled: true, reductionDb: 9, attack: 0.2, release: 0.5 };
  const regions = [{ start: 1, end: 2 }];
  const depth = 1 - 10 ** (-9 / 20);
  assert.ok(Math.abs(duckGain(1.5, regions, settings) - (1 - depth)) < 1e-12);
  assert.ok(Math.abs(duckGain(0.9, regions, settings) - (1 - depth / 2)) < 1e-12);
  assert.ok(Math.abs(duckGain(2.25, regions, settings) - (1 - depth / 2)) < 1e-12);
  assert.equal(duckGain(0, regions, settings), 1);
  assert.equal(duckGain(3, regions, settings), 1);
});

test('a soloed bus silences the others, a muted bus stays silent even when soloed, and master gain scales a source', () => {
  assert.equal(busAudible({ music: { solo: true } }, 'music'), true);
  assert.equal(busAudible({ music: { solo: true } }, 'sfx'), false);
  assert.equal(busAudible({ music: { solo: true, mute: true } }, 'music'), false);
  assert.deepEqual([...mixGains({}, {}, 'sfx', { mute: true })], [0, 0]);
  const [left, right] = mixGains({ gainDb: -6 }, {}, 'sfx', {});
  assert.ok(Math.abs(left - 10 ** (-6 / 20)) < 1e-12);
  assert.ok(Math.abs(right - 10 ** (-6 / 20)) < 1e-12);
});

test('newCue fills the source out point from the media length and rejects ranges past the file', () => {
  const c = newCue('sounds/rain.wav', 5, 'sfx', 1, 'rain');
  assert.equal(c.length, 5);
  assert.equal(c.sourceOut, 5);
  assert.match(c.id, /^[0-9a-f-]{36}$/);
  assert.throws(() => newCue('sounds/rain.wav', 5, 'sfx', 1, 'rain', { sourceOut: 6 }), /within the media file/);
});

test('windowGainPoints keeps points inside the window and adds end values from the original curve', () => {
  const points: GainPoint[] = [{ at: 0, gainDb: 0 }, { at: 4, gainDb: -12 }];
  const kept = windowGainPoints(points, 1, 2);
  assert.ok(kept);
  assert.equal(kept[0].at, 0);
  assert.ok(Math.abs(kept[0].gainDb - automationDb(points, 1)) < 1e-12);
  assert.equal(kept.at(-1)!.at, 1);
  assert.ok(Math.abs(kept.at(-1)!.gainDb - automationDb(points, 2)) < 1e-12);
});

test('audioFxSchema validates all DSP blocks, enforces limits and strictness, and attaches to buses and cues', () => {
  assert.deepEqual([...reverbPresets], ['room', 'hall', 'courtyard', 'dojo', 'dream', 'flashback']);
  const fullFx: AudioFx = {
    eq: { highpassHz: 80, lowpassHz: 14000, lowDb: -3, midHz: 1800, midDb: 2.5, midQ: 1.4, highDb: 1.5 },
    compressor: { thresholdDb: -18, ratio: 4, attackMs: 8, releaseMs: 120, makeupDb: 3 },
    deesser: 0.45,
    gate: { thresholdDb: -42, releaseMs: 90 },
    reverb: { preset: 'dojo', wet: 0.35, decay: 1.2 },
  };
  assert.ok(audioFxSchema.safeParse(fullFx).success);
  assert.ok(busSchema.safeParse({ gainDb: -2, fx: fullFx }).success);
  assert.ok(cueSchema.safeParse(cue(1, { fx: fullFx })).success);

  // Boundary & strict rejections
  assert.equal(audioFxSchema.safeParse({ eq: { highpassHz: 10 } }).success, false);
  assert.equal(audioFxSchema.safeParse({ eq: { lowpassHz: 25000 } }).success, false);
  assert.equal(audioFxSchema.safeParse({ eq: { lowDb: 25 } }).success, false);
  assert.equal(audioFxSchema.safeParse({ eq: { midQ: 0.1 } }).success, false);
  assert.equal(audioFxSchema.safeParse({ compressor: { thresholdDb: 1 } }).success, false);
  assert.equal(audioFxSchema.safeParse({ compressor: { ratio: 25 } }).success, false);
  assert.equal(audioFxSchema.safeParse({ compressor: { makeupDb: -15 } }).success, false);
  assert.equal(audioFxSchema.safeParse({ deesser: 1.2 }).success, false);
  assert.equal(audioFxSchema.safeParse({ gate: { thresholdDb: -95 } }).success, false);
  assert.equal(audioFxSchema.safeParse({ reverb: { preset: 'cathedral' } }).success, false);
  assert.equal(audioFxSchema.safeParse({ reverb: { decay: 7 } }).success, false);
  assert.equal(audioFxSchema.safeParse({ unknownBlock: true }).success, false);
});

test('hasAudioFx detects active DSP blocks and ignores neutral or empty configurations', () => {
  assert.equal(hasAudioFx(undefined), false);
  assert.equal(hasAudioFx({}), false);
  assert.equal(hasAudioFx({ eq: { lowDb: 0, midHz: 1500, midDb: 0, midQ: 1, highDb: 0 } }), false);
  assert.equal(hasAudioFx({ deesser: 0 }), false);
  assert.equal(hasAudioFx({ compressor: { ratio: 1, makeupDb: 0 } }), false);
  assert.equal(hasAudioFx({ reverb: { preset: 'hall', wet: 0 } }), false);

  assert.equal(hasAudioFx({ gate: { thresholdDb: -40 } }), true);
  assert.equal(hasAudioFx({ eq: { highpassHz: 100 } }), true);
  assert.equal(hasAudioFx({ eq: { midDb: -3 } }), true);
  assert.equal(hasAudioFx({ deesser: 0.25 }), true);
  assert.equal(hasAudioFx({ compressor: { thresholdDb: -20 } }), true);
  assert.equal(hasAudioFx({ compressor: { ratio: 1, makeupDb: 3 } }), true);
  assert.equal(hasAudioFx({ reverb: { preset: 'dream' } }), true);
  assert.equal(hasAudioFx({ reverb: { preset: 'room', wet: 0.1 } }), true);
});

test('panPoints schema enforces [-1, 1] range, strictness and 256-point cap', () => {
  assert.ok(panPoint.safeParse({ at: 0, pan: -1 }).success);
  assert.ok(panPoint.safeParse({ at: 1.5, pan: 1 }).success);
  assert.equal(panPoint.safeParse({ at: 0, pan: -1.1 }).success, false);
  assert.equal(panPoint.safeParse({ at: 0, pan: 1.1 }).success, false);
  assert.equal(panPoint.safeParse({ at: -0.1, pan: 0 }).success, false);

  const pts = (count: number): PanPoint[] => Array.from({ length: count }, (_, i) => ({ at: i * 0.001, pan: 0 }));
  assert.ok(cueSchema.safeParse(cue(1, { panPoints: pts(256) })).success);
  assert.equal(cueSchema.safeParse(cue(2, { panPoints: pts(257) })).success, false);
});

test('pan points must increase in time and stay inside the cue', () => {
  assert.ok(cueProblem(cue(1, { panPoints: [{ at: 1, pan: -1 }, { at: 0.5, pan: 1 }] })), 'out of order');
  assert.ok(cueProblem(cue(2, { panPoints: [{ at: 0.5, pan: -1 }, { at: 0.5, pan: 1 }] })), 'same time');
  assert.ok(cueProblem(cue(3, { panPoints: [{ at: 2.5, pan: 0 }] })), 'after cue end');
  assert.equal(cueProblem(cue(4, { panPoints: [{ at: 0, pan: -1 }, { at: 2, pan: 1 }] })), undefined);
});

test('automationPan interpolates linearly between keyframes and holds ends', () => {
  const points: PanPoint[] = [{ at: 1, pan: -1 }, { at: 3, pan: 1 }];
  assert.equal(automationPan(points, 0), -1);
  assert.equal(automationPan(points, 1), -1);
  assert.equal(automationPan(points, 2), 0);
  assert.equal(automationPan(points, 2.5), 0.5);
  assert.equal(automationPan(points, 9), 1);
  assert.equal(automationPan(undefined, 1), 0);
});

test('windowPanPoints and trimCue re-window pan keyframes and preserve cue DSP fx', () => {
  const fx: AudioFx = { eq: { highpassHz: 120 }, reverb: { preset: 'hall', wet: 0.4 } };
  const points: PanPoint[] = [{ at: 0, pan: -1 }, { at: 4, pan: 1 }];
  const kept = windowPanPoints(points, 1, 3);
  assert.ok(kept);
  assert.equal(kept[0].at, 0);
  assert.ok(Math.abs(kept[0].pan - (-0.5)) < 1e-12);
  assert.equal(kept.at(-1)!.at, 2);
  assert.ok(Math.abs(kept.at(-1)!.pan - 0.5) < 1e-12);

  const original = cue(1, { at: 2, length: 4, sourceOut: 4, fx, panPoints: points });
  const trimmed = trimCue(original, 1, 3);
  assert.deepEqual(trimmed.fx, fx);
  assert.ok(trimmed.panPoints);
  assert.equal(trimmed.panPoints[0].at, 0);
  assert.ok(Math.abs(trimmed.panPoints[0].pan - (-0.5)) < 1e-12);
  assert.equal(trimmed.panPoints.at(-1)!.at, 2);
  assert.ok(Math.abs(trimmed.panPoints.at(-1)!.pan - 0.5) < 1e-12);
});
