import { z } from 'zod';
import {
  clampBoneRotation,
  clampPoseToHumanLimits,
  HUMAN_BONE_LIMITS,
} from '../../src/core/anatomy';
import { getPresetPose, POSE_PRESETS } from '../../src/core/poses';
import { AnimeCadence, BONE_LIST, BoneName, Keyframe, PoseData, Vec3 } from '../../src/core/types';
import { listCustomPoses } from '../../server/sceneStore';
import {
  allPoseIds,
  easingSchema,
  errorResult,
  jsonResult,
  McpToolModule,
  resolvePosePreset,
  shotIdSchema,
  vec3Schema,
} from '../registry';

const boneName17Schema = z.enum([
  'hips',
  'spine',
  'chest',
  'neck',
  'head',
  'leftUpperArm',
  'leftLowerArm',
  'leftHand',
  'rightUpperArm',
  'rightLowerArm',
  'rightHand',
  'leftUpperLeg',
  'leftLowerLeg',
  'leftFoot',
  'rightUpperLeg',
  'rightLowerLeg',
  'rightFoot',
]);

const cadence4Schema = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);

// partialRecord: any subset of the 17 bones (z.record with an enum key would require all 17)
const partialBonesSchema = z.partialRecord(boneName17Schema, vec3Schema);

const keyframeBatchItemSchema = z.object({
  actorId: z.string().min(1).describe('Target actor ID'),
  time: z.number().min(0).describe('Timestamp in seconds'),
  keyframeId: z.string().min(1).optional().describe('Optional explicit keyframe ID to update or assign'),
  label: z.string().min(1).optional().describe('Human-readable beat label'),
  easing: easingSchema.default('snapOut'),
  cadence: cadence4Schema
    .optional()
    .describe('Optional per-beat anime cadence override (1=on 1s, 2=on 2s, 3=on 3s, 4=on 4s) for stepped playback'),
  posePresetId: z.string().optional().describe('Optional base pose preset ID (see list_pose_presets)'),
  rootPos: vec3Schema.optional().describe('World [x, y, z] position in meters (overrides preset rootPos)'),
  yawOffsetDeg: z.number().optional().describe('Optional additional Y-axis yaw in degrees added to hips'),
  bones: partialBonesSchema.optional().describe('Optional partial map of BoneName -> [rx, ry, rz] degrees'),
  boneDeltas: partialBonesSchema
    .optional()
    .describe('Optional partial map of BoneName -> [dx, dy, dz] degrees ADDED to the base pose (applied after bones)'),
});

