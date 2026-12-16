import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { AnimeFluxDB } from '../server/db';
import { currentSeriesId, defaultShotId } from '../server/series';
import { createLogger, withLogContext } from '../server/logger';
import { createBackup } from '../server/backups';
import { getCustomPose, listCustomPoses } from '../server/sceneStore';
import { getPresetPose, POSE_PRESETS } from '../src/core/poses';
import { clonePose } from '../src/core/timing';
import type { PoseData, ShotState } from '../src/core/types';

export interface McpContext {
  db: AnimeFluxDB;
}

export interface McpToolModule {
  name: string;
  description?: string;
  register: (server: McpServer, ctx: McpContext) => void;
}

/** Tools that replace or delete a lot of data: an automatic database backup is taken first. */
export const DESTRUCTIVE_TOOLS = new Set([
  'reset_samurai_duel',
  'create_shot',
  'remove_actor',
  'replace_camera_cuts',
  'clear_fx_macros',
  'clear_stage_props',
  'apply_environment_preset',
  'delete_pose_preset',
  'delete_world_entry',
  'restore_shot_from_backup',
  'restore_revision',
  'resolve_collisions',
  'set_easing_range',
  'delete_scene',
  'write_scene_script',
]);

/** Tools whose calls are not logged. */
const QUIET_TOOLS = new Set(['read_logs', 'log_summary', 'set_log_level']);

const toolLog = createLogger('mcp-tool');

function safeSeries(ctx: McpContext): string | undefined {
  try {
    return currentSeriesId(ctx.db.raw);
  } catch {
    return undefined;
  }
}

function historyLabel(name: string, args: unknown): string {
  const a = (args ?? {}) as Record<string, unknown>;
  const parts = [name];
  if (typeof a.actorId === 'string') parts.push(a.actorId);
  if (typeof a.time === 'number') parts.push(`@${a.time}s`);
  if (typeof a.keyframeId === 'string') parts.push(a.keyframeId);
  return parts.join(' ');
}

/**
 * Registers every module through a thin wrapper around `server.registerTool` so that each
 * tool call is recorded in the undo history under the tool's name (source "mcp"), and
 * destructive tools snapshot the whole database to backups/ before they run.
 */
export function registerModules(
  server: McpServer,
  ctx: McpContext,
  modules: McpToolModule[]
): void {
  const wrapped = new Proxy(server, {
    get(target, prop) {
      if (prop === 'registerTool') {
        return (name: string, config: unknown, cb: (...cbArgs: unknown[]) => unknown) =>
          (target.registerTool as (n: string, c: unknown, f: (...a: unknown[]) => unknown) => unknown)(
            name,
            config,
            async (...cbArgs: unknown[]) => {
              // Reading the logs is not itself logged, or every look would add to what is looked at
              if (QUIET_TOOLS.has(name)) return cb(...cbArgs);
              return withLogContext({ series: safeSeries(ctx) }, async () => {
                if (DESTRUCTIVE_TOOLS.has(name)) {
                  try {
                    createBackup(ctx.db.raw, ctx.db.dbPath, `before-${name}`, 'auto');
                  } catch (err) {
                    toolLog.error('backup.failed', err, { tool: name });
                  }
                }
                // A tool without inputs is called with only the request's own details
                const takesArgs = Boolean((config as { inputSchema?: unknown } | undefined)?.inputSchema);
                const args = takesArgs && cbArgs[0] && typeof cbArgs[0] === 'object' ? (cbArgs[0] as Record<string, unknown>) : undefined;
                const start = performance.now();
                const prev = ctx.db.history.context;
                ctx.db.history.context = { label: historyLabel(name, cbArgs[0]), source: 'mcp' };
                try {
                  const result = (await cb(...cbArgs)) as CallToolResult;
                  const ms = Math.round(performance.now() - start);
                  if (result?.isError) {
                    const text = result.content?.[0]?.type === 'text' ? result.content[0].text : undefined;
                    // errorResult wraps the message as {"error": "..."}; log the words themselves
                    let message = text;
                    try {
                      const parsed = text ? (JSON.parse(text) as { error?: unknown }) : undefined;
                      if (typeof parsed?.error === 'string') message = parsed.error;
                    } catch {
                      // Not JSON: keep the text as it is
                    }
                    toolLog.warn(`${name}.refused`, { ms, args, message: message?.slice(0, 500) });
                  } else toolLog.info(name, { ms, args });
                  return result;
                } catch (err) {
                  toolLog.error(`${name}.failed`, err, { ms: Math.round(performance.now() - start), args });
                  throw err;
                } finally {
                  ctx.db.history.context = prev;
                }
              });
            }
          );
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  for (const mod of modules) {
    mod.register(wrapped, ctx);
  }
}

/**
 * Keyframe, camera-cut and FX ids are unique across the whole database, so a shot copied
 * under a new shot id needs its own ids. Prefixes them with the target shot id.
 */
export function withIdsForShot(shot: ShotState, targetShotId: string): ShotState {
  const prefix = `${targetShotId}__`;
  const re = (id: string) => (id.startsWith(prefix) ? id : `${prefix}${id.replace(/^.*__/, '')}`);
  return {
    ...shot,
    actors: shot.actors.map((a) => ({ ...a, keyframes: a.keyframes.map((k) => ({ ...k, id: re(k.id) })) })),
    cameraCuts: shot.cameraCuts.map((c) => ({ ...c, id: re(c.id) })),
    fxMacros: shot.fxMacros.map((f) => ({ ...f, id: re(f.id) })),
  };
}

/** Built-in pose preset or a custom pose saved with save_pose_preset; null if unknown. */
export function resolvePosePreset(ctx: McpContext, id: string): PoseData | null {
  if (POSE_PRESETS.some((p) => p.id === id)) return getPresetPose(id);
  const custom = getCustomPose(ctx.db.raw, id);
  return custom ? clonePose(custom.pose) : null;
}

export function allPoseIds(ctx: McpContext): string[] {
  return [...POSE_PRESETS.map((p) => p.id), ...listCustomPoses(ctx.db.raw).map((p) => p.id)];
}

export function jsonResult(data: unknown): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

export function errorResult(message: string): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({ error: message }),
      },
    ],
  };
}

