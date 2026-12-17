import { runSceneV2vChain, runSceneV2vChainInput } from '../../server/sceneV2vChain';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

export const sceneV2vChainModule: McpToolModule = {
  name: 'scene-v2v-chain',
  description:
    'Budget-Capped Sequential V2V Scene Runner with automatic $0.01 2D cel first-frame repaint, prev_end.png shot-to-shot chaining, strict voices-only V2V audio enforcement, automated post-render QA gate + prompt-patched retry, checkpoint resume, and hard maxBudgetUsd protection.',
  register(server, ctx) {
    server.registerTool(
      'run_scene_v2v_chain',
      {
        title: 'Run Budget-Capped Sequential Scene V2V Chain',
        description:
          'Plan (dryRun: true, default) or execute (dryRun: false) a style-locked sequential Meta Muse Video 2 V2V/R2V chain across every shot in a scene. Enforces the studio voices-only V2V audio rule (ONLY clean dialogue stems; NEVER musical score or SFX/ambience), optionally repaints each shot’s opening 3D guide frame into 2D cel anime ($0.01/shot via Muse Image 2 Edit), extracts the previous shot’s final rendered frame (prev_end.png at -0.08s) as a continuity anchor for the next shot, runs audit_v2v_take after each render with automatic fix-hint retry on reject, persists a per-shot checkpoint under exports/v2v-chains/<sceneId>.checkpoint.json for crash-safe resume, and strictly enforces maxBudgetUsd before starting and before every pass/retry. Returns exact USD costs and uniform frame-duration precision metadata.',
        inputSchema: {
          sceneId: runSceneV2vChainInput.shape.sceneId,
          masterStyleKeyframePath: runSceneV2vChainInput.shape.masterStyleKeyframePath,
          artDirectionLock: runSceneV2vChainInput.shape.artDirectionLock,
          backend: runSceneV2vChainInput.shape.backend,
          repaintFirstFrames: runSceneV2vChainInput.shape.repaintFirstFrames,
          chainPrevEndFrame: runSceneV2vChainInput.shape.chainPrevEndFrame,
          autoQaGate: runSceneV2vChainInput.shape.autoQaGate,
          maxRetriesPerShot: runSceneV2vChainInput.shape.maxRetriesPerShot,
          maxBudgetUsd: runSceneV2vChainInput.shape.maxBudgetUsd,
          shotIds: runSceneV2vChainInput.shape.shotIds,
          resumeFromCheckpoint: runSceneV2vChainInput.shape.resumeFromCheckpoint,
          dryRun: runSceneV2vChainInput.shape.dryRun,
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
        },
      },
      async (args) => {
        try {
          const result = await runSceneV2vChain(ctx.db, args);
          return jsonResult({ ok: true, ...result });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );
  },
};
