import {
  DIRECTOR_STYLES,
  blendDirectorStyles,
  blendDirectorStylesInput,
  getDirectorStyle,
  getDirectorStyleInput,
  listDirectorStyles,
  listDirectorStylesInput,
} from '../../server/directorStyles';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

export const directorStylesModule: McpToolModule = {
  name: 'director-styles',
  description:
    'Director-school cinematography & anime directing reference library covering 20 iconic live-action and anime filmmakers with AnimeFlux Studio camera, cadence, color grade, reverb, and transition recipes.',
  register(server) {
    const readOnly = { readOnlyHint: true };

    server.registerTool(
      'list_director_styles',
      {
        title: 'List Director & Cinematography Styles',
        description:
          'Browse and filter the Top 20 iconic filmmakers & anime directors library by keyword query, style tag, or medium ("anime", "live-action", "both").',
        inputSchema: {
          query: listDirectorStylesInput.shape.query,
          tag: listDirectorStylesInput.shape.tag,
          medium: listDirectorStylesInput.shape.medium,
        },
        annotations: readOnly,
      },
      async ({ query, tag, medium }) => {
        try {
          const matches = listDirectorStyles({ query, tag, medium });
          return jsonResult({
            count: matches.length,
            total: DIRECTOR_STYLES.length,
            filters: {
              query: query ?? null,
              tag: tag ?? null,
              medium: medium ?? null,
            },
            directors: matches.map((d) => ({
              id: d.id,
              name: d.name,
              era: d.era,
              medium: d.medium,
              tags: d.tags,
              summary: d.summary,
              studioRecipe: {
                cameraPresets: d.studioRecipe.cameraPresets,
                cadence: d.studioRecipe.cadence,
                reverbPreset: d.studioRecipe.reverbPreset,
                transitions: d.studioRecipe.transitions,
              },
              topPromptKeywords: d.promptKeywords.slice(0, 4),
            })),
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    );

    server.registerTool(
      'get_director_style',
      {
        title: 'Get Director Style & Studio Recipe',
        description:
          'Fetch the complete cinematography guide, blocking/editing/lighting/sound playbook, AnimeFlux Studio recipe (valid camera presets, cadence, color grade, reverb, transitions), and prompt keywords for any of the 20 directors. Supports slug, full name, or partial/studio alias (e.g. "kurosawa", "ufotable", "trigger", "shinkai").',
        inputSchema: {
          director: getDirectorStyleInput.shape.director,
          sceneType: getDirectorStyleInput.shape.sceneType,
        },
        annotations: readOnly,
      },
      async ({ director, sceneType }) => {
        try {
          const style = getDirectorStyle(director);
          if (!style) {
            const available = DIRECTOR_STYLES.map((d) => d.id).join(', ');
            return errorResult(
              `Director style "${director}" was not found. Available director IDs: ${available}`,
            );
          }

          return jsonResult({
            ...style,
            focusedSceneType: sceneType ?? null,
            focusedSceneTip: sceneType ? style.sceneDirectingTips[sceneType] : null,
            promptClause: style.promptKeywords.join(', '),
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    );

    server.registerTool(
      'blend_director_styles',
      {
        title: 'Blend 2–3 Director Styles',
        description:
          'Synthesize 2 to 3 iconic filmmakers or anime directors (e.g. ["akira-kurosawa", "ufotable", "makoto-shinkai"]) into a bespoke unified scene directing brief, merged AnimeFlux Studio camera/cadence/reverb/transition recipe, blended 2-decimal precision color grade, and ready-to-use prompt keywords.',
        inputSchema: {
          directors: blendDirectorStylesInput.shape.directors,
          sceneType: blendDirectorStylesInput.shape.sceneType,
          weights: blendDirectorStylesInput.shape.weights,
        },
        annotations: readOnly,
      },
      async ({ directors, sceneType, weights }) => {
        try {
          const brief = blendDirectorStyles({ directors, sceneType, weights });
          return jsonResult(brief);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    );
  },
};
