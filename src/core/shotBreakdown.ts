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
    };
  });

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
