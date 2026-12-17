import { z } from 'zod';
import { buildPrecisionMeta } from '../../server/audioPrecision';
import {
  SATSUEI_LOOK_PRESET_IDS,
  satsueiLookPresetIdSchema,
} from '../../server/satsueiGrading';
import {
  STYLE_BIBLE_ASPECT_RATIOS,
  generateLocationPlateMuse2,
  generateMasterStyleKeyframe,
  getStyleBible,
  locationPlateRecordSchema,
  setStyleBible,
  styleBibleAspectRatioSchema,
} from '../../server/styleBible';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

const episodeIdSchema = z
  .string()
  .trim()
  .min(1)
  .optional()
  .describe(
    'Optional episode ID (uses scope "episode:<episodeId>"). Omit to read or write the series-wide default style bible ("series").'
  );

const aspectRatioSchema = styleBibleAspectRatioSchema
  .default('16:9')
  .describe(
    `Output aspect ratio (${STYLE_BIBLE_ASPECT_RATIOS.join(', ')}). Defaults to "16:9" (landscape_16_9).`
  );

export const styleBibleModule: McpToolModule = {
  name: 'style-bible',
  description:
    'Pinned Episode Master Style Keyframe & $0.01 Meta Muse Image 2 style-locked location/set plate manager for cross-shot 2D cel anime visual consistency.',
  register(server, ctx) {
    const readOnly = { readOnlyHint: true, idempotentHint: true };
    const idempotentWrite = { idempotentHint: true };
    const cloudGenerate = { openWorldHint: true };

    server.registerTool(
      'get_episode_style_bible',
      {
        title: 'Get Episode Master Style Bible & Location Plates',
        description:
          'Read the pinned Episode Master Style Keyframe, 2D cel art-direction prompt, optional Satsuei look preset, and saved location/set plates for an episode (automatically falling back to the series default when no episode-specific style bible is pinned yet).',
        inputSchema: {
          episodeId: episodeIdSchema,
        },
        annotations: readOnly,
      },
      async ({ episodeId }) => {
        try {
          const styleBible = getStyleBible(ctx.db.raw, episodeId);
          const precision = buildPrecisionMeta({
            timeResolutionMs: 0.1,
            uncertaintyNote: `Loaded Episode Style Bible from SQLite scope "${styleBible.scopeKey}" (${styleBible.locationPlates.length} location plate(s)).`,
          });
          return jsonResult({
            styleBible,
            precision,
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'set_episode_style_bible',
      {
        title: 'Pin Episode Master Style Bible',
        description:
          'Pin or update an Episode Master Style Keyframe path (vetted inside assets/ or exports/), 2D cel anime art-direction prompt, optional Satsuei look preset, and optional location plates for an episode or the series default.',
        inputSchema: {
          episodeId: episodeIdSchema,
          masterKeyframePath: z
            .string()
            .trim()
            .min(1)
            .nullable()
            .optional()
            .describe(
              'Studio-relative or absolute path inside assets/ or exports/ to the pinned Episode Master Style Keyframe PNG/JPG/WebP. Pass null to unpin.'
            ),
          artDirectionPrompt: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe(
              'Locked 2D cel anime art-direction prompt (palette, ink weight, lighting temperature, gouache background style).'
            ),
          lookPresetId: satsueiLookPresetIdSchema
            .nullable()
            .optional()
            .describe(
              `Optional Satsuei photography look preset ID (${SATSUEI_LOOK_PRESET_IDS.join(', ')}). Pass null to clear.`
            ),
          locationPlates: z
            .array(locationPlateRecordSchema)
            .optional()
            .describe(
              'Optional full replacement list of vetted location/set plate records for this style bible scope.'
            ),
        },
        annotations: idempotentWrite,
      },
      async ({ episodeId, masterKeyframePath, artDirectionPrompt, lookPresetId, locationPlates }) => {
        try {
          const styleBible = setStyleBible(ctx.db.raw, {
            episodeId,
            masterKeyframePath,
            artDirectionPrompt,
            lookPresetId,
            locationPlates,
          });
          const precision = buildPrecisionMeta({
            timeResolutionMs: 0.1,
            uncertaintyNote: `Persisted Episode Style Bible to SQLite scope "${styleBible.scopeKey}" with vetted studio media paths.`,
          });
          return jsonResult({
            styleBible,
            precision,
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'generate_master_style_keyframe',
      {
        title: 'Generate & Pin Episode Master Style Keyframe ($0.01 Muse Image 2)',
        description:
          'Generate an Episode Master Style Keyframe via Meta Muse Image 2 (meta/muse-image-2, $0.01/img) with mandatory traditional 2D cel anime art-direction enforcement (flat two-tone cel shading, crisp black ink lines, hand-painted gouache backgrounds, ZERO 3D CG shading), save the PNG under exports/style-bible/, and pin it automatically in SQLite.',
        inputSchema: {
          episodeId: episodeIdSchema,
          artDirectionPrompt: z
            .string()
            .trim()
            .min(1)
            .describe(
              'Core episode art direction and establishing lighting/palette description (e.g. "Rain-soaked Sector 4 back-alley boxing gym at night, warm sodium amber streetlights against deep indigo shadows").'
            ),
          scenePrompt: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe(
              'Optional specific establishing hero composition or set details to depict in the master style keyframe.'
            ),
          lookPresetId: satsueiLookPresetIdSchema
            .optional()
            .describe(
              `Optional Satsuei look preset ID to associate with this style bible (${SATSUEI_LOOK_PRESET_IDS.join(', ')}).`
            ),
          aspectRatio: aspectRatioSchema,
          slug: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe(
              'Optional filename stem slug for exports/style-bible/<slug>-master-<uuid>.png (defaults to episodeId or seriesId).'
            ),
        },
        annotations: cloudGenerate,
      },
      async ({ episodeId, artDirectionPrompt, scenePrompt, lookPresetId, aspectRatio, slug }) => {
        try {
          const result = await generateMasterStyleKeyframe(ctx.db.raw, {
            episodeId,
            artDirectionPrompt,
            scenePrompt,
            lookPresetId,
            aspectRatio,
            slug,
          });
          return jsonResult(result);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );

    server.registerTool(
      'generate_location_plate_muse2',
      {
        title: 'Generate Style-Locked Location/Set Plate ($0.01 Muse Image 2)',
        description:
          'Generate a consistent 2D cel anime location/set plate (e.g. "Sector 4 Old Boxing Gym" — "Interior Ring — Low Wide") via Meta Muse Image 2 ($0.01/img). When a pinned Episode Master Style Keyframe exists (or is passed explicitly), uploads it to fal CDN v3 and calls meta/muse-image-2/edit so every set angle locks to the master keyframe palette, ink weight, and gouache style. Saves PNG to exports/style-bible/locations/ and appends to the SQLite style bible.',
        inputSchema: {
          episodeId: episodeIdSchema,
          name: z
            .string()
            .trim()
            .min(1)
            .describe('Location or set name (e.g. "Sector 4 Old Boxing Gym").'),
          angleLabel: z
            .string()
            .trim()
            .min(1)
            .describe(
              'Camera angle / set view label (e.g. "Interior Ring — Low Wide", "Locker Corridor — Reverse Medium").'
            ),
          sceneDetails: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe(
              'Optional specific architectural props, lighting fixtures, weather, or layout notes for this camera angle.'
            ),
          masterKeyframePath: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe(
              'Optional explicit master style keyframe path (inside assets/ or exports/) overriding the pinned style bible keyframe for this plate.'
            ),
          extraReferencePaths: z
            .array(z.string().trim().min(1))
            .max(8)
            .optional()
            .describe(
              'Optional additional studio image paths (inside assets/ or exports/) such as prior angles of the same room to preserve architectural layout.'
            ),
          aspectRatio: aspectRatioSchema,
        },
        annotations: cloudGenerate,
      },
      async ({
        episodeId,
        name,
        angleLabel,
        sceneDetails,
        masterKeyframePath,
        extraReferencePaths,
        aspectRatio,
      }) => {
        try {
          const result = await generateLocationPlateMuse2(ctx.db.raw, {
            episodeId,
            name,
            angleLabel,
            sceneDetails,
            masterKeyframePath,
            extraReferencePaths,
            aspectRatio,
          });
          return jsonResult(result);
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      }
    );
  },
};
