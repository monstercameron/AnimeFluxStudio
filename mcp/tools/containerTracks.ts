import {
  exportSequenceSrt,
  exportSequenceSrtInput,
  inspectContainerTracks,
  inspectContainerTracksInput,
  muxContainerTracks,
  muxContainerTracksInput,
} from '../../server/containerTracks';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

export const containerTracksModule: McpToolModule = {
  name: 'container-tracks',
  description:
    'Native MP4/MOV/MKV container soft-subtitle tracks (mov_text / srt), sidecar .srt export (from sequence layers or cached STT transcripts), FFMETADATA1 chapter marker muxing, and ffprobe container track inspection.',
  register(server, ctx) {
    const readOnly = { readOnlyHint: true, idempotentHint: true };

    server.registerTool(
      'inspect_container_tracks',
      {
        title: 'Inspect MP4/MOV/MKV Chapters & Subtitle Streams',
        description:
          'Run ffprobe on any studio video file in exports/ or assets/ to list all embedded container chapter markers (startSec, endSec, exact frame numbers, titles) and native subtitle streams (codec, language, title, default flag) with 1 ms precision metadata.',
        inputSchema: {
          path: inspectContainerTracksInput.shape.path,
        },
        annotations: readOnly,
      },
      async (args) => {
        try {
          return jsonResult(await inspectContainerTracks(args));
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'export_sequence_srt',
      {
        title: 'Export Sequence Subtitles as .srt (Layers or STT)',
        description:
          'Generate a clean UTF-8 SubRip (.srt) subtitle file at 1 ms precision from either the sequence’s visible subtitle layers ("layers") or its cached word-level STT transcripts ("stt"). Optionally saves directly to a studio-relative .srt path under exports/ or assets/.',
        inputSchema: {
          cutId: exportSequenceSrtInput.shape.cutId,
          source: exportSequenceSrtInput.shape.source,
          includeSpeakers: exportSequenceSrtInput.shape.includeSpeakers,
          savePath: exportSequenceSrtInput.shape.savePath,
        },
      },
      async (args) => {
        try {
          return jsonResult(await exportSequenceSrt(ctx.db.raw, args));
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'mux_container_tracks',
      {
        title: 'Mux Native Soft Subtitles & Chapter Markers Into Video',
        description:
          'Losslessly (-c:v copy -c:a copy, zero re-encoding) mux a native soft-subtitle track (mov_text in MP4/MOV, srt in MKV) and/or FFMETADATA1 chapter markers directly into an existing video file, with optional sidecar .srt export. Verified automatically via ffprobe.',
        inputSchema: {
          videoPath: muxContainerTracksInput.shape.videoPath,
          outputPath: muxContainerTracksInput.shape.outputPath,
          subtitleSrtText: muxContainerTracksInput.shape.subtitleSrtText,
          subtitleSrtPath: muxContainerTracksInput.shape.subtitleSrtPath,
          subtitleLanguage: muxContainerTracksInput.shape.subtitleLanguage,
          subtitleTitle: muxContainerTracksInput.shape.subtitleTitle,
          chapters: muxContainerTracksInput.shape.chapters,
          cutId: muxContainerTracksInput.shape.cutId,
          containerTitle: muxContainerTracksInput.shape.containerTitle,
          emitSidecarSrt: muxContainerTracksInput.shape.emitSidecarSrt,
        },
      },
      async (args) => {
        try {
          return jsonResult(await muxContainerTracks(ctx.db.raw, args));
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );
  },
};
