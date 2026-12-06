import { DEMO_NOTICE, IS_DEMO } from './core/demoBase';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Menu, Share } from 'lucide-react';
import { clampBoneRotation } from './core/anatomy';
import { getFxMacroDef } from './core/fxMacros';
import { evaluateActorPose, shotFrameTime } from './core/playback';
import { getPresetPose, POSE_PRESETS } from './core/poses';
import { createBlankShot } from './core/blankShot';
import { createSamuraiDuelShot } from './core/samuraiDuel';
import {
  DEFAULT_SHOT_ID,
  enterShot,
  getShotVersionFromSqlite,
  loadShotFromSqlite,
  onFirstShot,
  patchBoneInSqlite,
  patchRootInSqlite,
  saveShotToSqlite,
  trpc,
} from './core/sqliteClient';
import { clonePose } from './core/timing';
import { BONE_LIST, BoneName, EasingType, FxMacroId, PoseData, RenderPassMode, ShotState } from './core/types';
import { CameraHudMetrics, ViewportEngine } from './renderer/ViewportEngine';
import { HeadlessRig, LIMB_DEFS, type LimbId } from './renderer/ikSolver';
import { CharacterCreatorPage } from './studio/CharacterCreatorPage';
import { StoryPage } from './studio/StoryPage';
import { ScenesPage } from './studio/scenes/ScenesPage';
import { QueuePage } from './studio/queue/QueuePage';
import { QueueNavCount } from './studio/queue/QueueNavCount';
import { ShotMenu } from './studio/ShotMenu';
import { GalleryPage } from './studio/GalleryPage';
import { VideoEditor } from './studio/VideoEditor';
import { SettingsPage } from './studio/settings/SettingsPage';
import { SoundPage } from './studio/voice/SoundPage';
import { VoicesPage } from './studio/voice/VoicesPage';
import { ActList } from './studio/stage/ActList';
import { Activity, DescribeContext, describeRevision, ShotHistory } from './studio/stage/Activity';
import { EditPanel } from './studio/stage/EditPanel';
import { ExportDialog } from './studio/stage/ExportDialog';
import { formatTimecode, Playhead } from './studio/stage/playhead';
import { Popover } from './studio/stage/Popover';
import {
  buildCutViews,
  cutIndexAt,
  diffShots,
  nearestKeyframe,
  neighbourKeyframe,
  ShotChange,
  shotDisplayTitle,
  splitActorName,
} from './studio/stage/shotModel';
import { Captions } from './studio/stage/Captions';
import { BackgroundPlate } from './studio/stage/BackgroundPlate';
import { useShotSound } from './studio/stage/useShotSound';
import { SceneSwitch } from './studio/stage/SceneSwitch';
import { EpisodeTime } from './studio/stage/EpisodeTime';
import { useBoard } from './studio/scenes/useScenes';
import { episodeRun, shotAfter } from './studio/scenes/storyOrder';
import { ActCard, ChangeNotice, ChangeNoticeData, LiveFx, Slate } from './studio/stage/StageOverlays';
import { Timesheet } from './studio/stage/Timesheet';
import { TooltipLayer } from './studio/stage/Tooltip';
import { Transport } from './studio/stage/Transport';
import './studio/production.css';
import { createClientLogger } from './core/clientLog';
import { currentRoute, href as pageHref, onRouteChange } from './studio/router';
import { ShotListPage } from './studio/shots/ShotListPage';

const log = createClientLogger('stage');

// What the stage shows until the series' own shot has loaded
const initialShot = (): ShotState => (onFirstShot() ? createSamuraiDuelShot() : createBlankShot(''));

type Page = 'stage' | 'cast' | 'story' | 'scenes' | 'voices' | 'sound' | 'shots' | 'queue' | 'gallery' | 'editor' | 'settings';
type SyncState = 'loading' | 'saved' | 'saving' | 'offline';
type ActorTrack = ShotState['actors'][number];

// In the order a series is made: story, cast, scenes and script, voices, blocking, sound, the shot list
// (what each shot will ask the video model for, and its price, read before any spend), video, then polish.
// `apart` marks the first of the utilities (Queue, Gallery, Settings), set a little away from the rest.
const PAGES: Array<{ id: Page; label: string; apart?: boolean }> = [
  { id: 'story', label: 'Writers’ room' },
  { id: 'cast', label: 'Cast' },
  { id: 'scenes', label: 'Scenes' },
  { id: 'voices', label: 'Voices' },
  { id: 'stage', label: 'Screening' },
  { id: 'sound', label: 'Sound' },
  { id: 'shots', label: 'Shot list' },
  { id: 'editor', label: 'Video editor' },
  { id: 'queue', label: 'Queue', apart: true },
  { id: 'gallery', label: 'Gallery' },
  { id: 'settings', label: 'Settings' },
];

/** Pages that work on one shot at a time, and so show which shot that is. */
const SHOT_PAGES: Page[] = ['stage', 'voices', 'sound'];

/** What a settings change did, in the viewer's words, for the list of recent changes. */
function describePatch(patch: Partial<ShotState>): string {
  const keys = Object.keys(patch) as Array<keyof ShotState>;
  const has = (...names: Array<keyof ShotState>) => keys.some((k) => names.includes(k));
  if (has('lockToShotCamera', 'passMode', 'playbackMode')) return 'Changed the view';
  if (has('duration', 'fps', 'cadence')) return 'Changed the timing';
  if (has('useAutoCameraCuts', 'cameraPresetId')) return 'Changed the camera';
  if (has('collisionMode', 'respectAnatomy', 'hypeWarp')) return 'Changed how bodies behave';
  if (has('seedanceTier')) return 'Changed the export model';
  return 'Changed shot settings';
}

/** Names a character and a moment the way the rest of the studio does, for history lines. */
function describeFor(shot: ShotState): DescribeContext {
  return {
    actorName: (id) => {
      const actor = shot.actors.find((a) => a.character.id === id);
      return actor ? splitActorName(actor.character.name).name : null;
    },
    timecode: (seconds) => formatTimecode(seconds, shot.fps),
  };
}

/** A change to the shot that came from outside this window. */
interface RemoteChange {
  notice: ChangeNoticeData;
  change: ShotChange;
  /** The viewer has gone to look; the marks on the timesheet stay a little longer. */
  shown: boolean;
}

