import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  colourWord,
  compileSeedancePrompt,
  passesThatFit,
  seedanceMaxDur,
  seedanceParts,
  type SpokenLine,
} from '../../src/core/compiler.ts';
import { createSamuraiDuelShot } from '../../src/core/samuraiDuel.ts';
import { createBlankShot } from '../../src/core/blankShot.ts';
import type { CameraCut, SeedanceTier, ShotState } from '../../src/core/types.ts';

/** Replaces the shot's camera cuts with consecutive cuts over the given [start, end] spans. */
function withCuts(shot: ShotState, spans: Array<[number, number]>, preset: CameraCut['presetId'] = 'wide_establishing'): ShotState {
  return {
    ...shot,
    useAutoCameraCuts: true,
    cameraCuts: spans.map(([startTime, endTime], i) => ({
      id: `k${i}`,
      startTime,
      endTime,
      presetId: preset,
      targetActorId: 'midpoint',
      actLabel: `Cut ${i}`,
    })),
  };
}

const samurai = (): ShotState => createSamuraiDuelShot();

test('seedanceParts breaks a long shot only at camera cuts, using the fewest passes that are as even as the cuts allow', () => {
  const shot = withCuts(samurai(), [[0, 20], [20, 28], [28, 40], [40, 60]]);
  // Two passes would need a break at 30 s, and no cut is there; three passes can break at 20 s and 40 s.
  assert.deepEqual(seedanceParts(shot, [], 30), [
    { start: 0, end: 20 },
    { start: 20, end: 40 },
    { start: 40, end: 60 },
  ]);
});

test('seedanceParts never breaks a shot inside a spoken line', () => {
  const shot = withCuts(samurai(), [[0, 20], [20, 28], [28, 40], [40, 60]]);
  const line: SpokenLine = { start: 19, end: 21, characterId: null, text: 'Hold.' };
  // The cut at 20 s falls inside the line, so it cannot be a break and the split has to use 28 s and 40 s.
  assert.deepEqual(seedanceParts(shot, [line], 30), [
    { start: 0, end: 28 },
    { start: 28, end: 40 },
    { start: 40, end: 60 },
  ]);
});

test('seedanceParts never leaves a pass shorter than the four-second minimum', () => {
  // A cut at 2 s would leave a 2 s stub, so the split falls back to even slices of the 31 s shot
  const shot = { ...withCuts(samurai(), [[0, 2], [2, 31]]), duration: 31 };
  const parts = seedanceParts(shot, [], 30);
  assert.equal(parts.length, 2);
  for (const p of parts) {
    assert.ok(p.end - p.start >= 4, `pass ${p.start}-${p.end} is shorter than 4 s`);
    assert.ok(p.end - p.start <= 30, `pass ${p.start}-${p.end} is longer than 30 s`);
  }
});

test('seedanceParts slices an uncut long shot evenly into the fewest passes', () => {
  const shot = { ...samurai(), duration: 40, useAutoCameraCuts: false, cameraCuts: [] };
  const parts = seedanceParts(shot, [], 15);
  assert.equal(parts.length, 3);
  for (const p of parts) assert.ok(Math.abs(p.end - p.start - 40 / 3) < 1e-9);
});

test('passesThatFit sends both the depth and matte videos only while the total stays within the cap', () => {
  assert.deepEqual(passesThatFit(10, 30, true, true), { depth: true, mask: true });
  assert.deepEqual(passesThatFit(15, 30, true, true), { depth: true, mask: false });
  assert.deepEqual(passesThatFit(16, 30, true, true), { depth: false, mask: false });
});

test('passesThatFit counts the matte against the cap without a depth pass when depth is not wanted', () => {
  assert.deepEqual(passesThatFit(15, 30, false, true), { depth: false, mask: true });
  assert.deepEqual(passesThatFit(15, 30, false, false), { depth: false, mask: false });
});

test('seedanceMaxDur gives 30 seconds for the 2.5 tiers and 15 for the 2.0 tiers', () => {
  const limits: Array<[SeedanceTier, number]> = [
    ['seedance-2.5-us', 30],
    ['seedance-2.5-flash', 30],
    ['seedance-2.0', 15],
    ['seedance-2.0-fast', 15],
  ];
  for (const [tier, max] of limits) assert.equal(seedanceMaxDur(tier), max, tier);
});

