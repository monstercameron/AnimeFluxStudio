import { z } from 'zod';
import { ANIME_CAMERA_STOCKPILE, getCameraPreset } from '../../src/core/cameras';
import type { CameraCut } from '../../src/core/types';
import {
  cameraPresetIdSchema,
  easingSchema,
  errorResult,
  jsonResult,
  McpToolModule,
  shotIdSchema,
  vec3Schema,
} from '../registry';

const animatedCameraFieldsShape = {
  endPresetId: cameraPresetIdSchema
    .optional()
    .describe('Optional end preset to smoothly interpolate into by endTime (e.g. wide_establishing -> eye_strip_ecu)'),
  customPos: vec3Schema.optional().describe('Optional world-space start camera position [x, y, z]'),
  customTarget: vec3Schema.optional().describe('Optional world-space start look-at target [x, y, z]'),
  endPos: vec3Schema.optional().describe('Optional world-space end camera position [x, y, z] for dolly/crane/orbit'),
  endTarget: vec3Schema.optional().describe('Optional world-space end look-at target [x, y, z] for pan/tilt/tracking'),
  fovMm: z.number().min(8).max(300).optional().describe('Optional start focal length in 35mm equivalent mm'),
  endFovMm: z.number().min(8).max(300).optional().describe('Optional end focal length in mm for animated zoom / vertigo pull'),
  dutchDeg: z.number().min(-180).max(180).optional().describe('Optional start Dutch roll angle in degrees'),
  endDutchDeg: z.number().min(-180).max(180).optional().describe('Optional end Dutch roll angle in degrees'),
  cameraEasing: easingSchema.optional().describe('Easing curve for animated camera interpolation (default "easeInOut")'),
};

const cameraCutInputSchema = z.object({
  id: z.string().min(1).optional(),
  startTime: z.number().min(0),
  endTime: z.number().positive(),
  presetId: cameraPresetIdSchema,
  targetActorId: z.string().min(1).default('midpoint'),
  actLabel: z.string().min(1),
  ...animatedCameraFieldsShape,
});

function pickAnimatedFields(src: Partial<CameraCut>): Partial<CameraCut> {
  const out: Partial<CameraCut> = {};
  if (src.endPresetId !== undefined) out.endPresetId = src.endPresetId;
  if (src.customPos !== undefined) out.customPos = [...src.customPos];
  if (src.customTarget !== undefined) out.customTarget = [...src.customTarget];
  if (src.endPos !== undefined) out.endPos = [...src.endPos];
  if (src.endTarget !== undefined) out.endTarget = [...src.endTarget];
  if (src.fovMm !== undefined) out.fovMm = src.fovMm;
  if (src.endFovMm !== undefined) out.endFovMm = src.endFovMm;
  if (src.dutchDeg !== undefined) out.dutchDeg = src.dutchDeg;
  if (src.endDutchDeg !== undefined) out.endDutchDeg = src.endDutchDeg;
  if (src.cameraEasing !== undefined) out.cameraEasing = src.cameraEasing;
  return out;
}

