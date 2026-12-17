import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  analyzeVideoScopes,
  detectVideoCuts,
  extractVideoFilmstrip,
  videoCutsInput,
  videoFilmstripInput,
  videoScopesInput,
} from '../../server/videoScopes';
import { buildPrecisionMeta } from '../../server/audioPrecision';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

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

export const videoIntelModule: McpToolModule = {
  name: 'video-intelligence',
  description:
    'Broadcast-grade video scopes (luma waveform, vectorscope, RGB/YUV stack histogram, IRE/clipping telemetry), single-pass cutting intelligence (cuts, black spans, freeze spans, contiguous shots), and LRU-cached filmstrip thumbnails.',
  register(server) {
    const readOnly = { readOnlyHint: true };

    server.registerTool(
      'analyze_video_scopes',
      {
        title: 'Analyze Broadcast Video Scopes & Luma/Chroma Telemetry',
        description:
          'Analyze a single video frame from assets/ or exports/ for broadcast luma (0..255 and ITU-R 16..235 studio-swing IRE), exact clipped-white (>240) and crushed-black (<16) percentages, saturation, chroma cast, and diagnostic warnings, alongside a 3-panel composite PNG (Luma Waveform + Vectorscope + Stacked Histogram).',
        inputSchema: {
          path: videoScopesInput.shape.path,
          atSec: videoScopesInput.shape.atSec,
          frameNumber: videoScopesInput.shape.frameNumber,
          width: videoScopesInput.shape.width,
        },
        annotations: readOnly,
      },
      async (args) => {
        try {
          const res = await analyzeVideoScopes(args);
          const { imageBase64, mimeType, ...telemetry } = res;
          const precision = buildPrecisionMeta({
            timeResolutionMs: res.fps > 0 ? 1000 / res.fps : 0.1,
            fps: res.fps,
            lumaIrePrecision: 0.01,
            uncertaintyNote: `Frame-exact 8-bit luma/chroma scan at ${res.fps} fps (${(1000 / Math.max(1, res.fps)).toFixed(2)} ms/frame); studio-swing IRE (16=0, 235=100) rounded to 0.01 IRE.`,
          });
          return jsonWithImages({ ...telemetry, precision }, [{ dataBase64: imageBase64, mimeType }]);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'detect_video_cuts',
      {
        title: 'Detect Video Cuts, Black Spans, Freeze Spans & Shots',
        description:
          'Run single-pass FFmpeg cutting intelligence (scdet + blackdetect + freezedetect) on any video in assets/ or exports/ to return exact 4-decimal cut timestamps, black spans, frozen spans, and a contiguous shot table with frame counts.',
        inputSchema: {
          path: videoCutsInput.shape.path,
          sceneThreshold: videoCutsInput.shape.sceneThreshold,
          blackMinSec: videoCutsInput.shape.blackMinSec,
          blackPixelThresh: videoCutsInput.shape.blackPixelThresh,
          freezeMinSec: videoCutsInput.shape.freezeMinSec,
          freezeNoiseDb: videoCutsInput.shape.freezeNoiseDb,
        },
        annotations: readOnly,
      },
      async (args) => {
        try {
          const res = await detectVideoCuts(args);
          const precision = buildPrecisionMeta({
            timeResolutionMs: res.fps > 0 ? 1000 / res.fps : 0.1,
            fps: res.fps,
            uncertaintyNote: `Single-pass FFmpeg scdet/blackdetect/freezedetect aligned to exact video frames at ${res.fps} fps (${(1000 / Math.max(1, res.fps)).toFixed(2)} ms/frame).`,
          });
          return jsonResult({ ...res, precision });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'extract_video_filmstrip',
      {
        title: 'Extract Cached Video Filmstrip Thumbnails',
        description:
          'Extract 1–24 evenly spaced JPEG thumbnails over [startSeconds, endSeconds] from any video in assets/ or exports/ with an in-memory LRU cache for fast timeline and cut review.',
        inputSchema: {
          path: videoFilmstripInput.shape.path,
          count: videoFilmstripInput.shape.count,
          startSeconds: videoFilmstripInput.shape.startSeconds,
          endSeconds: videoFilmstripInput.shape.endSeconds,
          cellWidth: videoFilmstripInput.shape.cellWidth,
        },
        annotations: readOnly,
      },
      async (args) => {
        try {
          const res = await extractVideoFilmstrip(args);
          const { thumbnails, ...meta } = res;
          const thumbnailMeta = thumbnails.map(({ dataBase64: _b64, ...item }) => item);
          const images = thumbnails.map((t) => ({ dataBase64: t.dataBase64, mimeType: t.mimeType }));
          const precision = buildPrecisionMeta({
            timeResolutionMs: meta.fps > 0 ? 1000 / meta.fps : 0.1,
            fps: meta.fps,
            uncertaintyNote: `Evenly spaced JPEG keyframes snapped to nearest frame at ${meta.fps} fps.`,
          });
          return jsonWithImages({ ...meta, thumbnails: thumbnailMeta, precision }, images);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );
  },
};
