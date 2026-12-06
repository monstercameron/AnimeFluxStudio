import React, { useEffect, useRef, useState } from 'react';
import { Clapperboard, Plus, Volume2 } from 'lucide-react';
import { nextStage, STAGES, type BoardEpisode, type EpisodeBoard, type SceneShot, type SceneSummary } from '../../core/scenes';
import { enterShot, trpc } from '../../core/sqliteClient';
import { createClientLogger } from '../../core/clientLog';
import { currentRoute, href as pageHref, navigate, onRouteChange } from '../router';
import { Busy, errorText } from '../voice/shared';
import { SceneView } from './SceneView';
import { NextStage, StageStrip } from './StageStrip';
import { SpeakerStack, useCast } from './speakers';
import { allScenes, useBoard } from './useScenes';
import './scenes.css';

const log = createClientLogger('scenes');

const seconds = (n: number) => `${Number(n.toFixed(1))} s`;

/** "/scenes" is the board; "/scenes/<id>" is one scene. */
function sceneIdFromRoute(): string | null {
  const route = currentRoute();
  return route.page === 'scenes' && route.segments[0] ? route.segments[0] : null;
}

export const ScenesPage: React.FC = () => {
  const [sceneId, setSceneId] = useState(sceneIdFromRoute);
  useEffect(() => onRouteChange(() => setSceneId(sceneIdFromRoute())), []);
  return sceneId ? <SceneView key={sceneId} sceneId={sceneId} /> : <BoardView />;
};

/** The stages that moved since the last look, as "sceneId:stage", so a change made by an agent is seen. */
function useChanged(board: EpisodeBoard | null): ReadonlySet<string> {
  const before = useRef<Map<string, string> | null>(null);
  const [changed, setChanged] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (!board) return;
    const now = new Map<string, string>();
    for (const scene of allScenes(board)) for (const s of STAGES) now.set(`${scene.id}:${s.key}`, `${scene.status[s.key].progress}/${scene.status[s.key].done}`);
    const previous = before.current;
    before.current = now;
    if (!previous) return;
    const moved = new Set<string>();
    now.forEach((value, key) => {
      if (previous.has(key) && previous.get(key) !== value) moved.add(key);
    });
    if (moved.size) setChanged(moved);
  }, [board]);

  useEffect(() => {
    if (!changed.size) return;
    const t = window.setTimeout(() => setChanged(new Set()), 2600);
    return () => window.clearTimeout(t);
  }, [changed]);

  return changed;
}

// ---------------------------------------------------------------- the board

const BoardView: React.FC = () => {
  const { board, error, loading, reload } = useBoard();
  const { byId } = useCast();
  const changed = useChanged(board);
  const [problem, setProblem] = useState('');

  const everyScene = board ? allScenes(board) : [];
  const finished = everyScene.filter((s) => nextStage(s.status) === null).length;
  const empty = board && everyScene.length === 0 && board.looseShots.length === 0;

  return (
    <section className="workspace scenes" aria-label="Scenes">
      <div className="workspace-inner">
        <header className="workspace-heading">
          <div>
            <h1>Scenes</h1>
            <p className="scenes-lede">Each episode told scene by scene. The bars fill in as the script, the voices and the shots come together.</p>
          </div>
          {board && everyScene.length > 0 && (
            <p className="scenes-total" role="status">
              {everyScene.length === 1 ? '1 scene' : `${everyScene.length} scenes`}, {finished} finished
            </p>
          )}
        </header>

        {error && (
          <p className="notice scenes-notice" role="status">
            {error}
          </p>
        )}
        {problem && (
          <p className="notice notice-error scenes-notice" role="alert">
            {problem}
          </p>
        )}
        {loading && !board && !error && <Busy>Loading the scenes</Busy>}

        {board && (
          <>
            {board.episodes.map((episode) => (
              <EpisodeSection key={episode.id} episode={episode} byId={byId} changed={changed} onCreated={reload} />
            ))}

            {(board.unplaced.length > 0 || board.episodes.length === 0) && (
              <section className="episode" aria-labelledby="episode-unplaced">
                <header className="episode-head">
                  <div>
                    <h2 id="episode-unplaced">Not in an episode yet</h2>
                    {board.episodes.length === 0 && <p className="episode-sub">There is no story outline yet. Scenes added here can be placed in an episode later.</p>}
                  </div>
                  <span className="episode-count">{board.unplaced.length === 1 ? '1 scene' : `${board.unplaced.length} scenes`}</span>
                </header>
                <SceneRows scenes={board.unplaced} byId={byId} changed={changed} />
                <AddScene episodeId={null} onCreated={reload} />
              </section>
            )}

            {board.looseShots.length > 0 && <LooseShots shots={board.looseShots} board={board} onChanged={reload} onProblem={setProblem} />}

            {empty && (
              <p className="voice-empty">
                Nothing has been written yet. Add a scene to begin, or draft the story in the <a href={pageHref('story')}>Writers’ room</a> first.
              </p>
            )}
          </>
        )}
      </div>
    </section>
  );
};

