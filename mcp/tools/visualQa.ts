import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  exportShotGuide,
  matchesActorToken,
  matchesPropToken,
  renderShotPreviewFrames,
  resolveShotLayerVisibility,
  type ShotLayerFilter,
} from '../../server/headlessViewport';
import {
  checkVideoContinuity,
  compareGuideAndTake,
  extractVideoFrame,
  inspectVideoFrames,
} from '../../server/videoQa';
import { resolveEnvironment } from '../../src/core/environments';
import { SHOT_LAYER_NAMES, type ShotLayerName, type ShotState } from '../../src/core/types';
import { errorResult, jsonResult, McpToolModule, shotIdSchema } from '../registry';

const headlessPassModeSchema = z.enum(['guide', 'flat', 'depth', 'mask', 'edges']);
const shotLayerNameSchema = z.enum(SHOT_LAYER_NAMES);

const layerFilterInputFields = {
  hideLayers: z
    .array(shotLayerNameSchema)
    .optional()
    .describe('Temporarily hide these 3D layers for this render (actors, props, ground, sky, grid, contacts, actorWeapons).'),
  onlyLayers: z
    .array(shotLayerNameSchema)
    .optional()
    .describe('Isolate ONLY these 3D layers for this render (overrides persisted hiddenLayers without mutating the shot).'),
  hideActors: z
    .array(z.string().min(1))
    .optional()
    .describe('Temporarily hide actors matching these IDs or names (case-insensitive).'),
  onlyActors: z
    .array(z.string().min(1))
    .optional()
    .describe('Isolate ONLY actors matching these IDs or names (case-insensitive).'),
  hideProps: z
    .array(z.string().min(1))
    .optional()
    .describe('Temporarily hide stage props matching these IDs or labels (case-insensitive).'),
  onlyProps: z
    .array(z.string().min(1))
    .optional()
    .describe('Isolate ONLY stage props matching these IDs or labels (case-insensitive).'),
};

function extractLayerFilter(args: ShotLayerFilter): ShotLayerFilter | undefined {
  const filter: ShotLayerFilter = {};
  if (args.hideLayers !== undefined) filter.hideLayers = args.hideLayers;
  if (args.onlyLayers !== undefined) filter.onlyLayers = args.onlyLayers;
  if (args.hideActors !== undefined) filter.hideActors = args.hideActors;
  if (args.onlyActors !== undefined) filter.onlyActors = args.onlyActors;
  if (args.hideProps !== undefined) filter.hideProps = args.hideProps;
  if (args.onlyProps !== undefined) filter.onlyProps = args.onlyProps;
  return Object.keys(filter).length > 0 ? filter : undefined;
}

function buildShotLayerReport(shotId: string, shot: ShotState) {
  const resolved = resolveShotLayerVisibility(shot);
  const stageProps = resolveEnvironment(shot).stageProps;
  return {
    shotId,
    visibleLayers: resolved.visibleLayers,
    hiddenLayers: resolved.hiddenLayers,
    actors: shot.actors.map((a) => ({
      id: a.character.id,
      name: a.character.name,
      visible: !resolved.hiddenActorIdSet.has(a.character.id),
    })),
    props: stageProps.map((p) => ({
      id: p.id,
      label: p.label,
      kind: p.kind,
      visible: !resolved.hiddenPropIdSet.has(p.id),
    })),
  };
}

const normalizedCropSchema = z
  .object({
    x: z.number().min(0).lt(1).describe('Normalized left edge in [0, 1)'),
    y: z.number().min(0).lt(1).describe('Normalized top edge in [0, 1)'),
    w: z.number().gt(0).max(1).describe('Normalized width in (0, 1]'),
    h: z.number().gt(0).max(1).describe('Normalized height in (0, 1]'),
  })
  .describe(
    'Optional normalized 0..1 zoom crop (e.g. { x: 0.35, y: 0.35, w: 0.25, h: 0.25 } for 4x inspection on hands, sword hilts, hips, or faces).'
  );

function jsonWithImages(
  data: Record<string, unknown>,
  images: Array<{ dataBase64: string; mimeType: 'image/png' | 'image/jpeg' }>
): CallToolResult {
  const content: CallToolResult['content'] = [
    {
      type: 'text',
      text: JSON.stringify(data, null, 2),
    },
  ];
  for (const img of images) {
    content.push({
      type: 'image',
      mimeType: img.mimeType,
      data: img.dataBase64,
    });
  }
  return { content };
}

