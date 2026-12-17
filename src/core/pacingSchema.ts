import { z } from 'zod';

export const pacingPresetIdSchema = z.enum([
  'thriller_dread',
  'sakuga_action',
  'prestige_drama',
  'classic_22min_anime',
  'short_film_showcase',
  'custom',
]);
export type PacingPresetId = z.infer<typeof pacingPresetIdSchema>;

export const pacingProfileSchema = z
  .object({
    presetId: pacingPresetIdSchema.describe(
      'Show/scene pacing profile grounded in James Cutting & anime enshutsu benchmarks.'
    ),
    targetRuntimeSec: z
      .number()
      .positive()
      .max(7200)
      .optional()
      .describe('Optional target runtime in seconds (e.g. 1320 for 22-min TV anime, 220 for a short film).'),
    minAslSec: z
      .number()
      .positive()
      .max(60)
      .optional()
      .describe('Minimum target Average Shot Length in seconds.'),
    maxAslSec: z
      .number()
      .positive()
      .max(120)
      .optional()
      .describe('Maximum target Average Shot Length in seconds.'),
    minVarianceCv: z
      .number()
      .min(0)
      .max(2)
      .optional()
      .describe('Minimum shot-length Coefficient of Variation (stddev/mean) to prevent robotic monotony (default 0.25–0.35).'),
    maxFatigueWindowSec: z
      .number()
      .positive()
      .max(180)
      .optional()
      .describe('Max continuous rapid-cut window (<1.8s ASL) before requiring an anime Ma breathing hold.'),
    maxExpositionWallSec: z
      .number()
      .positive()
      .max(300)
      .optional()
      .describe('Max continuous dense dialogue span without a visual breath/pause.'),
    notes: z.string().trim().max(400).optional().describe('Optional director note reminding the editor of rhythm intent.'),
  })
  .strict();
export type PacingProfile = z.infer<typeof pacingProfileSchema>;
