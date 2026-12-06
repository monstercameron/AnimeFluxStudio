import { z } from 'zod';
import { FX_MACRO_LIBRARY, getFxMacroDef } from '../../src/core/fxMacros';
import type { FxMacroInstance } from '../../src/core/types';
import {
  errorResult,
  fxMacroIdSchema,
  jsonResult,
  McpToolModule,
  shotIdSchema,
} from '../registry';

export const fxModule: McpToolModule = {
  name: 'fx',
  description: 'Sakuga FX macros (screenshake, hitstop, impact frames, slash flash, speed lines, chromatic hit)',
  register(server, ctx) {
    server.registerTool(
      'list_fx_macros',
      {
        title: 'List FX Macros',
        description: 'List all available sakuga FX macro definitions, default durations, and Seedance prompt cues.',
      },
      async () =>
        jsonResult({
          count: FX_MACRO_LIBRARY.length,
          macros: FX_MACRO_LIBRARY,
        })
    );

    server.registerTool(
      'add_fx_macro',
      {
        title: 'Add FX Macro',
        description:
          'Drop a sakuga FX macro onto a shot’s timeline at startTime with optional duration and intensity (0.2..1.5).',
        inputSchema: {
          shotId: shotIdSchema,
          id: z.string().min(1).optional(),
          macroId: fxMacroIdSchema,
          startTime: z.number().min(0),
          duration: z
            .number()
            .positive()
            .optional()
            .describe('Duration in seconds (defaults to the macro’s defaultDuration)'),
          intensity: z
            .number()
            .min(0.2)
            .max(1.5)
            .default(1.0)
            .describe('Effect amplitude from 0.2 to 1.5'),
        },
      },
      async (args) => {
        const shot = ctx.db.loadShot(args.shotId);
        if (!shot) return errorResult(`Shot "${args.shotId}" not found.`);

        const def = getFxMacroDef(args.macroId);
        const fx: FxMacroInstance = {
          id: args.id ?? `fx-${Date.now()}`,
          macroId: args.macroId,
          startTime: Number(args.startTime.toFixed(3)),
          duration: Number((args.duration ?? def.defaultDuration).toFixed(3)),
          intensity: args.intensity,
        };

        shot.fxMacros = [...shot.fxMacros.filter((f) => f.id !== fx.id), fx].sort(
          (a, b) => a.startTime - b.startTime
        );
        ctx.db.saveShot(args.shotId, shot);

        return jsonResult({
          ok: true,
          shotId: args.shotId,
          fx,
          totalFxMacros: shot.fxMacros.length,
        });
      }
    );

    server.registerTool(
      'update_fx_macro',
      {
        title: 'Update FX Macro',
        description: 'Edit an FX macro already on the timeline: change its type, start time, duration or intensity. Only the given fields change.',
        inputSchema: {
          shotId: shotIdSchema,
          id: z.string().min(1),
          macroId: fxMacroIdSchema.optional(),
          startTime: z.number().min(0).optional(),
          duration: z.number().positive().optional(),
          intensity: z.number().min(0.2).max(1.5).optional(),
        },
      },
      async ({ shotId, id, ...changes }) => {
        const shot = ctx.db.loadShot(shotId);
        if (!shot) return errorResult(`Shot "${shotId}" not found.`);
        const idx = shot.fxMacros.findIndex((f) => f.id === id);
        if (idx === -1) return errorResult(`FX macro "${id}" not found.`);
        const defined = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));
        shot.fxMacros[idx] = { ...shot.fxMacros[idx], ...defined };
        const fx = shot.fxMacros[idx];
        shot.fxMacros.sort((a, b) => a.startTime - b.startTime);
        ctx.db.saveShot(shotId, shot);
        return jsonResult({ ok: true, shotId, fx, definition: getFxMacroDef(fx.macroId) });
      }
    );

    server.registerTool(
      'remove_fx_macro',
      {
        title: 'Remove FX Macro',
        description: 'Remove a single FX macro instance by ID from a shot.',
        inputSchema: {
          shotId: shotIdSchema,
          fxId: z.string().min(1),
        },
      },
      async ({ shotId, fxId }) => {
        const shot = ctx.db.loadShot(shotId);
        if (!shot) return errorResult(`Shot "${shotId}" not found.`);

        const before = shot.fxMacros.length;
        shot.fxMacros = shot.fxMacros.filter((f) => f.id !== fxId);
        if (shot.fxMacros.length === before) {
          return errorResult(`FX macro "${fxId}" not found in shot "${shotId}".`);
        }

        ctx.db.saveShot(shotId, shot);
        return jsonResult({
          ok: true,
          shotId,
          removedFxId: fxId,
          remainingFxMacros: shot.fxMacros.length,
        });
      }
    );

    server.registerTool(
      'clear_fx_macros',
      {
        title: 'Clear FX Macros',
        description:
          'Clear all FX macros from a shot, or only those matching an optional macroId filter.',
        inputSchema: {
          shotId: shotIdSchema,
          macroId: fxMacroIdSchema
            .optional()
            .describe('Optional macro type filter; omit to clear all FX macros'),
        },
      },
      async ({ shotId, macroId }) => {
        const shot = ctx.db.loadShot(shotId);
        if (!shot) return errorResult(`Shot "${shotId}" not found.`);

        const before = shot.fxMacros.length;
        shot.fxMacros = macroId ? shot.fxMacros.filter((f) => f.macroId !== macroId) : [];
        const removedCount = before - shot.fxMacros.length;

        ctx.db.saveShot(shotId, shot);
        return jsonResult({
          ok: true,
          shotId,
          removedCount,
          remainingFxMacros: shot.fxMacros.length,
        });
      }
    );
  },
};