test('colourWord names flat stand-in colours, and gives an empty word for anything that is not a six-digit hex', () => {
  const cases: Array<[string, string]> = [
    ['#ffffff', 'white'],
    ['#000000', 'black'],
    ['#808080', 'grey'],
    ['#ff0000', 'red'],
    ['#00ff00', 'green'],
    ['#0000ff', 'blue'],
    ['#ffff00', 'yellow'],
    ['#00ffff', 'teal'],
    ['#ff00ff', 'pink'],
    ['#e11d48', 'red'],
    ['#0ea5e9', 'blue'],
    ['  #00ff00 ', 'green'],
    ['not-a-colour', ''],
    ['#fff', ''],
  ];
  for (const [hex, word] of cases) assert.equal(colourWord(hex), word, hex);
});

test('the compiled prompt carries the shot continuity note word for word, and describes props only there', () => {
  const note = 'Kuro keeps one katana in his right hand; the blade never changes hands.';
  const c = compileSeedancePrompt({ ...samurai(), continuityPrompt: note }, 0);
  assert.ok(c.prompt.includes(`Props and continuity: ${note}`));
  assert.ok(!c.prompt.includes('wielding katana'), 'props should not also be described per character');
});

test('the constraints line says only the shot cast appear and forbids extra or duplicated props and limbs', () => {
  const c = compileSeedancePrompt(samurai(), 0);
  const constraints = c.prompt.split('\n').at(-1) ?? '';
  assert.ok(constraints.startsWith('Constraints: only Kuro and Shiro appear, no one else;'), constraints);
  assert.ok(constraints.includes('no extra or duplicated swords, scabbards, hands or limbs'), constraints);
});

test('reference pictures are numbered in the order given, and a sheet is named only for a character that has one', () => {
  const c = compileSeedancePrompt(samurai(), 0, [], { sheets: ['shiro'], environment: true });
  assert.equal(c.body.image_urls[0], '<upload:shiro_sheet.png>');
  assert.equal(c.body.image_urls[1], '<upload:moonlit_bamboo_courtyard_in_pouring_rain_env.png>');
  assert.ok(c.prompt.includes('@Image1 defines only Shiro'));
  assert.ok(c.prompt.includes('@Image2 defines only the location'));
  assert.ok(!c.prompt.includes('defines only Kuro'), 'Kuro has no sheet, so no @Image may be given to him');
  assert.ok(c.warnings.some((w) => w.startsWith('Kuro has no character sheet')));
});

test('every @Image number in the prompt points at a picture that was actually passed in', () => {
  const picturesCases = [
    undefined,
    { sheets: [], environment: false },
    { sheets: ['kuro'], environment: false },
    { sheets: ['kuro', 'shiro'], environment: true },
  ];
  for (const pictures of picturesCases) {
    const c = compileSeedancePrompt(samurai(), 0, [], pictures);
    const count = c.body.image_urls.length;
    const numbers = [...c.prompt.matchAll(/@Image(\d+)/g)].map((m) => Number(m[1]));
    for (const n of numbers) assert.ok(n >= 1 && n <= count, `@Image${n} with only ${count} pictures in ${JSON.stringify(pictures)}`);
  }
});

test('a long shot compiles into passes that each stay within the model limit for every tier', () => {
  const tiers: SeedanceTier[] = ['seedance-2.5-us', 'seedance-2.5-flash', 'seedance-2.0', 'seedance-2.0-fast'];
  for (const tier of tiers) {
    const shot = { ...samurai(), seedanceTier: tier };
    const max = seedanceMaxDur(tier);
    const first = compileSeedancePrompt(shot, 0);
    assert.ok(first.parts.length > 1, `${tier} should split the 60 s shot`);
    assert.equal(first.parts[0].start, 0);
    assert.equal(first.parts.at(-1)?.end, 60);
    first.parts.forEach((p, i) => {
      assert.ok(p.end - p.start <= max + 1e-6, `${tier} pass ${i} is ${p.end - p.start}s`);
      const c = compileSeedancePrompt(shot, (p.start + p.end) / 2);
      assert.equal(c.segment.index, i, `${tier} midpoint of pass ${i} picked another pass`);
      assert.ok(c.body.duration <= max, `${tier} pass ${i} asks for ${c.body.duration}s`);
    });
  }
});

test('a later pass describes only the camera cuts inside its own time range', () => {
  const c = compileSeedancePrompt(samurai(), 25);
  assert.equal(c.segment.index, 1);
  assert.ok(c.segmentLabel.startsWith('Part 2/3'), c.segmentLabel);
  assert.ok(!c.prompt.includes('Act 1 ·'), 'the first act belongs to the first pass');
  assert.ok(c.prompt.includes('[0.0-0.5s] Act 3 · Flank Sprint.'), 'beat times should restart at the pass start');
});

