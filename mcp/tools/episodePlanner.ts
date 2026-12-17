import { episodePlanInput, planEpisodeBudgetAndPacing } from '../../server/episodePlanner';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

export const episodePlannerModule: McpToolModule = {
  name: 'episode-planner',
  description:
    '22-minute anime episode shot-list, classic act pacing (Cold Open/OP/Act A/Eyecatch/Act B/Cliffhanger/ED), per-shot human-audience editing strategy blueprint, and itemized USD production budget planner.',
  register(server, { db }) {
    const readOnly = { readOnlyHint: true, idempotentHint: true };

    server.registerTool(
      'plan_episode_budget_and_pacing',
      {
        title: 'Plan Episode Shot-List, Act Pacing & USD Budget',
        description:
          'Reads an episode’s Writers’ Room scenes and script lines from SQLite and generates a frame-exact 22-minute anime production plan: classic act structure (cold_open -> op -> act_a -> eyecatch -> act_b -> cliffhanger -> ed), V2V-segment-sized shots (4–22s, never splitting a dialogue line across shots), top 3 auto-attached human-audience editing strategies per shot, optional director style guidance, pacing warnings, itemized USD budget (V2V + retries + Muse Image 2 anchors + ElevenLabs voice + fal-scribe-v2 STT audit), and uniform frame-rate precision metadata.',
        inputSchema: {
          episodeId: episodePlanInput.shape.episodeId,
          targetRuntimeMin: episodePlanInput.shape.targetRuntimeMin,
          fps: episodePlanInput.shape.fps,
          includeOpEd: episodePlanInput.shape.includeOpEd,
          v2vBackend: episodePlanInput.shape.v2vBackend,
          resolution: episodePlanInput.shape.resolution,
          includeMuseImage2Anchors: episodePlanInput.shape.includeMuseImage2Anchors,
          retryMultiplier: episodePlanInput.shape.retryMultiplier,
          wordsPerSecond: episodePlanInput.shape.wordsPerSecond,
          directorStyleIds: episodePlanInput.shape.directorStyleIds,
        },
        annotations: readOnly,
      },
      async (args) => {
        try {
          const plan = planEpisodeBudgetAndPacing(db.raw, args);
          return jsonResult(plan);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );
  },
};