export const visualQaModule: McpToolModule = {
  name: 'visual-qa',
  description:
    'Visual QA inspection (frame extraction, high-res cropped frame inspection, guide-vs-take side-by-side comparison, automated continuity/freeze/border checks) and headless 3D shot preview / MP4 guide export.',
  register(server, ctx) {
    const readOnly = { readOnlyHint: true };

    server.registerTool(
      'extract_video_frame',
      {
        title: 'Extract Single Full-Resolution Video Frame',
        description:
          'Extract a single crisp full-resolution PNG frame at `atSec` from any video in assets/ or exports/ into exports/frames/ (default). Useful for saving reference still frames or inspecting key beats.',
        inputSchema: {
          path: z.string().min(1).describe('Video path inside assets/ or exports/.'),
          atSec: z.number().min(0).describe('Timestamp in seconds to extract.'),
          outDir: z
            .string()
            .optional()
            .describe('Optional output folder inside exports/ (defaults to exports/frames).'),
          outName: z.string().optional().describe('Optional PNG filename (defaults to <stem>_t<sec>_<hash>.png).'),
        },
      },
      async (args) => {
        try {
          const res = await extractVideoFrame(args);
          return jsonResult(res);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'inspect_video_frames',
      {
        title: 'Inspect Video Frames (Contact Sheet or Full-Res + Zoom Crop)',
        description:
          'Visually inspect any video in assets/ or exports/ (not limited to saved episode cuts). Supports explicit timestamps (`times`), explicit `frameNumbers`, or evenly spaced `count` (default 6, max 16). Use normalized `crop` (0..1) to zoom 4x on hands, scabbards, sword hilts, hips, or faces. Set `fullRes: true` (up to 4 frames) for native full-resolution PNG images instead of a contact sheet.',
        inputSchema: {
          path: z.string().min(1).describe('Video path inside assets/ or exports/.'),
          times: z.array(z.number().min(0)).min(1).max(16).optional().describe('Explicit timestamps in seconds.'),
          frameNumbers: z
            .array(z.number().int().min(0))
            .min(1)
            .max(16)
            .optional()
            .describe('Explicit zero-based frame numbers.'),
          count: z
            .number()
            .int()
            .min(1)
            .max(16)
            .optional()
            .describe('Number of evenly spaced frames when times/frameNumbers are omitted (default 6, or 4 for fullRes).'),
          crop: normalizedCropSchema.optional(),
          fullRes: z
            .boolean()
            .optional()
            .describe('Return native full-resolution PNG image(s) (up to 4 frames) instead of a contact sheet.'),
          maxWidth: z
            .number()
            .int()
            .min(160)
            .max(1280)
            .optional()
            .describe('Per-cell width in pixels for contact sheet mode (default 640, max 1280).'),
        },
        annotations: readOnly,
      },
      async (args) => {
        try {
          const res = await inspectVideoFrames(args);
          const { images, imageBase64: _b64, ...meta } = res;
          return jsonWithImages(meta, images);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'compare_guide_and_take',
      {
        title: 'Compare 3D Guide vs Generated Anime Take Side-by-Side',
        description:
          'Extract matched timestamps from both a 3D guide MP4 and a generated anime take MP4 and stack them cleanly side-by-side (640px left = guide, 640px right = take -> 1280px rows) in a single high-res comparison JPEG so you can verify silhouette, blocking, hand props, and screen-side fidelity in one call.',
        inputSchema: {
          guidePath: z.string().min(1).describe('Path to the 3D guide MP4 inside assets/ or exports/.'),
          takePath: z.string().min(1).describe('Path to the generated anime take MP4 inside assets/ or exports/.'),
          times: z
            .array(z.number().min(0))
            .min(1)
            .max(12)
            .optional()
            .describe('Optional explicit matched timestamps in seconds.'),
          count: z
            .number()
            .int()
            .min(1)
            .max(12)
            .optional()
            .describe('Number of evenly spaced matched timestamps across min(guide, take) duration (default 6).'),
        },
        annotations: readOnly,
      },
      async (args) => {
        try {
          const res = await compareGuideAndTake(args);
          const { imageBase64, mimeType, ...meta } = res;
          return jsonWithImages(meta, [{ dataBase64: imageBase64, mimeType }]);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'check_video_continuity',
      {
        title: 'Automated Video Continuity Check (Cuts, Freezes, Black Borders)',
        description:
          'Run automated FFmpeg QA checks on any video in assets/ or exports/: (1) scdet scene-change detection for unexpected hard cuts / visual jumps, (2) freezedetect for unintended held/frozen frames, and (3) cropdetect border luma scan for black letterbox/pillarbox edges.',
        inputSchema: {
          path: z.string().min(1).describe('Video path inside assets/ or exports/.'),
          jumpThreshold: z
            .number()
            .gt(0)
            .max(100)
            .optional()
            .describe('FFmpeg scdet threshold (0..100, default 10; lower = more sensitive to visual jumps).'),
          borderThreshold: z
            .number()
            .min(0)
            .max(255)
            .optional()
            .describe('Luma limit (0..255, default 16) for detecting black letterbox/pillarbox borders.'),
          freezeDurationSec: z
            .number()
            .gt(0)
            .optional()
            .describe('Minimum static duration in seconds to flag as a frozen span (default 0.4).'),
        },
        annotations: readOnly,
      },
      async (args) => {
        try {
          const res = await checkVideoContinuity(args);
          return jsonResult(res);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'render_shot_preview',
      {
        title: 'Headless 3D Shot Preview & Actor Framing Telemetry',
        description:
          'Headlessly render 1–12 3D preview frames of a shot (zero browser/WebGL dependency) using the real AnimeDummyRig, collision/footing tracks, camera cuts, and stage props. Returns both the crisp preview image(s) and exact normalized 2D screen positions of every actor (head, hips, left/right hands, bounding box, and off-screen clipping alerts).',
        inputSchema: {
          shotId: shotIdSchema,
          times: z
            .array(z.number().min(0))
            .min(1)
            .max(12)
            .optional()
            .describe('Explicit timestamps in seconds to render (up to 12).'),
          count: z
            .number()
            .int()
            .min(1)
            .max(12)
            .optional()
            .describe('Number of evenly spaced frames when times is omitted (default 6).'),
          passMode: headlessPassModeSchema
            .optional()
            .describe('Render pass style: guide (cel-shaded), flat, depth, mask, or edges. Defaults to shot passMode.'),
          width: z.number().int().min(64).max(1920).optional().describe('Per-frame width in pixels.'),
          height: z.number().int().min(64).max(1920).optional().describe('Per-frame height in pixels.'),
          showContacts: z
            .boolean()
            .optional()
            .describe('Overlay collision contact markers (red=hit, yellow=clash, cyan=world) in guide pass.'),
          ...layerFilterInputFields,
        },
        annotations: readOnly,
      },
      async ({ shotId, hideLayers, onlyLayers, hideActors, onlyActors, hideProps, onlyProps, ...opts }) => {
        try {
          const shot = ctx.db.loadShot(shotId);
          if (!shot) return errorResult(`Shot not found: ${shotId}`);
          const layers = extractLayerFilter({ hideLayers, onlyLayers, hideActors, onlyActors, hideProps, onlyProps });
          const res = await renderShotPreviewFrames(shot, { shotId, ...opts, layers });
          const { imageBase64, mimeType, ...meta } = res;
          return jsonWithImages({ shotId, ...meta }, [{ dataBase64: imageBase64, mimeType }]);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'export_shot_guide',
      {
        title: 'Headless 3D Guide Video Export (MP4)',
        description:
          'Headlessly render [startSec, endSec] of a shot directly into an H.264 yuv420p 24fps guide MP4 at exports/<safeShot>/<passMode>-headless-<timestamp>.mp4 (ready for fal.ai / Seedance / Kling V2V) with zero browser dependency.',
        inputSchema: {
          shotId: shotIdSchema,
          startSec: z.number().min(0).optional().describe('Start timestamp in seconds (default 0).'),
          endSec: z.number().gt(0).optional().describe('End timestamp in seconds (default shot duration).'),
          fps: z.number().int().min(6).max(30).optional().describe('Source animation sampling fps (default shot fps, muxed into 24fps container).'),
          passMode: headlessPassModeSchema
            .optional()
            .describe('Render pass style: guide, flat, depth, mask, or edges (default shot passMode).'),
          width: z.number().int().min(64).max(1920).optional().describe('Output width in pixels (default 720p for shot aspectRatio).'),
          height: z.number().int().min(64).max(1920).optional().describe('Output height in pixels.'),
          showContacts: z.boolean().optional().describe('Overlay collision contact markers in guide pass.'),
          ...layerFilterInputFields,
        },
      },
      async ({ shotId, hideLayers, onlyLayers, hideActors, onlyActors, hideProps, onlyProps, ...opts }) => {
        try {
          const layers = extractLayerFilter({ hideLayers, onlyLayers, hideActors, onlyActors, hideProps, onlyProps });
          const res = await exportShotGuide(ctx.db, shotId, { ...opts, layers });
          return jsonResult(res);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'get_shot_layers',
      {
        title: 'Get 3D Shot Layer Visibility',
        description:
          'Inspect the current 3D layer visibility state of a shot: visibleLayers, hiddenLayers, per-actor visibility, and per-stage-prop visibility.',
        inputSchema: {
          shotId: shotIdSchema,
        },
        annotations: readOnly,
      },
      async ({ shotId }) => {
        try {
          const shot = ctx.db.loadShot(shotId);
          if (!shot) return errorResult(`Shot not found: ${shotId}`);
          return jsonResult(buildShotLayerReport(shotId, shot));
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'set_shot_layer_visibility',
      {
        title: 'Set 3D Shot Layer Visibility (Hide / Show / Solo)',
        description:
          'Persist 3D shot layer visibility (hide/show/solo layers, actors, or stage props) on a shot in SQLite. Pass `reset: true` to restore all layers, actors, and props to visible.',
        inputSchema: {
          shotId: shotIdSchema,
          hideLayers: z.array(shotLayerNameSchema).optional().describe('Layers to hide.'),
          showLayers: z.array(shotLayerNameSchema).optional().describe('Layers to show (unhide).'),
          onlyLayers: z.array(shotLayerNameSchema).optional().describe('Solo ONLY these layers (hides all other layers).'),
          hideActors: z.array(z.string().min(1)).optional().describe('Actors (ID or name, case-insensitive) to hide.'),
          showActors: z.array(z.string().min(1)).optional().describe('Actors (ID or name, case-insensitive) to show.'),
          onlyActors: z.array(z.string().min(1)).optional().describe('Solo ONLY these actors (hides all other actors).'),
          hideProps: z.array(z.string().min(1)).optional().describe('Stage props (ID or label, case-insensitive) to hide.'),
          showProps: z.array(z.string().min(1)).optional().describe('Stage props (ID or label, case-insensitive) to show.'),
          onlyProps: z.array(z.string().min(1)).optional().describe('Solo ONLY these stage props (hides all other props).'),
          reset: z.boolean().optional().describe('Reset all hidden layers, actors, and stage props back to fully visible.'),
        },
      },
      async (args) => {
        try {
          const shot = ctx.db.loadShot(args.shotId);
          if (!shot) return errorResult(`Shot not found: ${args.shotId}`);

          const stageProps = resolveEnvironment(shot).stageProps;
          const hiddenLayersSet = new Set<ShotLayerName>(args.reset ? [] : (shot.layerVisibility?.hiddenLayers ?? []));
          const hiddenActorIdSet = new Set<string>(args.reset ? [] : (shot.layerVisibility?.hiddenActorIds ?? []));
          const hiddenPropIdSet = new Set<string>(args.reset ? [] : (shot.layerVisibility?.hiddenPropIds ?? []));

          if (args.onlyLayers !== undefined) {
            hiddenLayersSet.clear();
            const allow = new Set<ShotLayerName>(args.onlyLayers);
            for (const l of SHOT_LAYER_NAMES) {
              if (!allow.has(l)) hiddenLayersSet.add(l);
            }
          }
          if (args.hideLayers) {
            for (const l of args.hideLayers) hiddenLayersSet.add(l);
          }
          if (args.showLayers) {
            for (const l of args.showLayers) hiddenLayersSet.delete(l);
          }

          if (args.onlyActors !== undefined) {
            hiddenActorIdSet.clear();
            for (const actor of shot.actors) {
              if (!args.onlyActors.some((tok) => matchesActorToken(actor, tok))) {
                hiddenActorIdSet.add(actor.character.id);
              }
            }
          }
          if (args.hideActors) {
            for (const actor of shot.actors) {
              if (args.hideActors.some((tok) => matchesActorToken(actor, tok))) {
                hiddenActorIdSet.add(actor.character.id);
              }
            }
          }
          if (args.showActors) {
            for (const actor of shot.actors) {
              if (args.showActors.some((tok) => matchesActorToken(actor, tok))) {
                hiddenActorIdSet.delete(actor.character.id);
              }
            }
          }

          if (args.onlyProps !== undefined) {
            hiddenPropIdSet.clear();
            for (const prop of stageProps) {
              if (!args.onlyProps.some((tok) => matchesPropToken(prop, tok))) {
                hiddenPropIdSet.add(prop.id);
              }
            }
          }
          if (args.hideProps) {
            for (const prop of stageProps) {
              if (args.hideProps.some((tok) => matchesPropToken(prop, tok))) {
                hiddenPropIdSet.add(prop.id);
              }
            }
          }
          if (args.showProps) {
            for (const prop of stageProps) {
              if (args.showProps.some((tok) => matchesPropToken(prop, tok))) {
                hiddenPropIdSet.delete(prop.id);
              }
            }
          }

          const hiddenLayers = SHOT_LAYER_NAMES.filter((l) => hiddenLayersSet.has(l));
          const hiddenActorIds = shot.actors.map((a) => a.character.id).filter((id) => hiddenActorIdSet.has(id));
          const hiddenPropIds = stageProps.map((p) => p.id).filter((id) => hiddenPropIdSet.has(id));

          if (hiddenLayers.length === 0 && hiddenActorIds.length === 0 && hiddenPropIds.length === 0) {
            delete shot.layerVisibility;
          } else {
            shot.layerVisibility = { hiddenLayers, hiddenActorIds, hiddenPropIds };
          }

          ctx.db.saveShot(args.shotId, shot);
          return jsonResult({ ok: true, ...buildShotLayerReport(args.shotId, shot) });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );
  },
};
