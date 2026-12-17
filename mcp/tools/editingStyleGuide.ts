import { z } from 'zod';
import {
  MURCH_RULE_OF_SIX,
  VIDEO_EDITING_STRATEGIES,
  editingShotIntentSchema,
  recommendEditingStrategiesInput,
  recommendShotEditingStrategies,
} from '../../server/editingStyleGuide';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

export const editingStyleGuideModule: McpToolModule = {
  name: 'editing-style-guide',
  description:
    'Human-audience video editing style guide (Walter Murch Rule of Six, anime Ma & three-beat escalation, J/L-cuts, eye-trace & scale contrast, sakuga hit-stop, and dialogue-safe cutting) that serves 1–5 optimal strategies per shot.',
  register(server) {
    const readOnly = { readOnlyHint: true, idempotentHint: true };

    server.registerTool(
      'get_editing_style_guide',
      {
        title: 'Get Video Editing Style Guide',
        description:
          'Read the studio Video Editing Style Guide grounded in Walter Murch’s Rule of Six and anime enshutsu/sakuga craft. Optionally filter by shot intent (e.g. "action_fight", "dialogue_drama", "suspense_thriller", "emotional_climax") to review human-audience psychology, framing, rhythm, audio bridges, and pitfalls.',
        inputSchema: {
          intent: editingShotIntentSchema
            .optional()
            .describe('Optional shot intent filter. Omit to read the full style guide.'),
        },
        annotations: readOnly,
      },
      async ({ intent }) => {
        try {
          const strategies = intent
            ? VIDEO_EDITING_STRATEGIES.filter((s) => s.intents.includes(intent))
            : [...VIDEO_EDITING_STRATEGIES];
          return jsonResult({
            title: 'AnimeFlux Studio — Human-Audience Video Editing Style Guide',
            murchRuleOfSix: MURCH_RULE_OF_SIX,
            filterIntent: intent ?? null,
            strategyCount: strategies.length,
            strategies,
            v2vAudioRule:
              'Send ONLY clean character voices + 3D pre-vis + visual style refs + shot description into V2V — layer continuous ambience and full musical score in 4-bus editorial post.',
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'recommend_shot_editing_strategies',
      {
        title: 'Recommend 1–5 Optimal Editing Strategies for a Shot',
        description:
          'Returns 1 to 5 optimal, audience-first editing & shot-design strategies tailored to a specific shot (fight, dialogue, atmosphere, emotional climax, thriller dread, flashback, or montage). Call before blocking cameras, pacing cuts, or editing a sequence so every cut serves human emotion, story, rhythm, and eye-trace.',
        inputSchema: {
          intent: recommendEditingStrategiesInput.shape.intent,
          title: recommendEditingStrategiesInput.shape.title,
          description: recommendEditingStrategiesInput.shape.description,
          durationSec: recommendEditingStrategiesInput.shape.durationSec,
          hasDialogue: recommendEditingStrategiesInput.shape.hasDialogue,
          actorCount: recommendEditingStrategiesInput.shape.actorCount,
          maxStrategies: recommendEditingStrategiesInput.shape.maxStrategies,
        },
        annotations: readOnly,
      },
      async (args) => {
        try {
          return jsonResult(recommendShotEditingStrategies(args));
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );
  },
};
