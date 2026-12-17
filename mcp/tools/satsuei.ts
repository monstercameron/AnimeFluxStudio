import { z } from 'zod';
import { buildPrecisionMeta } from '../../server/audioPrecision';
import {
  SATSUEI_LOOK_PRESET_IDS,
  applySatsueiLookToSequence,
  listSatsueiLookPresets,
  matchSequenceShotGrades,
  satsueiLookPresetIdSchema,
} from '../../server/satsueiGrading';
import { loadCut, saveCut } from '../../server/sequence';
import { currentSeriesId, runInSeries } from '../../server/series';
import { adjustmentFields } from '../../src/core/outputControls';
import { sequenceSchema } from '../../src/core/sequence';
import { errorResult, jsonResult, type McpToolModule } from '../registry';

const cutIdSchema = z
  .string()
  .uuid()
  .optional()
  .describe('Named episode cut ID. Omit to target the main series sequence timeline.');

const revisionSchema = z
  .number()
  .int()
  .nonnegative()
  .optional()
  .describe(
    'Optional saved revision guard from get_video_sequence; when provided, rejects stale writes if the cut changed.',
  );

const clipIdsSchema = z
  .array(z.string().min(1))
  .min(1)
  .optional()
  .describe('Optional subset of clip IDs (e.g. one act or scene) to target.');

const dryRunSchema = z
  .boolean()
  .default(false)
  .describe('When true, preview computed adjustments and telemetry without saving changes to the database.');

