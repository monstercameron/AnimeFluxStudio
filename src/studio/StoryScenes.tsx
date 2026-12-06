import { useState } from 'react';
import { Plus } from 'lucide-react';
import { createClientLogger } from '../core/clientLog';
import { nextStage, STAGES, type SceneSummary } from '../core/scenes';
import { trpc } from '../core/sqliteClient';
import { nextStageWords, sceneErrorText, useSceneBoard } from './sceneLive';
import { href as pageHref } from './router';

const log = createClientLogger('story');

/** Six small marks, one per stage of making the scene: whole when done, half when started. */
function StageMarks({ scene }: { scene: SceneSummary }) {
  return (
    <span className="story-stage-marks" aria-hidden="true">
      {STAGES.map((stage) => (
        <i key={stage.key} data-progress={scene.status[stage.key].progress} title={`${stage.label}: ${scene.status[stage.key].note}`} />
      ))}
    </span>
  );
}

/**
 * The scenes an episode is told in, in order, each leading to the Scenes tab where the work happens.
 * Only listing and adding live here; the writers' room stays about the story.
 */
export function StoryScenes({ episodeId, episodeSaved, active }: { episodeId: string; episodeSaved: boolean; active: boolean }) {
  const { board, error, reload } = useSceneBoard(active && episodeSaved);
  const [title, setTitle] = useState('');
  const [adding, setAdding] = useState(false);
  const [problem, setProblem] = useState('');
  const episode = board?.episodes.find((e) => e.id === episodeId) ?? null;
  const scenes = episode ? [...episode.scenes].sort((a, b) => a.position - b.position) : [];

  async function add() {
    if (adding || !episodeSaved) return;
    const name = title.trim() || `Scene ${scenes.length + 1}`;
    setAdding(true);
    setProblem('');
    try {
      const scene = await trpc.scenes.create.mutate({ episodeId, title: name });
      log.info('scene.created', { sceneId: scene.id, episodeId, position: scenes.length, from: 'writers-room' });
      setTitle('');
      await reload();
    } catch (err) {
      log.error('scene.create.failed', err, { episodeId });
      setProblem(sceneErrorText(err, 'The scene could not be added. Try again.'));
    } finally {
      setAdding(false);
    }
  }

  return (
    <section className="story-scenes" aria-label="Scenes in this episode">
      <header>
        <h3>Scenes</h3>
        {scenes.length > 0 && <span>{scenes.length === 1 ? '1 scene' : `${scenes.length} scenes`}</span>}
      </header>

      {!episodeSaved ? (
        <p className="story-scenes-note">Save the story, and this episode can be told in scenes.</p>
      ) : (
        <>
          {error && !board && <p className="story-scenes-note">{error}</p>}
          {board && scenes.length === 0 && <p className="story-scenes-note">No scenes yet. Add the first, then write its script on the Scenes tab.</p>}
          {scenes.length > 0 && (
            <ol className="story-scene-list">
              {scenes.map((scene, i) => (
                <li key={scene.id}>
                  <a href={pageHref(`scenes/${encodeURIComponent(scene.id)}`)} onClick={() => log.info('scene.opened', { sceneId: scene.id, from: 'writers-room' })}>
                    <span className="story-scene-number">{i + 1}</span>
                    <span className="story-scene-text">
                      <b>{scene.title || 'Untitled scene'}</b>
                      {scene.summary && <small>{scene.summary}</small>}
                    </span>
                    <span className="story-scene-stage">
                      <StageMarks scene={scene} />
                      {nextStageWords(nextStage(scene.status))}
                    </span>
                  </a>
                </li>
              ))}
            </ol>
          )}
          <form
            className="story-scene-add"
            onSubmit={(e) => {
              e.preventDefault();
              void add();
            }}
          >
            <label>
              <span className="sr-only">Name of the new scene</span>
              <input value={title} maxLength={200} placeholder={`Scene ${scenes.length + 1}`} disabled={adding} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <button type="submit" className="btn" disabled={adding}>
              <Plus size={14} aria-hidden="true" /> Add scene
            </button>
          </form>
          {problem && (
            <p className="story-error" role="alert">
              {problem}
            </p>
          )}
        </>
      )}
    </section>
  );
}