export const camerasModule: McpToolModule = {
  name: 'cameras',
  description: 'Anime camera stockpile, manual camera selection, and directed multi-cut camera tracks',
  register(server, ctx) {
    server.registerTool(
      'list_camera_presets',
      {
        title: 'List Camera Presets',
        description:
          'List all 24 anime camera presets in the stockpile (lensMm, dutchDeg, anchorBone, promptClause), optionally filtered by category.',
        inputSchema: {
          category: z.enum(['Framing', 'Angle', 'Dynamic', 'Action']).optional(),
        },
      },
      async ({ category }) => {
        const presets = category
          ? ANIME_CAMERA_STOCKPILE.filter((c) => c.category === category)
          : ANIME_CAMERA_STOCKPILE;
        return jsonResult({ count: presets.length, presets });
      }
    );

    server.registerTool(
      'set_camera_preset',
      {
        title: 'Set Camera Preset',
        description:
          'Set the shot’s manual camera preset and optionally toggle auto camera cuts (defaults to disabling auto cuts so the manual preset is active immediately).',
        inputSchema: {
          shotId: shotIdSchema,
          presetId: cameraPresetIdSchema,
          useAutoCameraCuts: z.boolean().default(false),
        },
      },
      async ({ shotId, presetId, useAutoCameraCuts }) => {
        const shot = ctx.db.loadShot(shotId);
        if (!shot) return errorResult(`Shot "${shotId}" not found.`);

        shot.cameraPresetId = presetId;
        shot.useAutoCameraCuts = useAutoCameraCuts;
        ctx.db.saveShot(shotId, shot);

        return jsonResult({
          ok: true,
          shotId,
          useAutoCameraCuts,
          preset: getCameraPreset(presetId),
        });
      }
    );

    server.registerTool(
      'add_camera_cut',
      {
        title: 'Add Camera Cut',
        description:
          'Add a directed camera cut to the shot timeline (targetActorId can be an actor ID or "midpoint"). Supports animated camera motion via endPresetId, customPos/customTarget/endPos/endTarget, fovMm/endFovMm, dutchDeg/endDutchDeg, and cameraEasing.',
        inputSchema: {
          shotId: shotIdSchema,
          id: z.string().min(1).optional(),
          startTime: z.number().min(0),
          endTime: z.number().positive(),
          presetId: cameraPresetIdSchema,
          targetActorId: z.string().min(1).default('midpoint'),
          actLabel: z.string().min(1),
          ...animatedCameraFieldsShape,
          enableAutoCameraCuts: z.boolean().default(true),
        },
      },
      async (args) => {
        const shot = ctx.db.loadShot(args.shotId);
        if (!shot) return errorResult(`Shot "${args.shotId}" not found.`);
        if (args.endTime <= args.startTime) {
          return errorResult('endTime must be greater than startTime.');
        }

        const cut: CameraCut = {
          id: args.id ?? `cut-${Date.now()}`,
          startTime: Number(args.startTime.toFixed(3)),
          endTime: Number(args.endTime.toFixed(3)),
          presetId: args.presetId,
          targetActorId: args.targetActorId,
          actLabel: args.actLabel,
          ...pickAnimatedFields(args),
        };

        shot.cameraCuts = [...shot.cameraCuts.filter((c) => c.id !== cut.id), cut].sort(
          (a, b) => a.startTime - b.startTime
        );
        if (args.enableAutoCameraCuts) {
          shot.useAutoCameraCuts = true;
        }
        ctx.db.saveShot(args.shotId, shot);

        return jsonResult({
          ok: true,
          shotId: args.shotId,
          cut,
          totalCuts: shot.cameraCuts.length,
        });
      }
    );

    server.registerTool(
      'update_camera_cut',
      {
        title: 'Update Camera Cut',
        description:
          'Edit an existing camera cut in place: retime it, swap the preset, retarget it, relabel it, or configure animated camera motion (endPresetId, customPos/Target, endPos/Target, fovMm/endFovMm, dutchDeg/endDutchDeg, cameraEasing). Only the given fields change.',
        inputSchema: {
          shotId: shotIdSchema,
          id: z.string().min(1),
          startTime: z.number().min(0).optional(),
          endTime: z.number().positive().optional(),
          presetId: cameraPresetIdSchema.optional(),
          targetActorId: z.string().min(1).optional(),
          actLabel: z.string().min(1).optional(),
          ...animatedCameraFieldsShape,
        },
      },
      async ({ shotId, id, ...changes }) => {
        const shot = ctx.db.loadShot(shotId);
        if (!shot) return errorResult(`Shot "${shotId}" not found.`);
        const idx = shot.cameraCuts.findIndex((c) => c.id === id);
        if (idx === -1) return errorResult(`Camera cut "${id}" not found.`);
        if (
          changes.targetActorId &&
          changes.targetActorId !== 'midpoint' &&
          !shot.actors.some((a) => a.character.id === changes.targetActorId)
        ) {
          return errorResult(`Actor "${changes.targetActorId}" not found (use an actor id or "midpoint").`);
        }
        const defined = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));
        const next: CameraCut = { ...shot.cameraCuts[idx], ...defined };
        if (next.endTime <= next.startTime) return errorResult('endTime must be greater than startTime.');
        shot.cameraCuts[idx] = next;
        shot.cameraCuts.sort((a, b) => a.startTime - b.startTime);
        ctx.db.saveShot(shotId, shot);
        return jsonResult({ ok: true, shotId, cut: next, preset: getCameraPreset(next.presetId) });
      }
    );

    server.registerTool(
      'remove_camera_cut',
      {
        title: 'Remove Camera Cut',
        description: 'Remove a single camera cut by ID from a shot.',
        inputSchema: {
          shotId: shotIdSchema,
          cutId: z.string().min(1),
        },
      },
      async ({ shotId, cutId }) => {
        const shot = ctx.db.loadShot(shotId);
        if (!shot) return errorResult(`Shot "${shotId}" not found.`);

        const before = shot.cameraCuts.length;
        shot.cameraCuts = shot.cameraCuts.filter((c) => c.id !== cutId);
        if (shot.cameraCuts.length === before) {
          return errorResult(`Camera cut "${cutId}" not found in shot "${shotId}".`);
        }

        ctx.db.saveShot(shotId, shot);
        return jsonResult({
          ok: true,
          shotId,
          removedCutId: cutId,
          remainingCuts: shot.cameraCuts.length,
        });
      }
    );

    server.registerTool(
      'replace_camera_cuts',
      {
        title: 'Replace Camera Cuts',
        description:
          'Atomically replace the entire camera cut track for a shot with a new ordered list of directed cuts.',
        inputSchema: {
          shotId: shotIdSchema,
          cuts: z.array(cameraCutInputSchema),
          useAutoCameraCuts: z.boolean().default(true),
        },
      },
      async ({ shotId, cuts, useAutoCameraCuts }) => {
        const shot = ctx.db.loadShot(shotId);
        if (!shot) return errorResult(`Shot "${shotId}" not found.`);

        for (const c of cuts) {
          if (c.endTime <= c.startTime) {
            return errorResult(`Invalid cut "${c.actLabel}": endTime must be greater than startTime.`);
          }
        }

        shot.cameraCuts = cuts
          .map((c, idx) => ({
            id: c.id ?? `cut-${idx + 1}`,
            startTime: Number(c.startTime.toFixed(3)),
            endTime: Number(c.endTime.toFixed(3)),
            presetId: c.presetId,
            targetActorId: c.targetActorId,
            actLabel: c.actLabel,
            ...pickAnimatedFields(c),
          }))
          .sort((a, b) => a.startTime - b.startTime);
        shot.useAutoCameraCuts = useAutoCameraCuts;

        ctx.db.saveShot(shotId, shot);
        return jsonResult({
          ok: true,
          shotId,
          useAutoCameraCuts,
          totalCuts: shot.cameraCuts.length,
          cameraCuts: shot.cameraCuts,
        });
      }
    );
  },
};
