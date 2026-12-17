import { auditV2vTake, auditV2vTakeInput } from '../../server/renderQaGate';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

export const renderQaGateModule: McpToolModule = {
  name: 'render-qa-gate',
  description:
    'Automated Post-V2V Render QA Gate verifying STT script fidelity, visual style drift against the Episode Master Style Keyframe, dead freeze tails / black frames, broadcast video scopes, and EBU R128 audio loudness before a take enters an episode cut.',
  register(server, ctx) {
    server.registerTool(
      'audit_v2v_take',
      {
        title: 'Audit V2V Render Take (Post-Render QA Gate)',
        description:
          'Run the automated Post-V2V Render QA Gate on any rendered clip in exports/ or assets/ before placing it in an episode cut. Verifies (1) video continuity (black frames, dead trailing AI freeze tails, internal hard cuts, exact fps & frame count), (2) broadcast video scopes (studio-swing IRE, highlight clipping, crushed blacks, chroma cast), (3) EBU R128 audio loudness & true-peak ceiling (catching dead-silence plunges or clipping), (4) optional visual style drift vs the Episode Master 2D Style Keyframe (exposure, saturation, UV chroma cast, and Sobel 2D cel edge crispness vs 3D CG smoothing), and (5) optional STT dialogue script fidelity (word recall & ordered LCS match). Returns an overall pass/warn/reject verdict, 0–100 score, prioritized issues with fix hints, speech-safe safeTrimSuggestion bounds, and uniform precision metadata.',
        inputSchema: {
          path: auditV2vTakeInput.shape.path,
          expectedDialogue: auditV2vTakeInput.shape.expectedDialogue,
          masterStyleKeyframePath: auditV2vTakeInput.shape.masterStyleKeyframePath,
          runSttIfMissing: auditV2vTakeInput.shape.runSttIfMissing,
          minLufs: auditV2vTakeInput.shape.minLufs,
          maxTruePeakDbtp: auditV2vTakeInput.shape.maxTruePeakDbtp,
          maxFreezeTailSec: auditV2vTakeInput.shape.maxFreezeTailSec,
        },
        annotations: {
          readOnlyHint: false,
          idempotentHint: true,
        },
      },
      async (args) => {
        try {
          const result = await auditV2vTake(ctx.db.raw, args);
          return jsonResult(result);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );
  },
};