const EpisodeSection: React.FC<{
  episode: BoardEpisode;
  byId: ReturnType<typeof useCast>['byId'];
  changed: ReadonlySet<string>;
  onCreated: () => Promise<unknown>;
}> = ({ episode, byId, changed, onCreated }) => {
  const done = episode.scenes.filter((s) => nextStage(s.status) === null).length;
  return (
    <section className="episode" aria-labelledby={`episode-${episode.id}`}>
      <header className="episode-head">
        <div>
          <span className="episode-number">Episode {episode.position + 1}</span>
          <h2 id={`episode-${episode.id}`}>{episode.title || `Episode ${episode.position + 1}`}</h2>
        </div>
        <span className="episode-count">
          {episode.scenes.length === 0 ? 'No scenes yet' : `${episode.scenes.length === 1 ? '1 scene' : `${episode.scenes.length} scenes`}, ${done} finished`}
        </span>
      </header>
      <SceneRows scenes={episode.scenes} byId={byId} changed={changed} />
      <AddScene episodeId={episode.id} onCreated={onCreated} />
    </section>
  );
};

const SceneRows: React.FC<{ scenes: SceneSummary[]; byId: ReturnType<typeof useCast>['byId']; changed: ReadonlySet<string> }> = ({ scenes, byId, changed }) =>
  scenes.length === 0 ? null : (
    <ol className="scene-rows">
      {scenes.map((scene, i) => (
        <SceneRow key={scene.id} scene={scene} number={i + 1} byId={byId} changed={changed} />
      ))}
    </ol>
  );

/** One scene on the board: what it is, who speaks in it, and how far along it is. */
const SceneRow: React.FC<{ scene: SceneSummary; number: number; byId: ReturnType<typeof useCast>['byId']; changed: ReadonlySet<string> }> = ({
  scene,
  number,
  byId,
  changed,
}) => {
  const finished = nextStage(scene.status) === null;
  return (
    <li
      className="scene-row"
      data-finished={finished || undefined}
      onClick={(e) => {
        // The whole row opens the scene; the link inside is the keyboard's way in
        if (!(e.target as HTMLElement).closest('a, button')) navigate(`scenes/${encodeURIComponent(scene.id)}`);
      }}
    >
      <span className="scene-no" aria-hidden="true">
        {number}
      </span>
      <div className="scene-main">
        <h3>
          <a className="scene-link" href={pageHref(`scenes/${encodeURIComponent(scene.id)}`)}>
            <span className="scenes-sr">{`Scene ${number}: `}</span>
            {scene.title}
          </a>
        </h3>
        {scene.summary && <p className="scene-summary">{scene.summary}</p>}
        <div className="scene-meta">
          <SpeakerStack ids={scene.speakerIds} byId={byId} />
          <span className="scene-facts">{scene.lineCount === 0 ? 'No script yet' : `${scene.lineCount === 1 ? '1 line' : `${scene.lineCount} lines`}`}</span>
          <NextStage status={scene.status} />
        </div>
      </div>
      <StageStrip status={scene.status} changed={changed} sceneId={scene.id} />
    </li>
  );
};

// ---------------------------------------------------------------- adding a scene

