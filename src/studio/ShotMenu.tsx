import React, { useCallback, useEffect, useState } from 'react';
import { Check, Clapperboard, ChevronsUpDown } from 'lucide-react';
import { describePlace, type BoardEpisode, type SceneShot, type SceneSummary, type ShotPlace } from '../core/scenes';
import { DEFAULT_SHOT_ID, enterShot, trpc } from '../core/sqliteClient';
import { createClientLogger } from '../core/clientLog';
import { Popover } from './stage/Popover';
import { href as pageHref } from './router';
import { useBoard } from './scenes/useScenes';
import './scenes/scenes.css';

const log = createClientLogger('scenes');

const seconds = (n: number) => `${Number(n.toFixed(1))} s`;

/**
 * Where in the story the studio's current shot is ("Episode 1, scene 2, shot 1"), and the way to
 * another one. Sits beside the series menu in the top bar, on every page: the shot is the one Screening,
 * Voices and Sound work on, and it stays the same while you visit the other pages.
 */
export const ShotMenu: React.FC = () => {
  const shotId = DEFAULT_SHOT_ID;
  const [place, setPlace] = useState<ShotPlace | null>(null);
  const [unknown, setUnknown] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await trpc.scenes.placeOfShot.query({ shotId });
      setPlace(next);
      setUnknown(false);
    } catch {
      // The scenes are not available (yet): the menu still opens and says why
      setPlace(null);
      setUnknown(true);
    }
  }, [shotId]);

  // The story may be reorganised from outside: look again now and then, and when the window comes back
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => !document.hidden && void load(), 5000);
    window.addEventListener('focus', load);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', load);
    };
  }, [load]);

  const where = describePlace(place);
  const label = where || (unknown ? 'Shots' : 'This shot');

  return (
    <Popover
      label={`Shot: ${label}. Go to another shot`}
      tip={`${label}. Go to another shot`}
      align="start"
      triggerClassName="shot-trigger"
      trigger={
        <>
          <Clapperboard size={15} aria-hidden="true" />
          <span>{label}</span>
          <ChevronsUpDown size={14} aria-hidden="true" />
        </>
      }
      panelClassName="shot-panel"
    >
      {(close) => <ShotPanel currentId={shotId} place={place} close={close} />}
    </Popover>
  );
};

const ShotPanel: React.FC<{ currentId: string; place: ShotPlace | null; close: () => void }> = ({ currentId, place, close }) => {
  const { board, error } = useBoard();

  const go = (shot: SceneShot) => {
    log.info('shot.picked', { shotId: shot.id, from: currentId });
    close();
    if (shot.id !== currentId) enterShot(shot.id);
  };

  const shotButton = (shot: SceneShot, n: number | null) => (
    <button key={shot.id} type="button" className="shot-pick" aria-current={shot.id === currentId ? 'true' : undefined} onClick={() => go(shot)}>
      <span>{n ? `Shot ${n}` : shot.title || 'Shot'}</span>
      <small>{seconds(shot.duration)}</small>
      {shot.id === currentId && <Check size={14} aria-hidden="true" />}
    </button>
  );

  const sceneBlock = (scene: SceneSummary, n: number) => (
    <li key={scene.id} className="shot-scene">
      <div className="shot-scene-name">
        <span>{n}</span>
        {scene.title}
      </div>
      <div className="shot-picks">{scene.shots.length ? [...scene.shots].sort((a, b) => a.position - b.position).map((s, i) => shotButton(s, i + 1)) : <small className="shot-none">No shots yet</small>}</div>
    </li>
  );

  return (
    <div className="shot-menu">
      <div className="menu-title">Go to a shot</div>
      {place && <p className="menu-note">You are in {describePlace(place).toLowerCase()}.</p>}
      {error && !board && (
        <p className="notice" role="status">
          {error}
        </p>
      )}
      {board && (
        <div className="shot-groups">
          {board.episodes
            .filter((e: BoardEpisode) => e.scenes.length > 0)
            .map((episode) => (
              <section key={episode.id} className="shot-group" aria-label={`Episode ${episode.position + 1}`}>
                <h3>
                  Episode {episode.position + 1}
                  {episode.title ? <span>{episode.title}</span> : null}
                </h3>
                <ul>{episode.scenes.map((s, i) => sceneBlock(s, i + 1))}</ul>
              </section>
            ))}
          {board.unplaced.length > 0 && (
            <section className="shot-group" aria-label="Not in an episode yet">
              <h3>Not in an episode yet</h3>
              <ul>{board.unplaced.map((s, i) => sceneBlock(s, i + 1))}</ul>
            </section>
          )}
          {board.looseShots.length > 0 && (
            <section className="shot-group" aria-label="Loose shots">
              <h3>Loose shots</h3>
              <div className="shot-picks shot-picks-loose">{board.looseShots.map((s) => shotButton(s, null))}</div>
            </section>
          )}
          {board.episodes.every((e) => e.scenes.length === 0) && board.unplaced.length === 0 && board.looseShots.length === 0 && <p className="menu-note">There are no shots yet.</p>}
        </div>
      )}
      <a className="shot-all" href={pageHref('scenes')} onClick={close}>
        All scenes
      </a>
    </div>
  );
};