export const satsueiModule: McpToolModule = {
  name: 'satsuei-grading',
  description:
    'Native anime Satsuei (photography/finishing) look presets (bloom, celSharpen, grain, vignette, color grade) and automated FFmpeg signalstats shot-to-shot grade matching.',
  register(server, ctx) {
    const readOnly = { readOnlyHint: true };
    const idempotentWrite = { idempotentHint: true };

    server.registerTool(
      'list_satsuei_looks',
      {
        title: 'List Anime Satsuei Photography Look Presets',
        description:
          'Browse all 6 theatrical anime Satsuei photography & finishing presets (night_rain_ufotable, golden_memory_shinkai, kurosawa_steel_climax, golden_dawn_finale, bleak_thriller_concrete, sakuga_high_contrast) with exact color/optical adjustments (bloom, celSharpen, grain, vignette), target IRE, target saturation, and scene recommendations.',
        inputSchema: {
          query: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe(
              'Optional keyword filter matching preset ID, name, description, or recommended scene types (e.g. "rain", "thriller", "dawn", "sakuga").',
            ),
        },
        annotations: readOnly,
      },
      async ({ query }) => {
        try {
          const presets = listSatsueiLookPresets(query);
          const precision = buildPrecisionMeta({
            timeResolutionMs: 0.1,
            lumaIrePrecision: 0.01,
            uncertaintyNote:
              'Static Satsuei preset library: studio-swing target IRE and saturation targets at 0.01 precision; normalized adjustment controls within outputControls schema bounds.',
          });
          return jsonResult({
            count: presets.length,
            total: SATSUEI_LOOK_PRESET_IDS.length,
            query: query ?? null,
            presets,
            precision,
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    );

    server.registerTool(
      'apply_satsuei_look',
      {
        title: 'Apply Anime Satsuei Look & Optical Finishing',
        description:
          'Apply a theatrical anime Satsuei look preset and/or custom optical finishing (bloom, celSharpen, grain, vignette, contrast, saturation, temperature, tint, shadows, highlights) to master sequence settings or selected clips. Supports dryRun preview and optimistic revision safety.',
        inputSchema: {
          cutId: cutIdSchema,
          revision: revisionSchema,
          lookPresetId: satsueiLookPresetIdSchema
            .optional()
            .describe(
              `Optional Satsuei preset ID (${SATSUEI_LOOK_PRESET_IDS.join(', ')}). Explicit adjustment arguments override preset values.`,
            ),
          target: z
            .enum(['master', 'clips'])
            .optional()
            .describe(
              'Where to apply the look: "master" (sequence-wide finishing, default when clipIds omitted) or "clips" (per-clip finishing; implied when clipIds is provided).',
            ),
          clipIds: clipIdsSchema,
          brightness: adjustmentFields.brightness,
          contrast: adjustmentFields.contrast,
          saturation: adjustmentFields.saturation,
          temperature: adjustmentFields.temperature,
          tint: adjustmentFields.tint,
          shadows: adjustmentFields.shadows,
          highlights: adjustmentFields.highlights,
          bloom: adjustmentFields.bloom,
          celSharpen: adjustmentFields.celSharpen,
          grain: adjustmentFields.grain,
          vignette: adjustmentFields.vignette,
          dryRun: dryRunSchema,
        },
        annotations: idempotentWrite,
      },
      async ({
        cutId,
        revision,
        lookPresetId,
        target,
        clipIds,
        brightness,
        contrast,
        saturation,
        temperature,
        tint,
        shadows,
        highlights,
        bloom,
        celSharpen,
        grain,
        vignette,
        dryRun,
      }) => {
        try {
          const seriesId = currentSeriesId(ctx.db.raw);
          return await runInSeries(seriesId, async () => {
            const saved = loadCut(ctx.db.raw, cutId);
            if (revision !== undefined && saved.revision !== revision) {
              return errorResult(
                `Stale revision (${revision} !== current ${saved.revision}). Read get_video_sequence before applying Satsuei finishing.`,
              );
            }

            const applied = applySatsueiLookToSequence(saved.sequence, {
              lookPresetId,
              target,
              clipIds,
              dryRun,
              adjustments: {
                brightness,
                contrast,
                saturation,
                temperature,
                tint,
                shadows,
                highlights,
                bloom,
                celSharpen,
                grain,
                vignette,
              },
            });

            let nextRevision = saved.revision;
            if (!applied.dryRun) {
              const validated = sequenceSchema.parse(applied.sequence);
              nextRevision = saveCut(ctx.db.raw, saved.revision, validated, cutId).revision;
            }

            return jsonResult({
              seriesId,
              cutId: cutId ?? null,
              previousRevision: saved.revision,
              revision: nextRevision,
              dryRun: applied.dryRun,
              target: applied.target,
              lookPresetId: applied.lookPresetId,
              appliedAdjustments: applied.appliedAdjustments,
              affectedClipIds: applied.affectedClipIds,
              precision: applied.precision,
            });
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    );

    server.registerTool(
      'match_sequence_shot_grades',
      {
        title: 'Match Sequence Shot-to-Shot Color & Exposure Grades',
        description:
          'Measure every target clip via 3-point FFmpeg signalstats (25%/50%/75%) and automatically balance exposure (IRE), saturation, chroma temperature/tint, and unified Satsuei optical finishing (bloom, celSharpen, grain, vignette) against a reference clip, a Satsuei look preset, or the sequence mean so brightness never jumps across cuts. Supports dryRun preview and optimistic revision safety.',
        inputSchema: {
          cutId: cutIdSchema,
          revision: revisionSchema,
          referenceClipId: z
            .string()
            .min(1)
            .optional()
            .describe(
              'Optional reference clip ID in the sequence whose measured luma/chroma/saturation becomes the shot-matching target.',
            ),
          lookPresetId: satsueiLookPresetIdSchema
            .optional()
            .describe(
              `Optional Satsuei look preset ID (${SATSUEI_LOOK_PRESET_IDS.join(', ')}) to match target IRE, saturation, color cast, and optical finishing against.`,
            ),
          clipIds: clipIdsSchema,
          applyOpticalFinish: z
            .boolean()
            .default(true)
            .describe(
              'When true (default), applies unified bloom, celSharpen, grain, and vignette across matched clips to bridge 2D/CG rendering drift.',
            ),
          dryRun: dryRunSchema,
        },
        annotations: idempotentWrite,
      },
      async ({
        cutId,
        revision,
        referenceClipId,
        lookPresetId,
        clipIds,
        applyOpticalFinish,
        dryRun,
      }) => {
        try {
          const seriesId = currentSeriesId(ctx.db.raw);
          return await runInSeries(seriesId, async () => {
            const saved = loadCut(ctx.db.raw, cutId);
            if (revision !== undefined && saved.revision !== revision) {
              return errorResult(
                `Stale revision (${revision} !== current ${saved.revision}). Read get_video_sequence before matching shot grades.`,
              );
            }

            const matched = await matchSequenceShotGrades(saved.sequence, {
              referenceClipId,
              lookPresetId,
              clipIds,
              applyOpticalFinish,
              dryRun,
            });

            let nextRevision = saved.revision;
            if (!matched.dryRun) {
              const validated = sequenceSchema.parse(matched.sequence);
              nextRevision = saveCut(ctx.db.raw, saved.revision, validated, cutId).revision;
            }

            return jsonResult({
              seriesId,
              cutId: cutId ?? null,
              previousRevision: saved.revision,
              revision: nextRevision,
              dryRun: matched.dryRun,
              mode: matched.mode,
              referenceClipId: matched.referenceClipId,
              lookPresetId: matched.lookPresetId,
              applyOpticalFinish: matched.applyOpticalFinish,
              target: matched.target,
              updatedCount: matched.updatedCount,
              clips: matched.clips,
              skippedClips: matched.skippedClips,
              precision: matched.precision,
            });
          });
        } catch (err) {
          return errorResult(err instanceof Error ? err.message : String(err));
        }
      },
    );
  },
};
