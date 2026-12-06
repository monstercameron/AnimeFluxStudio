import { z } from 'zod';
import { POSE_PRESETS } from '../../src/core/poses';
import { clonePose, evaluatePoseAtTime } from '../../src/core/timing';
import { evaluateActorPose, shotPoseTime } from '../../src/core/playback';
import type { PoseData } from '../../src/core/types';
import { deleteCustomPose, getCustomPose, saveCustomPose } from '../../server/sceneStore';
import { easingSchema, errorResult, jsonResult, McpToolModule, shotIdSchema } from '../registry';

export const posesModule: McpToolModule = {
  name: 'poses',
  description: 'Custom pose library, pose readout, keyframe copy and retiming',
  register(server, ctx) {
    server.registerTool(
      'save_pose_preset',
      {
        title: 'Save Pose Preset',
        description:
          'Save an actor\'s pose (from a keyframe, or the pose at a time) as a reusable named preset. It can then be used as posePresetId in set_keyframe. By default the facing is normalized (whole 90-degree turns removed) and the root is kept only as height, so the preset works for any actor and position.',
        inputSchema: {
          id: z.string().regex(/^[a-z0-9_]+$/, 'lowercase letters, digits and underscores').describe('Preset id, e.g. "kuro_victory_pose"'),
          name: z.string().min(1),
          category: z.string().min(1).default('Custom'),
          shotId: shotIdSchema,
          actorId: z.string().min(1),
          keyframeId: z.string().min(1).optional(),
          time: z.number().min(0).optional(),
          normalizeFacing: z.boolean().default(true),
          overwrite: z.boolean().default(false),
        },
      },
      async (args) => {
        if (POSE_PRESETS.some((p) => p.id === args.id)) return errorResult(`"${args.id}" is a built-in preset id. Choose another id.`);
        if (!args.overwrite && getCustomPose(ctx.db.raw, args.id)) {
          return errorResult(`Custom preset "${args.id}" exists. Pass overwrite: true to replace it.`);
        }
        const shot = ctx.db.loadShot(args.shotId);
        if (!shot) return errorResult(`Shot "${args.shotId}" not found.`);
        const actor = shot.actors.find((a) => a.character.id === args.actorId);
        if (!actor) return errorResult(`Actor "${args.actorId}" not found.`);
        let pose: PoseData;
        if (args.keyframeId) {
          const kf = actor.keyframes.find((k) => k.id === args.keyframeId);
          if (!kf) return errorResult(`Keyframe "${args.keyframeId}" not found.`);
          pose = clonePose(kf.pose);
        } else if (args.time !== undefined) {
          pose = evaluatePoseAtTime(actor.keyframes, args.time, shot.fps, shot.cadence);
        } else {
          return errorResult('Pass keyframeId or time.');
        }
        if (args.normalizeFacing) {
          pose.bones.hips[1] -= Math.round(pose.bones.hips[1] / 90) * 90;
          pose.rootPos = [0, pose.rootPos[1], 0];
        }
        saveCustomPose(ctx.db.raw, { id: args.id, name: args.name, category: args.category, pose });
        return jsonResult({ ok: true, id: args.id, name: args.name, category: args.category, pose });
      }
    );

    server.registerTool(
      'delete_pose_preset',
      {
        title: 'Delete Custom Pose Preset',
        description: 'Delete a custom pose preset (built-in presets cannot be deleted). Keyframes already using it are not affected.',
        inputSchema: { id: z.string().min(1) },
      },
      async ({ id }) => {
        if (POSE_PRESETS.some((p) => p.id === id)) return errorResult('Built-in presets cannot be deleted.');
        return deleteCustomPose(ctx.db.raw, id)
          ? jsonResult({ ok: true, deleted: id })
          : errorResult(`Custom preset "${id}" not found.`);
      }
    );

    server.registerTool(
      'get_pose_at_time',
      {
        title: 'Get Pose at Time',
        description:
          'The interpolated pose (root + all bone rotations) an actor has at a time as the Studio plays it (smooth or stepped playback, hitstop freezes), plus the keyframes either side.',
        inputSchema: { shotId: shotIdSchema, actorId: z.string().min(1), time: z.number().min(0) },
      },
      async ({ shotId, actorId, time }) => {
        const shot = ctx.db.loadShot(shotId);
        if (!shot) return errorResult(`Shot "${shotId}" not found.`);
        const actor = shot.actors.find((a) => a.character.id === actorId);
        if (!actor) return errorResult(`Actor "${actorId}" not found.`);
        const poseTime = shotPoseTime(shot, time);
        const pose = evaluateActorPose(shot, actor, poseTime);
        const prev = [...actor.keyframes].reverse().find((k) => k.time <= time);
        const next = actor.keyframes.find((k) => k.time > time);
        const brief = (k?: (typeof actor.keyframes)[number]) => (k ? { id: k.id, time: k.time, label: k.label, easing: k.easing } : null);
        return jsonResult({
          shotId,
          actorId,
          time,
          poseTime,
          playbackMode: shot.playbackMode ?? 'smooth',
          pose,
          previousKeyframe: brief(prev),
          nextKeyframe: brief(next),
          note: 'Authored pose; at playback, collision resolution may add a small root offset (see check_collisions).',
        });
      }
    );

    server.registerTool(
      'copy_keyframe',
      {
        title: 'Copy Keyframe',
        description:
          'Duplicate a keyframe to another time (and optionally another actor), e.g. to make a hold or reuse a pose. Fails if the destination already has a key at that time unless replace is true.',
        inputSchema: {
          shotId: shotIdSchema,
          actorId: z.string().min(1),
          keyframeId: z.string().min(1),
          toTime: z.number().min(0),
          toActorId: z.string().min(1).optional(),
          label: z.string().min(1).optional(),
          keepRootPosition: z.boolean().default(true).describe('false keeps the destination actor at its own position at that time'),
          replace: z.boolean().default(false),
        },
      },
      async (args) => {
        const shot = ctx.db.loadShot(args.shotId);
        if (!shot) return errorResult(`Shot "${args.shotId}" not found.`);
        const src = shot.actors.find((a) => a.character.id === args.actorId);
        const dst = shot.actors.find((a) => a.character.id === (args.toActorId ?? args.actorId));
        if (!src || !dst) return errorResult('Source or destination actor not found.');
        const kf = src.keyframes.find((k) => k.id === args.keyframeId);
        if (!kf) return errorResult(`Keyframe "${args.keyframeId}" not found.`);
        const toTime = Math.round(args.toTime * shot.fps) / shot.fps;
        const clashIdx = dst.keyframes.findIndex((k) => Math.abs(k.time - toTime) < 0.5 / shot.fps);
        if (clashIdx >= 0 && !args.replace) {
          return errorResult(`"${dst.keyframes[clashIdx].id}" already sits at ${toTime.toFixed(3)}s. Pass replace: true.`);
        }
        const pose = clonePose(kf.pose);
        if (!args.keepRootPosition) {
          pose.rootPos = evaluatePoseAtTime(dst.keyframes, toTime, shot.fps, shot.cadence).rootPos;
        }
        const copy = { ...kf, id: `${dst.character.id}-kf-${Date.now()}`, time: Number(toTime.toFixed(4)), label: args.label ?? kf.label, pose };
        if (clashIdx >= 0) dst.keyframes.splice(clashIdx, 1);
        dst.keyframes.push(copy);
        dst.keyframes.sort((a, b) => a.time - b.time);
        ctx.db.saveShot(args.shotId, shot);
        return jsonResult({ ok: true, keyframe: { id: copy.id, time: copy.time, label: copy.label, actorId: dst.character.id } });
      }
    );

    server.registerTool(
      'shift_keyframes',
      {
        title: 'Shift / Retime Keyframes',
        description:
          'Move every keyframe in [fromTime, toTime] by deltaSec (negative = earlier), snapped to the frame grid. Use it to tighten or loosen timing. Optionally moves camera cuts and FX in the same range so everything stays in sync. Refuses moves that would land on another key.',
        inputSchema: {
          shotId: shotIdSchema,
          actorId: z.string().min(1).optional().describe('Only this actor (default: all actors)'),
          fromTime: z.number().min(0),
          toTime: z.number().min(0).optional().describe('Default: end of shot'),
          deltaSec: z.number(),
          includeCameraCuts: z.boolean().default(false),
          includeFx: z.boolean().default(false),
        },
      },
      async (args) => {
        const shot = ctx.db.loadShot(args.shotId);
        if (!shot) return errorResult(`Shot "${args.shotId}" not found.`);
        const to = args.toTime ?? shot.duration;
        const snap = (t: number) => Math.round(t * shot.fps) / shot.fps;
        const inRange = (t: number) => t >= args.fromTime - 1e-6 && t <= to + 1e-6;
        let moved = 0;
        for (const actor of shot.actors) {
          if (args.actorId && actor.character.id !== args.actorId) continue;
          const next = actor.keyframes.map((k) => (inRange(k.time) ? { ...k, time: Number(snap(k.time + args.deltaSec).toFixed(4)) } : k));
          if (next.some((k) => k.time < 0 || k.time > shot.duration + 1e-6)) {
            return errorResult(`Shift would push ${actor.character.id} keys outside 0–${shot.duration}s.`);
          }
          const times = next.map((k) => k.time).sort((a, b) => a - b);
          for (let i = 1; i < times.length; i++) {
            if (times[i] - times[i - 1] < 0.5 / shot.fps) {
              return errorResult(`Shift would stack two ${actor.character.id} keys at ${times[i].toFixed(3)}s. Use a smaller range or delta.`);
            }
          }
          moved += actor.keyframes.filter((k) => inRange(k.time)).length;
          actor.keyframes = next.sort((a, b) => a.time - b.time);
        }
        let cutsMoved = 0;
        if (args.includeCameraCuts) {
          for (const c of shot.cameraCuts) {
            if (inRange(c.startTime)) {
              c.startTime = Math.max(0, snap(c.startTime + args.deltaSec));
              cutsMoved++;
            }
            if (inRange(c.endTime)) c.endTime = Math.min(shot.duration, snap(c.endTime + args.deltaSec));
          }
          shot.cameraCuts.sort((a, b) => a.startTime - b.startTime);
        }
        let fxMoved = 0;
        if (args.includeFx) {
          for (const f of shot.fxMacros) {
            if (inRange(f.startTime)) {
              f.startTime = Math.max(0, snap(f.startTime + args.deltaSec));
              fxMoved++;
            }
          }
          shot.fxMacros.sort((a, b) => a.startTime - b.startTime);
        }
        ctx.db.saveShot(args.shotId, shot);
        return jsonResult({ ok: true, keyframesMoved: moved, cameraCutsMoved: cutsMoved, fxMoved });
      }
    );

    server.registerTool(
      'set_easing_range',
      {
        title: 'Set Easing on a Range of Keyframes',
        description:
          'Change the easing of every keyframe in [fromTime, toTime] (optionally only one actor, optionally only keys that currently use fromEasing). Use it to smooth out choppy motion: "easeInOut" is a continuous spline that flows through in-between keys; "hold" makes stepped pops; "easeIn" accelerates into a strike; "snapOut" recoils out of a contact.',
        inputSchema: {
          shotId: shotIdSchema,
          actorId: z.string().min(1).optional(),
          fromTime: z.number().min(0).default(0),
          toTime: z.number().min(0).optional(),
          fromEasing: easingSchema.optional().describe('Only change keys that use this easing'),
          easing: easingSchema,
        },
      },
      async (args) => {
        const shot = ctx.db.loadShot(args.shotId);
        if (!shot) return errorResult(`Shot "${args.shotId}" not found.`);
        const to = args.toTime ?? shot.duration;
        let changed = 0;
        for (const actor of shot.actors) {
          if (args.actorId && actor.character.id !== args.actorId) continue;
          for (const k of actor.keyframes) {
            if (k.time < args.fromTime - 1e-6 || k.time > to + 1e-6) continue;
            if (args.fromEasing && k.easing !== args.fromEasing) continue;
            if (k.easing === args.easing) continue;
            k.easing = args.easing;
            changed++;
          }
        }
        if (changed > 0) ctx.db.saveShot(args.shotId, shot);
        return jsonResult({ ok: true, keyframesChanged: changed, easing: args.easing });
      }
    );
  },
};
