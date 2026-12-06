// The shot list: every shot of the story as the passes the video model would be asked for, with the
// prompt, the reference pictures, the camera cuts, the spoken lines and the price of each pass.
// It is what a person reviews before any money is spent. Nothing here sends anything anywhere.
//
// This file is pure. The server gathers the shots, their voiced lines, the pictures on disk and what has
// been spent so far (server/shotBreakdown.ts) and calls in here to turn them into the list.
import { compileSeedancePrompt, seedanceParts, type SpokenLine } from './compiler';
import { getCameraPreset } from './cameras';
import { estimateVideoCostUsd, formatUsd } from './videoPricing';
import type { ShotState } from './types';

export const BREAKDOWN_RESOLUTIONS = ['480p', '720p', '1080p'] as const;
export type BreakdownResolution = (typeof BREAKDOWN_RESOLUTIONS)[number];
export type CostByResolution = Record<BreakdownResolution, number>;

/** A picture sent with a pass, under the tag the prompt calls it by. */
export interface BreakdownPicture {
  tag: string;
  kind: 'character' | 'environment' | 'background';
  label: string;
  imageUrl: string;
  /** The character the sheet is of, for character pictures. */
  actorId?: string;
}

/** A camera cut inside a pass. `at` is seconds from the start of the shot. */
export interface BreakdownCut {
  at: number;
  label: string;
  camera: string;
}

/** A spoken line inside a pass. `at` is seconds from the start of the shot. */
export interface BreakdownLine {
  at: number;
  speakerId: string | null;
  speaker: string;
  text: string;
}

/** A take: one clip the video model was asked for. */
export interface BreakdownTake {
  id: string;
  /** A take is finished once its video is on disk. */
  status: 'running' | 'completed' | 'failed';
  /** The finished clip; null while it is being made, or when it failed. */
  videoUrl: string | null;
  /** The guide video the take was painted over. */
  guideUrl: string | null;
  tier: string;
  resolution: string;
  lengthSec: number;
  costUsd: number;
  createdAt: number;
}

/** What the server knows about a take beyond what the page shows, to tell which pass it was made for. */
export interface TakeFact extends BreakdownTake {
  prompt: string;
  /** Where in the shot the take starts, when that was kept with it. */
  segmentStart: number | null;
  /** True for a guide that was rendered but never sent to a video model. */
  guideOnly?: boolean;
}

/** One request to the video model: a whole shot, or one part of a shot too long for one request. */
export interface BreakdownPass {
  /** 1-based. */
  index: number;
  total: number;
  /** Seconds from the start of the shot. */
  start: number;
  end: number;
  lengthSec: number;
  /** The whole number of seconds the request asks for, which is what is paid for. */
  billedSec: number;
  prompt: string;
  warnings: string[];
  pictures: BreakdownPicture[];
  cuts: BreakdownCut[];
  lines: BreakdownLine[];
  cost: CostByResolution;
  /** The takes made for this pass, newest first. */
  takes: BreakdownTake[];
  /** The newest guide video rendered for this pass; null when none has been. */
  guideUrl: string | null;
  /** True while the pass has no finished take: a clip the film still needs. */
  needed: boolean;
}

export interface BreakdownShot {
  shotId: string;
  title: string;
  durationSec: number;
  /** The video model the shot is set to. */
  tier: string;
  /** The picture size the shot is set to. */
  resolution: BreakdownResolution;
  passes: BreakdownPass[];
  cost: CostByResolution;
  /** The price of one take of every pass at the shot's own picture size. */
  estimateUsd: number;
  /** What takes of this shot have cost so far. */
  spentUsd: number;
  /** Finished takes of this shot. */
  takes: number;
  warningCount: number;
  /** Passes with no finished take. */
  passesNeeded: number;
  /** One take of every pass still needed, at the shot's own picture size. */
  neededUsd: number;
  /** Takes that fit none of the passes as the shot stands now, newest first: made before it was re-cut. */
  earlierTakes: BreakdownTake[];
}

export interface BreakdownScene {
  id: string | null;
  title: string;
  /** 1-based within its episode; null for shots in no scene. */
  number: number | null;
  shots: BreakdownShot[];
}

