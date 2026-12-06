import React from 'react';
import { Check, ChevronDown } from 'lucide-react';
import type { EpisodeBoard, SceneSummary } from '../../core/scenes';
import { enterShot } from '../../core/sqliteClient';
import { createClientLogger } from '../../core/clientLog';
import { sceneGroups, shotsInOrder } from '../scenes/storyOrder';
import { Popover } from './Popover';

const log = createClientLogger('stage');

const length = (scene: SceneSummary) => {
  const s = scene.shots.reduce((sum, shot) => sum + shot.duration, 0);
  return s >= 60 ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : `${Math.round(s)} s`;
};

interface SceneSwitchProps {
  /** The story's episodes and scenes (from useBoard); null while they load. */
  board: EpisodeBoard | null;
  /** The shot on screen. */
  shotId: string;
  /** What the picture is called (the shot's title). */
  title: string;
}

/**
 * The title over the picture, which is also the way to another scene: it opens the story's scenes
 * in order, and picking one screens its first shot.
 */
export const SceneSwitch: React.FC<SceneSwitchProps> = ({ board, shotId, title }) => {
  const groups = sceneGroups(board);
  const current = groups.flatMap((g) => g.scenes).find((s) => s.shots.some((shot) => shot.id === shotId));

  // The scene's name when the shot is in one; a scene of several shots also says which one this is
  const shown = current?.title || title;
  const shotN = current && current.shots.length > 1 ? shotsInOrder(current).findIndex((s) => s.id === shotId) + 1 : 0;

  const open = (scene: SceneSummary, close: () => void) => {
    const first = shotsInOrder(scene)[0];
    close();
    if (!first || scene.id === current?.id) return;
    log.info('scene.switched', { from: current?.id ?? null, to: scene.id, shotId: first.id });
    enterShot(first.id);
  };

  return (
    <Popover
      label={`Scene: ${shown}${shotN ? `, shot ${shotN}` : ''}. Switch scene`}
      tip="Switch scene"
      align="start"
      triggerClassName="scene-switch"
      panelClassName="menu-panel scene-panel"
      trigger={
        <>
          <span className="scene-switch-title">{shown}</span>
          {shotN > 0 && (
            <span className="scene-switch-shot">
              shot {shotN} of {current!.shots.length}
            </span>
          )}
          <ChevronDown size={18} aria-hidden="true" />
        </>
      }
    >
      {(close) => (
        <div className="scene-menu">
          {groups.length === 0 && <p className="menu-note">{board ? 'There are no scenes yet.' : 'Opening the scenes…'}</p>}
          {groups.map((g) => (
            <section key={g.id} className="scene-group" aria-label={g.name}>
              {groups.length > 1 || g.id !== 'unplaced' ? <div className="menu-title">{g.name}</div> : null}
              <ol>
                {g.scenes.map((scene, i) => {
                  const here = scene.id === current?.id;
                  const empty = scene.shots.length === 0;
                  return (
                    <li key={scene.id}>
                      <button
                        type="button"
                        className="scene-pick"
                        aria-current={here ? 'true' : undefined}
                        disabled={empty}
                        onClick={() => open(scene, close)}
                      >
                        <span className="scene-pick-n">{i + 1}</span>
                        <span className="scene-pick-text">
                          <span className="scene-pick-title">{scene.title || 'Untitled scene'}</span>
                          <small>{empty ? 'No shots yet' : scene.location || `${scene.shots.length} shot${scene.shots.length === 1 ? '' : 's'}`}</small>
                        </span>
                        {!empty && <small className="scene-pick-len">{length(scene)}</small>}
                        {here && <Check size={14} aria-hidden="true" />}
                      </button>
                    </li>
                  );
                })}
              </ol>
            </section>
          ))}
        </div>
      )}
    </Popover>
  );
};
