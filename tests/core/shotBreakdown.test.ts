import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  breakdownMarkdown,
  breakdownShot,
  breakdownTotals,
  clockTime,
  costAtEachResolution,
  tierName,
  type BreakdownEpisode,
  type ShotFacts,
} from '../../src/core/shotBreakdown.ts';
import { seedanceParts, type SpokenLine } from '../../src/core/compiler.ts';
import { estimateVideoCostUsd } from '../../src/core/videoPricing.ts';
import { createSamuraiDuelShot } from '../../src/core/samuraiDuel.ts';
import type { CameraCut, ShotState } from '../../src/core/types.ts';

/** A 60 s shot with four camera cuts, which the compiler sends in three passes of 20 s. */
function longShot(): ShotState {
  const spans: Array<[number, number]> = [[0, 20], [20, 28], [28, 40], [40, 60]];
  return {
    ...createSamuraiDuelShot(),
    duration: 60,
    useAutoCameraCuts: true,
    cameraCuts: spans.map(
      ([startTime, endTime], i): CameraCut => ({
        id: `k${i}`,
        startTime,
        endTime,
        presetId: 'wide_establishing',
        targetActorId: 'midpoint',
        actLabel: `Cut ${i}`,
      })
    ),
  };
}

const noFacts = (over: Partial<ShotFacts> = {}): ShotFacts => ({ lines: [], picturesFor: () => [], spentUsd: 0, takes: 0, ...over });

test('breakdownShot lists the same passes the compiler would send', () => {
  const shot = longShot();
  const got = breakdownShot('s1', shot, noFacts());
  const parts = seedanceParts(shot, []);
  assert.deepEqual(
    got.passes.map((p) => [p.start, p.end]),
    parts.map((p) => [p.start, p.end])
  );
  assert.ok(got.passes.length > 1, 'a 60 s shot needs more than one pass');
  got.passes.forEach((p, i) => {
    assert.equal(p.index, i + 1);
    assert.equal(p.total, parts.length);
    assert.ok(p.prompt.length > 100, 'every pass carries its prompt');
    assert.ok(Number.isInteger(p.billedSec) && p.billedSec >= Math.floor(p.lengthSec));
  });
});

test('the price of a shot is the sum of its passes at each picture size', () => {
  const shot = longShot();
  const got = breakdownShot('s1', shot, noFacts());
  for (const res of ['480p', '720p', '1080p'] as const) {
    const sum = got.passes.reduce((n, p) => n + p.cost[res], 0);
    assert.ok(Math.abs(got.cost[res] - sum) < 0.001, `${res}: ${got.cost[res]} is not ${sum}`);
    for (const p of got.passes) assert.equal(p.cost[res], estimateVideoCostUsd(shot.seedanceTier, res, p.billedSec));
  }
  assert.ok(got.cost['480p'] < got.cost['720p'] && got.cost['720p'] < got.cost['1080p']);
  // "As set" is the price at the size the shot asks for
  assert.equal(got.estimateUsd, got.cost[got.resolution]);
});

test('costAtEachResolution matches the price table', () => {
  const cost = costAtEachResolution('seedance-2.5-us', 10);
  assert.equal(cost['720p'], estimateVideoCostUsd('seedance-2.5-us', '720p', 10));
  assert.deepEqual(costAtEachResolution('seedance-2.5-us', 0), { '480p': 0, '720p': 0, '1080p': 0 });
});

test('each camera cut and spoken line is listed in exactly one pass, the one it starts in', () => {
  const shot = longShot();
  const speaker = shot.actors[0].character;
  const lines: SpokenLine[] = [
    { start: 41, end: 43, characterId: null, text: 'Later.' },
    { start: 2, end: 4, characterId: speaker.id, text: 'First.' },
    { start: 22, end: 24, characterId: 'nobody-here', text: 'Middle.' },
  ];
  const got = breakdownShot('s1', shot, noFacts({ lines }));

  const cutsSeen = got.passes.flatMap((p) => p.cuts.map((c) => c.at));
  assert.deepEqual(cutsSeen, [0, 20, 28, 40]);
  for (const p of got.passes) for (const c of p.cuts) assert.ok(c.at >= p.start && c.at < p.end, `cut at ${c.at} is outside ${p.start}-${p.end}`);

  const linesSeen = got.passes.flatMap((p) => p.lines.map((l) => l.text));
  assert.deepEqual(linesSeen, ['First.', 'Middle.', 'Later.']);
  for (const p of got.passes) for (const l of p.lines) assert.ok(l.at >= p.start && l.at < p.end);

  const byText = new Map(got.passes.flatMap((p) => p.lines).map((l) => [l.text, l]));
  assert.equal(byText.get('First.')?.speaker, speaker.name);
  // A line with no speaker, or a speaker who is not in the shot, is read as narration
  assert.equal(byText.get('Later.')?.speaker, 'Narration');
  assert.equal(byText.get('Middle.')?.speaker, 'Narration');
});

test('camera cuts are left out when the shot does not use them', () => {
  const got = breakdownShot('s1', { ...longShot(), useAutoCameraCuts: false }, noFacts());
  assert.deepEqual(got.passes.flatMap((p) => p.cuts), []);
});

