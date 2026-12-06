import { z } from 'zod';
import { clampPoseToHumanLimits } from '../../src/core/anatomy';
import { clonePose, evaluatePoseAtTime } from '../../src/core/timing';
import type { ActorTrack, Keyframe, PoseData, ShotState, Vec3 } from '../../src/core/types';
import { HeadlessRig, LIMB_LABELS, LimbId } from '../../src/renderer/ikSolver';
import { easingSchema, errorResult, jsonResult, limbSchema, McpToolModule, shotIdSchema, vec3Schema } from '../registry';

interface Located {
  shot: ShotState;
  actor: ActorTrack;
  keyframe: Keyframe | null; // existing key to edit, or null to create one at `time`
  time: number;
  basePose: PoseData;
}

/** Finds the pose to edit: an explicit keyframe, a key within half a frame of `time`, or the evaluated pose at `time`. */
function locate(
  shot: ShotState,
  actorId: string,
  time: number | undefined,
  keyframeId: string | undefined
): Located | string {
  const actor = shot.actors.find((a) => a.character.id === actorId);
  if (!actor) return `Actor "${actorId}" not found.`;
  if (keyframeId) {
    const kf = actor.keyframes.find((k) => k.id === keyframeId);
    if (!kf) return `Keyframe "${keyframeId}" not found on "${actorId}".`;
    return { shot, actor, keyframe: kf, time: kf.time, basePose: clonePose(kf.pose) };
  }
  if (time === undefined) return 'Pass either time or keyframeId.';
  const frame = 1 / shot.fps;
  const snapped = Math.round(time * shot.fps) / shot.fps;
  const near = actor.keyframes.find((k) => Math.abs(k.time - snapped) < frame / 2);
  if (near) return { shot, actor, keyframe: near, time: near.time, basePose: clonePose(near.pose) };
  return {
    shot,
    actor,
    keyframe: null,
    time: snapped,
    basePose: evaluatePoseAtTime(actor.keyframes, snapped, shot.fps, shot.cadence),
  };
}

function writePose(loc: Located, pose: PoseData, label: string | undefined, easing: Keyframe['easing'] | undefined): Keyframe {
  const finalPose = loc.shot.respectAnatomy ? clampPoseToHumanLimits(pose) : pose;
  if (loc.keyframe) {
    loc.keyframe.pose = finalPose;
    if (label) loc.keyframe.label = label;
    if (easing) loc.keyframe.easing = easing;
    return loc.keyframe;
  }
  const kf: Keyframe = {
    id: `${loc.actor.character.id}-kf-${Date.now()}`,
    time: Number(loc.time.toFixed(4)),
    label: label ?? `IK @ ${loc.time.toFixed(2)}s`,
    easing: easing ?? 'snapOut',
    pose: finalPose,
  };
  loc.actor.keyframes.push(kf);
  loc.actor.keyframes.sort((a, b) => a.time - b.time);
  return kf;
}

const targetSpaceSchema = z
  .enum(['world', 'actor'])
  .default('world')
  .describe(
    '"world": absolute meters. "actor": x = actor\'s left, y = height above ground, z = forward, relative to the hips position and facing.'
  );