export const keyframesModule: McpToolModule = {
  name: 'keyframes',
  description: 'Pose presets, anatomical ROM limits, keyframe authoring, and O(1) SQLite bone/root patches',
  register(server, ctx) {
    server.registerTool(
      'list_pose_presets',
      {
        title: 'List Pose Presets',
        description:
          'List all pose presets: built-in anime poses plus custom ones saved with save_pose_preset (source: "custom"). Optionally filter by category.',
        inputSchema: {
          category: z.string().optional().describe('Combat, Action, Power, Acting, or a custom category'),
          includePoseData: z
            .boolean()
            .default(false)
            .describe('Include full 17-bone rotations & rootPos for each preset'),
        },
      },
      async ({ category, includePoseData }) => {
        const all = [
          ...POSE_PRESETS.map((p) => ({ ...p, source: 'built-in' as const })),
          ...listCustomPoses(ctx.db.raw).map((p) => ({ id: p.id, name: p.name, category: p.category, pose: p.pose, source: 'custom' as const })),
        ];
        const list = category ? all.filter((p) => p.category === category) : all;
        return jsonResult({
          count: list.length,
          presets: list.map((p) =>
            includePoseData
              ? p
              : { id: p.id, name: p.name, category: p.category, source: p.source, rootPos: p.pose.rootPos }
          ),
        });
      }
    );

    server.registerTool(
      'list_bone_limits',
      {
        title: 'List Bone Limits',
        description:
          'List all 17 skeleton bones (including wrists & ankles) and their realistic human anatomical range-of-motion (ROM) limits in degrees.',
      },
      async () =>
        jsonResult({
          bones: BONE_LIST.map((b) => ({
            ...b,
            limits: HUMAN_BONE_LIMITS[b.name],
          })),
        })
    );

    server.registerTool(
      'set_keyframe',
      {
        title: 'Set Keyframe',
        description:
          'Create or update a keyframe for an actor at a timestamp using a pose preset, custom bone rotations, and/or rootPos. Automatically clamps to human anatomy when the shot has respectAnatomy enabled.',
        inputSchema: {
          shotId: shotIdSchema,
          actorId: z.string().min(1).describe('Target actor ID'),
          time: z.number().min(0).describe('Timestamp in seconds'),
          keyframeId: z
            .string()
            .min(1)
            .optional()
            .describe('Optional explicit keyframe ID to update or assign'),
          label: z.string().min(1).optional().describe('Human-readable beat label'),
          easing: easingSchema.default('snapOut'),
          cadence: cadence4Schema
            .optional()
            .describe('Optional per-beat anime cadence override (1=on 1s, 2=on 2s, 3=on 3s, 4=on 4s) for stepped playback'),
          posePresetId: z
            .string()
            .optional()
            .describe('Optional base pose preset ID (see list_pose_presets)'),
          rootPos: vec3Schema
            .optional()
            .describe('World [x, y, z] position in meters (overrides preset rootPos)'),
          yawOffsetDeg: z
            .number()
            .optional()
            .describe('Optional additional Y-axis yaw in degrees added to hips'),
          bones: partialBonesSchema
            .optional()
            .describe('Optional partial map of BoneName -> [rx, ry, rz] degrees overriding the base pose'),
          boneDeltas: partialBonesSchema
            .optional()
            .describe('Optional partial map of BoneName -> [dx, dy, dz] degrees ADDED to the base pose (applied after bones)'),
        },
      },
      async (args) => {
        const shot = ctx.db.loadShot(args.shotId);
        if (!shot) return errorResult(`Shot "${args.shotId}" not found.`);

        const actor = shot.actors.find((a) => a.character.id === args.actorId);
        if (!actor) return errorResult(`Actor "${args.actorId}" not found in shot "${args.shotId}".`);

        const existingIdx = args.keyframeId
          ? actor.keyframes.findIndex((k) => k.id === args.keyframeId)
          : actor.keyframes.findIndex((k) => Math.abs(k.time - args.time) < 0.05);

        let pose: PoseData;
        if (args.posePresetId) {
          const resolved = resolvePosePreset(ctx, args.posePresetId);
          if (!resolved) {
            return errorResult(`Unknown pose preset "${args.posePresetId}". Available: ${allPoseIds(ctx).join(', ')}`);
          }
          pose = resolved;
        } else if (existingIdx >= 0) {
          pose = JSON.parse(JSON.stringify(actor.keyframes[existingIdx].pose)) as PoseData;
        } else {
          pose = getPresetPose('neutral');
        }

        if (args.rootPos) {
          pose.rootPos = [args.rootPos[0], args.rootPos[1], args.rootPos[2]];
        }
        if (args.bones) {
          for (const [bone, rot] of Object.entries(args.bones)) {
            if (rot) {
              pose.bones[bone as BoneName] = [rot[0], rot[1], rot[2]];
            }
          }
        }
        if (args.boneDeltas) {
          for (const [bone, d] of Object.entries(args.boneDeltas)) {
            if (d) {
              const cur = pose.bones[bone as BoneName] ?? [0, 0, 0];
              pose.bones[bone as BoneName] = [cur[0] + d[0], cur[1] + d[1], cur[2] + d[2]];
            }
          }
        }
        if (args.yawOffsetDeg !== undefined) {
          pose.bones.hips[1] += args.yawOffsetDeg;
        }

        if (shot.respectAnatomy) {
          pose = clampPoseToHumanLimits(pose);
        }

        const kfId =
          args.keyframeId ??
          (existingIdx >= 0
            ? actor.keyframes[existingIdx].id
            : `${args.actorId}-kf-${Date.now()}`);
        const label =
          args.label ??
          (existingIdx >= 0 ? actor.keyframes[existingIdx].label : `Beat @ ${args.time.toFixed(2)}s`);
        const cadence: AnimeCadence | undefined =
          args.cadence !== undefined
            ? args.cadence
            : existingIdx >= 0
              ? actor.keyframes[existingIdx].cadence
              : undefined;

        const nextKf: Keyframe = {
          id: kfId,
          time: Number(args.time.toFixed(3)),
          label,
          easing: args.easing,
          ...(cadence !== undefined ? { cadence } : {}),
          pose,
        };

        if (existingIdx >= 0) {
          actor.keyframes[existingIdx] = nextKf;
        } else {
          actor.keyframes.push(nextKf);
        }
        actor.keyframes.sort((a, b) => a.time - b.time);

        ctx.db.saveShot(args.shotId, shot);
        return jsonResult({
          ok: true,
          shotId: args.shotId,
          actorId: args.actorId,
          clampedToAnatomy: shot.respectAnatomy,
          keyframe: nextKf,
        });
      }
    );

    server.registerTool(
      'batch_set_keyframes',
      {
        title: 'Batch Set Keyframes (Atomic)',
        description:
          'Create or update up to 100 keyframes across one or more actors in a single atomic SQLite save and single undo revision. Supports pose presets, 17-bone rotations/deltas, rootPos, easing, and per-beat cadence overrides (1s/2s/3s/4s).',
        inputSchema: {
          shotId: shotIdSchema,
          keyframes: z.array(keyframeBatchItemSchema).min(1).max(100),
        },
      },
      async (args) => {
        const shot = ctx.db.loadShot(args.shotId);
        if (!shot) return errorResult(`Shot "${args.shotId}" not found.`);

        // Validate every entry before mutating so partial failures never corrupt the shot
        for (let idx = 0; idx < args.keyframes.length; idx++) {
          const item = args.keyframes[idx];
          if (!shot.actors.some((a) => a.character.id === item.actorId)) {
            return errorResult(`Item #${idx}: Actor "${item.actorId}" not found in shot "${args.shotId}".`);
          }
          if (item.posePresetId && !resolvePosePreset(ctx, item.posePresetId)) {
            return errorResult(
              `Item #${idx}: Unknown pose preset "${item.posePresetId}". Available: ${allPoseIds(ctx).join(', ')}`
            );
          }
        }

        const now = Date.now();
        const touchedActors = new Set<string>();
        const results: Array<{ actorId: string; keyframeId: string; time: number; label: string; created: boolean }> = [];

        for (let idx = 0; idx < args.keyframes.length; idx++) {
          const item = args.keyframes[idx];
          const actor = shot.actors.find((a) => a.character.id === item.actorId)!;
          const existingIdx = item.keyframeId
            ? actor.keyframes.findIndex((k) => k.id === item.keyframeId)
            : actor.keyframes.findIndex((k) => Math.abs(k.time - item.time) < 0.05);

          let pose: PoseData;
          if (item.posePresetId) {
            pose = resolvePosePreset(ctx, item.posePresetId)!;
          } else if (existingIdx >= 0) {
            pose = JSON.parse(JSON.stringify(actor.keyframes[existingIdx].pose)) as PoseData;
          } else {
            pose = getPresetPose('neutral');
          }

          if (item.rootPos) {
            pose.rootPos = [item.rootPos[0], item.rootPos[1], item.rootPos[2]];
          }
          if (item.bones) {
            for (const [bone, rot] of Object.entries(item.bones)) {
              if (rot) pose.bones[bone as BoneName] = [rot[0], rot[1], rot[2]];
            }
          }
          if (item.boneDeltas) {
            for (const [bone, d] of Object.entries(item.boneDeltas)) {
              if (d) {
                const cur = pose.bones[bone as BoneName] ?? [0, 0, 0];
                pose.bones[bone as BoneName] = [cur[0] + d[0], cur[1] + d[1], cur[2] + d[2]];
              }
            }
          }
          if (item.yawOffsetDeg !== undefined) {
            pose.bones.hips[1] += item.yawOffsetDeg;
          }
          if (shot.respectAnatomy) {
            pose = clampPoseToHumanLimits(pose);
          }

          const kfId =
            item.keyframeId ??
            (existingIdx >= 0 ? actor.keyframes[existingIdx].id : `${item.actorId}-kf-${now}-${idx}`);
          const label =
            item.label ??
            (existingIdx >= 0 ? actor.keyframes[existingIdx].label : `Beat @ ${item.time.toFixed(2)}s`);
          const cadence: AnimeCadence | undefined =
            item.cadence !== undefined
              ? item.cadence
              : existingIdx >= 0
                ? actor.keyframes[existingIdx].cadence
                : undefined;

          const nextKf: Keyframe = {
            id: kfId,
            time: Number(item.time.toFixed(3)),
            label,
            easing: item.easing,
            ...(cadence !== undefined ? { cadence } : {}),
            pose,
          };

          if (existingIdx >= 0) {
            actor.keyframes[existingIdx] = nextKf;
          } else {
            actor.keyframes.push(nextKf);
          }
          touchedActors.add(item.actorId);
          results.push({
            actorId: item.actorId,
            keyframeId: kfId,
            time: nextKf.time,
            label,
            created: existingIdx < 0,
          });
        }

        for (const actor of shot.actors) {
          if (touchedActors.has(actor.character.id)) {
            actor.keyframes.sort((a, b) => a.time - b.time);
          }
        }

        ctx.db.saveShot(args.shotId, shot);
        return jsonResult({
          ok: true,
          shotId: args.shotId,
          count: results.length,
          clampedToAnatomy: shot.respectAnatomy,
          keyframes: results,
        });
      }
    );

    server.registerTool(
      'patch_bone',
      {
        title: 'Patch Single Bone (O(1))',
        description:
          'Perform an O(1) single-row SQLite update on one bone rotation for a specific keyframeId. Clamps to human anatomy when the owning shot has respectAnatomy enabled.',
        inputSchema: {
          keyframeId: z.string().min(1).describe('Target keyframe ID'),
          boneName: boneName17Schema,
          rx: z.number().describe('X rotation in degrees'),
          ry: z.number().describe('Y rotation in degrees'),
          rz: z.number().describe('Z rotation in degrees'),
        },
      },
      async ({ keyframeId, boneName, rx, ry, rz }) => {
        const meta = ctx.db.getKeyframeMeta(keyframeId);
        if (!meta) return errorResult(`Keyframe "${keyframeId}" not found.`);

        let rot: Vec3 = [rx, ry, rz];
        if (meta.respectAnatomy) {
          rot = clampBoneRotation(boneName as BoneName, rot);
        }
        const updatedAt = ctx.db.updateSingleBone(
          keyframeId,
          boneName as BoneName,
          rot[0],
          rot[1],
          rot[2]
        );
        return jsonResult({
          ok: true,
          keyframeId,
          shotId: meta.shotId,
          actorId: meta.actorId,
          boneName,
          rotation: rot,
          clampedToAnatomy: meta.respectAnatomy,
          updatedAt,
        });
      }
    );

    server.registerTool(
      'patch_root',
      {
        title: 'Patch Keyframe Root Position (O(1))',
        description:
          'Perform an O(1) SQLite update on a keyframe’s world root position [rootX, rootY, rootZ] in meters.',
        inputSchema: {
          keyframeId: z.string().min(1).describe('Target keyframe ID'),
          rootX: z.number().describe('World X position in meters'),
          rootY: z.number().describe('World Y position in meters'),
          rootZ: z.number().describe('World Z position in meters'),
        },
      },
      async ({ keyframeId, rootX, rootY, rootZ }) => {
        const meta = ctx.db.getKeyframeMeta(keyframeId);
        if (!meta) return errorResult(`Keyframe "${keyframeId}" not found.`);

        const finalY = meta.respectAnatomy ? Math.max(-0.55, rootY) : rootY;
        const updatedAt = ctx.db.updateKeyframeRoot(keyframeId, rootX, finalY, rootZ);
        return jsonResult({
          ok: true,
          keyframeId,
          shotId: meta.shotId,
          actorId: meta.actorId,
          rootPos: [rootX, finalY, rootZ],
          updatedAt,
        });
      }
    );

    server.registerTool(
      'delete_keyframe',
      {
        title: 'Delete Keyframe',
        description:
          'Delete a keyframe from an actor’s track (requires at least 1 keyframe to remain on the actor).',
        inputSchema: {
          shotId: shotIdSchema,
          actorId: z.string().min(1),
          keyframeId: z.string().min(1),
        },
      },
      async ({ shotId, actorId, keyframeId }) => {
        const shot = ctx.db.loadShot(shotId);
        if (!shot) return errorResult(`Shot "${shotId}" not found.`);

        const actor = shot.actors.find((a) => a.character.id === actorId);
        if (!actor) return errorResult(`Actor "${actorId}" not found in shot "${shotId}".`);

        const idx = actor.keyframes.findIndex((k) => k.id === keyframeId);
        if (idx === -1) return errorResult(`Keyframe "${keyframeId}" not found on actor "${actorId}".`);
        if (actor.keyframes.length <= 1) {
          return errorResult('Cannot delete the last remaining keyframe on an actor.');
        }

        actor.keyframes.splice(idx, 1);
        ctx.db.saveShot(shotId, shot);
        return jsonResult({
          ok: true,
          shotId,
          actorId,
          deletedKeyframeId: keyframeId,
          remainingKeyframes: actor.keyframes.length,
        });
      }
    );
  },
};
