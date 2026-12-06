// Gathers what the shot list needs for every shot of the series the call is in: the shot, its voiced
// lines, the pictures on disk that would go with each pass, its takes and guides, and what they have cost so far.
// The list itself is built by src/core/shotBreakdown.ts. This only reads: nothing is sent or generated.
import type { AnimeBonesDB } from './db';
import { getBoard } from './scenes';
import { resolveShotReferenceImages } from './videoGenerator';
import { createLogger } from './logger';
import { estimateVideoCostUsd } from '../src/core/videoPricing';
import {
  breakdownShot,
  breakdownTotals,
  type BreakdownEpisode,
  type BreakdownScene,
  type BreakdownShot,
  type ShotBreakdown,
} from '../src/core/shotBreakdown';
import type { SceneShot, SceneSummary } from '../src/core/scenes';

const log = createLogger('breakdown');

function oneShot(db: AnimeBonesDB, shotId: string): BreakdownShot | null {
  const shot = db.loadShot(shotId);
  if (!shot) return null;
  // The same lines the prompt quotes: voiced dialogue with a length
  const lines = db
    .listAudioTracks(shotId)
    .filter((t) => t.kind === 'dialogue' && t.durationSec > 0)
    .map((t) => ({ start: t.startTime, end: t.startTime + t.durationSec, characterId: t.characterId, text: t.textOrPrompt }));
  const renders = db.listVideoRenders(shotId);
  // Counted the way the Screening export dialog counts spend: anything that reached the model
  const costOf = (r: (typeof renders)[number]) => r.actualCostUsd ?? r.estimatedCostUsd ?? estimateVideoCostUsd(r.backend, r.resolution, r.durationSec);
  const spentUsd = renders.reduce((sum, r) => (r.status === 'exported' || r.status === 'failed' ? sum : sum + costOf(r)), 0);
  return breakdownShot(shotId, shot, {
    lines,
    picturesFor: (start, end) =>
      resolveShotReferenceImages(db, shotId, { start, end }).map((r) => ({ kind: r.kind, label: r.label, imageUrl: r.imageUrl, actorId: r.actorId })),
    spentUsd,
    takes: renders.filter((r) => r.status === 'completed').length,
    renders: renders.map((r) => ({
      id: r.id,
      status: r.status === 'exported' ? 'failed' : r.status,
      guideOnly: r.status === 'exported',
      videoUrl: r.status === 'completed' ? r.outputUrl : null,
      guideUrl: r.guideUrl || null,
      tier: r.backend,
      resolution: r.resolution,
      lengthSec: r.durationSec,
      costUsd: r.status === 'failed' || r.status === 'exported' ? 0 : costOf(r),
      createdAt: r.createdAt,
      prompt: r.prompt,
      segmentStart: r.segmentStart ?? null,
    })),
  });
}

/** The whole story as a shot list, in story order. Scenes in no episode and shots in no scene come last. */
export function buildShotBreakdown(db: AnimeBonesDB): ShotBreakdown {
  const started = Date.now();
  const board = getBoard(db.raw);
  const shotsOf = (list: SceneShot[]) =>
    [...list]
      .sort((a, b) => a.position - b.position)
      .map((s) => oneShot(db, s.id))
      .filter((s): s is BreakdownShot => s !== null);
  const sceneOf = (scene: SceneSummary, i: number): BreakdownScene => ({ id: scene.id, title: scene.title, number: i + 1, shots: shotsOf(scene.shots) });
  const withShots = (scenes: BreakdownScene[]) => scenes.filter((s) => s.shots.length > 0);

  const episodes: BreakdownEpisode[] = board.episodes.map((e) => ({
    id: e.id,
    title: e.title,
    number: e.position + 1,
    scenes: withShots(e.scenes.map(sceneOf)),
  }));
  const unplaced = withShots(board.unplaced.map(sceneOf));
  if (unplaced.length) episodes.push({ id: null, title: 'Scenes in no episode', number: null, scenes: unplaced });
  const loose = shotsOf(board.looseShots);
  if (loose.length) episodes.push({ id: null, title: 'Shots in no scene', number: null, scenes: [{ id: null, title: 'Loose shots', number: null, shots: loose }] });

  const listed = episodes.filter((e) => e.scenes.length > 0);
  const totals = breakdownTotals(listed);
  log.debug('built', { shots: totals.shots, passes: totals.passes, ms: Date.now() - started });
  return { seriesId: board.seriesId, episodes: listed, totals };
}
