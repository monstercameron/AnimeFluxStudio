import {
  preflightEpisodeMaster,
  preflightEpisodeMasterInput,
} from '../../server/masterQcGate';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

export const masterQcGateModule: McpToolModule = {
  name: 'master-qc-gate',
  description:
    'One-call Broadcast Master QC Preflight Gate auditing finished exported episode MP4s end-to-end (EBU R128 loudness & true peak, multi-point broadcast video scopes, container chapters & soft subtitles, optional black/freeze continuity, and optional cached STT dialogue cut guard).',
  register(server, ctx) {
    const readOnly = { readOnlyHint: true, idempotentHint: true };

    server.registerTool(
      'preflight_episode_master',
      {
        title: 'Broadcast Master QC Preflight Gate',
        description:
          'One-call end-to-end broadcast/streaming QC preflight for any exported episode MP4 in exports/ or assets/. Runs ffprobe container inspection (chapters & native soft-subtitle streams), 48 kHz EBU R128 loudness/true-peak/LRA metering, multi-point interior broadcast video scopes (8%..92% of runtime, skipping fade cards), optional full-file black/freeze continuity detection, and optional cached STT dialogue cut guard when cutId is supplied. Returns a single BROADCAST_READY: PASS | PASS_WITH_WARNINGS | FAIL scorecard with uniform precision metadata.',
        inputSchema: {
          path: preflightEpisodeMasterInput.shape.path,
          cutId: preflightEpisodeMasterInput.shape.cutId,
          targetLufs: preflightEpisodeMasterInput.shape.targetLufs,
          lufsToleranceLu: preflightEpisodeMasterInput.shape.lufsToleranceLu,
          maxTruePeakDbtp: preflightEpisodeMasterInput.shape.maxTruePeakDbtp,
          maxLraLu: preflightEpisodeMasterInput.shape.maxLraLu,
          sampleCount: preflightEpisodeMasterInput.shape.sampleCount,
          maxClippedWhitePct: preflightEpisodeMasterInput.shape.maxClippedWhitePct,
          maxCrushedBlackPct: preflightEpisodeMasterInput.shape.maxCrushedBlackPct,
          requireChapters: preflightEpisodeMasterInput.shape.requireChapters,
          requireSoftSubtitles: preflightEpisodeMasterInput.shape.requireSoftSubtitles,
          checkContinuity: preflightEpisodeMasterInput.shape.checkContinuity,
        },
        annotations: readOnly,
      },
      async (args) => {
        try {
          const result = await preflightEpisodeMaster(ctx.db.raw, args);
          return jsonResult(result);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );
  },
};
