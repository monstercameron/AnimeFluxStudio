import React from 'react';
import { Check } from 'lucide-react';
import { nextStage, STAGES, type SceneStatus, type StageKey, type StageState } from '../../core/scenes';

/** The state of one stage in the person's words. */
export function stageWord(state: StageState): string {
  switch (state.progress) {
    case 'done':
      return 'Done';
    case 'started':
      return state.total > 1 ? `${state.done} of ${state.total}` : 'Started';
    case 'not-needed':
      return 'Not needed';
    default:
      return 'Not started';
  }
}

/** How full a stage's bar is: all of it when done, the share finished while it is under way. */
function fillOf(state: StageState): number {
  if (state.progress === 'done') return 100;
  if (state.progress !== 'started') return 0;
  return state.total > 0 ? Math.max(14, Math.min(92, (state.done / state.total) * 100)) : 50;
}

interface StageStripProps {
  status: SceneStatus;
  /** Stages that just changed (as "sceneId:stage"), which glow for a moment. */
  changed?: ReadonlySet<string>;
  sceneId?: string;
  /** 'row' is the compact strip on the board; 'full' is the cards with their notes on a scene. */
  variant?: 'row' | 'full';
}

/**
 * The six stages a scene goes through, as bars that fill as the work is done. Nothing here is
 * ticked by hand: every bar is worked out from what exists.
 */
export const StageStrip: React.FC<StageStripProps> = ({ status, changed, sceneId = '', variant = 'row' }) => (
  <ol className={`step-strip step-strip-${variant}`} aria-label="Progress">
    {STAGES.map((stage) => {
      const state = status[stage.key];
      const word = stageWord(state);
      const tip = `${stage.label}: ${state.note || word}`;
      return (
        <li
          key={stage.key}
          className="step"
          data-stage={stage.key}
          data-progress={state.progress}
          data-changed={changed?.has(`${sceneId}:${stage.key}`) ? 'true' : undefined}
          data-tip={variant === 'row' ? tip : undefined}
          style={{ '--fill': `${fillOf(state)}%` } as React.CSSProperties}
        >
          <i className="step-bar" aria-hidden="true" />
          <span className="step-label">{stage.label}</span>
          {variant === 'full' && (
            <>
              <span className="step-word">{stageWord(state)}</span>
              <span className="step-note">{state.note || stage.hint}</span>
            </>
          )}
          {variant === 'row' && <span className="scenes-sr">{`, ${word}`}</span>}
        </li>
      );
    })}
  </ol>
);

/** "Next: Voice", or that the scene is finished. */
export const NextStage: React.FC<{ status: SceneStatus }> = ({ status }) => {
  const key: StageKey | null = nextStage(status);
  if (!key) {
    return (
      <span className="scene-next" data-done="true">
        <Check size={14} aria-hidden="true" /> Finished
      </span>
    );
  }
  const stage = STAGES.find((s) => s.key === key)!;
  return (
    <span className="scene-next" data-tip={stage.hint}>
      Next: <b>{stage.label}</b>
    </span>
  );
};
