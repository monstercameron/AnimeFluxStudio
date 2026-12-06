import { createTRPCClient, httpBatchLink } from '@trpc/client';
import type { AppRouter } from '../../server/trpcRouter';
import type { BoneName, ShotState } from './types';
import { createClientLogger } from './clientLog';
import { IS_DEMO, demoLink } from './demo';

const log = createClientLogger('client');

export interface DbStats {
  dbPath: string;
  shots: number;
  actors: number;
  keyframes: number;
  boneRows: number;
  cameraCuts: number;
  fxMacros: number;
}

// v2: the duel moved to its own demo series, so every window starts there once
const SERIES_KEY = 'anime-bones:series:v2';
const FIRST_SHOT_ID = 'samurai-duel-60s';

function storedSeries(): string {
  try {
    return localStorage.getItem(SERIES_KEY) ?? '';
  } catch {
    return '';
  }
}

let seriesId = storedSeries();

/**
 * The shot of the series this window is working in. It is reassigned by `enterSeries`, and the
 * studio is rebuilt from scratch on every switch, so readers always see the current one.
 */
export let DEFAULT_SHOT_ID = FIRST_SHOT_ID;

/** The series this window is working in ('' until the list of series has loaded). */
export const currentSeriesId = () => seriesId;

/** True while the window shows the series the studio first shipped with (the samurai duel). */
export const onFirstShot = () => DEFAULT_SHOT_ID === FIRST_SHOT_ID;

const shotKey = (id: string) => `anime-bones:shot:v1:${id}`;

function rememberedShot(id: string): string | null {
  try {
    return localStorage.getItem(shotKey(id));
  } catch {
    return null;
  }
}

function rememberShot(id: string, shotId: string) {
  try {
    localStorage.setItem(shotKey(id), shotId);
  } catch {
    // private windows may refuse storage; the shot still holds for this visit
  }
}

/**
 * Point this window at a series and its shot. Every request after this carries the series. The
 * shot is the one this window was last working on in that series, when it still belongs there;
 * otherwise `shotId`, the series' own.
 */
export async function enterSeries(id: string, shotId: string | null) {
  seriesId = id;
  DEFAULT_SHOT_ID = shotId ?? `shot-${id}`;
  try {
    localStorage.setItem(SERIES_KEY, id);
  } catch {
    // private windows may refuse storage; the series still holds for this visit
  }
  const wanted = rememberedShot(id);
  if (wanted && wanted !== DEFAULT_SHOT_ID) {
    try {
      // Only a shot the series still has. A stub, a stopped server or a deleted shot all say no.
      const place = await trpc.scenes.placeOfShot.query({ shotId: wanted });
      if (place && place.shotId === wanted && seriesId === id) DEFAULT_SHOT_ID = wanted;
      else log.info('shot.remembered.gone', { seriesId: id, shotId: wanted });
    } catch (err) {
      log.warn('shot.remembered.unchecked', { seriesId: id, shotId: wanted }, err);
    }
  }
  log.info('series.entered', { seriesId: id, shotId: DEFAULT_SHOT_ID });
}

type ShotListener = (shotId: string) => void;
const shotListeners = new Set<ShotListener>();

/** Called when `enterShot` changes the shot, so the studio can build itself again around it. */
export function onShotEntered(listener: ShotListener): () => void {
  shotListeners.add(listener);
  return () => {
    shotListeners.delete(listener);
  };
}

/**
 * Work on another shot of this series. The window remembers it per series and the studio rebuilds.
 * `rebuild: false` is for a caller that takes the new shot in itself without a rebuild (the
 * Screening room playing an episode through, shot after shot).
 */
export function enterShot(shotId: string, { rebuild = true }: { rebuild?: boolean } = {}) {
  if (!seriesId || shotId === DEFAULT_SHOT_ID) return;
  const from = DEFAULT_SHOT_ID;
  DEFAULT_SHOT_ID = shotId;
  rememberShot(seriesId, shotId);
  log.info('shot.entered', { seriesId, from, shotId, rebuild });
  if (rebuild) shotListeners.forEach((l) => l(shotId));
}

export const trpc = createTRPCClient<AppRouter>({
  links: [
    // The static demo has no server: it answers from a snapshot (src/core/demo.ts)
    IS_DEMO
      ? demoLink<AppRouter>()
      : httpBatchLink({
          url: '/trpc',
          // Each request says which series it is for, so one story's world never leaks into another's
          headers: () => (seriesId ? { 'x-series-id': seriesId } : {}),
        }),
  ],
});


let versionFailing = false;
export async function getShotVersionFromSqlite(
  shotId = DEFAULT_SHOT_ID
): Promise<number | null> {
  try {
    const res = await trpc.shotVersion.query({ shotId });
    if (versionFailing) log.info('shot.version.recovered', { shotId });
    versionFailing = false;
    return res.updatedAt;
  } catch (err) {
    // Polled every second or so: say it once when it starts failing, not every time
    if (!versionFailing) log.warn('shot.version.failed', { shotId }, err);
    versionFailing = true;
    return null;
  }
}

export async function loadShotFromSqlite(
  shotId = DEFAULT_SHOT_ID
): Promise<{ shot: ShotState; stats: DbStats; updatedAt: number | null } | null> {
  try {
    const res = await trpc.loadShot.query({ shotId });
    return { shot: res.shot, stats: res.stats, updatedAt: res.updatedAt };
  } catch (err) {
    log.error('shot.load.failed', err, { shotId });
    return null;
  }
}

export async function saveShotToSqlite(
  shot: ShotState,
  shotId = DEFAULT_SHOT_ID,
  label?: string
): Promise<{ stats: DbStats; updatedAt: number | null } | null> {
  try {
    const res = await trpc.saveShot.mutate({ shotId, shot, label });
    return { stats: res.stats, updatedAt: res.updatedAt };
  } catch (err) {
    log.error('shot.save.failed', err, { shotId, label });
    return null;
  }
}

export async function patchBoneInSqlite(
  keyframeId: string,
  boneName: BoneName,
  rx: number,
  ry: number,
  rz: number,
  label?: string
): Promise<number | null> {
  try {
    const res = await trpc.patchBone.mutate({ keyframeId, boneName, rx, ry, rz, label });
    return res.ok ? res.updatedAt : null;
  } catch (err) {
    log.error('bone.patch.failed', err, { keyframeId, boneName });
    return null;
  }
}

export async function patchRootInSqlite(
  keyframeId: string,
  rootX: number,
  rootY: number,
  rootZ: number,
  label?: string
): Promise<number | null> {
  try {
    const res = await trpc.patchRoot.mutate({ keyframeId, rootX, rootY, rootZ, label });
    return res.ok ? res.updatedAt : null;
  } catch (err) {
    log.error('root.patch.failed', err, { keyframeId });
    return null;
  }
}
