import { z } from 'zod';
import { clampPoseToHumanLimits } from '../../src/core/anatomy';
import { getPresetPose } from '../../src/core/poses';
import { PROP_LIBRARY } from '../../src/core/props';
import type { ActorTrack } from '../../src/core/types';
import {
  errorResult,
  hairStyleSchema,
  jsonResult,
  McpToolModule,
  partialPaletteSchema,
  proportionSchema,
  shotIdSchema,
  vec3Schema,
} from '../registry';

const propIdSchema = z.enum([
  'none',
  'katana',
  'bokken',
  'wakizashi',
  'odachi',
  'saya',
  'naginata',
  'yari',
  'bo_staff',
  'kanabo',
  'yumi',
  'shuriken',
  'tessen',
  'paper_lantern',
  'sake_gourd',
  'scroll',
  'kasa_hat',
  'greatsword',
  'longsword',
  'scimitar',
  'rapier',
  'energy_saber',
  'dagger',
  'kunai',
  'pistol',
  'revolver',
  'smg',
  'rifle',
  'sniper_rifle',
  'shotgun',
  'raygun',
  'phone',
  'flip_phone',
  'scanner',
  'datapad',
  'scouter',
  'visor',
  'binoculars',
  'book',
  'umbrella',
  'coffee_cup',
  'briefcase',
  'staff',
]);