// Shared Zod schemas aligned 1:1 with src/core/types.ts
export const shotIdSchema = z
  .string()
  .min(1)
  .default(defaultShotId)
  .describe('Target shot ID (defaults to the shot of the series the studio is in; see list_series)');

export const boneNameSchema = z.enum([
  'hips',
  'spine',
  'chest',
  'neck',
  'head',
  'leftUpperArm',
  'leftLowerArm',
  'rightUpperArm',
  'rightLowerArm',
  'leftUpperLeg',
  'leftLowerLeg',
  'rightUpperLeg',
  'rightLowerLeg',
  'leftHand',
  'rightHand',
  'leftFoot',
  'rightFoot',
]);

export const vec3Schema = z.tuple([z.number(), z.number(), z.number()]);

export const proportionSchema = z.enum(['shonen', 'seinen', 'shojo', 'chibi', 'child']);
export const hairStyleSchema = z.enum(['spiky', 'long', 'ponytail', 'none']);
export const easingSchema = z.enum(['linear', 'snapOut', 'overshoot', 'easeInOut', 'easeIn', 'hold']);
export const cadenceSchema = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);
export const aspectRatioSchema = z.enum(['16:9', '9:16', '21:9', '1:1']);
export const passModeSchema = z.enum(['guide', 'flat', 'mask', 'depth', 'edges']);
export const seedanceTierSchema = z.enum([
  'seedance-2.5-us',
  'seedance-2.5-flash',
  'seedance-2.0',
]);

export const cameraPresetIdSchema = z.enum([
  'low_angle_hero',
  'eye_strip_ecu',
  'dutch_tension',
  'cowboy_shot',
  'over_the_shoulder',
  'god_eye',
  'telephoto_duel',
  'sakuga_orbit',
  'crash_zoom',
  'wide_establishing',
  'bust_portrait',
  'profile_silhouette',
  'foot_stomp_low',
  'weapon_focus',
  'back_hero_reveal',
  'worms_eye_tower',
  'high_angle_vulnerable',
  'fisheye_menace',
  'diagonal_slash_tilt',
  'dolly_vertigo',
  'pull_back_reveal',
  'whip_pan_reveal',
  'impact_shake',
  'tracking_run_side',
  'sky_drop_dive',
]);

export const fxMacroIdSchema = z.enum([
  'screenshake_heavy',
  'screenshake_micro',
  'zoom_punch',
  'hitstop_freeze',
  'impact_frame',
  'slash_flash',
  'speed_lines',
  'chromatic_hit',
]);

export const stagePropKindSchema = z.enum([
  'pillar',
  'wall',
  'crate',
  'rock',
  'tree',
  'bamboo',
  'lantern',
  'torii',
  'weapon_rack',
  'wooden_fence',
  'shrine_bell',
  'water_basin',
  'platform',
  'stairs',
]);
export const weatherSchema = z.enum(['clear', 'rain', 'snow', 'petals', 'embers', 'fog']);
export const timeOfDaySchema = z.enum(['dawn', 'day', 'sunset', 'night']);
export const limbSchema = z.enum(['leftArm', 'rightArm', 'leftLeg', 'rightLeg']);

export const hexColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Must be a 6-digit hex color like #ef4444');

export const partialPaletteSchema = z.object({
  skin: hexColorSchema.optional(),
  hair: hexColorSchema.optional(),
  outfitPrimary: hexColorSchema.optional(),
  outfitSecondary: hexColorSchema.optional(),
  accent: hexColorSchema.optional(),
});
