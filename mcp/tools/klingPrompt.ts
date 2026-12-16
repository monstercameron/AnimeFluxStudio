import { z } from 'zod';
import {
  formatKling45Prompt,
  KLING45_GUIDE_SECTIONS,
  KLING45_MAX_DURATION_SEC,
  KLING45_MIN_DURATION_SEC,
  KLING45_PROMPT_GUIDE,
  klingPromptInputSchema,
  lintKling45Prompt,
} from '../../server/klingPromptBuilder';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

const guideSectionSchema = z
  .enum(KLING45_GUIDE_SECTIONS)
  .optional()
  .describe(
    'Optional section filter to fetch a single playbook chapter (modelSpecs, coreFormula, cameraVocabulary, multiShotRules, animeSakugaBestPractices, antiFreezeRules, moderationSafetyMap, draftTo1080pWorkflow, templates).',
  );

export const klingPromptModule: McpToolModule = {
  name: 'kling-prompt',
  description:
    'Official Kling 4.5 Preview prompting playbook, structured multi-beat prompt formatter with exact 480p Draft / 1080p USD cost estimates, and pre-flight prompt linter.',
  register(server) {
    const readOnly = { readOnlyHint: true };

    server.registerTool(
      'get_kling45_prompt_guide',
      {
        title: 'Get Kling 4.5 Preview Prompting Playbook',
        description:
          'Return the verified Kling 4.5 Preview prompting playbook: model specs (3-45s, 16k tokens, $0.049/s 480p Draft, $0.197/s 1080p), 5-part formula, landmark-anchored camera vocabulary, multi-shot timeline syntax, anti-freeze rules, fal.ai moderation safety map, Draft-to-1080p workflow, and ready-to-adapt templates.',
        inputSchema: {
          section: guideSectionSchema,
        },
        annotations: readOnly,
      },
      async ({ section }) => {
        try {
          if (section) {
            return jsonResult({
              version: KLING45_PROMPT_GUIDE.version,
              section,
              data: KLING45_PROMPT_GUIDE[section],
            });
          }
          return jsonResult(KLING45_PROMPT_GUIDE);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    );

    server.registerTool(
      'format_kling45_prompt',
      {
        title: 'Format Structured Kling 4.5 Prompt',
        description:
          'Compile structured scene context, immutable subject anchors, timed multi-shot beats, landmark-anchored camera moves, director keywords, and optional native audio into a production-ready Kling 4.5 Preview prompt with automatic pre-flight lint diagnostics and exact 480p Draft / 1080p USD cost estimates.',
        inputSchema: klingPromptInputSchema.shape,
        annotations: readOnly,
      },
      async (args) => {
        try {
          const result = formatKling45Prompt(args);
          return jsonResult(result);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    );

    server.registerTool(
      'lint_kling45_prompt',
      {
        title: 'Lint Kling 4.5 Prompt Pre-Flight',
        description:
          'Audit any raw Kling 4.5 prompt before spending fal.ai credits: detects freeze/static opening traps, fal.ai 422 moderation false-positives, contradictory camera moves, wasted API parameter tokens (4K/1080p/16:9/duration), missing subject anchors, and multi-shot beat timing gaps.',
        inputSchema: {
          prompt: z.string().describe('Raw Kling 4.5 prompt text to audit before video generation.'),
          durationSec: z
            .number()
            .min(KLING45_MIN_DURATION_SEC)
            .max(KLING45_MAX_DURATION_SEC)
            .optional()
            .describe('Optional target clip duration in seconds (3-45) to validate timed beat coverage and upper bounds.'),
          mode: z
            .enum(['i2v', 't2v'])
            .optional()
            .describe('Optional Kling 4.5 endpoint mode ("i2v" or "t2v").'),
        },
        annotations: readOnly,
      },
      async ({ prompt, durationSec, mode }) => {
        try {
          const result = lintKling45Prompt(prompt, { durationSec, mode });
          return jsonResult(result);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    );
  },
};