export const actorsModule: McpToolModule = {
  name: 'actors',
  description: 'Add, customize, equip hand props, and remove anime dummy actors in a shot',
  register(server, ctx) {
    server.registerTool(
      'list_prop_presets',
      {
        title: 'List Prop Library',
        description:
          'List all swappable 3D anime blocking hand props (samurai & swords: katana, bokken, wakizashi, odachi, bo_staff, greatsword, longsword, scimitar, rapier, energy_saber, dagger, kunai; firearms: pistol, revolver, smg, rifle, sniper_rifle, shotgun, raygun; tech: phone, flip_phone, scanner, datapad, scouter, visor, binoculars; everyday & magic).',
        inputSchema: {},
      },
      async () => jsonResult({ count: PROP_LIBRARY.length, props: PROP_LIBRARY })
    );

    server.registerTool(
      'add_actor',
      {
        title: 'Add Actor',
        description:
          'Add a new character rig to a shot with proportions, hair proxy, cloak/katana toggles, palette hex colors, and an initial keyframe at t=0.',
        inputSchema: {
          shotId: shotIdSchema,
          id: z.string().min(1).describe('Unique actor ID within the shot (e.g., "akira")'),
          name: z.string().min(1).describe('Display name of the character'),
          proportion: proportionSchema.default('shonen'),
          hairStyle: hairStyleSchema.default('spiky'),
          showCloak: z.boolean().default(true),
          showKatana: z.boolean().default(true),
          rightHandProp: propIdSchema.optional().describe('Right-hand prop ID from list_prop_presets'),
          leftHandProp: propIdSchema.default('none').describe('Left-hand prop ID from list_prop_presets'),
          palette: partialPaletteSchema.optional(),
          initialPosePreset: z
            .string()
            .default('ready_stance')
            .describe('Pose preset ID for the initial t=0 keyframe'),
          initialPosition: vec3Schema
            .default([0, 0, 0])
            .describe('World [x, y, z] offset in meters for the initial keyframe'),
          initialYawDeg: z
            .number()
            .default(0)
            .describe('Initial hips Y-axis facing angle in degrees'),
        },
      },
      async (args) => {
        const shot = ctx.db.loadShot(args.shotId);
        if (!shot) return errorResult(`Shot "${args.shotId}" not found.`);
        if (shot.actors.some((a) => a.character.id === args.id)) {
          return errorResult(`Actor "${args.id}" already exists in shot "${args.shotId}".`);
        }

        let pose = getPresetPose(args.initialPosePreset);
        pose.rootPos = [
          args.initialPosition[0],
          args.initialPosition[1] + pose.rootPos[1],
          args.initialPosition[2],
        ];
        pose.bones.hips[1] += args.initialYawDeg;
        if (shot.respectAnatomy) {
          pose = clampPoseToHumanLimits(pose);
        }

        const newActor: ActorTrack = {
          character: {
            id: args.id,
            name: args.name,
            proportion: args.proportion,
            hairStyle: args.hairStyle,
            showCloak: args.showCloak,
            showKatana: args.showKatana,
            rightHandProp: args.rightHandProp ?? (args.showKatana ? 'katana' : 'none'),
            leftHandProp: args.leftHandProp,
            semanticOffset: shot.actors.length,
            palette: {
              skin: args.palette?.skin ?? '#f6d5c3',
              hair: args.palette?.hair ?? '#1e293b',
              outfitPrimary: args.palette?.outfitPrimary ?? '#6366f1',
              outfitSecondary: args.palette?.outfitSecondary ?? '#0f172a',
              accent: args.palette?.accent ?? '#f59e0b',
            },
          },
          keyframes: [
            {
              id: `${args.shotId}-${args.id}-kf-1`,
              time: 0,
              label: 'Initial Pose',
              easing: 'hold',
              pose,
            },
          ],
        };

        shot.actors.push(newActor);
        ctx.db.saveShot(args.shotId, shot);

        return jsonResult({
          ok: true,
          shotId: args.shotId,
          actor: newActor.character,
          initialKeyframeId: newActor.keyframes[0].id,
          actorCount: shot.actors.length,
        });
      }
    );

    server.registerTool(
      'update_actor',
      {
        title: 'Update Actor',
        description:
          'Update an actor’s name, proportion preset, hairStyle, showCloak, showKatana, or palette hex colors.',
        inputSchema: {
          shotId: shotIdSchema,
          actorId: z.string().min(1).describe('ID of the actor to update'),
          name: z.string().min(1).optional(),
          proportion: proportionSchema.optional(),
          hairStyle: hairStyleSchema.optional(),
          showCloak: z.boolean().optional(),
          showKatana: z.boolean().optional(),
          rightHandProp: propIdSchema.optional().describe('Right-hand prop ID from list_prop_presets'),
          leftHandProp: propIdSchema.optional().describe('Left-hand prop ID from list_prop_presets'),
          palette: partialPaletteSchema.optional(),
        },
      },
      async (args) => {
        const shot = ctx.db.loadShot(args.shotId);
        if (!shot) return errorResult(`Shot "${args.shotId}" not found.`);

        const actor = shot.actors.find((a) => a.character.id === args.actorId);
        if (!actor) return errorResult(`Actor "${args.actorId}" not found in shot "${args.shotId}".`);

        actor.character = {
          ...actor.character,
          ...(args.name !== undefined && { name: args.name }),
          ...(args.proportion !== undefined && { proportion: args.proportion }),
          ...(args.hairStyle !== undefined && { hairStyle: args.hairStyle }),
          ...(args.showCloak !== undefined && { showCloak: args.showCloak }),
          ...(args.showKatana !== undefined && { showKatana: args.showKatana }),
          ...(args.rightHandProp !== undefined && {
            rightHandProp: args.rightHandProp,
            showKatana: args.rightHandProp !== 'none',
          }),
          ...(args.leftHandProp !== undefined && { leftHandProp: args.leftHandProp }),
          palette: {
            ...actor.character.palette,
            ...(args.palette ?? {}),
          },
        };

        ctx.db.saveShot(args.shotId, shot);
        return jsonResult({
          ok: true,
          shotId: args.shotId,
          character: actor.character,
        });
      }
    );

    server.registerTool(
      'remove_actor',
      {
        title: 'Remove Actor',
        description: 'Remove an actor and all of their keyframes from a shot (requires at least 1 remaining actor).',
        inputSchema: {
          shotId: shotIdSchema,
          actorId: z.string().min(1).describe('ID of the actor to remove'),
        },
      },
      async ({ shotId, actorId }) => {
        const shot = ctx.db.loadShot(shotId);
        if (!shot) return errorResult(`Shot "${shotId}" not found.`);

        const idx = shot.actors.findIndex((a) => a.character.id === actorId);
        if (idx === -1) return errorResult(`Actor "${actorId}" not found in shot "${shotId}".`);
        if (shot.actors.length <= 1) {
          return errorResult('Cannot remove the last remaining actor from a shot.');
        }

        shot.actors.splice(idx, 1);
        ctx.db.saveShot(shotId, shot);
        return jsonResult({
          ok: true,
          shotId,
          removedActorId: actorId,
          remainingActors: shot.actors.map((a) => ({ id: a.character.id, name: a.character.name })),
        });
      }
    );
  },
};