export interface BreakdownEpisode {
  id: string | null;
  title: string;
  /** 1-based; null for scenes in no episode. */
  number: number | null;
  scenes: BreakdownScene[];
}

export interface BreakdownTotals {
  shots: number;
  passes: number;
  runningSec: number;
  estimateUsd: number;
  cost: CostByResolution;
  spentUsd: number;
  takes: number;
  warnings: number;
  /** Shots with no finished take yet. */
  shotsWithoutTake: number;
  /** Passes with no finished take: the clips still to be made. */
  passesNeeded: number;
  /** The seconds those clips are paid for. */
  neededSec: number;
  /** One take of each of them, at the picture size each shot is set to. */
  neededUsd: number;
}

export interface ShotBreakdown {
  seriesId: string;
  episodes: BreakdownEpisode[];
  totals: BreakdownTotals;
}

/** What the server knows about a shot beyond its own settings. */
export interface ShotFacts {
  lines: SpokenLine[];
  /** The pictures that would go with the pass from `start` to `end`, in the order they are sent. */
  picturesFor: (start: number, end: number) => Array<Omit<BreakdownPicture, 'tag'>>;
  spentUsd: number;
  takes: number;
  /** Every take and guide of the shot, in any order. */
  renders?: TakeFact[];
}

const zeroCost = (): CostByResolution => ({ '480p': 0, '720p': 0, '1080p': 0 });
const round4 = (n: number) => Number(n.toFixed(4));

function addCost(into: CostByResolution, more: CostByResolution): void {
  for (const res of BREAKDOWN_RESOLUTIONS) into[res] = round4(into[res] + more[res]);
}

/** The price of `seconds` of video from a model, at each picture size. */
export function costAtEachResolution(tier: string, seconds: number): CostByResolution {
  const out = zeroCost();
  for (const res of BREAKDOWN_RESOLUTIONS) out[res] = estimateVideoCostUsd(tier, res, seconds);
  return out;
}

const asResolution = (value: string): BreakdownResolution => (value === '1080p' || value === '720p' ? value : '480p');

/** Lower case, with everything but letters and digits turned into single spaces: for finding one text in another. */
const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * Which pass a take was made for; -1 when it fits none. A take that kept its start goes to the pass that
 * holds that moment. An older take is placed by its prompt, which quotes the spoken lines and names the
 * camera cuts of its part, and failing that by the seconds it asked for.
 */
export function passOfTake(passes: Array<Pick<BreakdownPass, 'start' | 'end' | 'billedSec' | 'cuts' | 'lines'>>, take: Pick<TakeFact, 'prompt' | 'segmentStart' | 'lengthSec'>): number {
  if (take.segmentStart != null) {
    const at = take.segmentStart + 1e-3;
    return passes.findIndex((p, i) => at >= p.start && (at < p.end || i === passes.length - 1));
  }
  const prompt = plain(take.prompt);
  const mentions = (text: string) => {
    const t = plain(text);
    return t.length > 0 && prompt.includes(t);
  };
  const scores = passes.map((p) => p.lines.filter((l) => mentions(l.text)).length + p.cuts.filter((c) => mentions(c.label)).length);
  const best = Math.max(0, ...scores);
  if (best > 0 && scores.filter((n) => n === best).length === 1) return scores.indexOf(best);
  // Nothing in the prompt tells the passes apart: the length asked for may
  const sameLength = passes.map((p, i) => (p.billedSec === Math.round(take.lengthSec) ? i : -1)).filter((i) => i >= 0);
  return sameLength.length === 1 ? sameLength[0] : -1;
}

const shownTake = (t: TakeFact): BreakdownTake => ({
  id: t.id,
  status: t.status,
  videoUrl: t.videoUrl,
  guideUrl: t.guideUrl,
  tier: t.tier,
  resolution: t.resolution,
  lengthSec: t.lengthSec,
  costUsd: round4(t.costUsd),
  createdAt: t.createdAt,
});