test('a dialogue line appears only in the pass whose time range contains it', () => {
  const lines: SpokenLine[] = [
    { start: 5, end: 6.5, characterId: 'kuro', text: 'Draw.' },
    { start: 25, end: 26.5, characterId: 'shiro', text: 'Hold steady.' },
  ];
  const first = compileSeedancePrompt(samurai(), 0, lines);
  assert.ok(first.prompt.includes('[5.0-6.5s] @Image1 (Kuro) says: "Draw."'));
  assert.ok(!first.prompt.includes('Hold steady.'));
  const second = compileSeedancePrompt(samurai(), 25, lines);
  assert.ok(second.prompt.includes('[5.0-6.5s] @Image2 (Shiro) says: "Hold steady."'));
  assert.ok(!second.prompt.includes('Draw.'));
});

test('a short shot names a video reference for each guide pass it sends, and no others', () => {
  const short = { ...samurai(), duration: 8, useAutoCameraCuts: false, cameraCuts: [], includeDepthPass: true, includeMaskPass: true };
  const full = compileSeedancePrompt(short, 0);
  assert.equal(full.body.video_urls.length, 3);
  assert.ok(full.prompt.includes('@Video2 depth pass'));
  assert.ok(full.prompt.includes('@Video3 multi-character semantic matte'));

  const noDepth = compileSeedancePrompt({ ...short, includeDepthPass: false }, 0);
  assert.equal(noDepth.body.video_urls.length, 2);
  assert.ok(noDepth.prompt.includes('@Video2 multi-character semantic matte'));
  assert.ok(!noDepth.prompt.includes('@Video3'));
});

test('a pass too long for the extra videos drops them, says so, and mentions no video it did not send', () => {
  const c = compileSeedancePrompt(samurai(), 0);
  assert.equal(c.body.video_urls.length, 1);
  assert.ok(c.warnings.some((w) => /depth and matte videos/.test(w)));
  assert.ok(!c.prompt.includes('@Video2'));
});

test('a staging note that names its own camera replaces the camera clause of its cut', () => {
  const shot = { ...samurai(), cutStaging: { c1: 'Kuro stands left. Camera: 35mm low angle.' } };
  const c = compileSeedancePrompt(shot, 0);
  assert.ok(c.prompt.includes('[0.0-3.0s] Act 1 · Rain Standoff. Kuro stands left. Camera: 35mm low angle.'));
  assert.ok(!c.prompt.includes('sweeping 22mm'), 'the preset camera clause should be dropped for this cut');
});

test('a zero-character shot says no people appear in the constraints line', () => {
  const c = compileSeedancePrompt(createBlankShot('Empty stage'), 0);
  const constraints = c.prompt.split('\n').at(-1) ?? '';
  assert.ok(constraints.startsWith('Constraints: no people appear; '), constraints);
  assert.ok(!constraints.includes('undefined'), constraints);
  assert.ok(!/only\s{2}/.test(constraints), constraints);
});

test('a one-character shot names that character alone in the constraints line', () => {
  const one = { ...samurai(), actors: samurai().actors.slice(0, 1) };
  const constraints = compileSeedancePrompt(one, 0).prompt.split('\n').at(-1) ?? '';
  assert.ok(constraints.startsWith('Constraints: only Kuro appears, no one else; '), constraints);
});

test('a two-character shot joins its two names with "and" in the constraints line', () => {
  const constraints = compileSeedancePrompt(samurai(), 0).prompt.split('\n').at(-1) ?? '';
  assert.ok(constraints.startsWith('Constraints: only Kuro and Shiro appear, no one else; '), constraints);
});

// Known limit, pinned so a change is deliberate: a camera cut past the picture limit has no background picture
// of its own, and its beat carries no Background line. The compiler warns that such cuts follow the setting
// picture. Naming the setting picture in the beat was considered and left out, because the setting picture is one
// painting of the place and the prompt tells the model each named background keeps its own layout and horizon.
test('a camera cut past the picture limit has no Background line of its own', () => {
  const c = compileSeedancePrompt(samurai(), 0);
  const beat = c.prompt.split('\n').find((l) => l.includes('First Clash')) ?? '';
  assert.ok(beat.length > 0, 'the beat is in the prompt');
  assert.doesNotMatch(beat, /Background:/, beat);
});
