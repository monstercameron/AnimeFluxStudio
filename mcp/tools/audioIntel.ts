import { z } from 'zod';
import { stemRoles } from '../../src/core/sequenceAudio';
import {
  audioPeaksInput,
  beatDetectInput,
  detectAudioBeats,
  detectAudioSilences,
  extractAudioPeaks,
  silenceDetectInput,
} from '../../server/audioIntelligence';
import type { AnimeFluxDB } from '../../server/db';
import { loadCut, withMixWindow } from '../../server/sequence';
import { currentSeriesId } from '../../server/series';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

function loadSavedSequence(db: AnimeFluxDB, sequenceId: string) {
  const activeSeries = currentSeriesId(db.raw);
  if (sequenceId === 'default' || sequenceId === 'current' || sequenceId === activeSeries) {
    return loadCut(db.raw);
  }
  return loadCut(db.raw, sequenceId);
}

const optionalPath = z
  .string()
  .min(1)
  .optional()
  .describe('Gallery audio/video path, or rendered sequence path. Provide either path or sequenceId.');

const optionalSequenceId = z
  .string()
  .min(1)
  .optional()
  .describe('Saved episode cut ID (or "default" / active series ID for the main series timeline). Provide either path or sequenceId.');

const optionalStem = z
  .enum(stemRoles)
  .optional()
  .describe('Optional audio bus or stem to isolate when analyzing a sequenceId (e.g. dialogue, music, effects, music_effects, production).');

export const audioIntelModule: McpToolModule = {
  name: 'audio-intelligence',
  description:
    'Full-precision 48 kHz waveform peak/RMS envelopes, silence & active-span detection with subtitle split points, and BPM/beat/downbeat grid detection.',
  register(server, ctx) {
    const readOnly = { readOnlyHint: true };

    server.registerTool(
      'detect_audio_silences',
      {
        title: 'Detect Audio Silences & Split Points',
        description:
          'Detect quiet gaps, active audio spans, and interior midpoint split points (ideal for dialogue chunking and subtitle splitting) at 48 kHz / 0.1 ms precision. Provide either a Gallery media path or a saved sequenceId (with optional stem).',
        inputSchema: {
          path: optionalPath,
          sequenceId: optionalSequenceId,
          stem: optionalStem,
          noiseDb: silenceDetectInput.shape.noiseDb,
          minDurationSec: silenceDetectInput.shape.minDurationSec,
          startSeconds: silenceDetectInput.shape.startSeconds,
          windowSeconds: silenceDetectInput.shape.windowSeconds,
        },
        annotations: readOnly,
      },
      async ({ path, sequenceId, stem, noiseDb, minDurationSec, startSeconds, windowSeconds }) => {
        if (Boolean(path) === Boolean(sequenceId)) {
          return errorResult('Provide exactly one of path or sequenceId.');
        }
        try {
          if (sequenceId) {
            const { sequence, revision } = loadSavedSequence(ctx.db, sequenceId);
            const data = await withMixWindow(
              sequence,
              startSeconds,
              windowSeconds,
              (file, duration) =>
                detectAudioSilences(
                  {
                    path: `sequence:${sequenceId}`,
                    noiseDb,
                    minDurationSec,
                    startSeconds,
                    windowSeconds,
                  },
                  { file, duration },
                ),
              stem,
            );
            return jsonResult({ ...data, sequenceId, revision, stem: stem ?? 'mix' });
          }
          const data = await detectAudioSilences({
            path: path!,
            noiseDb,
            minDurationSec,
            startSeconds,
            windowSeconds,
          });
          return jsonResult(data);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    );

    server.registerTool(
      'detect_audio_beats',
      {
        title: 'Detect Audio BPM, Beats & Downbeats',
        description:
          'Estimate musical tempo (BPM), confidence, beat timestamps, 4/4 downbeats, and optional frame numbers at 48 kHz / 10 ms onset resolution. Provide either a Gallery media path or a saved sequenceId (defaults fps to the sequence fps).',
        inputSchema: {
          path: optionalPath,
          sequenceId: optionalSequenceId,
          stem: optionalStem,
          startSeconds: beatDetectInput.shape.startSeconds,
          windowSeconds: beatDetectInput.shape.windowSeconds,
          minBpm: beatDetectInput.shape.minBpm,
          maxBpm: beatDetectInput.shape.maxBpm,
          fps: beatDetectInput.shape.fps,
        },
        annotations: readOnly,
      },
      async ({ path, sequenceId, stem, startSeconds, windowSeconds, minBpm, maxBpm, fps }) => {
        if (Boolean(path) === Boolean(sequenceId)) {
          return errorResult('Provide exactly one of path or sequenceId.');
        }
        try {
          if (sequenceId) {
            const { sequence, revision } = loadSavedSequence(ctx.db, sequenceId);
            const effectiveFps = fps ?? sequence.fps;
            const data = await withMixWindow(
              sequence,
              startSeconds,
              windowSeconds,
              (file, duration) =>
                detectAudioBeats(
                  {
                    path: `sequence:${sequenceId}`,
                    startSeconds,
                    windowSeconds,
                    minBpm,
                    maxBpm,
                    fps: effectiveFps,
                  },
                  { file, duration },
                ),
              stem,
            );
            return jsonResult({ ...data, sequenceId, revision, fps: effectiveFps, stem: stem ?? 'mix' });
          }
          const data = await detectAudioBeats({
            path: path!,
            startSeconds,
            windowSeconds,
            minBpm,
            maxBpm,
            fps,
          });
          return jsonResult(data);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    );

    server.registerTool(
      'get_audio_peaks',
      {
        title: 'Get Audio Waveform Peak & RMS Envelope',
        description:
          'Extract a compact normalized [0..1] peak and RMS waveform envelope across a media file or time range at 48 kHz sample accuracy, with LRU caching for fast timeline rendering.',
        inputSchema: {
          path: audioPeaksInput.shape.path,
          bins: audioPeaksInput.shape.bins,
          startSeconds: audioPeaksInput.shape.startSeconds,
          endSeconds: audioPeaksInput.shape.endSeconds,
        },
        annotations: readOnly,
      },
      async (args) => {
        try {
          const data = await extractAudioPeaks(args);
          return jsonResult(data);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    );
  },
};