/** One shot as the passes it would be sent in. */
export function breakdownShot(shotId: string, shot: ShotState, facts: ShotFacts): BreakdownShot {
  const parts = seedanceParts(shot, facts.lines);
  const names = new Map(shot.actors.map((a) => [a.character.id, a.character.name]));
  const cuts = shot.useAutoCameraCuts ? [...shot.cameraCuts].sort((a, b) => a.startTime - b.startTime) : [];
  const cost = zeroCost();
  let resolution: BreakdownResolution = '480p';

  const passes = parts.map((part, i): BreakdownPass => {
    // At most nine pictures go with a request; the prompt numbers them in this order
    const sent = facts.picturesFor(part.start, part.end).slice(0, 9);
    const pictures = sent.map((p, n) => ({ ...p, tag: `@Image${n + 1}` }));
    const compiled = compileSeedancePrompt(shot, part.start + 1e-4, facts.lines, {
      sheets: sent.filter((p) => p.kind === 'character' && p.actorId).map((p) => p.actorId as string),
      environment: sent.some((p) => p.kind === 'environment'),
    });
    resolution = asResolution(compiled.body.resolution);
    const passCost = costAtEachResolution(shot.seedanceTier, compiled.body.duration);
    addCost(cost, passCost);
    const last = i === parts.length - 1;
    const inside = (t: number) => t >= part.start - 1e-6 && (last ? t <= part.end + 1e-6 : t < part.end - 1e-6);
    return {
      index: i + 1,
      total: parts.length,
      start: part.start,
      end: part.end,
      lengthSec: part.end - part.start,
      billedSec: compiled.body.duration,
      prompt: compiled.prompt,
      warnings: compiled.warnings,
      pictures,
      cuts: cuts
        .filter((c) => inside(c.startTime) && c.startTime < part.end - 1e-6)
        .map((c) => ({ at: c.startTime, label: c.actLabel, camera: getCameraPreset(c.presetId).name })),
      lines: facts.lines
        .filter((l) => inside(l.start) && l.start < part.end - 1e-6)
        .sort((a, b) => a.start - b.start)
        .map((l) => ({ at: l.start, speakerId: l.characterId, speaker: (l.characterId && names.get(l.characterId)) || 'Narration', text: l.text })),
      cost: passCost,
      takes: [],
      guideUrl: null,
      needed: true,
    };
  });

  // Each take goes to the pass it was made for; a guide that was never sent still shows what the pass looks like
  const earlierTakes: BreakdownTake[] = [];
  for (const render of [...(facts.renders ?? [])].sort((a, b) => b.createdAt - a.createdAt)) {
    const pass = passes[passOfTake(passes, render)];
    if (pass) {
      pass.guideUrl ??= render.guideUrl;
      if (!render.guideOnly) pass.takes.push(shownTake(render));
    } else if (!render.guideOnly) earlierTakes.push(shownTake(render));
  }
  for (const pass of passes) pass.needed = !pass.takes.some((t) => t.status === 'completed' && t.videoUrl);
  const needed = passes.filter((p) => p.needed);

  return {
    shotId,
    title: shot.title,
    durationSec: shot.duration,
    tier: shot.seedanceTier,
    resolution,
    passes,
    cost,
    estimateUsd: cost[resolution],
    spentUsd: round4(facts.spentUsd),
    takes: facts.takes,
    warningCount: new Set(passes.flatMap((p) => p.warnings)).size,
    passesNeeded: needed.length,
    neededUsd: round4(needed.reduce((n, p) => n + p.cost[resolution], 0)),
    earlierTakes,
  };
}

/** Adds up a list of episodes. */
export function breakdownTotals(episodes: BreakdownEpisode[]): BreakdownTotals {
  const shots = episodes.flatMap((e) => e.scenes.flatMap((s) => s.shots));
  const cost = zeroCost();
  for (const shot of shots) addCost(cost, shot.cost);
  const sum = (pick: (s: BreakdownShot) => number) => shots.reduce((n, s) => n + pick(s), 0);
  return {
    shots: shots.length,
    passes: sum((s) => s.passes.length),
    runningSec: sum((s) => s.durationSec),
    estimateUsd: round4(sum((s) => s.estimateUsd)),
    cost,
    spentUsd: round4(sum((s) => s.spentUsd)),
    takes: sum((s) => s.takes),
    warnings: sum((s) => s.warningCount),
    shotsWithoutTake: shots.filter((s) => s.takes === 0).length,
    passesNeeded: sum((s) => s.passesNeeded),
    neededSec: sum((s) => s.passes.reduce((n, p) => n + (p.needed ? p.billedSec : 0), 0)),
    neededUsd: round4(sum((s) => s.neededUsd)),
  };
}

