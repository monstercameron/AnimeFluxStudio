import {
  analyzeSavedSequencePacing,
  analyzeSequencePacingInput,
  analyzeVideoFilePacing,
  listPacingPresets,
  setSequencePacingProfile,
  setSequencePacingProfileInput,
} from '../../server/pacing';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

export const pacingModule: McpToolModule = {
  name: 'pacing-tracker',
  description:
    'Quantitative cinema & anime pacing tracker grounded in James Cutting’s Cinemetrics research (ASL, CPM, 1/f shot-length variance CV, monotony streaks, cognitive fatigue zones, dead sags, exposition walls, climax escalation, and 22-minute broadcast runtime tracking).',
  register(server, ctx) {
    const readOnly = { readOnlyHint: true, idempotentHint: true };

    server.registerTool(
      'list_pacing_presets',
      {
        title: 'List Anime & Film Pacing Presets',
        description:
          'Browse the 5 research-backed pacing profiles (thriller_dread, sakuga_action, prestige_drama, classic_22min_anime, short_film_showcase) with target ASL, CPM, rhythmic variance (CV), fatigue/exposition limits, and runtime targets.',
        inputSchema: {},
        annotations: readOnly,
      },
      async () => jsonResult(listPacingPresets())
    );

    server.registerTool(
      'set_sequence_pacing_profile',
      {
        title: 'Set Sequence Pacing Profile & Rules',
        description:
          'Pin a persistent pacing profile (presetId, targetRuntimeSec, min/max ASL, minVarianceCv, director notes) onto a saved sequence. Once set, the Video Editor displays a live pacing & tension tracker AND edit_episode_timeline automatically returns a compact `pacingReminder` on every edit so you never drift off-rhythm.',
        inputSchema: {
          cutId: setSequencePacingProfileInput.shape.cutId,
          revision: setSequencePacingProfileInput.shape.revision,
          profile: setSequencePacingProfileInput.shape.profile,
        },
      },
      async (args) => {
        try {
          return jsonResult(setSequencePacingProfile(ctx.db.raw, args));
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'analyze_sequence_pacing',
      {
        title: 'Analyze Sequence or Video Pacing & Tension Curve',
        description:
          'Measure quantitative pacing metrics (ASL, Median Shot Length, CPM, shot-length variance CV, dialogue WPM, 0–100 tension curve, act breakdown, and pacing rule violations like metronome streaks, fatigue zones, dead sags, exposition walls, or flatline climaxes) on either a saved sequence (cutId, optionally scanning internal AI clip cuts) OR any rendered MP4 (path).',
        inputSchema: {
          cutId: analyzeSequencePacingInput.shape.cutId,
          path: analyzeSequencePacingInput.shape.path,
          detectInternalCuts: analyzeSequencePacingInput.shape.detectInternalCuts,
          presetId: analyzeSequencePacingInput.shape.presetId,
          targetRuntimeSec: analyzeSequencePacingInput.shape.targetRuntimeSec,
          bucketCount: analyzeSequencePacingInput.shape.bucketCount,
        },
        annotations: readOnly,
      },
      async (args) => {
        try {
          if (args.path) {
            return jsonResult(await analyzeVideoFilePacing(args));
          }
          return jsonResult(await analyzeSavedSequencePacing(ctx.db.raw, args));
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );
  },
};
