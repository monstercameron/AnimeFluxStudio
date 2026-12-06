import { z } from 'zod';
import { compileSeedancePrompt, seedanceParts } from '../../src/core/compiler';
import { resolveShotReferenceImages } from '../../server/videoGenerator';
import { errorResult, jsonResult, McpToolModule, shotIdSchema } from '../registry';
import { buildShotBreakdown } from '../../server/shotBreakdown';
import { breakdownMarkdown } from '../../src/core/shotBreakdown';

export const seedanceModule: McpToolModule = {
  name: 'seedance',
  description: 'Compile Seedance 2.5 / 2.0 reference-to-video prompts and fal.ai request payloads',
  register(server, ctx) {
    server.registerTool(
      'compile_seedance_prompt',
      {
        title: 'Compile Seedance Prompt',
        description:
          'Compile the exact fal.ai Seedance endpoint, @ImageN/@VideoN bindings, segment prompt, JSON payload, and warnings for a shot at a given timestamp.',
        inputSchema: {
          shotId: shotIdSchema,
          currentTime: z
            .number()
            .min(0)
            .default(0)
            .describe('Playhead timestamp in seconds (selects the pass it falls in; shots longer than the tier allows are split at camera cuts, outside spoken lines)'),
        },
      },
      async ({ shotId, currentTime }) => {
        const shot = ctx.db.loadShot(shotId);
        if (!shot) return errorResult(`Shot "${shotId}" not found.`);

        // The shot's spoken lines are quoted in the prompt and never split between passes
        const lines = ctx.db
          .listAudioTracks(shotId)
          .filter((t) => t.kind === 'dialogue' && t.durationSec > 0)
          .map((t) => ({ start: t.startTime, end: t.startTime + t.durationSec, characterId: t.characterId, text: t.textOrPrompt }));
        // Number the @Image tags from the pictures the studio will actually send with this part
        const parts = seedanceParts(shot, lines);
        const part = parts.find((p) => currentTime < p.end - 1e-6) ?? parts[parts.length - 1];
        const refs = resolveShotReferenceImages(ctx.db, shotId, { start: part.start, end: part.end }).slice(0, 9);
        const pictures = {
          sheets: refs.filter((r) => r.kind === 'character' && r.actorId).map((r) => r.actorId as string),
          environment: refs.some((r) => r.kind === 'environment'),
        };
        const compiled = compileSeedancePrompt(shot, currentTime, lines, pictures);
        return jsonResult({
          shotId,
          currentTime,
          ...compiled,
          pictures: refs.map((r, i) => ({ tag: `@Image${i + 1}`, kind: r.kind, label: r.label, file: r.filePath })),
        });
      }
    );
    server.registerTool(
      'get_shot_list',
      {
        title: 'Get Shot List',
        description:
          'The whole story of the current series as a shot list for review before any spend: every shot in story order as the passes it would be sent in, with the length of each pass, its camera cuts, spoken lines, reference pictures and estimated cost at 480p, 720p and 1080p, the takes and guide video already made of it and whether a clip is still needed, plus totals and what has been spent so far. Reads only; sends nothing. Prompts are long, so they are left out unless includePrompts is true. format "markdown" returns one document for a person to read.',
        inputSchema: {
          includePrompts: z.boolean().default(false).describe('Include the full prompt text of every pass'),
          format: z.enum(['json', 'markdown']).default('json').describe('"markdown" returns the list as a document with the prompts in full'),
        },
        annotations: { readOnlyHint: true },
      },
      async ({ includePrompts, format }) => {
        const breakdown = buildShotBreakdown(ctx.db);
        if (format === 'markdown') return { content: [{ type: 'text' as const, text: breakdownMarkdown(breakdown) }] };
        if (includePrompts) return jsonResult(breakdown);
        return jsonResult({
          ...breakdown,
          episodes: breakdown.episodes.map((e) => ({
            ...e,
            scenes: e.scenes.map((sc) => ({
              ...sc,
              shots: sc.shots.map((sh) => ({ ...sh, passes: sh.passes.map(({ prompt, ...rest }) => ({ ...rest, promptChars: prompt.length })) })),
            })),
          })),
        });
      }
    );
  },
};
