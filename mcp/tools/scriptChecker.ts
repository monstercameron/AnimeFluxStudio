import { z } from 'zod';
import { checkScriptAgainstWorldBible, scriptCheckerInputSchema } from '../../server/scriptChecker';
import { searchWorldBibleRag } from '../../server/worldBibleRag';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

export const scriptCheckerModule: McpToolModule = {
  name: 'script-checker',
  description:
    'Hybrid semantic + BM25 World Bible RAG search and ChatGPT Codex continuity/canon auditor (script_checker) for checking scripts, scenes, and episodes against established lore.',
  register(server, { db }) {
    const readOnly = { readOnlyHint: true };

    server.registerTool(
      'search_world_bible_rag',
      {
        title: 'Search World Bible (Hybrid RAG)',
        description:
          'Semantic + BM25 hybrid RAG search over the active series World Bible entries, World Timeline events, Series Story plotlines/subplots, and Cast Roster profiles. Uses cached OpenAI embeddings when available with automatic BM25 fallback.',
        inputSchema: {
          query: z.string().min(1).describe('Natural-language query, beat, or scene excerpt to match against World Bible canon.'),
          topK: z.number().int().min(1).max(50).optional().describe('Maximum matched canon chunks to return (default 12).'),
          includeDrafts: z
            .boolean()
            .optional()
            .describe('Include Draft World Bible entries and timeline events in addition to Canon (default false).'),
          mode: z
            .enum(['hybrid', 'lexical'])
            .optional()
            .describe('Retrieval mode: "hybrid" combines semantic embeddings + BM25 (default); "lexical" uses pure BM25.'),
        },
        annotations: readOnly,
      },
      async ({ query, topK, includeDrafts, mode }) => {
        try {
          const result = await searchWorldBibleRag(db.raw, {
            query,
            topK,
            includeDrafts,
            mode,
          });
          return jsonResult({
            stats: result.stats,
            matches: result.matches.map(({ text: _fullText, ...rest }) => rest),
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    );

    server.registerTool(
      'script_checker',
      {
        title: 'Check Script Against World Bible (RAG + ChatGPT Codex)',
        description:
          'Runs multi-segment hybrid RAG retrieval across the active series World Bible, Timeline, Story, and Cast Roster to find all applicable canon rules, then sends the script + matched canon rules to ChatGPT Codex to detect violations, continuity errors, and lore gaps with line-by-line fixes. Supply one of "script", "sceneId", or "episodeId".',
        inputSchema: scriptCheckerInputSchema.shape,
        annotations: readOnly,
      },
      async (args) => {
        try {
          const report = await checkScriptAgainstWorldBible(db.raw, args);
          return jsonResult(report);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    );
  },
};