/** "Add scene": a title, and a sentence about it if there is one. */
const AddScene: React.FC<{ episodeId: string | null; onCreated: () => Promise<unknown> }> = ({ episodeId, onCreated }) => {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const titleRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) titleRef.current?.focus();
  }, [open]);

  const close = () => {
    setOpen(false);
    setTitle('');
    setSummary('');
    setError('');
    buttonRef.current?.focus();
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = title.trim();
    if (!name || busy) return;
    setBusy(true);
    setError('');
    try {
      const made = await trpc.scenes.create.mutate({ episodeId, title: name, ...(summary.trim() ? { summary: summary.trim() } : {}) });
      log.info('scene.created', { sceneId: made.id, episodeId });
      await onCreated();
      setOpen(false);
      setTitle('');
      setSummary('');
      // The next thing to do is write it
      navigate(`scenes/${encodeURIComponent(made.id)}`);
    } catch (err) {
      log.error('scene.create.failed', err, { episodeId });
      setError(errorText(err, 'The scene could not be added. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button ref={buttonRef} type="button" className="btn btn-quiet add-scene-open" onClick={() => setOpen(true)}>
        <Plus size={14} /> Add scene
      </button>
    );
  }
  return (
    <form className="add-scene" onSubmit={submit} onKeyDown={(e) => e.key === 'Escape' && close()}>
      <label className="field">
        <span>Title of the scene</span>
        <input ref={titleRef} type="text" value={title} maxLength={200} placeholder="The rooftop at night" onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className="field">
        <span>What happens (optional)</span>
        <input type="text" value={summary} maxLength={4000} placeholder="One sentence is enough" onChange={(e) => setSummary(e.target.value)} />
      </label>
      <div className="add-scene-actions">
        <button type="submit" className="btn primary" disabled={busy || !title.trim()}>
          Add scene
        </button>
        <button type="button" className="btn btn-quiet" onClick={close}>
          Cancel
        </button>
        {busy && <Busy>Adding the scene</Busy>}
      </div>
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
    </form>
  );
};

// ---------------------------------------------------------------- loose shots

/** Shots that are in no scene: open them, or put them in one. */
const LooseShots: React.FC<{ shots: SceneShot[]; board: EpisodeBoard; onChanged: () => Promise<unknown>; onProblem: (text: string) => void }> = ({
  shots,
  board,
  onChanged,
  onProblem,
}) => {
  const scenes = allScenes(board);
  const open = (shot: SceneShot, where: 'stage' | 'sound') => {
    log.info('shot.opened', { shotId: shot.id, where, sceneId: null });
    navigate(where);
    enterShot(shot.id);
  };
  const attach = async (shot: SceneShot, sceneId: string) => {
    if (!sceneId) return;
    onProblem('');
    try {
      await trpc.scenes.attachShot.mutate({ shotId: shot.id, sceneId });
      log.info('shot.attached', { shotId: shot.id, sceneId });
      await onChanged();
    } catch (err) {
      log.error('shot.attach.failed', err, { shotId: shot.id, sceneId });
      onProblem(errorText(err, 'The shot could not be moved. Try again.'));
    }
  };
  return (
    <section className="episode" aria-labelledby="episode-loose">
      <header className="episode-head">
        <div>
          <h2 id="episode-loose">Loose shots</h2>
          <p className="episode-sub">Shots that are not part of a scene yet.</p>
        </div>
        <span className="episode-count">{shots.length === 1 ? '1 shot' : `${shots.length} shots`}</span>
      </header>
      <ul className="loose-shots">
        {shots.map((shot) => (
          <li key={shot.id} className="loose-shot">
            <div className="loose-shot-name">
              <b>{shot.title || 'Untitled shot'}</b>
              <small>{seconds(shot.duration)}</small>
            </div>
            <div className="loose-shot-actions">
              <button type="button" className="btn btn-quiet" onClick={() => open(shot, 'stage')}>
                <Clapperboard size={14} /> Open in Screening
              </button>
              <button type="button" className="btn btn-quiet" onClick={() => open(shot, 'sound')}>
                <Volume2 size={14} /> Open in Sound
              </button>
              {scenes.length > 0 && (
                <label className="loose-shot-put">
                  <span className="scenes-sr">Put {shot.title || 'this shot'} in a scene</span>
                  <select value="" onChange={(e) => void attach(shot, e.target.value)}>
                    <option value="">Put in a scene</option>
                    {scenes.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
};
