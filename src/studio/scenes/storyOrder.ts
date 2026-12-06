import type { BoardEpisode, EpisodeBoard, SceneShot, SceneSummary } from '../../core/scenes';

/** A scene's shots in the order they play. */
export const shotsInOrder = (scene: SceneSummary): SceneShot[] => [...scene.shots].sort((a, b) => a.position - b.position);

/** What an episode is called on screen: "Episode 2", or "Episode 2: The duel" when it has a title. */
export const episodeName = (e: BoardEpisode) => (e.title ? `Episode ${e.position + 1}: ${e.title}` : `Episode ${e.position + 1}`);

export interface SceneGroup {
  id: string;
  name: string;
  scenes: SceneSummary[];
}

/** The story's scenes as the scene menu lists them: each episode that has scenes, then the scenes in no episode yet. */
export function sceneGroups(board: EpisodeBoard | null): SceneGroup[] {
  if (!board) return [];
  return [
    ...board.episodes.filter((e) => e.scenes.length > 0).map((e) => ({ id: e.id, name: episodeName(e), scenes: e.scenes })),
    ...(board.unplaced.length > 0 ? [{ id: 'unplaced', name: 'Not in an episode yet', scenes: board.unplaced }] : []),
  ];
}

/** One episode played through from start to end, seen from one of its shots. */
export interface EpisodeRun {
  episodeId: string;
  /** 1-based, as the episode is called on screen. */
  number: number;
  /** Every shot of the episode in playing order: its scenes by position, each scene's shots by position. */
  shots: Array<SceneShot & { sceneId: string }>;
  /** Where the given shot is in `shots`. */
  index: number;
  /** Seconds of the episode before the given shot starts. */
  start: number;
  /** Seconds of the whole episode. */
  total: number;
}

/** The episode the shot is in, in playing order; null when the shot is in no episode. */
export function episodeRun(board: EpisodeBoard | null, shotId: string): EpisodeRun | null {
  for (const e of board?.episodes ?? []) {
    const shots = e.scenes.flatMap((scene) => shotsInOrder(scene).map((shot) => ({ ...shot, sceneId: scene.id })));
    const index = shots.findIndex((s) => s.id === shotId);
    if (index < 0) continue;
    const before = shots.slice(0, index).reduce((sum, s) => sum + s.duration, 0);
    const total = shots.reduce((sum, s) => sum + s.duration, 0);
    return { episodeId: e.id, number: e.position + 1, shots, index, start: before, total };
  }
  return null;
}

/** The shot that plays after the run's shot: the next one in the episode; after the last, the first again when looping, else none. */
export function shotAfter(run: EpisodeRun, loop: boolean): string | null {
  const next = run.shots[run.index + 1] ?? (loop ? run.shots[0] : undefined);
  return next ? next.id : null;
}