const SHEET_DETAIL_KEY = 'anime-bones:timesheet-detail';
const CAPTIONS_KEY = 'anime-bones:captions';
const PLATES_KEY = 'anime-bones:camera-backgrounds';
const MUTED_KEY = 'anime-bones:screening-muted';
const EPISODE_KEY = 'anime-bones:screening-episode';
/** How long before the end of a shot the next shot of the episode starts loading. */
const EPISODE_PREFETCH_S = 2;

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setMatches(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
}

interface AppProps {
  /** The series switcher, shown beside the studio's name. */
  seriesMenu?: React.ReactNode;
}

export const App: React.FC<AppProps> = ({ seriesMenu }) => {
  const [INITIAL_SHOT] = useState(initialShot);
  const [shot, setShot] = useState<ShotState>(INITIAL_SHOT);
  const [page, setPage] = useState<Page>(() => currentRoute().page);
  const [isPlaying, setIsPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  const [editing, setEditing] = useState(false);
  const [theater, setTheater] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [selectedActorId, setSelectedActorId] = useState(INITIAL_SHOT.actors[0]?.character.id ?? '');
  const [selectedBone, setSelectedBone] = useState<BoneName>('chest');
  const [selectedKfId, setSelectedKfId] = useState<string | null>(null);
  const [sync, setSync] = useState<SyncState>('loading');
  const [remoteChange, setRemoteChange] = useState<RemoteChange | null>(null);
  const [sheetDetail, setSheetDetail] = useState(() => {
    try {
      return window.localStorage.getItem(SHEET_DETAIL_KEY) === 'open';
    } catch {
      return false;
    }
  });
  const [captions, setCaptions] = useState(() => {
    try {
      return window.localStorage.getItem(CAPTIONS_KEY) !== 'off';
    } catch {
      return true;
    }
  });
  // The camera angle's background reference over the picture: a viewing choice, kept in this browser
  const [plates, setPlates] = useState<{ on: boolean; opacity: number }>(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(PLATES_KEY) ?? 'null') as { on?: unknown; opacity?: unknown } | null;
      const opacity = typeof saved?.opacity === 'number' ? Math.max(0, Math.min(1, saved.opacity)) : 0.5;
      return { on: saved?.on === true, opacity };
    } catch {
      return { on: false, opacity: 0.5 };
    }
  });
  // The shot's sound while it plays; a viewing choice, kept in this browser
  const [muted, setMuted] = useState(() => {
    try {
      return window.localStorage.getItem(MUTED_KEY) === 'on';
    } catch {
      return false;
    }
  });
  const toggleMute = useCallback(() => {
    setMuted((m) => {
      const next = !m;
      log.info('sound.muted', { muted: next });
      try {
        window.localStorage.setItem(MUTED_KEY, next ? 'on' : 'off');
      } catch {
        /* private mode: the choice just doesn't persist */
      }
      return next;
    });
  }, []);
  // Play the episode through, shot after shot; a viewing choice, kept in this browser
  const [episode, setEpisode] = useState(() => {
    try {
      return window.localStorage.getItem(EPISODE_KEY) === 'on';
    } catch {
      return false;
    }
  });
  const toggleEpisode = useCallback(() => {
    setEpisode((on) => {
      const next = !on;
      log.info('episode.play.changed', { on: next });
      try {
        window.localStorage.setItem(EPISODE_KEY, next ? 'on' : 'off');
      } catch {
        /* private mode: the choice just doesn't persist */
      }
      return next;
    });
  }, []);
  const [helpOpen, setHelpOpen] = useState(false);
  const [idle, setIdle] = useState(false);
  const narrow = useMediaQuery('(max-width: 860px)');
  // Ten tabs need more room than the rest of the studio does: they fold into a menu a little sooner.
  // On the stage the status, history and Export sit beside them, so the fold comes sooner still.
  const foldNav = useMediaQuery(page === 'stage' ? '(max-width: 1420px)' : '(max-width: 1120px)');
  const [history, setHistory] = useState<ShotHistory | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [ikHandlesOn, setIkHandlesOn] = useState(true);
  const onIkPoseCommitRef = useRef<((actorId: string, limb: LimbId, pose: PoseData) => void) | null>(null);
  const [hud, setHud] = useState<CameraHudMetrics>({
    lensMm: 22,
    rollDeg: 0,
    activePresetId: INITIAL_SHOT.cameraPresetId,
    activeCutLabel: INITIAL_SHOT.cameraCuts[0]?.actLabel ?? null,
    activeFxLabels: [],
  });

  const playhead = useMemo(() => new Playhead(), []);
  const viewportRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLElement>(null);
  const engineRef = useRef<ViewportEngine | null>(null);
  const hydratedRef = useRef(false);
  const skipNextSaveRef = useRef(false);
  const lastVersionRef = useRef(0);
  const editLabelRef = useRef('Studio edit');
  /** True once Tab has been used since the last click: a focused button is then the keyboard's target. */
  const keyboardNavRef = useRef(false);
  const syncRef = useRef(sync);
  syncRef.current = sync;
  const shotRef = useRef(shot);
  shotRef.current = shot;
  const historyRef = useRef(history);
  historyRef.current = history;

  const { cuts, acts } = useMemo(() => buildCutViews(shot.cameraCuts), [shot.cameraCuts]);
  // Undefined when the shot has no cast yet
  const activeActor = useMemo<ActorTrack | undefined>(
    () => shot.actors.find((a) => a.character.id === selectedActorId) ?? shot.actors[0],
    [shot.actors, selectedActorId]
  );
  const describe = useMemo(() => describeFor(shot), [shot.actors, shot.fps]); // eslint-disable-line react-hooks/exhaustive-deps
  const title = shotDisplayTitle(shot.title);
  const onStage = page === 'stage';
  // The shot's placed takes play with the picture in the Screening room (M mutes them)
  useShotSound(DEFAULT_SHOT_ID, playhead, isPlaying && onStage, muted);
  // The episode the shot on screen is in, in playing order (for playing it through, and the time in it)
  const { board } = useBoard();
  const shotId = DEFAULT_SHOT_ID;
  const run = useMemo(() => episodeRun(board, shotId), [board, shotId]);

  // ------------------------------------------------------------------ navigation
  useEffect(() => onRouteChange(() => setPage(currentRoute().page)), []);
  useEffect(() => {
    if (!onStage) setIsPlaying(false);
    // The stage stays mounted under the other pages (the 3D picture keeps its state) but out of reach
    stageRef.current?.toggleAttribute('inert', !onStage);
  }, [onStage]);
  useEffect(() => {
    document.title = `${title} · Anime Bones`;
  }, [title]);

  // ------------------------------------------------------------------ data sync
  const refreshHistory = useCallback(async () => {
    try {
      const asked = DEFAULT_SHOT_ID;
      const h = await trpc.shotHistory.query({ shotId: asked, limit: 25 });
      // The episode has moved on to its next shot meanwhile: this is the last shot's history
      if (asked !== DEFAULT_SHOT_ID) return null;
      setHistory(h);
      return h;
    } catch (err) {
      log.error('history.refreshFailed', err, { shotId: DEFAULT_SHOT_ID });
      setHistory(null);
      return null;
    }
  }, []);

  const adoptRemoteShot = useCallback(async (yieldToLocalEdits = false) => {
    const started = performance.now();
    const asked = DEFAULT_SHOT_ID;
    const res = await loadShotFromSqlite(asked);
    // The episode has moved on to its next shot meanwhile: this copy is of the last one
    if (asked !== DEFAULT_SHOT_ID) return null;
    if (!res) {
      log.warn('shot.loadFailed', { shotId: DEFAULT_SHOT_ID });
      return null;
    }
    // An edit made here while the copy was loading is newer than what just arrived: keep it
    if (yieldToLocalEdits && syncRef.current === 'saving') {
      log.warn('shot.reloadSkipped', { shotId: DEFAULT_SHOT_ID, reason: 'local edit in progress' });
      return null;
    }
    skipNextSaveRef.current = true;
    lastVersionRef.current = res.updatedAt ?? 0;
    setShot(res.shot);
    log.info('shot.loaded', {
      shotId: DEFAULT_SHOT_ID,
      duration: res.shot.duration,
      actors: res.shot.actors.length,
      ms: Math.round(performance.now() - started),
    });
    return res.shot;
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const ok = (await adoptRemoteShot()) !== null;
      if (!alive) return;
      hydratedRef.current = ok;
      setSync(ok ? 'saved' : 'offline');
      if (ok) void refreshHistory();
    })();
    return () => {
      alive = false;
    };
  }, [adoptRemoteShot, refreshHistory]);

  // Save structural edits shortly after they stop
  useEffect(() => {
    if (!hydratedRef.current) return;
    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false;
      return;
    }
    setSync('saving');
    const t = window.setTimeout(() => {
      const label = editLabelRef.current;
      void saveShotToSqlite(shot, DEFAULT_SHOT_ID, label).then((res) => {
        if (res?.updatedAt) lastVersionRef.current = res.updatedAt;
        if (res) log.info('shot.saved', { shotId: DEFAULT_SHOT_ID, label, updatedAt: res.updatedAt });
        else log.error('shot.saveFailed', undefined, { shotId: DEFAULT_SHOT_ID, label });
        setSync(res ? 'saved' : 'offline');
        if (res) void refreshHistory();
      });
    }, 350);
    return () => window.clearTimeout(t);
  }, [shot, refreshHistory]);

  // Pick up changes made through the MCP server
  useEffect(() => {
    let alive = true;
    const interval = window.setInterval(async () => {
      if (!alive || syncRef.current === 'saving') return;
      const asked = DEFAULT_SHOT_ID;
      const version = await getShotVersionFromSqlite(asked);
      // The episode has moved on to its next shot meanwhile: this answer is about the last one
      if (!alive || asked !== DEFAULT_SHOT_ID) return;
      if (version === null) {
        if (hydratedRef.current) {
          if (syncRef.current !== 'offline') log.warn('server.unreachable', { shotId: DEFAULT_SHOT_ID });
          setSync('offline');
        }
        return;
      }
      if (!hydratedRef.current || syncRef.current === 'offline') {
        // Server is (back) up: take its copy
        if (await adoptRemoteShot()) {
          hydratedRef.current = true;
          setSync('saved');
          void refreshHistory();
        }
        return;
      }
      if (lastVersionRef.current > 0 && version > lastVersionRef.current && (syncRef.current as SyncState) !== 'saving') {
        const before = shotRef.current;
        const wasAt = historyRef.current?.revisions.find((r) => r.isCurrent)?.seq;
        const after = await adoptRemoteShot(true);
        if (!after || !alive) return;
        const h = await refreshHistory();
        const latest = h?.revisions.find((r) => r.isCurrent) ?? h?.revisions[0];
        // The history moved back: someone undid, and the revision now showing is not their doing
        const undone = wasAt !== undefined && latest !== undefined && latest.seq < wasAt;
        const change = diffShots(before, after);
        log.info('remote.changed', {
          shotId: DEFAULT_SHOT_ID,
          fromVersion: lastVersionRef.current,
          toVersion: version,
          undone,
          source: latest?.source,
        });
        setRemoteChange({
          change,
          shown: false,
          notice: {
            who: undone ? 'Undo' : latest?.source === 'mcp' ? 'Agent' : latest?.source === 'ui' ? 'Another window' : 'Studio',
            what: undone ? 'A change was undone from outside this window' : latest ? describeRevision(latest.label, describeFor(after)) : 'Changed the shot',
            detail: change.summary,
            time: change.firstTime,
          },
        });
      }
    }, 1500);
    return () => {
      alive = false;
      window.clearInterval(interval);
    };
  }, [adoptRemoteShot, refreshHistory]);

  // The notice and the marks on the timesheet stay long enough to be read, then clear themselves
  useEffect(() => {
    if (!remoteChange) return;
    const t = window.setTimeout(() => setRemoteChange(null), remoteChange.shown ? 6000 : 12000);
    return () => window.clearTimeout(t);
  }, [remoteChange]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SHEET_DETAIL_KEY, sheetDetail ? 'open' : 'folded');
    } catch {
      /* private mode: the choice just doesn't persist */
    }
  }, [sheetDetail]);

  const changePlates = useCallback((next: { on: boolean; opacity: number }) => {
    setPlates((prev) => {
      if (prev.on !== next.on) log.info('camera-backgrounds.changed', { on: next.on });
      return next;
    });
    try {
      window.localStorage.setItem(PLATES_KEY, JSON.stringify(next));
    } catch {
      /* private mode: the choice just doesn't persist */
    }
  }, []);

  const changeCaptions = useCallback((on: boolean) => {
    setCaptions(on);
    log.info('captions.changed', { on });
    try {
      window.localStorage.setItem(CAPTIONS_KEY, on ? 'on' : 'off');
    } catch {
      /* private mode: the choice just doesn't persist */
    }
  }, []);

  const runHistory = useCallback(
    async (kind: 'undo' | 'redo' | 'restore', action: () => Promise<{ ok: boolean; message: string }>, data: Record<string, unknown> = {}) => {
      if (syncRef.current === 'saving') {
        log.warn('history.skipped', { kind, shotId: DEFAULT_SHOT_ID, reason: 'save in progress' });
        return;
      }
      setHistoryBusy(true);
      setIsPlaying(false);
      try {
        const res = await action();
        if (res.ok) {
          log.info(`history.${kind}`, { shotId: DEFAULT_SHOT_ID, ...data });
          await adoptRemoteShot();
        } else {
          log.warn(`history.${kind}Refused`, { shotId: DEFAULT_SHOT_ID, ...data, message: res.message });
        }
        await refreshHistory();
      } catch (err) {
        log.error(`history.${kind}Failed`, err, { shotId: DEFAULT_SHOT_ID, ...data });
        setSync('offline');
      } finally {
        setHistoryBusy(false);
      }
    },
    [adoptRemoteShot, refreshHistory]
  );
  const undo = useCallback(() => runHistory('undo', () => trpc.undoShot.mutate({ shotId: DEFAULT_SHOT_ID })), [runHistory]);
  const redo = useCallback(() => runHistory('redo', () => trpc.redoShot.mutate({ shotId: DEFAULT_SHOT_ID })), [runHistory]);
  const restore = useCallback(
    (seq: number) => runHistory('restore', () => trpc.restoreShotRevision.mutate({ shotId: DEFAULT_SHOT_ID, seq }), { seq }),
    [runHistory]
  );

  // ------------------------------------------------------------------ 3D picture
  useEffect(() => {
    if (!viewportRef.current) return;
    const engine = new ViewportEngine(viewportRef.current, INITIAL_SHOT, {
      onBonePicked: (actorId, bone) => {
        setSelectedActorId(actorId);
        setSelectedBone(bone);
      },
      onIkPoseCommit: (actorId, limb, solvedPose) => {
        onIkPoseCommitRef.current?.(actorId, limb, solvedPose);
      },
      onCameraMetrics: (m) =>
        setHud((prev) =>
          prev.lensMm === m.lensMm &&
          prev.rollDeg === m.rollDeg &&
          prev.activePresetId === m.activePresetId &&
          prev.activeCutLabel === m.activeCutLabel &&
          prev.activeFxLabels.join() === m.activeFxLabels.join()
            ? prev
            : m
        ),
    });
    engineRef.current = engine;
    const unsub = playhead.subscribe((t) => engine.updateFrame(t));
    return () => {
      unsub();
      engine.dispose();
      engineRef.current = null;
    };
  }, [playhead]);

  useEffect(() => {
    engineRef.current?.setShotState(shot, editing ? selectedActorId : null, editing ? selectedBone : null, editing && ikHandlesOn);
  }, [shot, selectedActorId, selectedBone, editing, ikHandlesOn]);

  // ------------------------------------------------------------------ episode play
  // With the episode playing through, the end of a shot hands over to the next shot of the episode
  // in place (no studio rebuild), so the picture, the playing state and the sound carry on.
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const episodeRef = useRef({ on: episode, run });
  episodeRef.current = { on: episode, run };
  /** From the end of a shot until the next one is on screen: the picture holds its last frame. */
  const handoverRef = useRef(false);
  /** The next shot has been taken in: it starts from its first frame once it is on screen. */
  const startNextRef = useRef(false);
  const prefetchRef = useRef<{ id: string; res: ReturnType<typeof loadShotFromSqlite> } | null>(null);
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!startNextRef.current) return;
    startNextRef.current = false;
    playhead.set(0);
    handoverRef.current = false;
  }, [shot, playhead]);

  /** Starts loading the shot that comes next, shortly before this one ends. */
  const prefetchShot = useCallback((id: string) => {
    if (prefetchRef.current?.id === id) return;
    log.debug('episode.prefetch', { shotId: id });
    prefetchRef.current = { id, res: loadShotFromSqlite(id) };
  }, []);

  const handOver = useCallback(
    async (to: string) => {
      const from = DEFAULT_SHOT_ID;
      const at = episodeRef.current.run;
      const started = performance.now();
      handoverRef.current = true;
      const pending = prefetchRef.current?.id === to ? prefetchRef.current.res : loadShotFromSqlite(to);
      prefetchRef.current = null;
      const res = await pending;
      // An edit to this shot that is still saving is saved to this shot first
      while (aliveRef.current && syncRef.current === 'saving') await new Promise((r) => window.setTimeout(r, 100));
      // Paused, moved elsewhere, or the next shot could not be read: stay on this shot
      if (!aliveRef.current || DEFAULT_SHOT_ID !== from || !res || !isPlayingRef.current) {
        handoverRef.current = false;
        if (!res && aliveRef.current) {
          log.warn('episode.advanceFailed', { from, to });
          setIsPlaying(false);
        }
        return;
      }
      enterShot(to, { rebuild: false });
      skipNextSaveRef.current = true;
      lastVersionRef.current = res.updatedAt ?? 0;
      startNextRef.current = true;
      setShot(res.shot);
      setSelectedActorId(res.shot.actors[0]?.character.id ?? '');
      setSelectedKfId(null);
      setRemoteChange(null);
      void refreshHistory();
      log.info('episode.advanced', {
        episodeId: at?.episodeId ?? null,
        from,
        to,
        shot: (at?.shots.findIndex((s) => s.id === to) ?? -1) + 1,
        of: at?.shots.length ?? 0,
        ms: Math.round(performance.now() - started),
      });
    },
    [refreshHistory]
  );

  // ------------------------------------------------------------------ playback
  useEffect(() => {
    if (!isPlaying) return;
    let last = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000); // a background tab resumes without a jump
      last = now;
      // Between two shots of the episode the picture holds until the next one is on screen
      if (handoverRef.current) {
        raf = requestAnimationFrame(tick);
        return;
      }
      const duration = shotRef.current.duration;
      let next = playhead.time + dt;
      // Playing the episode through: what comes after this shot (undefined when the episode doesn't apply)
      const ep = episodeRef.current;
      const after = ep.on && ep.run && ep.run.shots[ep.run.index].id === DEFAULT_SHOT_ID ? shotAfter(ep.run, loop) : undefined;
      if (after && after !== DEFAULT_SHOT_ID && duration - next < EPISODE_PREFETCH_S) prefetchShot(after);
      if (next >= duration && after !== undefined && after !== DEFAULT_SHOT_ID) {
        playhead.set(duration);
        // The end of the episode
        if (after === null) {
          setIsPlaying(false);
          return;
        }
        void handOver(after);
        raf = requestAnimationFrame(tick);
        return;
      }
      if (next >= duration) {
        if (loop) next %= duration;
        else {
          playhead.set(duration);
          setIsPlaying(false);
          return;
        }
      }
      playhead.set(next);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying, loop, playhead, handOver, prefetchShot]);

  const seek = useCallback(
    (t: number) => {
      setIsPlaying(false);
      setSelectedKfId(null);
      playhead.set(Math.max(0, Math.min(shotRef.current.duration, t)));
    },
    [playhead]
  );

  const togglePlay = useCallback(() => {
    setIsPlaying((p) => {
      // Play from the top when parked at the very end
      if (!p && playhead.time >= shotRef.current.duration - 1e-3) playhead.set(0);
      return !p;
    });
  }, [playhead]);

  // Keep the playhead inside a shortened shot
  useEffect(() => {
    if (playhead.time > shot.duration) playhead.set(shot.duration);
  }, [shot.duration, playhead]);

  // ------------------------------------------------------------------ edits
  const patchShot = useCallback((patch: Partial<ShotState>) => {
    editLabelRef.current = describePatch(patch);
    setShot((s) => ({ ...s, ...patch }));
  }, []);

  const actorShortName = () => (activeActor ? splitActorName(activeActor.character.name).name : 'the character');
  const atPlayhead = () => `at ${formatTimecode(playhead.time, shot.fps)}`;

  const frameTime = () => Math.round(playhead.time * shot.fps) / shot.fps;

  const updateActiveActor = (updater: (actor: ActorTrack) => ActorTrack) => {
    if (!activeActor) return;
    const id = activeActor.character.id;
    setShot((prev) => ({ ...prev, actors: prev.actors.map((a) => (a.character.id === id ? updater(a) : a)) }));
  };

  /** Edits the key drawing under the playhead, creating one from the in-between pose if needed. */
  const mutatePoseAtPlayhead = (mutate: (pose: PoseData) => void, label = `Posed ${actorShortName()} ${atPlayhead()}`) => {
    if (!activeActor) return;
    editLabelRef.current = label;
    setIsPlaying(false);
    const t = frameTime();
    const existing = nearestKeyframe(activeActor, t, 0.5 / shot.fps);
    const newId = `${activeActor.character.id}-kf-${Date.now()}`;
    setSelectedKfId(existing ? existing.id : newId);
    updateActiveActor((actor) => {
      if (existing) {
        return {
          ...actor,
          keyframes: actor.keyframes.map((k) => {
            if (k.id !== existing.id) return k;
            const pose = clonePose(k.pose);
            mutate(pose);
            return { ...k, pose };
          }),
        };
      }
      const pose = evaluateActorPose(shot, actor, shotFrameTime(shot, t));
      mutate(pose);
      const keyframes = [
        ...actor.keyframes,
        { id: newId, time: Number(t.toFixed(4)), label: `Pose ${actor.keyframes.length + 1}`, easing: 'easeInOut' as const, pose },
      ].sort((a, b) => a.time - b.time);
      return { ...actor, keyframes };
    });
  };

  const handleBoneAxis = (axis: 0 | 1 | 2, deg: number) => {
    if (!activeActor) return;
    const existing = nearestKeyframe(activeActor, frameTime(), 0.5 / shot.fps);
    if (existing) {
      // Fast path: one row in SQLite instead of the whole shot
      let rot: [number, number, number] = [...existing.pose.bones[selectedBone]];
      rot[axis] = deg;
      if (shot.respectAnatomy) rot = clampBoneRotation(selectedBone, rot);
      skipNextSaveRef.current = true;
      setSync('saving');
      const label = `Posed ${actorShortName()} ${atPlayhead()}`;
      void patchBoneInSqlite(existing.id, selectedBone, rot[0], rot[1], rot[2], label).then((updatedAt) => {
        if (updatedAt) lastVersionRef.current = updatedAt;
        if (updatedAt) log.debug('pose.bonePatched', { keyframeId: existing.id, bone: selectedBone });
        else log.error('pose.bonePatchFailed', undefined, { keyframeId: existing.id, bone: selectedBone });
        setSync(updatedAt ? 'saved' : 'offline');
        if (updatedAt) void refreshHistory();
      });
    }
    mutatePoseAtPlayhead((pose) => {
      pose.bones[selectedBone][axis] = deg;
      if (shot.respectAnatomy) pose.bones[selectedBone] = clampBoneRotation(selectedBone, pose.bones[selectedBone]);
    });
  };

  const handleRootPos = (axis: 0 | 1 | 2, value: number) => {
    if (!activeActor) return;
    const existing = nearestKeyframe(activeActor, frameTime(), 0.5 / shot.fps);
    if (existing) {
      const root: [number, number, number] = [...existing.pose.rootPos];
      root[axis] = value;
      skipNextSaveRef.current = true;
      setSync('saving');
      const label = `Moved ${actorShortName()} ${atPlayhead()}`;
      void patchRootInSqlite(existing.id, root[0], root[1], root[2], label).then((updatedAt) => {
        if (updatedAt) lastVersionRef.current = updatedAt;
        if (updatedAt) log.debug('pose.rootPatched', { keyframeId: existing.id });
        else log.error('pose.rootPatchFailed', undefined, { keyframeId: existing.id });
        setSync(updatedAt ? 'saved' : 'offline');
        if (updatedAt) void refreshHistory();
      });
    }
    mutatePoseAtPlayhead((pose) => {
      pose.rootPos[axis] = value;
    }, `Moved ${actorShortName()} ${atPlayhead()}`);
  };

  const handleApplyPosePreset = (presetId: string) => {
    const preset = getPresetPose(presetId);
    mutatePoseAtPlayhead((pose) => {
      const facing = pose.bones.hips[1];
      pose.rootPos = [pose.rootPos[0], preset.rootPos[1], pose.rootPos[2]];
      for (const b of BONE_LIST) pose.bones[b.name] = [...preset.bones[b.name]];
      pose.bones.hips[1] = facing; // keep the character facing the way they were
    }, `Applied ${POSE_PRESETS.find((x) => x.id === presetId)?.name ?? 'a pose'} to ${actorShortName()} ${atPlayhead()}`);
  };

  const handleDeleteKeyframe = (id: string) => {
    editLabelRef.current = `Deleted a key pose for ${actorShortName()}`;
    updateActiveActor((actor) => ({ ...actor, keyframes: actor.keyframes.filter((k) => k.id !== id) }));
    setSelectedKfId(null);
  };

  const handleUpdateKeyframe = (id: string, patch: { label?: string; easing?: EasingType }) => {
    editLabelRef.current = `Edited a key pose for ${actorShortName()}`;
    updateActiveActor((actor) => ({ ...actor, keyframes: actor.keyframes.map((k) => (k.id === id ? { ...k, ...patch } : k)) }));
  };

  const handleDropFx = (macroId: FxMacroId) => {
    const def = getFxMacroDef(macroId);
    const startTime = frameTime();
    editLabelRef.current = `Added ${def.name} ${atPlayhead()}`;
    setShot((prev) => ({
      ...prev,
      fxMacros: [...prev.fxMacros, { id: `fx-${Date.now()}`, macroId, startTime, duration: def.defaultDuration, intensity: 1 }].sort(
        (a, b) => a.startTime - b.startTime
      ),
    }));
  };

  const saveFrame = () => {
    const dataUrl = engineRef.current?.captureSnapshotDataUrl();
    if (!dataUrl) return;
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-frame-${Math.floor(playhead.time * shot.fps)}.png`;
    a.click();
  };

  const captureScreeningFrames = useCallback(
    async (opts: {
      startSec: number;
      endSec: number;
      fps: number;
      passMode?: RenderPassMode;
      onProgress?: (done: number, total: number) => void;
    }): Promise<string[]> => {
      const engine = engineRef.current;
      if (!engine) throw new Error('Screening viewport is not ready.');
      setIsPlaying(false);
      return log.span(
        'screening.frames',
        { shotId: DEFAULT_SHOT_ID, startSec: opts.startSec, endSec: opts.endSec, fps: opts.fps, passMode: opts.passMode },
        () => engine.captureScreeningFrames(opts)
      );
    },
    []
  );

  const captureBackgroundPlates = useCallback(
    async (opts: { startSec: number; endSec: number; passMode?: RenderPassMode }) => {
      const engine = engineRef.current;
      if (!engine) throw new Error('Screening viewport is not ready.');
      setIsPlaying(false);
      return log.span('screening.plates', { shotId: DEFAULT_SHOT_ID, startSec: opts.startSec, endSec: opts.endSec }, () =>
        engine.captureBackgroundPlates(opts)
      );
    },
    []
  );

  /** Jump to the selected character's previous or next key pose. */
  const stepKey = useCallback(
    (dir: 1 | -1) => {
      const actors = shotRef.current.actors;
      const actor = actors.find((a) => a.character.id === selectedActorId) ?? actors[0];
      const key = actor ? neighbourKeyframe(actor, playhead.time, dir) : null;
      if (!key) return;
      seek(key.time);
      setSelectedKfId(key.id);
    },
    [selectedActorId, playhead, seek]
  );

  const toggleTheater = useCallback(() => {
    setTheater((v) => !v);
    setEditing(false); // theater is for watching
  }, []);

  const toggleEdit = useCallback(() => {
    setEditing((v) => !v);
    setTheater(false);
  }, []);

  // In theater view the controls step back once the pointer has been still for a moment
  useEffect(() => {
    if (!theater || !isPlaying) {
      setIdle(false);
      return;
    }
    let timer = window.setTimeout(() => setIdle(true), 2500);
    const wake = () => {
      setIdle(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), 2500);
    };
    window.addEventListener('pointermove', wake);
    window.addEventListener('pointerdown', wake);
    window.addEventListener('keydown', wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointermove', wake);
      window.removeEventListener('pointerdown', wake);
      window.removeEventListener('keydown', wake);
    };
  }, [theater, isPlaying]);

  // ------------------------------------------------------------------ keyboard
  useEffect(() => {
    const onPointer = () => {
      keyboardNavRef.current = false;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab') keyboardNavRef.current = true;
      if (!onStage || isTyping(e.target) || document.querySelector('dialog[open]')) return;
      const s = shotRef.current;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        void (e.shiftKey ? redo() : undo());
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        void redo();
        return;
      }
      if (mod || e.altKey) return;
      switch (e.key) {
        case ' ': {
          // Space is play, wherever the last click landed. Only a control reached with Tab,
          // or one inside an open panel, keeps Space for itself.
          const control = (e.target as HTMLElement | null)?.closest?.('button, a, summary, [role="radio"]') as HTMLElement | null;
          if (control && (keyboardNavRef.current || control.closest('.popover-panel'))) return;
          control?.blur();
          e.preventDefault();
          togglePlay();
          break;
        }
        case 'ArrowLeft':
        case 'ArrowRight': {
          e.preventDefault();
          const dir = e.key === 'ArrowRight' ? 1 : -1;
          if (e.shiftKey && cuts.length > 0) {
            const i = cutIndexAt(cuts, playhead.time);
            if (dir > 0) seek(i + 1 < cuts.length ? cuts[i + 1].start : s.duration);
            else seek(i <= 0 ? 0 : cuts[playhead.time - cuts[i].start < 0.2 ? i - 1 : i].start);
          } else {
            seek((Math.round(playhead.time * s.fps) + dir) / s.fps);
          }
          break;
        }
        case 'Home':
          e.preventDefault();
          seek(0);
          break;
        case 'End':
          e.preventDefault();
          seek(s.duration);
          break;
        case 'f':
        case 'F':
          toggleTheater();
          break;
        case 'e':
        case 'E':
          if (e.shiftKey) toggleEpisode();
          else toggleEdit();
          break;
        case 't':
        case 'T':
          setSheetDetail((v) => !v);
          break;
        case ',':
          stepKey(-1);
          break;
        case '.':
          stepKey(1);
          break;
        case '?':
          setHelpOpen((v) => !v);
          break;
        case 'l':
        case 'L':
          setLoop((v) => !v);
          break;
        case 'm':
        case 'M':
          toggleMute();
          break;
        case 'c':
        case 'C':
          patchShot({ lockToShotCamera: !s.lockToShotCamera });
          break;
        case 'Escape':
          setTheater(false);
          setRemoteChange(null);
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointer, true);
    };
  }, [onStage, cuts, playhead, seek, togglePlay, undo, redo, patchShot, stepKey, toggleEdit, toggleTheater, toggleMute, toggleEpisode]);

  // ------------------------------------------------------------------ render
  const [arW, arH] = shot.aspectRatio.split(':').map(Number);
  const statusText = remoteChange
    ? remoteChange.notice.who === 'Undo'
      ? 'A change was undone'
      : `${remoteChange.notice.who} changed the shot`
    : sync === 'loading'
      ? 'Opening the shot'
      : sync === 'saving'
        ? 'Saving'
        : sync === 'offline'
          ? 'Not connected'
          : 'Saved';
  // On a phone the folded strip stays folded while editing, so the picture keeps its room
  const sheetOpen = narrow ? sheetDetail && !editing : editing || sheetDetail;
  const currentPage = PAGES.find((p) => p.id === page) ?? PAGES.find((p) => p.id === 'stage')!;

  onIkPoseCommitRef.current = (actorId, limb, solvedPose) => {
    setSelectedActorId(actorId);
    const def = LIMB_DEFS[limb];
    mutatePoseAtPlayhead((pose) => {
      pose.bones[def.upper] = [...solvedPose.bones[def.upper]];
      pose.bones[def.lower] = [...solvedPose.bones[def.lower]];
    }, `IK posed ${def.label} ${atPlayhead()}`);
  };

  const handlePlantFeet = () => {
    if (!activeActor) return;
    mutatePoseAtPlayhead((pose) => {
      const rig = new HeadlessRig(activeActor.character);
      const solved = rig.solvePoseIK(pose, { plantFeet: true, groundY: 0 }, shot.respectAnatomy);
      pose.bones.leftUpperLeg = [...solved.pose.bones.leftUpperLeg];
      pose.bones.leftLowerLeg = [...solved.pose.bones.leftLowerLeg];
      pose.bones.rightUpperLeg = [...solved.pose.bones.rightUpperLeg];
      pose.bones.rightLowerLeg = [...solved.pose.bones.rightLowerLeg];
    }, `Planted feet for ${actorShortName()} ${atPlayhead()}`);
  };

  const handleTwoHandGrip = () => {
    if (!activeActor) return;
    mutatePoseAtPlayhead((pose) => {
      const rig = new HeadlessRig(activeActor.character);
      const solved = rig.solvePoseIK(pose, { gripRightProp: true }, shot.respectAnatomy);
      pose.bones.leftUpperArm = [...solved.pose.bones.leftUpperArm];
      pose.bones.leftLowerArm = [...solved.pose.bones.leftLowerArm];
    }, `Snapped two-hand grip for ${actorShortName()} ${atPlayhead()}`);
  };

  return (
    <div className={`app${theater && onStage ? ' theater' : ''}${idle ? ' idle' : ''}`}>
      <TooltipLayer />
      <header className="topbar">
        <a className="brand" href={pageHref('stage')} aria-label="Anime Bones, go to the screening room">
          <i className="brand-mark" aria-hidden="true" />
          Anime Bones
        </a>
        {seriesMenu}
        {SHOT_PAGES.includes(page) && <ShotMenu />}
        {narrow || foldNav ? (
          <Popover
            label="Studio pages"
            align="start"
            triggerClassName="btn btn-quiet nav-menu"
            trigger={
              <>
                <Menu size={15} /> {currentPage.label}
                <QueueNavCount />
              </>
            }
            panelClassName="nav-panel"
          >
            {(close) => (
              <nav className="nav-list" aria-label="Studio">
                {PAGES.map((p) => (
                  <a key={p.id} href={pageHref(p.id)} aria-current={p.id === page ? 'page' : undefined} className={p.apart ? 'nav-apart' : undefined} onClick={close}>
                    {p.label}
                    {p.id === 'queue' && <QueueNavCount />}
                  </a>
                ))}
              </nav>
            )}
          </Popover>
        ) : (
          <nav className="nav" aria-label="Studio">
            {PAGES.map((p) => (
              <a key={p.id} href={pageHref(p.id)} aria-current={p.id === page ? 'page' : undefined} className={p.apart ? 'nav-apart' : undefined}>
                {p.label}
                {p.id === 'queue' && <QueueNavCount />}
              </a>
            ))}
          </nav>
        )}
        <div className="topbar-end">
          {IS_DEMO && (
            <span className="demo-chip" title={DEMO_NOTICE}>
              Read-only demo
            </span>
          )}
          {onStage && (
            <>
              {/* The other pages save their own work and say so themselves */}
              <span
                className={`status status-${remoteChange ? 'remote' : sync}`}
                role="status"
                data-tip={sync === 'offline' ? 'The studio server isn’t reachable. Changes made now are not saved.' : undefined}
                data-tip-side="bottom"
              >
                <i aria-hidden="true" />
                {statusText}
              </span>
              <Activity
                history={history}
                busy={historyBusy || sync === 'saving'}
                onUndo={undo}
                onRedo={redo}
                onRestore={restore}
                onOpen={refreshHistory}
                describe={describe}
              />
              <button className="btn" onClick={() => setExportOpen(true)}>
                <Share size={14} /> Export
              </button>
            </>
          )}
        </div>
      </header>

      <main ref={stageRef} className={`stage${editing ? ' editing' : ''}`} aria-hidden={!onStage}>
        <div className={`screen${shot.lockToShotCamera ? ' framed' : ''}${isPlaying ? ' playing' : ''}`} style={{ '--ar': `${arW} / ${arH}`, '--ar-n': arW / arH } as React.CSSProperties}>
          <div className="picture">
            <div ref={viewportRef} className="picture-canvas" />
            {plates.on && shot.lockToShotCamera && (
              <BackgroundPlate shotId={DEFAULT_SHOT_ID} shot={shot} playhead={playhead} opacity={plates.opacity} />
            )}
            <LiveFx shot={shot} playhead={playhead} />
            <ActCard cuts={cuts} acts={acts} playhead={playhead} isPlaying={isPlaying} />
            {captions && <Captions shotId={DEFAULT_SHOT_ID} actors={shot.actors} playhead={playhead} isPlaying={isPlaying} />}
            <div className="picture-title">
              <SceneSwitch board={board} shotId={DEFAULT_SHOT_ID} title={title} />
              <p>{shot.environmentName}</p>
              {episode && run && <EpisodeTime run={run} playhead={playhead} duration={shot.duration} />}
            </div>
            <Slate shot={shot} cuts={cuts} playhead={playhead} hud={hud} />
            <ChangeNotice
              notice={remoteChange && !remoteChange.shown ? remoteChange.notice : null}
              onShow={() => {
                if (!remoteChange) return;
                if (remoteChange.notice.time !== null) seek(remoteChange.notice.time);
                setRemoteChange({ ...remoteChange, shown: true });
              }}
              onDismiss={() => setRemoteChange(null)}
            />
          </div>
        </div>

        <Transport
          shot={shot}
          cuts={cuts}
          playhead={playhead}
          isPlaying={isPlaying}
          loop={loop}
          muted={muted}
          onToggleMute={toggleMute}
          episode={episode}
          onToggleEpisode={toggleEpisode}
          shotId={DEFAULT_SHOT_ID}
          theater={theater}
          editing={editing}
          captions={captions}
          onCaptionsChange={changeCaptions}
          plates={plates}
          onPlatesChange={changePlates}
          helpOpen={helpOpen}
          onHelpOpenChange={setHelpOpen}
          onTogglePlay={togglePlay}
          onToggleLoop={() => setLoop((l) => !l)}
          onToggleTheater={toggleTheater}
          onToggleEdit={toggleEdit}
          onSeek={seek}
          onPatchShot={patchShot}
        />

        {editing && (
          <EditPanel
            shot={shot}
            playhead={playhead}
            activeActor={activeActor}
            selectedBone={selectedBone}
            onClose={() => setEditing(false)}
            onSelectActor={setSelectedActorId}
            onSelectBone={setSelectedBone}
            onBoneAxis={handleBoneAxis}
            onRootPos={handleRootPos}
            onResetBone={() =>
              mutatePoseAtPlayhead((pose) => {
                pose.bones[selectedBone] = [0, 0, 0];
              })
            }
            onApplyPosePreset={handleApplyPosePreset}
            ikHandlesOn={ikHandlesOn}
            onToggleIkHandles={() => setIkHandlesOn((v) => !v)}
            onPlantFeet={handlePlantFeet}
            onTwoHandGrip={handleTwoHandGrip}
            onAddKeyframe={() => mutatePoseAtPlayhead(() => {}, `Added a key pose for ${actorShortName()} ${atPlayhead()}`)}
            onDeleteKeyframe={handleDeleteKeyframe}
            onUpdateKeyframe={handleUpdateKeyframe}
            onStepKey={stepKey}
            onDropFx={handleDropFx}
            onPatchShot={patchShot}
          />
        )}

        <Timesheet
          shot={shot}
          cuts={cuts}
          acts={acts}
          playhead={playhead}
          selectedActorId={activeActor?.character.id ?? ''}
          selectedKeyframeId={selectedKfId}
          detail={sheetOpen}
          canToggleDetail={!editing}
          onToggleDetail={() => setSheetDetail((v) => !v)}
          changed={remoteChange?.change ?? null}
          onSeek={seek}
          onSelectActor={setSelectedActorId}
          onSelectKeyframe={(actorId, keyframeId, time) => {
            seek(time);
            setSelectedActorId(actorId);
            setSelectedKfId(keyframeId);
          }}
        />
        {narrow && !editing && !theater && <ActList acts={acts} cuts={cuts} fps={shot.fps} playhead={playhead} onSeek={seek} />}
      </main>

      <div className="page" hidden={page !== 'story'} style={page !== 'story' ? {display:'none'} : undefined}>
        <StoryPage active={page === 'story'} />
      </div>
      {page === 'scenes' && (
        <div className="page">
          <ScenesPage />
        </div>
      )}
      {page === 'cast' && (
        <div className="page page-cast">
          <CharacterCreatorPage active onAddedToStage={() => void adoptRemoteShot()} />
        </div>
      )}
      {page === 'voices' && (
        <div className="page">
          <VoicesPage />
        </div>
      )}
      {page === 'sound' && (
        <div className="page">
          <SoundPage />
        </div>
      )}
      {page === 'shots' && (
        <div className="page">
          <ShotListPage />
        </div>
      )}
      {page === 'queue' && (
        <div className="page">
          <QueuePage />
        </div>
      )}
      {page === 'gallery' && <div className="page"><GalleryPage/></div>}
      {page === 'editor' && <div className="page"><VideoEditor/></div>}
      {page === 'settings' && (
        <div className="page">
          <SettingsPage />
        </div>
      )}

      <ExportDialog
        open={exportOpen}
        shot={shot}
        playhead={playhead}
        onClose={() => setExportOpen(false)}
        onPatchShot={patchShot}
        onSaveFrame={saveFrame}
        onCaptureFrames={captureScreeningFrames}
        onCapturePlates={captureBackgroundPlates}
      />
    </div>
  );
};
