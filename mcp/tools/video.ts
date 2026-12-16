import { z } from 'zod';
import { getDefaults, saveDefaults } from '../../server/settings';
import {
  buildMiniMaxH3Workflow,
  generateAnimeVideo,
  getLocalH3Status,
  promoteVideoDraft,
  resolveShotReferenceImages,
  syncVideoRender,
  VideoBackendId,
} from '../../server/videoGenerator';
import { errorResult, jsonResult, McpToolModule, shotIdSchema } from '../registry';
import { listBackgroundPlates, paintBackgroundPlates } from '../../server/backgroundPlates';
import { plateCutsInRange } from '../../src/core/backgroundPlates';

const VIDEO_BACKEND_ENUM = z.enum([
  'seedance-2.0',
  'seedance-2.0-fast',
  'seedance-2.5-us',
  'seedance-2.5-flash',
  'kling-4.5-i2v',
  'kling-4.5-t2v',
  'kling-4.0-r2v',
  'kling-4.0-flash-r2v',
  'minimax-h3-local',
]);

export const videoModule: McpToolModule = {
  name: 'video',
  description:
    'Configure video defaults, inspect shot reference images, generate anime video (Kling 4.5 Preview, Kling 4.0 V2V, Seedance 2.0/2.5 on fal.ai, or local MiniMax H3), promote Kling 4.5 480p drafts to 1080p, and sync/cache remote outputs locally with full job logs',
  register(server, ctx) {
    server.registerTool(
      'configure_video_defaults',
      {
        title: 'Get or Set Video Generation Defaults',
        description:
          'Read or update the studio default video model and resolution (defaults to 480p drafts until production-ready). Also reports local MiniMax H3 GPU readiness.',
        inputSchema: {
          videoModel: VIDEO_BACKEND_ENUM.optional(),
          videoResolution: z.enum(['480p', '720p', '1080p']).optional(),
        },
      },
      async (args) => {
        const defaults =
          args.videoModel || args.videoResolution
            ? saveDefaults({
                ...(args.videoModel ? { videoModel: args.videoModel } : {}),
                ...(args.videoResolution ? { videoResolution: args.videoResolution } : {}),
              })
            : getDefaults();
        return jsonResult({
          defaults: {
            videoModel: defaults.videoModel,
            videoResolution: defaults.videoResolution,
          },
          localH3: getLocalH3Status(),
        });
      }
    );

    server.registerTool(
      'list_shot_references',
      {
        title: 'List Shot Reference Images',
        description:
          'List the ordered auto-attached character sheets and 2D environment reference images (<Picture 1>..<Picture N> / @Image1..@ImageN) for a shot.',
        inputSchema: { shotId: shotIdSchema },
      },
      async ({ shotId }) => {
        const refs = resolveShotReferenceImages(ctx.db, shotId);
        return jsonResult({ shotId, count: refs.length, references: refs });
      }
    );

    server.registerTool(
      'list_background_plates',
      {
        title: 'List Background Plates',
        description:
          'One reference background per camera angle of a shot: the set seen from each camera cut with the characters taken out (saved whenever a guide video is rendered in the Export dialog), plus its ChatGPT Image painting when one exists. `missing` lists cuts with no plate yet; `stale` plates were taken before the cut changed and need a new guide render. Seedance gets the angles of each pass after the character sheets and the environment painting.',
        inputSchema: { shotId: shotIdSchema },
      },
      async ({ shotId }) => {
        const shot = ctx.db.loadShot(shotId);
        if (!shot) return errorResult(`Shot ${shotId} was not found.`);
        const plates = listBackgroundPlates(ctx.db, shotId);
        const cuts = plateCutsInRange(shot, 0, shot.duration);
        const missing = cuts
          .filter((c) => !plates.some((p) => p.cutId === c.id))
          .map((c) => ({ cutId: c.id, actLabel: c.actLabel, startTime: c.startTime, endTime: c.endTime }));
        return jsonResult({
          shotId,
          angles: cuts.length,
          plates: plates.length,
          painted: plates.filter((p) => p.paintedPath).length,
          stale: plates.filter((p) => !p.current).map((p) => p.cutId),
          missing,
          items: plates,
        });
      }
    );

    server.registerTool(
      'paint_background_plates',
      {
        title: 'Paint Background Plates with ChatGPT Image',
        description:
          "Turn a shot's background plates into finished anime background paintings with ChatGPT Image (OpenAI gpt-image, the image model chosen in Settings unless `model` is given), keeping each camera angle's layout. WARNING: this is a paid OpenAI call per plate (one picture each); check list_background_plates and use `cutIds` to paint only what you mean to. Plates that already have a painting are skipped unless `redo`. Every painting of the shot after the first is asked to match the first (or the environment's own painting), so all angles of one place agree; pass `styleImagePath` to match another shot's painting.",
        inputSchema: {
          shotId: shotIdSchema,
          cutIds: z.array(z.string()).optional().describe('Only these cuts; default every plate of the shot'),
          redo: z.boolean().optional(),
          model: z.string().optional().describe('gpt-image model; default the one in Settings'),
          quality: z.enum(['low', 'medium', 'high']).default('high'),
          styleImagePath: z.string().optional().describe('A finished background painting the new ones must match'),
        },
      },
      async ({ shotId, ...opts }) => {
        try {
          const r = await paintBackgroundPlates(ctx.db, shotId, opts);
          return jsonResult({ shotId, painted: r.painted.length, skipped: r.skipped, failed: r.failed, items: r.painted });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'list_video_renders',
      {
        title: 'List Video Renders & Takes',
        description: 'List all exported screening videos and generated anime takes stored in SQLite for a shot, including per-clip cost (USD), job log paths, and local cached MP4 URLs.',
        inputSchema: { shotId: shotIdSchema },
      },
      async ({ shotId }) => {
        const renders = ctx.db.listVideoRenders(shotId);
        const costSummary = ctx.db.getVideoCostSummary(shotId);
        return jsonResult({ shotId, count: renders.length, costSummary, renders });
      }
    );

    server.registerTool(
      'video_cost_summary',
      {
        title: 'Video Generation Cost Summary',
        description: 'Report total USD spend, clip counts, and seconds generated per video backend for one shot or across the entire studio.',
        inputSchema: {
          shotId: shotIdSchema.optional(),
          allShots: z.boolean().default(false),
        },
      },
      async ({ shotId, allShots }) => jsonResult(ctx.db.getVideoCostSummary(allShots ? undefined : shotId))
    );

    server.registerTool(
      'sync_video_render',
      {
        title: 'Sync & Cache Video Render Locally',
        description:
          'Read a render job log (_job.json), check fal.ai queue status if still pending/uncached, download & cache the finished MP4 locally in exports/<shotId>/, and update SQLite.',
        inputSchema: {
          shotId: shotIdSchema,
          renderId: z.string().min(1),
          falKey: z.string().optional(),
        },
      },
      async (args) => {
        try {
          const result = await syncVideoRender(ctx.db, args);
          return jsonResult({ ok: true, ...result });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'build_minimax_h3_workflow',
      {
        title: 'Build MiniMax H3 Ref2VA ComfyUI Workflow',
        description:
          'Generate a ready-to-run ComfyUI workflow JSON for local MiniMax H3 Ref2VA V2V using the base Q4 GGUF weights.',
        inputSchema: {
          prompt: z.string().min(5),
          guideVideoName: z.string().default('guide.mp4'),
          referenceImageNames: z.array(z.string()).default(['kuro_sheet.jpg']),
          fps: z.number().default(24),
          steps: z.number().int().min(4).max(50).default(20),
          seed: z.number().int().optional(),
        },
      },
      async (args) => jsonResult({ workflow: buildMiniMaxH3Workflow(args) })
    );

    server.registerTool(
      'generate_anime_video',
      {
        title: 'Generate Anime Video (Kling 4.5/4.0, Seedance 2.0/2.5 fal.ai, or MiniMax H3 Local)',
        description:
          'Generate anime video using Kling 4.5 Preview (I2V/T2V with 480p Draft Mode), Kling 4.0 R2V / Flash R2V (V2V), Seedance 2.0/2.5 (fal.ai), or local MiniMax H3 Ref2VA. guidePath/guideUrl are optional for Kling 4.5 T2V and for Kling 4.5 I2V when startImagePath is provided. Persists a _job.json log so assets can always be downloaded & cached locally.',
        inputSchema: {
          shotId: shotIdSchema,
          backend: VIDEO_BACKEND_ENUM.optional(),
          prompt: z.string().min(5),
          guidePath: z
            .string()
            .min(1)
            .optional()
            .describe(
              "Path to the screening MP4 (optional for Kling 4.5 T2V, or Kling 4.5 I2V when startImagePath is provided). The file must be inside the studio's assets or exports folder."
            ),
          guideUrl: z.string().min(1).optional(),
          startImagePath: z
            .string()
            .min(1)
            .optional()
            .describe("Optional start keyframe image path for Kling 4.5 I2V. The file must be inside the studio's assets or exports folder."),
          endImagePath: z
            .string()
            .min(1)
            .optional()
            .describe("Optional end keyframe image path for Kling 4.5 I2V. The file must be inside the studio's assets or exports folder."),
          depthPath: z
            .string()
            .optional()
            .describe("Optional depth video path. The file must be inside the studio's assets or exports folder."),
          maskPath: z
            .string()
            .optional()
            .describe("Optional mask video path. The file must be inside the studio's assets or exports folder."),
          aspectRatio: z.string().default('16:9'),
          durationSec: z.number().min(1).max(45).default(10),
          resolution: z.enum(['480p', '720p', '1080p']).optional(),
          videoFrames: z.number().int().min(22).max(362).optional(),
          steps: z.number().int().min(4).max(30).optional(),
          cfgScale: z.number().min(1.0).max(7.0).optional(),
          negativePrompt: z.string().optional(),
          generateAudio: z.boolean().default(true),
          extraRefImagePaths: z
            .array(z.string())
            .max(10)
            .optional()
            .describe("Extra reference image paths. Each file must be inside the studio's assets or exports folder."),
          falKey: z.string().optional(),
          comfyUrl: z
            .string()
            .optional()
            .describe('Optional ComfyUI address. It must be a localhost address (localhost, 127.0.0.1 or ::1).'),
        },
      },
      async (args) => {
        try {
          const defaults = getDefaults();
          const backend = (args.backend ?? defaults.videoModel ?? 'seedance-2.5-us') as VideoBackendId;
          const resolution = (args.resolution ?? defaults.videoResolution ?? '480p') as '480p' | '720p' | '1080p';
          const render = await generateAnimeVideo(ctx.db, {
            ...args,
            backend,
            resolution,
          });
          return jsonResult({ ok: true, render });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'promote_video_draft',
      {
        title: 'Promote Kling 4.5 480p Draft to 1080p',
        description:
          'Promote a completed Kling 4.5 Preview 480p draft render to full 1080p via fal.ai draft-to-video using its draft_id ($0.197/s). Polls asynchronously, downloads & caches the 1080p MP4 locally in exports/<shotId>/, and saves a new video render record.',
        inputSchema: {
          shotId: shotIdSchema,
          renderId: z.string().min(1),
          draftId: z.string().min(1).optional().describe('Optional explicit Kling 4.5 draft_id override (e.g. fala1_...)'),
          falKey: z.string().optional(),
        },
      },
      async (args) => {
        try {
          const render = await promoteVideoDraft(ctx.db, args);
          return jsonResult({ ok: true, render });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );
  },
};
