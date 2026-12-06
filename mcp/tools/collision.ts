import { z } from 'zod';
import { resolveEnvironment } from '../../src/core/environments';
import { evaluateActorPose, shotPoseTime } from '../../src/core/playback';
import { clonePose } from '../../src/core/timing';
import type { ShotState } from '../../src/core/types';
import { AnimeDummyRig } from '../../src/renderer/AnimeDummyRig';
import {
  applyTrackOffset,
  bakeCollisionTrack,
  buildPropColliders,
  CollisionContact,
  CollisionTrack,
  detectContacts,
  fixSelfCollisions,
  sampleCollisionTrack,
} from '../../src/renderer/collision';
import { applyFooting, bakeFootingTrack, sampleFootingTrack, type FootingTrack } from '../../src/renderer/footing';
import { errorResult, jsonResult, McpToolModule, shotIdSchema } from '../registry';

interface Interval {
  kind: string;
  between: string;
  from: number;
  to: number;
  maxDepthM: number;
  atTime: number;
}

function contactKey(c: CollisionContact): string {
  const other = c.propId ? `prop:${c.propId}` : c.kind === 'ground' ? 'ground' : `${c.otherActorId}.${c.otherPart}`;
  return `${c.kind}|${c.actorId}.${c.part} x ${other}`;
}

function rigsFor(shot: ShotState): Map<string, AnimeDummyRig> {
  return new Map(shot.actors.map((a) => [a.character.id, new AnimeDummyRig(a.character)]));
}

/**
 * Samples the shot and groups contacts into time intervals per part pair.
 * view "playback": what the Studio shows (hitstops, playback mode and, in resolve mode, the baked
 * collision corrections). view "authored": the raw keyframed poses.
 */
function scan(
  shot: ShotState,
  opts: { from: number; to: number; hz: number; view: 'playback' | 'authored'; includeSelf: boolean; minDepth: number }
) {
  const rigs = rigsFor(shot);
  const props = buildPropColliders(resolveEnvironment(shot).stageProps);
  let track: CollisionTrack | null = null;
  if (opts.view === 'playback' && (shot.collisionMode ?? 'resolve') === 'resolve') track = bakeCollisionTrack(shot, rigs);
  // Playback also plants feet (footing), as the Studio does
  const footing: FootingTrack | null = opts.view === 'playback' ? bakeFootingTrack(shot, track) : null;
  const open = new Map<string, Interval>();
  const done: Interval[] = [];
  const framesWith: Record<string, number> = {};
  const step = 1 / opts.hz;
  let frames = 0;
  for (let t = opts.from; t <= opts.to + 1e-9; t += step) {
    frames++;
    const poseTime = opts.view === 'playback' ? shotPoseTime(shot, t) : t;
    const actors = shot.actors.map((a) => {
      const id = a.character.id;
      let pose = opts.view === 'playback' ? evaluateActorPose(shot, a, poseTime) : evaluateActorPose({ ...shot, playbackMode: 'smooth' }, a, t);
      if (track) pose = applyTrackOffset(pose, sampleCollisionTrack(track, id, poseTime));
      if (footing) pose = applyFooting(pose, sampleFootingTrack(footing, id, poseTime));
      const rig = rigs.get(id)!;
      rig.applyPose(pose, shot.respectAnatomy);
      return { id, rig };
    });
    const contacts = detectContacts(actors, props, { includeSelf: opts.includeSelf, minDepth: opts.minDepth });
    const seenKinds = new Set<string>();
    const seenKeys = new Set<string>();
    for (const c of contacts) {
      if (!seenKinds.has(c.kind)) {
        seenKinds.add(c.kind);
        framesWith[c.kind] = (framesWith[c.kind] ?? 0) + 1;
      }
      const key = contactKey(c);
      if (seenKeys.has(key)) {
        const iv = open.get(key)!;
        if (c.depth > iv.maxDepthM) {
          iv.maxDepthM = c.depth;
          iv.atTime = t;
        }
        continue;
      }
      seenKeys.add(key);
      const iv = open.get(key);
      if (iv) {
        iv.to = t;
        if (c.depth > iv.maxDepthM) {
          iv.maxDepthM = c.depth;
          iv.atTime = t;
        }
      } else {
        const [kind, between] = key.split('|');
        open.set(key, { kind, between, from: t, to: t, maxDepthM: c.depth, atTime: t });
      }
    }
    for (const [key, iv] of open) {
      if (!seenKeys.has(key)) {
        done.push(iv);
        open.delete(key);
      }
    }
  }
  done.push(...open.values());
  const round = (v: number) => Number(v.toFixed(3));
  const intervals = done
    .sort((a, b) => b.maxDepthM - a.maxDepthM)
    .map((iv) => ({ ...iv, from: round(iv.from), to: round(iv.to), atTime: round(iv.atTime), maxDepthM: round(iv.maxDepthM) }));
  return { frames, framesWithContact: framesWith, intervals };
}

const KIND_NOTES = {
  body: 'two characters interpenetrating',
  blade: 'a blade inside the other character',
  clash: 'blades touching (usually intended: a parry or bind)',
  self: "a limb or the character's own blade inside its own body",
  ground: 'a body part below the ground',
  prop: 'a body part inside a stage prop',
};

