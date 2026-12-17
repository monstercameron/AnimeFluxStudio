import {
  addSakugaImpactHit,
  addSakugaImpactHitInput,
  applyJlCut,
  applyJlCutInput,
} from '../../server/editorialMacros';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

export const editorialMacrosModule: McpToolModule = {
  name: 'editorial-macros',
  description:
    'One-call anime editorial macros (`apply_jl_cut`, `add_sakuga_impact_hit`) with frame-exact video splits, 48 kHz / 0.1 ms audio precision, and built-in STT Dialogue Cut Guard checks.',
  register(server, ctx) {
    server.registerTool(
      'apply_jl_cut',
      {
        title: 'Apply Anime J-Cut or L-Cut Across Clip Boundary',
        description:
          'One-call editorial macro that creates a frame-locked, 48 kHz sample-aligned J-cut (incoming clip audio leads before the visual cut) or L-cut (outgoing clip audio bridges past the visual cut) at clips[boundaryClipIndex - 1] | clips[boundaryClipIndex]. Automatically detaches the target clip audio (muting the picture clip to prevent doubling), applies smooth equal-power fades, runs the STT Dialogue Cut Guard against cached transcripts, and supports dryRun preview.',
        inputSchema: applyJlCutInput.shape,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      async (args) => {
        try {
          const out = await applyJlCut(ctx.db.raw, args);
          return jsonResult(out);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'add_sakuga_impact_hit',
      {
        title: 'Add Sakuga Impact Flash, Hit-Stop & Camera Punch',
        description:
          'One-call sakuga anime impact macro: splits the clip cleanly around [targetFrame, targetFrame + flashFrames] (snapping atSec to the nearest exact sequence frame, with atFrame taking precedence), applies the high-key impact flash effect, optional freeze-frame hit-stop (freezeStart), kinetic camera punch-in & Dutch tilt transform, places a frame-locked timeline marker, optionally drops a frame-locked SFX audio cue, and returns exact frame/audio precision metadata. Supports dryRun preview.',
        inputSchema: addSakugaImpactHitInput.shape,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
        },
      },
      async (args) => {
        try {
          const out = await addSakugaImpactHit(ctx.db.raw, args);
          return jsonResult(out);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );
  },
};
