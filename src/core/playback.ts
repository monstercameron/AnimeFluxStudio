import { hitstopPoseTime } from './fxMacros';
import { evaluatePoseAtTime, quantizeAnimeTime } from './timing';
import type { ActorTrack, PoseData, ShotState } from './types';

/**
 * One place that decides which pose time a playhead time shows, so the viewport, collision
 * baking and MCP readouts all agree.
 */

export function isStepped(shot: Pick<ShotState, 'playbackMode'>): boolean {
  return shot.playbackMode === 'stepped';
}

/** Playhead time snapped to the drawing grid in stepped mode, unchanged in smooth mode. */
export function shotFrameTime(shot: ShotState, timeSec: number): number {
  return isStepped(shot) ? quantizeAnimeTime(timeSec, shot.fps, shot.cadence) : Math.max(0, timeSec);
}

/** Time the poses are evaluated at, after hitstop freezes / catch-up. */
export function shotPoseTime(shot: ShotState, timeSec: number): number {
  const t = shotFrameTime(shot, timeSec);
  return hitstopPoseTime(shot.fxMacros, t) ?? t;
}

export function evaluateActorPose(shot: ShotState, actor: ActorTrack, poseTime: number): PoseData {
  return evaluatePoseAtTime(actor.keyframes, poseTime, shot.fps, shot.cadence, isStepped(shot));
}