export const collisionModule: McpToolModule = {
  name: 'collision',
  description: 'Collision detection and resolution between characters, blades, stage props and the ground',
  register(server, ctx) {
    server.registerTool(
      'check_collisions',
      {
        title: 'Check Collisions',
        description:
          'Scan a shot for mesh overlaps: character vs character (body, blade-into-body), blade clashes, self-intersections, stage props and the ground. Returns time intervals per part pair, deepest first. view "playback" checks what the Studio shows (incl. automatic collision resolution); view "authored" checks the raw keyframed poses, i.e. what resolve_collisions would fix.',
        inputSchema: {
          shotId: shotIdSchema,
          fromTime: z.number().min(0).default(0),
          toTime: z.number().min(0).optional().describe('Default: end of shot'),
          view: z.enum(['playback', 'authored']).default('playback'),
          sampleHz: z.number().int().min(5).max(60).default(30),
          includeSelf: z.boolean().default(true),
          minDepthM: z.number().min(0).default(0.01).describe('Ignore overlaps shallower than this (meters)'),
          limit: z.number().int().min(1).max(200).default(40),
        },
      },
      async (args) => {
        const shot = ctx.db.loadShot(args.shotId);
        if (!shot) return errorResult(`Shot "${args.shotId}" not found.`);
        const to = Math.min(shot.duration, args.toTime ?? shot.duration);
        const res = scan(shot, { from: args.fromTime, to, hz: args.sampleHz, view: args.view, includeSelf: args.includeSelf, minDepth: args.minDepthM });
        return jsonResult({
          shotId: args.shotId,
          view: args.view,
          collisionMode: shot.collisionMode ?? 'resolve',
          range: [args.fromTime, to],
          framesSampled: res.frames,
          framesWithContact: res.framesWithContact,
          kinds: KIND_NOTES,
          intervalCount: res.intervals.length,
          intervals: res.intervals.slice(0, args.limit),
        });
      }
    );

    server.registerTool(
      'resolve_collisions',
      {
        title: 'Resolve Collisions into Keyframes',
        description:
          'Fix overlaps in the authored animation by editing keyframes: moves character roots apart (bodies and blades into bodies), out of stage props and up out of the ground, using the same smoothed solver as playback, and nudges arms/legs that pass through their own body (within anatomical limits). Blade clashes are left alone. Recorded in undo history; a backup is taken first.',
        inputSchema: {
          shotId: shotIdSchema,
          actorId: z.string().min(1).optional().describe('Only edit this actor (default: all)'),
          fromTime: z.number().min(0).default(0),
          toTime: z.number().min(0).optional(),
          roots: z.boolean().default(true).describe('Move roots for body/blade, prop and ground contacts'),
          selfIntersections: z.boolean().default(true).describe('Adjust limbs that pass through their own body'),
        },
      },
      async (args) => {
        const shot = ctx.db.loadShot(args.shotId);
        if (!shot) return errorResult(`Shot "${args.shotId}" not found.`);
        if (args.actorId && !shot.actors.some((a) => a.character.id === args.actorId)) {
          return errorResult(`Actor "${args.actorId}" not found.`);
        }
        const to = Math.min(shot.duration, args.toTime ?? shot.duration);
        const inRange = (t: number) => t >= args.fromTime - 1e-6 && t <= to + 1e-6;
        const scanOpts = { from: args.fromTime, to, hz: 30, view: 'authored' as const, includeSelf: true, minDepth: 0.01 };
        const before = scan(shot, scanOpts);

        const rigs = rigsFor(shot);
        const track = args.roots ? bakeCollisionTrack(shot, rigs) : null;
        let rootsMoved = 0;
        let maxRootMoveM = 0;
        let limbsFixed = 0;
        for (const actor of shot.actors) {
          const id = actor.character.id;
          if (args.actorId && id !== args.actorId) continue;
          const rig = rigs.get(id)!;
          for (const kf of actor.keyframes) {
            if (!inRange(kf.time)) continue;
            let pose = clonePose(kf.pose);
            if (track) {
              const off = sampleCollisionTrack(track, id, kf.time);
              const m = Math.hypot(off[0], off[1], off[2]);
              if (m > 0.002) {
                pose = applyTrackOffset(pose, off);
                pose.rootPos = pose.rootPos.map((v) => Number(v.toFixed(4))) as typeof pose.rootPos;
                rootsMoved++;
                maxRootMoveM = Math.max(maxRootMoveM, m);
              }
            }
            if (args.selfIntersections) {
              const fix = fixSelfCollisions(rig, id, pose, shot.respectAnatomy);
              if (fix.before > 0 && fix.after < fix.before) {
                pose = fix.pose;
                for (const b of fix.adjusted) pose.bones[b] = pose.bones[b].map((v) => Number(v.toFixed(2))) as typeof pose.bones[typeof b];
                limbsFixed++;
              }
            }
            kf.pose = pose;
          }
        }
        ctx.db.saveShot(args.shotId, shot);
        const after = scan(shot, scanOpts);
        return jsonResult({
          ok: true,
          shotId: args.shotId,
          keyframesWithRootMoved: rootsMoved,
          maxRootMoveM: Number(maxRootMoveM.toFixed(3)),
          keyframesWithLimbFix: limbsFixed,
          authoredContactFrames: { before: before.framesWithContact, after: after.framesWithContact },
          remainingDeepest: after.intervals.slice(0, 10),
          note: 'Remaining in-between overlaps are still handled at playback when collisionMode is "resolve". Use undo to revert.',
        });
      }
    );
  },
};
