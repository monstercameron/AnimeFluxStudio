import React from 'react';
import { formatTimecode, Playhead, useFrameValue } from './playhead';
import { ActView, CutView } from './shotModel';

interface ActListProps {
  acts: ActView[];
  cuts: CutView[];
  fps: number;
  playhead: Playhead;
  onSeek: (time: number) => void;
}

/**
 * The acts as a list to tap, for windows too narrow for the timesheet to name them. It fills the
 * room under the controls on a phone.
 */
export const ActList: React.FC<ActListProps> = ({ acts, cuts, fps, playhead, onSeek }) => {
  const current = useFrameValue(
    playhead,
    (t) => acts.findIndex((a) => t >= a.start && t < a.end),
    (v) => v
  );
  if (acts.length === 0) return null;
  return (
    <nav className="act-list" aria-label="Acts">
      <ol>
        {acts.map((act, i) => {
          const cutCount = cuts.filter((c) => c.start >= act.start - 1e-3 && c.start < act.end - 1e-3).length;
          return (
            <li key={`${act.number}-${act.start}`}>
              <button aria-current={i === current ? 'true' : undefined} onClick={() => onSeek(act.start)}>
                <b>Act {act.number}</b>
                <span>{act.title}</span>
                <small>
                  {formatTimecode(act.start, fps)}
                  {cutCount > 0 ? `, ${cutCount} ${cutCount === 1 ? 'cut' : 'cuts'}` : ''}
                </small>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
};