/** Seconds as m:ss.s, the way the timeline writes time. */
export function clockTime(seconds: number): string {
  const tenths = Math.round(Math.max(0, seconds) * 10);
  const m = Math.floor(tenths / 600);
  const s = (tenths - m * 600) / 10;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(1)}`;
}

/** What a model id is called on the page. */
export function tierName(tier: string): string {
  const names: Record<string, string> = {
    'seedance-2.5-us': 'Seedance 2.5',
    'seedance-2.5-flash': 'Seedance 2.5 Flash',
    'seedance-2.0': 'Seedance 2.0',
    'seedance-2.0-fast': 'Seedance 2.0 Fast',
    'minimax-h3-local': 'MiniMax H3 (this computer)',
  };
  return names[tier] ?? tier;
}

/**
 * The whole shot list as a Markdown document, for sending to someone to review or keeping with the script.
 * Prompts are included in full, in code blocks.
 */
export function breakdownMarkdown(breakdown: ShotBreakdown, seriesTitle = 'Shot list'): string {
  const t = breakdown.totals;
  const out: string[] = [
    `# ${seriesTitle}: shot list`,
    '',
    `${t.shots} ${t.shots === 1 ? 'shot' : 'shots'} in ${t.passes} ${t.passes === 1 ? 'pass' : 'passes'}, ${clockTime(t.runningSec)} running time.`,
    '',
    `Estimated cost of one take of everything: ${formatUsd(t.estimateUsd)} at the picture size each shot is set to` +
      ` (${BREAKDOWN_RESOLUTIONS.map((r) => `${formatUsd(t.cost[r])} at ${r}`).join(', ')}).`,
    `Spent on takes so far: ${formatUsd(t.spentUsd)}.`,
    t.passesNeeded
      ? `Clips still needed: ${t.passesNeeded} of ${t.passes} (${t.neededSec} s, ${formatUsd(t.neededUsd)} for one take of each).`
      : 'Every pass has a finished take.',
    '',
  ];
  for (const episode of breakdown.episodes) {
    out.push(`## ${episode.number ? `Episode ${episode.number}: ` : ''}${episode.title}`, '');
    for (const scene of episode.scenes) {
      out.push(`### ${scene.number ? `Scene ${scene.number}: ` : ''}${scene.title}`, '');
      scene.shots.forEach((shot, i) => {
        out.push(
          `#### Shot ${i + 1}: ${shot.title}`,
          '',
          `${clockTime(shot.durationSec)}, ${tierName(shot.tier)} at ${shot.resolution}, ${shot.passes.length} ${shot.passes.length === 1 ? 'pass' : 'passes'},` +
            ` ${formatUsd(shot.estimateUsd)} a take. Finished takes: ${shot.takes}. Spent: ${formatUsd(shot.spentUsd)}.`,
          ''
        );
        for (const pass of shot.passes) {
          out.push(
            `**Pass ${pass.index} of ${pass.total}** (${clockTime(pass.start)} to ${clockTime(pass.end)}, ${pass.billedSec} s paid for):` +
              ` ${BREAKDOWN_RESOLUTIONS.map((r) => `${formatUsd(pass.cost[r])} at ${r}`).join(', ')}`,
            ''
          );
          out.push(pass.needed ? 'Still needed: no finished take of this pass.' : `Finished takes of this pass: ${pass.takes.filter((k) => k.status === 'completed').length}.`, '');
          if (pass.cuts.length) out.push('Camera cuts:', ...pass.cuts.map((c) => `- ${clockTime(c.at)} ${c.label} (${c.camera})`), '');
          if (pass.lines.length) out.push('Spoken lines:', ...pass.lines.map((l) => `- ${clockTime(l.at)} ${l.speaker}: ${l.text}`), '');
          out.push('Pictures sent:', ...(pass.pictures.length ? pass.pictures.map((p) => `- ${p.tag} ${p.label}`) : ['- none']), '');
          if (pass.warnings.length) out.push('Notes:', ...pass.warnings.map((w) => `- ${w}`), '');
          out.push('Prompt:', '', '```', pass.prompt, '```', '');
        }
      });
    }
  }
  return out.join('\n');
}
