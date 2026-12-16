import { hitstopPoseTime } from './fxMacros';
import { evaluatePoseAtTime, quantizeAnimeTime } from './timing';
import type { ActorTrack, AnimeCadence, PoseData, ShotState } from './types';

/**
 * One place that decides which pose time a playhead time shows, so the viewport, collision
 * baking and MCP readouts all agree.
 */

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const r = x % y;
    x = y;
    y = r;
  }
  return Math.max(1, x);
}

/**
 * Finest stepping cadence needed across the shot and any per-beat keyframe overrides,
 * so finer sakuga beats (e.g. on 1s inside an on-2s shot) are not prematurely coarsened.
 */
export function effectiveShotCadence(shot: Pick<ShotState, 'cadence' | 'actors'>): AnimeCadence {
  let c: number = shot.cadence;
  for (const actor of shot.actors) {
    for (const kf of actor.keyframes) {
      if (kf.cadence !== undefined) {
        c = gcd(c, kf.cadence);
        if (c === 1) return 1;
      }
    }
  }
  return c as AnimeCadence;
}

export function isStepped(shot: Pick<ShotState, 'playbackMode'>): boolean {
  return shot.playbackMode === 'stepped';
}

/** Playhead time snapped to the drawing grid in stepped mode, unchanged in smooth mode. */
export function shotFrameTime(shot: ShotState, timeSec: number): number {
  return isStepped(shot) ? quantizeAnimeTime(timeSec, shot.fps, effectiveShotCadence(shot)) : Math.max(0, timeSec);
}

/** Time the poses are evaluated at, after hitstop freezes / catch-up. */
export function shotPoseTime(shot: ShotState, timeSec: number): number {
  const t = shotFrameTime(shot, timeSec);
  return hitstopPoseTime(shot.fxMacros, t) ?? t;
}

export function evaluateActorPose(shot: ShotState, actor: ActorTrack, poseTime: number): PoseData {
  return evaluatePoseAtTime(actor.keyframes, poseTime, shot.fps, shot.cadence, isStepped(shot));
}