test('pictures are asked for per pass, tagged in the order they are sent, and capped at nine', () => {
  const shot = longShot();
  const asked: Array<[number, number]> = [];
  const got = breakdownShot(
    's1',
    shot,
    noFacts({
      picturesFor: (start, end) => {
        asked.push([start, end]);
        return Array.from({ length: 11 }, (_, i) => ({ kind: 'background' as const, label: `Plate ${i + 1}`, imageUrl: `/assets/p${i + 1}.png` }));
      },
    })
  );
  assert.deepEqual(asked, got.passes.map((p) => [p.start, p.end]));
  for (const p of got.passes) {
    assert.equal(p.pictures.length, 9);
    assert.deepEqual(p.pictures.map((x) => x.tag), ['@Image1', '@Image2', '@Image3', '@Image4', '@Image5', '@Image6', '@Image7', '@Image8', '@Image9']);
    assert.equal(p.pictures[0].label, 'Plate 1');
  }
});

test('a character sheet that is sent is named in the prompt by its tag', () => {
  const shot = longShot();
  const actor = shot.actors[0];
  const got = breakdownShot(
    's1',
    shot,
    noFacts({ picturesFor: () => [{ kind: 'character', label: actor.character.name, imageUrl: '/assets/sheet.png', actorId: actor.character.id }] })
  );
  assert.match(got.passes[0].prompt, /@Image1/);
});

test('takes and spend are carried through, and a warning repeated in every pass counts once', () => {
  const got = breakdownShot('s1', longShot(), noFacts({ spentUsd: 12.345678, takes: 3 }));
  assert.equal(got.spentUsd, 12.3457);
  assert.equal(got.takes, 3);
  assert.equal(got.warningCount, new Set(got.passes.flatMap((p) => p.warnings)).size);
});

function oneEpisode(): BreakdownEpisode[] {
  const a = breakdownShot('a', longShot(), noFacts({ spentUsd: 5, takes: 2 }));
  const b = breakdownShot('b', { ...longShot(), title: 'Second' }, noFacts());
  return [{ id: 'e1', title: 'Pilot', number: 1, scenes: [{ id: 'sc1', title: 'The gate', number: 1, shots: [a, b] }] }];
}

test('breakdownTotals adds up shots, passes, time, cost, spend and takes', () => {
  const episodes = oneEpisode();
  const [a, b] = episodes[0].scenes[0].shots;
  const totals = breakdownTotals(episodes);
  assert.equal(totals.shots, 2);
  assert.equal(totals.passes, a.passes.length + b.passes.length);
  assert.equal(totals.runningSec, 120);
  assert.ok(Math.abs(totals.estimateUsd - (a.estimateUsd + b.estimateUsd)) < 0.001);
  assert.ok(Math.abs(totals.cost['1080p'] - (a.cost['1080p'] + b.cost['1080p'])) < 0.001);
  assert.equal(totals.spentUsd, 5);
  assert.equal(totals.takes, 2);
  assert.equal(totals.shotsWithoutTake, 1);
  assert.deepEqual(breakdownTotals([]), {
    shots: 0,
    passes: 0,
    runningSec: 0,
    estimateUsd: 0,
    cost: { '480p': 0, '720p': 0, '1080p': 0 },
    spentUsd: 0,
    takes: 0,
    warnings: 0,
    shotsWithoutTake: 0,
  });
});

test('clockTime writes seconds as m:ss.s', () => {
  assert.equal(clockTime(0), '0:00.0');
  assert.equal(clockTime(9.94), '0:09.9');
  assert.equal(clockTime(59.96), '1:00.0');
  assert.equal(clockTime(65.5), '1:05.5');
  assert.equal(clockTime(228.6), '3:48.6');
  assert.equal(clockTime(-3), '0:00.0');
});

test('tierName gives the model its plain name and passes unknown ids through', () => {
  assert.equal(tierName('seedance-2.5-us'), 'Seedance 2.5');
  assert.equal(tierName('something-new'), 'something-new');
});

test('breakdownMarkdown writes the whole list with headings, prices and every prompt', () => {
  const episodes = oneEpisode();
  const breakdown = { seriesId: 'series', episodes, totals: breakdownTotals(episodes) };
  const text = breakdownMarkdown(breakdown, 'After the rain');
  assert.match(text, /^# After the rain: shot list/);
  assert.match(text, /2 shots in \d+ passes, 2:00\.0 running time\./);
  assert.match(text, /## Episode 1: Pilot/);
  assert.match(text, /### Scene 1: The gate/);
  assert.match(text, /#### Shot 2: Second/);
  assert.match(text, /Spent on takes so far: \$5\.00\./);
  assert.match(text, /\*\*Pass 1 of 3\*\*/);
  assert.match(text, /- none/);
  const passes = breakdown.totals.passes;
  assert.equal(text.split('Prompt:').length - 1, passes);
  assert.ok(text.includes(episodes[0].scenes[0].shots[0].passes[0].prompt));
});

test('breakdownMarkdown leaves the number off parts of the story that have none', () => {
  const shot = breakdownShot('a', longShot(), noFacts());
  const episodes: BreakdownEpisode[] = [{ id: null, title: 'Shots in no scene', number: null, scenes: [{ id: null, title: 'Loose shots', number: null, shots: [shot] }] }];
  const text = breakdownMarkdown({ seriesId: 's', episodes, totals: breakdownTotals(episodes) });
  assert.match(text, /^# Shot list: shot list/);
  assert.match(text, /\n## Shots in no scene\n/);
  assert.match(text, /\n### Loose shots\n/);
  assert.match(text, /1 shot in/);
});
