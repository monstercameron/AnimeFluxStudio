import { useCallback, useEffect, useRef, useState } from 'react';
import type { EpisodeBoard } from '../../core/scenes';
import type { ShotBreakdown } from '../../core/shotBreakdown';
import { trpc } from '../../core/sqliteClient';
import { createClientLogger } from '../../core/clientLog';
import { errorText } from '../voice/shared';
import { useSceneVersion } from '../sceneLive';

const log = createClientLogger('scenes');

/** A failure as a calm sentence. The server's own message is shown as it is. */
export const sceneError = (err: unknown) => errorText(err, 'The scenes could not be loaded. Check that the studio server is running.');

/**
 * Loads something about the scenes and keeps it current: loads again whenever the scenes'
 * version moves (the one shared poller in sceneLive), so an agent's work shows without a reload.
 */
function useLive<T>(name: string, fetcher: () => Promise<T>, key: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const lastError = useRef('');
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const version = useSceneVersion();

  const load = useCallback(async () => {
    try {
      const next = await fetcherRef.current();
      setData(next);
      setError('');
      lastError.current = '';
      return next;
    } catch (err) {
      const message = sceneError(err);
      // Said once per kind of failure, not on every change
      if (message !== lastError.current) log.error(`${name}.failed`, err, { key });
      lastError.current = message;
      setError(message);
      return null;
    } finally {
      setLoading(false);
    }
  }, [name, key]);

  // Another scene or board: start clean
  useEffect(() => {
    setData(null);
    setLoading(true);
  }, [key]);

  useEffect(() => {
    void load();
  }, [load, version]);

  return { data, error, loading, reload: load };
}

/** The episodes and their scenes, live. */
export function useBoard() {
  const { data, error, loading, reload } = useLive<EpisodeBoard>('board', () => trpc.scenes.board.query(), 'board');
  return { board: data, error, loading, reload };
}

/** The whole story as a shot list (passes, prompts, pictures and prices), live. */
export function useShotBreakdown() {
  const { data, error, loading, reload } = useLive<ShotBreakdown>('breakdown', () => trpc.scenes.breakdown.query(), 'breakdown');
  return { breakdown: data, error, loading, reload };
}

/** One scene with its script, and the board it sits on (for where it is in the story), live. */
export function useScene(sceneId: string) {
  const { data, error, loading, reload } = useLive('scene', async () => {
    const [scene, board] = await Promise.all([trpc.scenes.get.query({ sceneId }), trpc.scenes.board.query()]);
    return { scene, board };
  }, sceneId);
  return { scene: data?.scene ?? null, board: data?.board ?? null, error, loading, reload };
}

/** Every scene of a board, flat, in story order. */
export function allScenes(board: EpisodeBoard) {
  return [...board.episodes.flatMap((e) => e.scenes), ...board.unplaced];
}
