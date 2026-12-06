// Keeps a page current with the scenes of the series while agents or other windows change them.
// The server's scene version is cheap to ask for; the page refetches only when it moves.

import { useCallback, useEffect, useState } from 'react';
import { createClientLogger } from '../core/clientLog';
import { trpc } from '../core/sqliteClient';
import type { EpisodeBoard, SceneDetail, SceneSummary, ShotPlace, StageKey } from '../core/scenes';

const log = createClientLogger('scenes');

const POLL_MS = 2000;

/** A failure as one calm sentence. Server messages are already written for people. */
export function sceneErrorText(err: unknown, fallback: string): string {
  const message = err instanceof Error ? err.message.trim() : '';
  if (!message || message.startsWith('[') || message.startsWith('{')) return fallback;
  if (/failed to fetch|networkerror|load failed/i.test(message)) return 'The studio server is not answering. Check that it is running, then try again.';
  return message;
}

/** The version of the series' scenes, asked for about every two seconds while the page is visible. Null until the first answer. */
export function useSceneVersion(enabled = true): number | null {
  const [version, setVersion] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    let failing = false;
    const ask = async () => {
      if (document.hidden) return;
      try {
        const { version: next } = await trpc.scenes.version.query();
        if (!live) return;
        if (failing) log.info('version.recovered');
        failing = false;
        setVersion(next);
      } catch (err) {
        if (!failing) log.warn('version.failed', undefined, err);
        failing = true;
      }
    };
    void ask();
    const timer = window.setInterval(() => void ask(), POLL_MS);
    window.addEventListener('focus', ask);
    return () => {
      live = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', ask);
    };
  }, [enabled]);
  return version;
}

/** The whole board of the series, refetched when its version changes. */
export function useSceneBoard(enabled = true): { board: EpisodeBoard | null; error: string; reload: () => Promise<void> } {
  const [board, setBoard] = useState<EpisodeBoard | null>(null);
  const [error, setError] = useState('');
  const version = useSceneVersion(enabled);

  const reload = useCallback(async () => {
    try {
      setBoard(await trpc.scenes.board.query());
      setError('');
    } catch (err) {
      log.warn('board.load.failed', undefined, err);
      setError(sceneErrorText(err, 'The scenes could not be loaded. Check that the studio server is running.'));
    }
  }, []);

  useEffect(() => {
    if (enabled) void reload();
  }, [enabled, version, reload]);

  return { board, error, reload };
}

/** The board, and the script of every scene that has dialogue, both refetched when the scenes change. */
export function useSceneScripts(enabled = true): { board: EpisodeBoard | null; details: Map<string, SceneDetail>; error: string; reload: () => Promise<void> } {
  const [board, setBoard] = useState<EpisodeBoard | null>(null);
  const [details, setDetails] = useState<Map<string, SceneDetail>>(new Map());
  const [error, setError] = useState('');
  const version = useSceneVersion(enabled);

  const reload = useCallback(async () => {
    try {
      const next = await trpc.scenes.board.query();
      const all = [...next.episodes.flatMap((e) => e.scenes), ...next.unplaced].filter((s) => s.dialogueCount > 0);
      const loaded = await Promise.all(
        all.map((s) =>
          trpc.scenes.get.query({ sceneId: s.id }).catch((err) => {
            log.warn('scene.load.failed', { sceneId: s.id }, err);
            return null;
          })
        )
      );
      setBoard(next);
      setDetails(new Map(loaded.filter((d): d is SceneDetail => d !== null).map((d) => [d.id, d])));
      setError('');
    } catch (err) {
      log.warn('board.load.failed', undefined, err);
      setError(sceneErrorText(err, 'The script could not be loaded. Check that the studio server is running.'));
    }
  }, []);

  useEffect(() => {
    if (enabled) void reload();
  }, [enabled, version, reload]);

  return { board, details, error, reload };
}

/** Where one shot sits in the story, and the script of its scene. Both are null for a shot in no scene, or while scenes are unavailable. */
export function useShotScene(shotId: string): { place: ShotPlace | null; scene: SceneDetail | null; version: number | null } {
  const version = useSceneVersion();
  const [found, setFound] = useState<{ place: ShotPlace | null; scene: SceneDetail | null }>({ place: null, scene: null });
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const place = await trpc.scenes.placeOfShot.query({ shotId });
        const scene = place?.sceneId ? await trpc.scenes.get.query({ sceneId: place.sceneId }) : null;
        if (live) setFound({ place, scene });
      } catch (err) {
        log.warn('place.load.failed', { shotId }, err);
        if (live) setFound({ place: null, scene: null });
      }
    })();
    return () => {
      live = false;
    };
  }, [shotId, version]);
  return { ...found, version };
}

/** Every scene of a board in story order: by episode, then the ones in no episode. */
export function scenesInOrder(board: EpisodeBoard): Array<{ scene: SceneSummary; episodeTitle: string | null; episodeNumber: number | null; sceneNumber: number | null }> {
  const out: Array<{ scene: SceneSummary; episodeTitle: string | null; episodeNumber: number | null; sceneNumber: number | null }> = [];
  const episodes = [...board.episodes].sort((a, b) => a.position - b.position);
  episodes.forEach((ep, e) => {
    [...ep.scenes]
      .sort((a, b) => a.position - b.position)
      .forEach((scene, s) => out.push({ scene, episodeTitle: ep.title || `Episode ${e + 1}`, episodeNumber: e + 1, sceneNumber: s + 1 }));
  });
  for (const scene of [...board.unplaced].sort((a, b) => a.position - b.position)) out.push({ scene, episodeTitle: null, episodeNumber: null, sceneNumber: null });
  return out;
}

const NEXT_WORDS: Record<StageKey, string> = {
  script: 'Script',
  voice: 'Voice',
  blocking: 'Blocking',
  sound: 'Sound',
  video: 'Video',
  cut: 'Cut',
};

/** "Next: Voice", or "Done" when every stage is finished. */
export function nextStageWords(next: StageKey | null): string {
  return next ? `Next: ${NEXT_WORDS[next]}` : 'Done';
}
