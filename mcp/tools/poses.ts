import { z } from 'zod';
import { POSE_PRESETS } from '../../src/core/poses';
import { clonePose, evaluatePoseAtTime } from '../../src/core/timing';
import { evaluateActorPose, shotPoseTime } from '../../src/core/playback';
import type { PoseData, ShotState } from '../../src/core/types';
import { deleteCustomPose, getCustomPose, saveCustomPose } from '../../server/sceneStore';
import { easingSchema, errorResult, jsonResult, McpToolModule, shotIdSchema } from '../registry';

export interface ScaleKeyframesOptions {
  actorId?: string;
  fromTime: number;
  toTime?: number;
  factor: number;
  anchor?: 'start' | 'end' | 'center';
  includeCameraCuts?: boolean;
  includeFx?: boolean;
}

export interface ScaleKeyframesResult {
  pivotTime: number;
  keyframesScaled: number;
  cameraCutsScaled: number;
  fxScaled: number;
}

/**
 * Time-scales keyframes (and optionally camera cuts & FX) in [fromTime, toTime] by `factor`
 * around `anchor` ('start' | 'end' | 'center'), snapped to the shot's frame grid.
 * Mutates `shot` only after validating bounds and verifying no two keys collide on the same frame.
 */
export function scaleShotKeyframes(shot: ShotState, opts: ScaleKeyframesOptions): ScaleKeyframesResult | string {
  const to = opts.toTime ?? shot.duration;
  if (to <= opts.fromTime) return 'toTime must be greater than fromTime.';
  if (opts.factor < 0.25 || opts.factor > 4) return 'factor must be between 0.25 and 4.';
  if (opts.actorId && !shot.actors.some((a) => a.character.id === opts.actorId)) {
    return `Actor "${opts.actorId}" not found.`;
  }

  const anchor = opts.anchor ?? 'start';
  const pivot = anchor === 'end' ? to : anchor === 'center' ? (opts.fromTime + to) / 2 : opts.fromTime;
  const snap = (t: number) => {
    const s = Number((Math.round(t * shot.fps) / shot.fps).toFixed(4));
    return Object.is(s, -0) ? 0 : s;
  };
  const scaleTime = (t: number) => snap(pivot + (t - pivot) * opts.factor);
  const inRange = (t: number) => t >= opts.fromTime - 1e-6 && t <= to + 1e-6;

  // Validate all affected actor tracks before mutating anything
  const staged = new Map<string, { next: typeof shot.actors[number]['keyframes']; count: number }>();
  for (const actor of shot.actors) {
    if (opts.actorId && actor.character.id !== opts.actorId) continue;
    let count = 0;
    const next = actor.keyframes.map((k) => {
      if (!inRange(k.time)) return k;
      count++;
      return { ...k, time: scaleTime(k.time) };
    });
    if (next.some((k) => k.time < -1e-6 || k.time > shot.duration + 1e-6)) {
      return `Scaling would push ${actor.character.id} keys outside 0–${shot.duration}s.`;
    }
    const times = next.map((k) => k.time).sort((a, b) => a - b);
    for (let i = 1; i < times.length; i++) {
      if (times[i] - times[i - 1] < 0.5 / shot.fps) {
        return `Scaling would stack two ${actor.character.id} keys at ${times[i].toFixed(3)}s. Use a factor closer to 1 or a smaller range.`;
      }
    }
    staged.set(actor.character.id, { next: next.sort((a, b) => a.time - b.time), count });
  }

  let keyframesScaled = 0;
  for (const actor of shot.actors) {
    const s = staged.get(actor.character.id);
    if (!s) continue;
    actor.keyframes = s.next;
    keyframesScaled += s.count;
  }

  let cameraCutsScaled = 0;
  if (opts.includeCameraCuts) {
    const minFrame = Number((1 / shot.fps).toFixed(4));
    for (const c of shot.cameraCuts) {
      const startIn = inRange(c.startTime);
      const endIn = inRange(c.endTime);
      if (startIn) c.startTime = Math.max(0, Math.min(shot.duration, scaleTime(c.startTime)));
      if (endIn) c.endTime = Math.max(0, Math.min(shot.duration, scaleTime(c.endTime)));
      if (startIn || endIn) {
        if (c.endTime <= c.startTime) c.endTime = Math.min(shot.duration, Number((c.startTime + minFrame).toFixed(4)));
        cameraCutsScaled++;
      }
    }
    shot.cameraCuts.sort((a, b) => a.startTime - b.startTime);
  }

  let fxScaled = 0;
  if (opts.includeFx) {
    const minFrame = Number((1 / shot.fps).toFixed(4));
    for (const f of shot.fxMacros) {
      if (inRange(f.startTime)) {
        f.startTime = Math.max(0, Math.min(shot.duration, scaleTime(f.startTime)));
        f.duration = Math.max(minFrame, snap(f.duration * opts.factor));
        fxScaled++;
      }
    }
    shot.fxMacros.sort((a, b) => a.startTime - b.startTime);
  }

  return { pivotTime: Number(pivot.toFixed(4)), keyframesScaled, cameraCutsScaled, fxScaled };
}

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
        const brief = (k?: (typeof actor.keyframes)[number]) =>
          k ? { id: k.id, time: k.time, label: k.label, easing: k.easing, ...(k.cadence !== undefined ? { cadence: k.cadence } : {}) } : null;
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
      'scale_keyframes',
      {
        title: 'Time-Scale Keyframes',
        description:
          'Tighten or stretch all keyframes in [fromTime, toTime] by `factor` (0.25..4) around an anchor ("start", "end", or "center"), snapped to the frame grid. Optionally scales camera cuts and FX in the same range so an entire fight exchange can be retimed (e.g. 0.85x) in one call.',
        inputSchema: {
          shotId: shotIdSchema,
          actorId: z.string().min(1).optional().describe('Only this actor (default: all actors)'),
          fromTime: z.number().min(0),
          toTime: z.number().min(0).optional().describe('Default: end of shot'),
          factor: z.number().min(0.25).max(4).describe('Time scale multiplier (< 1 speeds up / tightens, > 1 slows down / stretches)'),
          anchor: z.enum(['start', 'end', 'center']).default('start').describe('Pivot timestamp that stays fixed during scaling'),
          includeCameraCuts: z.boolean().default(false),
          includeFx: z.boolean().default(false),
        },
      },
      async (args) => {
        const shot = ctx.db.loadShot(args.shotId);
        if (!shot) return errorResult(`Shot "${args.shotId}" not found.`);
        const res = scaleShotKeyframes(shot, {
          actorId: args.actorId,
          fromTime: args.fromTime,
          toTime: args.toTime,
          factor: args.factor,
          anchor: args.anchor,
          includeCameraCuts: args.includeCameraCuts,
          includeFx: args.includeFx,
        });
        if (typeof res === 'string') return errorResult(res);
        ctx.db.saveShot(args.shotId, shot);
        return jsonResult({
          ok: true,
          shotId: args.shotId,
          factor: args.factor,
          anchor: args.anchor,
          ...res,
        });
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