export const ikModule: McpToolModule = {
  name: 'ik',
  description: 'Forward-kinematics readout and limb inverse kinematics (hands, feet) on the real rig',
  register(server, ctx) {
    server.registerTool(
      'get_joint_positions',
      {
        title: 'Get Joint Positions (FK)',
        description:
          'World positions (meters) of every joint, both hand grips and both foot soles for an actor at a time, plus limb reach. Use this to plan IK targets and check contact (feet at y = 0, blade hands meeting).',
        inputSchema: {
          shotId: shotIdSchema,
          actorId: z.string().min(1),
          time: z.number().min(0),
        },
      },
      async ({ shotId, actorId, time }) => {
        const shot = ctx.db.loadShot(shotId);
        if (!shot) return errorResult(`Shot "${shotId}" not found.`);
        const actor = shot.actors.find((a) => a.character.id === actorId);
        if (!actor) return errorResult(`Actor "${actorId}" not found.`);
        let pose = evaluatePoseAtTime(actor.keyframes, time, shot.fps, shot.cadence);
        if (shot.respectAnatomy) pose = clampPoseToHumanLimits(pose);
        const rig = new HeadlessRig(actor.character);
        return jsonResult({ shotId, actorId, time, rootPos: pose.rootPos, effectorLabels: LIMB_LABELS, ...rig.report(pose) });
      }
    );

    server.registerTool(
      'solve_limb_ik',
      {
        title: 'Solve Limb IK',
        description:
          'Move one hand or foot to a target point by solving that limb\'s upper bone and elbow/knee, within anatomical limits. Edits the keyframe at `time` (or `keyframeId`); if none exists there, creates one from the pose at that time. Returns the remaining error and whether the target was in reach.',
        inputSchema: {
          shotId: shotIdSchema,
          actorId: z.string().min(1),
          limb: limbSchema,
          target: vec3Schema.describe('Target point for the hand grip / foot sole'),
          space: targetSpaceSchema,
          time: z.number().min(0).optional(),
          keyframeId: z.string().min(1).optional(),
          label: z.string().min(1).optional(),
          easing: easingSchema.optional(),
        },
      },
      async (args) => {
        const shot = ctx.db.loadShot(args.shotId);
        if (!shot) return errorResult(`Shot "${args.shotId}" not found.`);
        const loc = locate(shot, args.actorId, args.time, args.keyframeId);
        if (typeof loc === 'string') return errorResult(loc);
        const worldTarget: Vec3 =
          args.space === 'actor' ? HeadlessRig.actorRelativeToWorld(loc.basePose, args.target) : args.target;
        const rig = new HeadlessRig(loc.actor.character);
        const result = rig.solveLimb(loc.basePose, args.limb as LimbId, worldTarget, shot.respectAnatomy);
        const kf = writePose(loc, result.pose, args.label, args.easing);
        ctx.db.saveShot(args.shotId, shot);
        return jsonResult({
          ok: true,
          keyframeId: kf.id,
          time: kf.time,
          createdKeyframe: loc.keyframe === null,
          limb: args.limb,
          worldTarget,
          achieved: result.effector,
          errorM: result.errorM,
          reached: result.reached,
          limbReachM: result.maxReachM,
          note: result.reached
            ? undefined
            : 'Target not fully reached (out of reach or outside joint limits). Move the root (patch_root) closer and solve again.',
        });
      }
    );

    server.registerTool(
      'pose_ik',
      {
        title: 'Pose Character with Full-Body IK',
        description:
          'One-call LLM-friendly IK posing tool: move hips/facing, aim head+chest at a world point or another actor (lookAt / lookAtActorId), place rightHand/leftHand/rightFoot/leftFoot in world or actor-relative meters, snap the left hand onto the right-hand weapon hilt (gripRightProp: true), and pin both feet to the ground (plantFeet: true). Edits or creates a keyframe at `time` (or `keyframeId`).',
        inputSchema: {
          shotId: shotIdSchema,
          actorId: z.string().min(1),
          time: z.number().min(0).optional(),
          keyframeId: z.string().min(1).optional(),
          space: targetSpaceSchema,
          rootPos: vec3Schema.optional().describe('New world hips root position [x, y, z]'),
          facingDeg: z.number().min(-360).max(360).optional().describe('Hips yaw facing in degrees (0 = +Z, 90 = +X)'),
          rightHand: vec3Schema.optional().describe('Target position for right hand grip'),
          leftHand: vec3Schema.optional().describe('Target position for left hand grip (ignored if gripRightProp is true)'),
          rightFoot: vec3Schema.optional().describe('Target position for right boot sole'),
          leftFoot: vec3Schema.optional().describe('Target position for left boot sole'),
          poleHints: z
            .object({ rightArm: vec3Schema.optional(), leftArm: vec3Schema.optional(), rightLeg: vec3Schema.optional(), leftLeg: vec3Schema.optional() })
            .optional()
            .describe(
              'Where each elbow or knee should point, as a point in the same space as the targets. The elbow sets how a held blade lies: point it out to the side for a blade resting across the lap.'
            ),
          lookAt: vec3Schema.optional().describe('World-space point [x, y, z] for head + chest to look at'),
          lookAtActorId: z.string().min(1).optional().describe('Another actor ID in the shot whose head this character should look at'),
          chestLookWeight: z.number().min(0).max(0.7).default(0.35),
          gripRightProp: z.boolean().default(false).describe('Auto-solve left hand onto the secondary grip of the right-hand weapon (katana, odachi, rifle, naginata, etc.)'),
          gripOffsetM: z.number().min(-0.4).max(0.4).default(-0.1).describe('Secondary hand offset along right prop hilt in meters'),
          plantFeet: z.boolean().default(false).describe('Pin both feet to groundY (default 0) so knees bend naturally when hips crouch or lunge'),
          groundY: z.number().default(0),
          label: z.string().min(1).optional(),
          easing: easingSchema.optional(),
        },
      },
      async (args) => {
        const shot = ctx.db.loadShot(args.shotId);
        if (!shot) return errorResult(`Shot "${args.shotId}" not found.`);
        const loc = locate(shot, args.actorId, args.time, args.keyframeId);
        if (typeof loc === 'string') return errorResult(loc);

        const baseForSpace = clonePose(loc.basePose);
        if (args.rootPos) baseForSpace.rootPos = [...args.rootPos];
        if (args.facingDeg !== undefined) baseForSpace.bones.hips = [baseForSpace.bones.hips[0], args.facingDeg, baseForSpace.bones.hips[2]];

        const toWorld = (pt?: Vec3): Vec3 | undefined =>
          !pt ? undefined : args.space === 'actor' ? HeadlessRig.actorRelativeToWorld(baseForSpace, pt) : pt;

        let lookAtWorld: Vec3 | undefined = args.lookAt;
        if (!lookAtWorld && args.lookAtActorId) {
          const targetActor = shot.actors.find((a) => a.character.id === args.lookAtActorId);
          if (!targetActor) return errorResult(`lookAtActorId "${args.lookAtActorId}" not found in shot.`);
          const targetPose = evaluatePoseAtTime(targetActor.keyframes, loc.time, shot.fps, shot.cadence);
          const targetRig = new HeadlessRig(targetActor.character);
          lookAtWorld = targetRig.report(targetPose).bones.head;
        }

        const rig = new HeadlessRig(loc.actor.character);
        const solved = rig.solvePoseIK(
          loc.basePose,
          {
            rootPos: args.rootPos,
            facingDeg: args.facingDeg,
            rightHand: toWorld(args.rightHand),
            leftHand: toWorld(args.leftHand),
            rightFoot: toWorld(args.rightFoot),
            leftFoot: toWorld(args.leftFoot),
            poleHints: args.poleHints
              ? Object.fromEntries(Object.entries(args.poleHints).flatMap(([k, v]) => (v ? [[k, toWorld(v)]] : [])))
              : undefined,
            lookAt: lookAtWorld,
            chestLookWeight: args.chestLookWeight,
            gripRightProp: args.gripRightProp,
            gripOffsetM: args.gripOffsetM,
            plantFeet: args.plantFeet,
            groundY: args.groundY,
          },
          shot.respectAnatomy
        );

        const kf = writePose(loc, solved.pose, args.label, args.easing);
        ctx.db.saveShot(args.shotId, shot);
        return jsonResult({
          ok: true,
          keyframeId: kf.id,
          time: kf.time,
          createdKeyframe: loc.keyframe === null,
          lookAtWorld,
          limbs: solved.limbs,
          effectors: solved.effectors,
        });
      }
    );

    server.registerTool(
      'plant_feet',
      {
        title: 'Plant Feet on Ground',
        description:
          'Solve both legs so the boot soles sit on the ground (y = groundY) directly under where they are now. Use after moving or lowering the root so feet stop floating or sinking.',
        inputSchema: {
          shotId: shotIdSchema,
          actorId: z.string().min(1),
          time: z.number().min(0).optional(),
          keyframeId: z.string().min(1).optional(),
          groundY: z.number().default(0),
        },
      },
      async (args) => {
        const shot = ctx.db.loadShot(args.shotId);
        if (!shot) return errorResult(`Shot "${args.shotId}" not found.`);
        const loc = locate(shot, args.actorId, args.time, args.keyframeId);
        if (typeof loc === 'string') return errorResult(loc);
        const rig = new HeadlessRig(loc.actor.character);
        const before = rig.report(loc.basePose).effectors;
        let pose = loc.basePose;
        const results: Record<string, { errorM: number; reached: boolean; achieved: Vec3 }> = {};
        for (const limb of ['leftLeg', 'rightLeg'] as const) {
          const target: Vec3 = [before[limb][0], args.groundY, before[limb][2]];
          const r = rig.solveLimb(pose, limb, target, shot.respectAnatomy);
          pose = r.pose;
          results[limb] = { errorM: r.errorM, reached: r.reached, achieved: r.effector };
        }
        const kf = writePose(loc, pose, undefined, undefined);
        ctx.db.saveShot(args.shotId, shot);
        return jsonResult({ ok: true, keyframeId: kf.id, time: kf.time, before: { leftLeg: before.leftLeg, rightLeg: before.rightLeg }, results });
      }
    );
  },
};
