import { z } from 'zod';
import {
  cloneEnvironment,
  cloneStageProps,
  describeEnvironment,
  ENVIRONMENT_PRESETS,
  getEnvironmentPreset,
  getStagePropKindDef,
  resolveEnvironment,
  STAGE_PROP_KINDS,
} from '../../src/core/environments';
import type { ShotState, StageProp } from '../../src/core/types';
import {
  errorResult,
  hexColorSchema,
  jsonResult,
  McpContext,
  McpToolModule,
  shotIdSchema,
  stagePropKindSchema,
  timeOfDaySchema,
  vec3Schema,
  weatherSchema,
} from '../registry';

/** Loads a shot with its environment made explicit (legacy shots get the default stage). */
function loadWithEnvironment(ctx: McpContext, shotId: string): ShotState | null {
  const shot = ctx.db.loadShot(shotId);
  if (!shot) return null;
  const resolved = resolveEnvironment(shot);
  return { ...shot, environment: resolved.environment, stageProps: resolved.stageProps };
}

function summary(shot: ShotState) {
  const { environment, stageProps } = resolveEnvironment(shot);
  return {
    environmentName: shot.environmentName,
    promptDescription: describeEnvironment(environment),
    environment,
    stageProps,
  };
}

export const environmentModule: McpToolModule = {
  name: 'environment',
  description: 'Environment presets, lighting/weather/fog, and stage set pieces (pillars, walls, bamboo, torii...)',
  register(server, ctx) {
    server.registerTool(
      'list_environment_presets',
      {
        title: 'List Environment Presets',
        description: 'List ready-made stages (lighting + weather + set pieces), e.g. moonlit courtyard, sunset rooftop, snowy shrine.',
        inputSchema: {},
      },
      async () =>
        jsonResult({
          presets: ENVIRONMENT_PRESETS.map((p) => ({
            id: p.id,
            name: p.name,
            environmentName: p.environmentName,
            description: p.description,
            timeOfDay: p.settings.timeOfDay,
            weather: p.settings.weather,
            stagePropCount: p.stageProps.length,
          })),
        })
    );

    server.registerTool(
      'get_environment',
      {
        title: 'Get Environment',
        description: "Read a shot's environment: lighting, weather, fog, colors and every stage prop with its id and transform.",
        inputSchema: { shotId: shotIdSchema },
      },
      async ({ shotId }) => {
        const shot = ctx.db.loadShot(shotId);
        if (!shot) return errorResult(`Shot "${shotId}" not found.`);
        return jsonResult({ shotId, usingLegacyDefault: !shot.environment, ...summary(shot) });
      }
    );

    server.registerTool(
      'apply_environment_preset',
      {
        title: 'Apply Environment Preset',
        description:
          'Replace the shot environment with a preset (lighting, weather, fog, colors and its set pieces). Set keepStageProps to keep the current props and only change the look.',
        inputSchema: {
          shotId: shotIdSchema,
          presetId: z.string().min(1).describe('Preset id from list_environment_presets'),
          keepStageProps: z.boolean().default(false),
          updateEnvironmentName: z
            .boolean()
            .default(true)
            .describe("Also set the shot's environmentName (used in the Seedance prompt) to the preset's name"),
        },
      },
      async ({ shotId, presetId, keepStageProps, updateEnvironmentName }) => {
        const preset = getEnvironmentPreset(presetId);
        if (!preset) {
          return errorResult(`Unknown preset "${presetId}". Available: ${ENVIRONMENT_PRESETS.map((p) => p.id).join(', ')}`);
        }
        const shot = loadWithEnvironment(ctx, shotId);
        if (!shot) return errorResult(`Shot "${shotId}" not found.`);
        shot.environment = cloneEnvironment(preset.settings);
        if (!keepStageProps) shot.stageProps = cloneStageProps(preset.stageProps);
        if (updateEnvironmentName) shot.environmentName = preset.environmentName;
        ctx.db.saveShot(shotId, shot);
        return jsonResult({ ok: true, shotId, presetId, ...summary(shot) });
      }
    );

    server.registerTool(
      'update_environment',
      {
        title: 'Update Environment',
        description:
          'Change any environment setting: time of day, weather, sky/ground colors, grid, ambient/key/rim light color and intensity, key light direction (azimuth 0 = light from +Z, 90 = from +X; elevation 0-90), fog color/density. Only the given fields change.',
        inputSchema: {
          shotId: shotIdSchema,
          environmentName: z.string().min(1).optional().describe('Setting name used in the Seedance prompt'),
          timeOfDay: timeOfDaySchema.optional(),
          weather: weatherSchema.optional(),
          skyColor: hexColorSchema.optional(),
          groundColor: hexColorSchema.optional(),
          gridVisible: z.boolean().optional(),
          ambientColor: hexColorSchema.optional(),
          ambientIntensity: z.number().min(0).max(5).optional(),
          keyLightColor: hexColorSchema.optional(),
          keyLightIntensity: z.number().min(0).max(10).optional(),
          keyLightAzimuthDeg: z.number().min(-360).max(360).optional(),
          keyLightElevationDeg: z.number().min(0).max(90).optional(),
          rimLightColor: hexColorSchema.optional(),
          rimLightIntensity: z.number().min(0).max(10).optional(),
          fogColor: hexColorSchema.optional(),
          fogDensity: z.number().min(0).max(0.3).optional().describe('0 = off, 0.02 light haze, 0.08 heavy fog'),
        },
      },
      async ({ shotId, environmentName, ...changes }) => {
        const shot = loadWithEnvironment(ctx, shotId);
        if (!shot) return errorResult(`Shot "${shotId}" not found.`);
        const defined = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));
        shot.environment = { ...shot.environment!, ...defined, presetId: Object.keys(defined).length ? 'custom' : shot.environment!.presetId };
        if (environmentName !== undefined) shot.environmentName = environmentName;
        ctx.db.saveShot(shotId, shot);
        return jsonResult({ ok: true, shotId, changed: Object.keys(defined), ...summary(shot) });
      }
    );

    server.registerTool(
      'list_stage_prop_kinds',
      {
        title: 'List Stage Prop Kinds',
        description: 'List the set-piece kinds you can place on the stage, with their default size and color.',
        inputSchema: {},
      },
      async () => jsonResult({ kinds: STAGE_PROP_KINDS })
    );

    server.registerTool(
      'add_stage_prop',
      {
        title: 'Add Stage Prop',
        description:
          'Place a set piece on the stage. position is the base point in world meters (y = 0 is the ground); scale multiplies the default size (for a pillar, scale Y = height in meters).',
        inputSchema: {
          shotId: shotIdSchema,
          kind: stagePropKindSchema,
          id: z.string().min(1).optional().describe('Unique id within the shot (auto-generated if omitted)'),
          label: z.string().min(1).optional(),
          position: vec3Schema,
          rotationYDeg: z.number().default(0),
          scale: vec3Schema.default([1, 1, 1]),
          color: hexColorSchema.optional(),
        },
      },
      async (args) => {
        const shot = loadWithEnvironment(ctx, args.shotId);
        if (!shot) return errorResult(`Shot "${args.shotId}" not found.`);
        const props = shot.stageProps!;
        let id = args.id ?? `${args.kind}-${props.length + 1}`;
        if (args.id && props.some((p) => p.id === id)) return errorResult(`Stage prop "${id}" already exists.`);
        let n = props.length + 1;
        while (props.some((p) => p.id === id)) id = `${args.kind}-${++n}`;
        const prop: StageProp = {
          id,
          kind: args.kind,
          label: args.label ?? getStagePropKindDef(args.kind).name,
          position: args.position,
          rotationYDeg: args.rotationYDeg,
          scale: args.scale,
          color: args.color ?? getStagePropKindDef(args.kind).defaultColor,
        };
        props.push(prop);
        ctx.db.saveShot(args.shotId, shot);
        return jsonResult({ ok: true, shotId: args.shotId, prop, stagePropCount: props.length });
      }
    );

    server.registerTool(
      'update_stage_prop',
      {
        title: 'Update Stage Prop',
        description: 'Move, rotate, rescale, recolor, relabel or change the kind of an existing stage prop. Only the given fields change.',
        inputSchema: {
          shotId: shotIdSchema,
          id: z.string().min(1),
          kind: stagePropKindSchema.optional(),
          label: z.string().min(1).optional(),
          position: vec3Schema.optional(),
          rotationYDeg: z.number().optional(),
          scale: vec3Schema.optional(),
          color: hexColorSchema.optional(),
        },
      },
      async ({ shotId, id, ...changes }) => {
        const shot = loadWithEnvironment(ctx, shotId);
        if (!shot) return errorResult(`Shot "${shotId}" not found.`);
        const idx = shot.stageProps!.findIndex((p) => p.id === id);
        if (idx === -1) return errorResult(`Stage prop "${id}" not found. Use get_environment to list ids.`);
        const defined = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));
        shot.stageProps![idx] = { ...shot.stageProps![idx], ...defined };
        ctx.db.saveShot(shotId, shot);
        return jsonResult({ ok: true, shotId, prop: shot.stageProps![idx] });
      }
    );

    server.registerTool(
      'remove_stage_prop',
      {
        title: 'Remove Stage Prop',
        description: 'Remove one set piece from the stage by id.',
        inputSchema: { shotId: shotIdSchema, id: z.string().min(1) },
      },
      async ({ shotId, id }) => {
        const shot = loadWithEnvironment(ctx, shotId);
        if (!shot) return errorResult(`Shot "${shotId}" not found.`);
        const before = shot.stageProps!.length;
        shot.stageProps = shot.stageProps!.filter((p) => p.id !== id);
        if (shot.stageProps.length === before) return errorResult(`Stage prop "${id}" not found.`);
        ctx.db.saveShot(shotId, shot);
        return jsonResult({ ok: true, shotId, removed: id, stagePropCount: shot.stageProps.length });
      }
    );

    server.registerTool(
      'clear_stage_props',
      {
        title: 'Clear Stage Props',
        description: 'Remove every set piece from the stage (an automatic backup is taken first; undo also works).',
        inputSchema: { shotId: shotIdSchema },
      },
      async ({ shotId }) => {
        const shot = loadWithEnvironment(ctx, shotId);
        if (!shot) return errorResult(`Shot "${shotId}" not found.`);
        const removed = shot.stageProps!.length;
        shot.stageProps = [];
        ctx.db.saveShot(shotId, shot);
        return jsonResult({ ok: true, shotId, removed });
      }
    );
  },
};
