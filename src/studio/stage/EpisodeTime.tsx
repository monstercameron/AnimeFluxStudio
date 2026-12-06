import React from 'react';
import type { EpisodeRun } from '../scenes/storyOrder';
import { Playhead, useFrameValue } from './playhead';

/** Minutes and seconds, e.g. 1:42. */
const clock = (s: number) => {
  const whole = Math.max(0, Math.floor(s + 1e-6));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

interface EpisodeTimeProps {
  run: EpisodeRun;
  playhead: Playhead;
  /** The shot on screen's own length, which may be newer than the story's copy of it. */
  duration: number;
}

/** Where the picture is in the whole episode, under the scene's title: "Episode 1 · 1:42 / 5:03". */
export const EpisodeTime: React.FC<EpisodeTimeProps> = ({ run, playhead, duration }) => {
  const second = useFrameValue(
    playhead,
    (t) => Math.floor(run.start + t),
    (v) => v
  );
  const total = run.total - run.shots[run.index].duration + duration;
  return (
    <p className="episode-time">
      Episode {run.number} · {clock(second)} / {clock(total)}
    </p>
  );
};
