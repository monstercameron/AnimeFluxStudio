import {
  cloneEnvironment,
  cloneStageProps,
  defaultEnvironment,
  ENVIRONMENT_PRESETS,
  getEnvironmentPreset,
} from '../../src/core/environments';
import { z } from 'zod';
import { DEFAULT_SHOT_ID } from '../../server/db';
import { defaultShotId, pinnedShotId } from '../../server/series';
import { placeOfShot } from '../../server/scenes';
import { describePlace } from '../../src/core/scenes';
import { getPresetPose } from '../../src/core/poses';
import { createSamuraiDuelShot } from '../../src/core/samuraiDuel';
import { compactShotEditingGuidance, editingShotIntentSchema } from '../../server/editingStyleGuide';
import type { ShotState } from '../../src/core/types';
import {
  aspectRatioSchema,
  cadenceSchema,
  cameraPresetIdSchema,
  errorResult,
  jsonResult,
  McpToolModule,
  passModeSchema,
  seedanceTierSchema,
  shotIdSchema,
  withIdsForShot,
} from '../registry';

export const shotsModule: McpToolModule = {
  name: 'shots',
  description: 'Shot lifecycle, global settings, and SQLite database statistics',
  register(server, ctx) {
    const readOnly = { readOnlyHint: true, idempotentHint: true };

    server.registerTool(
      'get_db_stats',
      {
        title: 'Get Database Stats',
        description:
          'Return normalized SQLite row counts (shots, actors, keyframes, boneRows, cameraCuts, fxMacros) and database path.',
        annotations: readOnly,
      },
      async () => jsonResult(ctx.db.getStats())
    );

    server.registerTool(
      'list_shots',
      {
        title: 'List Shots',
        description:
          'List the shots of the series this connection works in, most recently updated first. Each shot has its `place` in the story (episode, scene and shot numbers, null if it is in no scene yet). `workingShotId` is the shot pinned with set_working_shot, if any; `defaultShotId` is the shot the shot tools use when given no shotId.',
        annotations: readOnly,
      },
      async () =>
        jsonResult({
          defaultShotId: defaultShotId(),
          workingShotId: pinnedShotId(),
          shots: ctx.db.listShots().map((s) => {
            const place = placeOfShot(ctx.db.raw, s.id);
            return { ...s, place, placeText: describePlace(place) || null };
          }),
        })
    );

    server.registerTool(
      'get_shot',
      {
        title: 'Get Shot',
        description:
          'Load the complete state of a shot from SQLite including actors, keyframes, camera cuts, and FX macros.',
        inputSchema: {
          shotId: shotIdSchema,
          includeBones: z
            .boolean()
            .default(true)
            .describe('Include full 13-bone rotation maps on each keyframe (set false for compact summary)'),
        },
        annotations: readOnly,
      },
      async ({ shotId, includeBones }) => {
        const shot = ctx.db.loadShot(shotId);
        if (!shot) {
          const available = ctx.db.listShots().slice(0, 8).map((s) => s.id).join(', ');
          return errorResult(`Shot "${shotId}" not found. Call list_shots to browse IDs.${available ? ` Recent shots: ${available}` : ''}`);
        }
        const updatedAt = ctx.db.getShotUpdatedAt(shotId);
        const units = {
          time: 'seconds',
          frameDurationMs: Number((1000 / Math.max(1, shot.fps)).toFixed(4)),
          position: 'meters [x, y, z] (Y-up world space)',
          boneRotations: 'degrees [rx, ry, rz] (Euler XYZ)',
          cameraFov: '35mm equivalent mm',
          cameraDutch: 'degrees',
        };
        if (!includeBones) {
          return jsonResult({
            id: shotId,
            updatedAt,
            units,
            ...shot,
            actors: shot.actors.map((a) => ({
              character: a.character,
              keyframes: a.keyframes.map((k) => ({
                id: k.id,
                time: k.time,
                label: k.label,
                easing: k.easing,
                rootPos: k.pose.rootPos,
              })),
            })),
          });
        }
        return jsonResult({ id: shotId, updatedAt, units, ...shot });
      }
    );

    server.registerTool(
      'create_shot',
      {
        title: 'Create Shot',
        description:
          'Create and persist a new shot in SQLite either from a blank stage or cloned from the 60s Samurai Duel template. Automatically returns tailored human-audience `editingGuidance` (1–5 optimal editing & shot-design strategies) so you can design cameras, pacing, and blocking for the audience from frame 1.',
        inputSchema: {
          shotId: z.string().min(1).describe('Unique ID for the new shot'),
          title: z.string().min(1).describe('Human-readable shot title'),
          template: z
            .enum(['blank', 'samurai_duel'])
            .default('blank')
            .describe('Starting template: "blank" (single actor neutral pose) or "samurai_duel" (full 60s 2-samurai fight)'),
          intent: editingShotIntentSchema
            .optional()
            .describe('Optional editing intent (e.g. "action_fight", "dialogue_drama", "suspense_thriller", "emotional_climax") to tailor the returned editing strategies; auto-inferred from title when omitted.'),
          duration: z.number().positive().optional().describe('Shot length in seconds (default 12 for blank, 60 for samurai_duel)'),
          fps: z.number().int().min(6).max(60).optional().describe('Playback frame rate (default 15 for blank, 24 for production)'),
          cadence: cadenceSchema.optional(),
          aspectRatio: aspectRatioSchema.optional(),
          environmentName: z.string().min(1).optional().describe('Descriptive setting name for lighting & prompts'),
          stylePrompt: z.string().min(1).optional().describe('Visual art-direction style prompt'),
          environmentPresetId: z
            .string()
            .min(1)
            .optional()
            .describe('Stage/lighting preset from list_environment_presets (default: the template stage)'),
          overwrite: z
            .boolean()
            .default(false)
            .describe('Overwrite if a shot with this shotId already exists'),
        },
      },
      async (args) => {
        if (!args.overwrite && ctx.db.loadShot(args.shotId)) {
          return errorResult(`Shot "${args.shotId}" already exists. Pass overwrite: true to replace it.`);
        }

        let shot: ShotState;
        if (args.template === 'samurai_duel') {
          shot = createSamuraiDuelShot();
          if (args.shotId !== DEFAULT_SHOT_ID) shot = withIdsForShot(shot, args.shotId);
          shot.title = args.title;
        } else {
          shot = {
            title: args.title,
            duration: args.duration ?? 12,
            fps: args.fps ?? 15,
            cadence: args.cadence ?? 1,
            aspectRatio: args.aspectRatio ?? '16:9',
            passMode: 'guide',
            seedanceTier: 'seedance-2.5-us',
            includeDepthPass: true,
            includeMaskPass: true,
            cameraPresetId: 'low_angle_hero',
            useAutoCameraCuts: false,
            cameraCuts: [],
            fxMacros: [],
            lockToShotCamera: true,
            showGuides: true,
            respectAnatomy: true,
            playbackMode: 'smooth',
            collisionMode: 'resolve',
            showCollisionContacts: false,
            hypeWarp: 0.75,
            environmentName: args.environmentName ?? 'Moonlit Rooftop Courtyard',
            stylePrompt:
              args.stylePrompt ??
              'High-budget Studio Bones / Ufotable 2D sakuga anime cel-shading, crisp black ink outlines, dramatic rim lighting',
            actors: [
              {
                character: {
                  id: 'hero',
                  name: 'Hero',
                  proportion: 'shonen',
                  hairStyle: 'spiky',
                  showCloak: true,
                  showKatana: true,
                  semanticOffset: 0,
                  palette: {
                    skin: '#f6d5c3',
                    hair: '#1e293b',
                    outfitPrimary: '#dc2626',
                    outfitSecondary: '#0f172a',
                    accent: '#fbbf24',
                  },
                },
                keyframes: [
                  {
                    id: `${args.shotId}-hero-kf-1`,
                    time: 0,
                    label: 'Opening Stance',
                    easing: 'hold',
                    pose: getPresetPose('ready_stance'),
                  },
                ],
              },
            ],
          };
        }

        if (args.environmentPresetId !== undefined) {
          const preset = getEnvironmentPreset(args.environmentPresetId);
          if (!preset) {
            return errorResult(
              `Unknown environment preset "${args.environmentPresetId}". Available: ${ENVIRONMENT_PRESETS.map((p) => p.id).join(', ')}`
            );
          }
          shot.environment = cloneEnvironment(preset.settings);
          shot.stageProps = cloneStageProps(preset.stageProps);
          shot.environmentName = preset.environmentName;
        } else if (!shot.environment) {
          const def = defaultEnvironment();
          shot.environment = def.environment;
          shot.stageProps = def.stageProps;
        }
        if (args.duration !== undefined) shot.duration = args.duration;
        if (args.fps !== undefined) shot.fps = args.fps;
        if (args.cadence !== undefined) shot.cadence = args.cadence;
        if (args.aspectRatio !== undefined) shot.aspectRatio = args.aspectRatio;
        if (args.environmentName !== undefined) shot.environmentName = args.environmentName;
        if (args.stylePrompt !== undefined) shot.stylePrompt = args.stylePrompt;

        ctx.db.saveShot(args.shotId, shot);
        const editingGuidance = compactShotEditingGuidance({
          intent: args.intent ?? (args.template === 'samurai_duel' ? 'action_fight' : undefined),
          title: shot.title,
          description: shot.environmentName,
          durationSec: shot.duration,
          actorCount: shot.actors.length,
          maxStrategies: 4,
        });
        return jsonResult({
          ok: true,
          shotId: args.shotId,
          title: shot.title,
          updatedAt: ctx.db.getShotUpdatedAt(args.shotId),
          stats: ctx.db.getStats(),
          editingGuidance,
        });
      }
    );

    server.registerTool(
      'update_shot_settings',
      {
        title: 'Update Shot Settings',
        description:
          'Update global settings on a shot (duration, fps, cadence, aspectRatio, passMode, seedanceTier, depth/mask passes, cameraPresetId, useAutoCameraCuts, respectAnatomy, hypeWarp, environmentName, stylePrompt, scenePrompt, etc.). playbackMode "smooth" plays continuous motion at display rate; "stepped" holds drawings on the fps/cadence grid (anime on 1s/2s). collisionMode "resolve" (default) pushes characters apart, out of stage props and above the ground at playback; "detect" only marks contacts; "off" disables collision.',
        inputSchema: {
          shotId: shotIdSchema,
          title: z.string().min(1).optional(),
          duration: z.number().positive().optional(),
          fps: z.number().int().min(6).max(60).optional(),
          cadence: cadenceSchema.optional(),
          aspectRatio: aspectRatioSchema.optional(),
          passMode: passModeSchema.optional(),
          seedanceTier: seedanceTierSchema.optional(),
          includeDepthPass: z.boolean().optional(),
          includeMaskPass: z.boolean().optional(),
          cameraPresetId: cameraPresetIdSchema.optional(),
          useAutoCameraCuts: z.boolean().optional(),
          lockToShotCamera: z.boolean().optional(),
          showGuides: z.boolean().optional(),
          respectAnatomy: z.boolean().optional(),
          playbackMode: z.enum(['smooth', 'stepped']).optional(),
          collisionMode: z.enum(['off', 'detect', 'resolve']).optional(),
          showCollisionContacts: z.boolean().optional(),
          hypeWarp: z.number().min(0).max(1.5).optional(),
          environmentName: z.string().min(1).optional(),
          stylePrompt: z.string().min(1).optional(),
          scenePrompt: z
            .string()
            .optional()
            .describe('The scene and how it should feel, in a few sentences; opens the Seedance prompt. Empty clears it.'),
          continuityPrompt: z
            .string()
            .optional()
            .describe('What must stay true all through the shot: each character\'s props (one sword, one scabbard, which hand holds what) and what never changes. Goes into the Seedance prompt. Empty clears it.'),
          cutStaging: z
            .record(z.string(), z.string())
            .optional()
            .describe('What each camera cut shows, by cut id: who stands where on screen and what each one does. Replaces every cut note of the shot.'),
          noPlateCuts: z
            .array(z.string())
            .optional()
            .describe('Ids of the camera cuts that send no background picture to Seedance, because their picture does not show what the camera sees. Replaces the list.'),
        },
      },
      async (args) => {
        const shot = ctx.db.loadShot(args.shotId);
        if (!shot) return errorResult(`Shot "${args.shotId}" not found.`);

        const updated: ShotState = {
          ...shot,
          ...(args.title !== undefined && { title: args.title }),
          ...(args.duration !== undefined && { duration: args.duration }),
          ...(args.fps !== undefined && { fps: args.fps }),
          ...(args.cadence !== undefined && { cadence: args.cadence }),
          ...(args.aspectRatio !== undefined && { aspectRatio: args.aspectRatio }),
          ...(args.passMode !== undefined && { passMode: args.passMode }),
          ...(args.seedanceTier !== undefined && { seedanceTier: args.seedanceTier }),
          ...(args.includeDepthPass !== undefined && { includeDepthPass: args.includeDepthPass }),
          ...(args.includeMaskPass !== undefined && { includeMaskPass: args.includeMaskPass }),
          ...(args.cameraPresetId !== undefined && { cameraPresetId: args.cameraPresetId }),
          ...(args.useAutoCameraCuts !== undefined && { useAutoCameraCuts: args.useAutoCameraCuts }),
          ...(args.lockToShotCamera !== undefined && { lockToShotCamera: args.lockToShotCamera }),
          ...(args.showGuides !== undefined && { showGuides: args.showGuides }),
          ...(args.respectAnatomy !== undefined && { respectAnatomy: args.respectAnatomy }),
          ...(args.playbackMode !== undefined && { playbackMode: args.playbackMode }),
          ...(args.collisionMode !== undefined && { collisionMode: args.collisionMode }),
          ...(args.showCollisionContacts !== undefined && { showCollisionContacts: args.showCollisionContacts }),
          ...(args.hypeWarp !== undefined && { hypeWarp: args.hypeWarp }),
          ...(args.environmentName !== undefined && { environmentName: args.environmentName }),
          ...(args.stylePrompt !== undefined && { stylePrompt: args.stylePrompt }),
          ...(args.scenePrompt !== undefined && { scenePrompt: args.scenePrompt }),
          ...(args.continuityPrompt !== undefined && { continuityPrompt: args.continuityPrompt }),
          ...(args.cutStaging !== undefined && { cutStaging: args.cutStaging }),
          ...(args.noPlateCuts !== undefined && { noPlateCuts: args.noPlateCuts }),
        };

        ctx.db.saveShot(args.shotId, updated);
        return jsonResult({
          ok: true,
          shotId: args.shotId,
          updatedAt: ctx.db.getShotUpdatedAt(args.shotId),
          settings: {
            title: updated.title,
            duration: updated.duration,
            fps: updated.fps,
            cadence: updated.cadence,
            aspectRatio: updated.aspectRatio,
            passMode: updated.passMode,
            seedanceTier: updated.seedanceTier,
            includeDepthPass: updated.includeDepthPass,
            includeMaskPass: updated.includeMaskPass,
            cameraPresetId: updated.cameraPresetId,
            useAutoCameraCuts: updated.useAutoCameraCuts,
            lockToShotCamera: updated.lockToShotCamera,
            showGuides: updated.showGuides,
            respectAnatomy: updated.respectAnatomy,
            playbackMode: updated.playbackMode ?? 'smooth',
            collisionMode: updated.collisionMode ?? 'resolve',
            showCollisionContacts: updated.showCollisionContacts ?? false,
            hypeWarp: updated.hypeWarp,
            environmentName: updated.environmentName,
            stylePrompt: updated.stylePrompt,
            scenePrompt: updated.scenePrompt ?? '',
            continuityPrompt: updated.continuityPrompt ?? '',
            cutStaging: updated.cutStaging ?? {},
            noPlateCuts: updated.noPlateCuts ?? [],
          },
        });
      }
    );

    server.registerTool(
      'reset_samurai_duel',
      {
        title: 'Reset Samurai Duel',
        description:
          'Reset the shot (default: samurai-duel-60s) back to the factory 60s Two-Samurai Rain Duel choreography, camera cuts, and FX macros.',
        inputSchema: {
          shotId: shotIdSchema,
        },
      },
      async ({ shotId }) => {
        const fresh = createSamuraiDuelShot();
        ctx.db.saveShot(shotId, fresh);
        return jsonResult({
          ok: true,
          shotId,
          title: fresh.title,
          updatedAt: ctx.db.getShotUpdatedAt(shotId),
          stats: ctx.db.getStats(),
        });
      }
    );
  },
};
