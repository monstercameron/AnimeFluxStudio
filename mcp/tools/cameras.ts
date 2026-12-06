import { z } from 'zod';
import { ANIME_CAMERA_STOCKPILE, getCameraPreset } from '../../src/core/cameras';
import type { CameraCut } from '../../src/core/types';
import {
  cameraPresetIdSchema,
  errorResult,
  jsonResult,
  McpToolModule,
  shotIdSchema,
} from '../registry';

const cameraCutInputSchema = z.object({
  id: z.string().min(1).optional(),
  startTime: z.number().min(0),
  endTime: z.number().positive(),
  presetId: cameraPresetIdSchema,
  targetActorId: z.string().min(1).default('midpoint'),
  actLabel: z.string().min(1),
});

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
          'Add a directed camera cut to the shot timeline (targetActorId can be an actor ID or "midpoint").',
        inputSchema: {
          shotId: shotIdSchema,
          id: z.string().min(1).optional(),
          startTime: z.number().min(0),
          endTime: z.number().positive(),
          presetId: cameraPresetIdSchema,
          targetActorId: z.string().min(1).default('midpoint'),
          actLabel: z.string().min(1),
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
          'Edit an existing camera cut in place: retime it, swap the preset, retarget it (actor id or "midpoint") or relabel it. Only the given fields change. Actor-targeted cuts frame the actor from the front automatically; midpoint cuts film the pair side-on without crossing the line.',
        inputSchema: {
          shotId: shotIdSchema,
          id: z.string().min(1),
          startTime: z.number().min(0).optional(),
          endTime: z.number().positive().optional(),
          presetId: cameraPresetIdSchema.optional(),
          targetActorId: z.string().min(1).optional(),
          actLabel: z.string().min(1).optional(),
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
