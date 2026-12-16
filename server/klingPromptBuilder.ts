import { z } from 'zod';
import { estimateVideoCostUsd, ratePerSecondUsd } from '../src/core/videoPricing';
import { createLogger } from './logger';

const log = createLogger('kling-prompt');

// ---------------------------------------------------------------------------
// Pricing & model constants (aligned 1:1 with src/core/videoPricing.ts)
// ---------------------------------------------------------------------------

export const KLING45_MIN_DURATION_SEC = 3;
export const KLING45_MAX_DURATION_SEC = 45;
export const KLING45_MAX_PROMPT_TOKENS = 16_000;
export const KLING45_DRAFT_RETENTION_DAYS = 14;
export const KLING45_DRAFT_RATE_USD = ratePerSecondUsd('kling-4.5-i2v', '480p');
export const KLING45_1080P_RATE_USD = ratePerSecondUsd('kling-4.5-i2v', '1080p');

// ---------------------------------------------------------------------------
// Zod input schema & types
// ---------------------------------------------------------------------------

export const klingSubjectSchema = z.object({
  name: z.string().min(1).describe('Character or subject identifier used consistently across all beats.'),
  traits: z
    .string()
    .min(1)
    .describe('Permanent visual identity traits defined once at the top (hair, eyes, outfit, silhouette, color accents).'),
});

export const klingBeatSchema = z.object({
  startSec: z.number().min(0).describe('Beat start timestamp in seconds (e.g. 0).'),
  endSec: z.number().positive().describe('Beat end timestamp in seconds (must be > startSec and <= durationSec).'),
  shotType: z
    .string()
    .min(1)
    .optional()
    .describe('Framing scale for this beat (e.g. "wide establishing shot", "medium two-shot", "low-angle close-up").'),
  cameraMove: z
    .string()
    .min(1)
    .describe('Single primary camera movement with speed/stability modifier (e.g. "smooth slow push-in", "steady handheld tracking").'),
  landmark: z
    .string()
    .min(1)
    .optional()
    .describe('Foreground or environment parallax landmark to prevent lazy 2D zooming (e.g. "past rain-slicked torii pillars").'),
  action: z
    .string()
    .min(1)
    .describe('Active, motion-first physical action and environmental movement occurring during this beat.'),
  emotionShift: z
    .string()
    .min(1)
    .optional()
    .describe('Optional facial expression, posture, or emotional turning point within the beat.'),
});

export const klingDialogueLineSchema = z.object({
  atSec: z.number().min(0).describe('Timestamp in seconds when the spoken line begins.'),
  speaker: z.string().min(1).describe('Character name speaking the line.'),
  line: z.string().min(1).describe('Quoted spoken dialogue line.'),
});

export const klingAudioBriefSchema = z.object({
  ambience: z.string().min(1).optional().describe('Background atmospheric sound bed (e.g. "steady courtyard rain and distant thunder").'),
  foley: z.string().min(1).optional().describe('Specific physical sound effects synced to action (e.g. "boot gravel crunch, steel ring").'),
  music: z.string().min(1).optional().describe('Musical cue or score layer (e.g. "tense shamisen ostinato rising into taiko swells").'),
  dialogue: z
    .array(klingDialogueLineSchema)
    .optional()
    .describe('Timestamped character dialogue lines (used only when includeNativeAudio is true).'),
});

export const klingPromptInputSchema = z.object({
  mode: z.enum(['i2v', 't2v']).describe('Target Kling 4.5 Preview mode: "i2v" (image-to-video) or "t2v" (text-to-video).'),
  durationSec: z
    .number()
    .min(KLING45_MIN_DURATION_SEC)
    .max(KLING45_MAX_DURATION_SEC)
    .describe('Target clip duration in seconds (3 to 45).'),
  resolution: z
    .enum(['480p', '1080p'])
    .optional()
    .describe('Target render resolution: "480p" (Draft Mode, $0.049/s) or "1080p" ($0.197/s). Defaults to "480p".'),
  style: z
    .string()
    .min(1)
    .describe('Master visual art style (e.g. "high-budget theatrical 2D anime sakuga with crisp cel shading and painted backgrounds").'),
  setting: z
    .string()
    .min(1)
    .describe('Master environment and physical stage details shared across the clip.'),
  subjects: z
    .array(klingSubjectSchema)
    .describe('Immutable character/subject anchors declared once at the top so identity stays locked across multi-shot cuts.'),
  beats: z
    .array(klingBeatSchema)
    .describe('Ordered timed shots/beats spanning 0..durationSec, progressing Setup -> Build-up -> Turning Point / Climax.'),
  lighting: z
    .string()
    .min(1)
    .optional()
    .describe('Lighting palette and atmosphere (e.g. "moonlit cyan rim-light balanced against warm amber shrine lanterns").'),
  directorStyleKeywords: z
    .array(z.string().min(1))
    .optional()
    .describe('Concise visual direction keywords (e.g. "hand-drawn impact frames", "expressive cloth physics", "anamorphic lens flare").'),
  includeNativeAudio: z
    .boolean()
    .optional()
    .describe('Set true ONLY when using Kling native audio generation; omit or false when mixing external studio dialogue/SFX/music.'),
  audioBrief: klingAudioBriefSchema
    .optional()
    .describe('Native sound & dialogue specification; omitted from output unless includeNativeAudio is true.'),
  exclusions: z
    .array(z.string().min(1))
    .optional()
    .describe('Clean visual exclusions (defaults to ["no text", "no subtitles", "no watermark"]). Pass [] to omit.'),
});

export type KlingPromptInput = z.infer<typeof klingPromptInputSchema>;
export type KlingPromptBeat = z.infer<typeof klingBeatSchema>;
export type KlingPromptSubject = z.infer<typeof klingSubjectSchema>;

export type LintSeverity = 'error' | 'warn' | 'info';
export type LintGrade = 'A' | 'B' | 'C' | 'D' | 'F';

export interface KlingPromptLintIssue {
  severity: LintSeverity;
  code: string;
  message: string;
  suggestion: string;
}

export interface KlingPromptLintResult {
  score: number;
  grade: LintGrade;
  wordCount: number;
  estimatedTokens: number;
  issues: KlingPromptLintIssue[];
  safeForSubmission: boolean;
}

export interface KlingBeatSummaryEntry {
  index: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  shotType?: string;
  cameraMove: string;
  hasLandmark: boolean;
  antiFreezeAdjusted: boolean;
}

export interface KlingBeatSummary {
  count: number;
  totalCoveredSec: number;
  coverageRatio: number;
  exceedsDuration: boolean;
  hasGaps: boolean;
  hasOverlaps: boolean;
  beats: KlingBeatSummaryEntry[];
}

export interface KlingPromptFormatResult {
  prompt: string;
  mode: 'i2v' | 't2v';
  durationSec: number;
  resolution: '480p' | '1080p';
  estimatedDraftCostUsd: number;
  estimated1080pCostUsd: number;
  lint: KlingPromptLintResult;
  beatSummary: KlingBeatSummary;
}

// ---------------------------------------------------------------------------
// Templates (structured inputs + verified clean prompts)
// ---------------------------------------------------------------------------

const TEMPLATE_ANIME_ACTION_DUEL_INPUT: KlingPromptInput = {
  mode: 'i2v',
  durationSec: 15,
  resolution: '480p',
  style: 'theatrical 2D hand-drawn anime sakuga with crisp ink linework, cel shading, and atmospheric painted backdrops',
  setting: 'a rain-drenched wooden shrine courtyard flanked by vermilion torii pillars, swirling maple leaves, and stone lanterns',
  lighting: 'cold silver moonlight carving rim-light across wet wood against warm amber lantern glow',
  directorStyleKeywords: [
    'kinetic cloth physics',
    'dynamic smear frames',
    'high-contrast monochrome impact flash',
    'raindrop trails',
  ],
  subjects: [
    {
      name: 'Ren',
      traits: 'spiky raven hair soaked by rain, crimson scarf streaming behind, tattered indigo haori over dark shinobi trousers, drawn katana with brass tsuba',
    },
    {
      name: 'Kuro',
      traits: 'long silver ponytail, scarred brow, black lacquered shoulder armor over ash-gray kimono, twin curved odachi blades',
    },
  ],
  beats: [
    {
      startSec: 0,
      endSec: 4,
      shotType: 'wide low-angle two-shot',
      cameraMove: 'smooth slow tracking glide',
      landmark: 'past foreground wet stone lanterns and falling rain streaks',
      action: 'Ren shifts his lead foot through a puddle as wind whips his crimson scarf sideways, while Kuro lowers his shoulder and rotates his twin blades into guard',
      emotionShift: 'tight jaw sharpening into fierce focus',
    },
    {
      startSec: 4,
      endSec: 10,
      shotType: 'dynamic medium action shot',
      cameraMove: 'sweeping 180-degree orbit',
      landmark: 'weaving between the vermilion torii pillars as rain arcs across the lens',
      action: 'Both duelists burst forward across the slick boards; Ren parries Kuro overhead with a shower of bright amber sparks, pivots low, and slices sideways through fluttering maple leaves',
      emotionShift: 'explosive determination',
    },
    {
      startSec: 10,
      endSec: 15,
      shotType: 'dramatic close-up transitioning to medium',
      cameraMove: 'rapid steady push-in',
      landmark: 'through airborne water droplets and rising mist toward the locked steel crossguard',
      action: 'A brief stark impact flash erupts as their blades lock, throwing mist and shredded leaves outward before Kuro leaps backward onto the shrine steps and Ren exhales a plume of steam',
      emotionShift: 'breathless defiance and mutual respect',
    },
  ],
  includeNativeAudio: false,
  exclusions: ['no text', 'no subtitles', 'no watermark'],
};

const TEMPLATE_EMOTIONAL_DIALOGUE_INPUT: KlingPromptInput = {
  mode: 'i2v',
  durationSec: 12,
  resolution: '480p',
  style: 'cinematic prestige anime drama with delicate pencil linework, painterly sunset clouds, and soft depth-of-field bokeh',
  setting: 'an elevated coastal train station platform overlooking a shimmering twilight bay, gently swaying power lines and departure benches',
  lighting: 'warm golden-hour sunset casting elongated orange highlights across faces while deep violet shadows gather under the awning',
  directorStyleKeywords: [
    'subtle micro-expressions',
    'hair strands drifting in sea breeze',
    'shallow cinematic focus',
  ],
  subjects: [
    {
      name: 'Hana',
      traits: 'shoulder-length chestnut hair with a white ribbon clip, cream knit cardigan over a navy pleated school skirt, gripping a canvas shoulder bag strap',
    },
    {
      name: 'Sora',
      traits: 'tousled dark brown hair, unbuttoned charcoal blazer over a white dress shirt, carrying a worn leather satchel',
    },
  ],
  beats: [
    {
      startSec: 0,
      endSec: 5,
      shotType: 'over-the-shoulder medium shot',
      cameraMove: 'smooth slow push-in',
      landmark: 'gliding past the rusted steel railing and flickering platform bench signage',
      action: 'Sea breeze lifts Hana’s hair across her cheek as she turns toward Sora, fingers tightening on her bag strap while a commuter train glides silently across the distant bridge',
      emotionShift: 'hesitant vulnerability building toward honesty',
    },
    {
      startSec: 5,
      endSec: 12,
      shotType: 'intimate close-up',
      cameraMove: 'steady handheld micro-drift',
      landmark: 'framing warm sunset bokeh off the glass windbreak behind her shoulder',
      action: 'Hana blinks back shimmering tears, speaks softly with natural lip movement, and steps closer as Sora reaches up to gently brush a stray strand of hair from her face',
      emotionShift: 'bittersweet relief breaking into a tender smile',
    },
  ],
  includeNativeAudio: true,
  audioBrief: {
    ambience: 'soft harbor wind, distant gulls, and the hushed hum of an approaching railcar',
    foley: 'gentle fabric rustle and soft footsteps on concrete',
    music: 'delicate solo piano arpeggio swelling warmly with muted strings',
    dialogue: [
      { atSec: 2, speaker: 'Hana', line: 'I thought if I never looked back, leaving would hurt less.' },
      { atSec: 7, speaker: 'Sora', line: 'Then let me remember this sunset for both of us.' },
    ],
  },
  exclusions: ['no text', 'no subtitles', 'no watermark'],
};

const TEMPLATE_CINEMATIC_ESTABLISHING_INPUT: KlingPromptInput = {
  mode: 't2v',
  durationSec: 10,
  resolution: '480p',
  style: 'lush Makoto-inspired theatrical 2D anime background art with luminous atmospheric haze and intricate architectural detail',
  setting: 'a terraced mountainside cliffside city at dawn, stacked tiled rooftops, glowing paper lanterns, wooden cable cars, and cascading waterfall mist',
  lighting: 'first rose-gold sunbeams breaking through drifting indigo valley clouds, illuminating wet slate roofs and steam vents',
  directorStyleKeywords: [
    'volumetric crepuscular rays',
    'layered parallax depth',
    'painterly clouds',
  ],
  subjects: [
    {
      name: 'Cliffside City',
      traits: 'tiered cedar pagodas, indigo banners fluttering from bridge cables, golden lantern rows winding toward a mist-veiled summit shrine',
    },
  ],
  beats: [
    {
      startSec: 0,
      endSec: 5,
      shotType: 'sweeping aerial wide shot',
      cameraMove: 'smooth soaring fly-through',
      landmark: 'threading beneath fluttering indigo festival banners and past the iron cable car tower',
      action: 'Morning mist pours off the waterfall cliffs as white birds bank across the canyon and a wooden cable car glides steadily upward along its taut wire',
      emotionShift: 'breathless wonder opening onto living scale',
    },
    {
      startSec: 5,
      endSec: 10,
      shotType: 'grand panoramic wide shot',
      cameraMove: 'slow rising crane reveal',
      landmark: 'clearing the cedar pagoda eaves to expose the sunlit valley below',
      action: 'Golden sunlight washes across the tiled rooftops, chimney smoke curls into the brightening sky, and lanterns dim one by one as the city awakens',
      emotionShift: 'serene anticipation',
    },
  ],
  includeNativeAudio: false,
  exclusions: ['no text', 'no subtitles', 'no watermark'],
};

// ---------------------------------------------------------------------------
// Official Kling 4.5 Preview Prompting Playbook
// ---------------------------------------------------------------------------

export const KLING45_PROMPT_GUIDE = {
  version: '2026-12-kling-4.5-preview',
  modelSpecs: {
    modelName: 'Kling 4.5 Preview',
    durationRangeSec: { min: KLING45_MIN_DURATION_SEC, max: KLING45_MAX_DURATION_SEC },
    maxPromptTokens: KLING45_MAX_PROMPT_TOKENS,
    resolutions: ['480p', '1080p'] as const,
    draftRetentionDays: KLING45_DRAFT_RETENTION_DAYS,
    endpoints: {
      imageToVideo: {
        falEndpoint: 'kling/v4.5-preview/image-to-video',
        backendId: 'kling-4.5-i2v',
        keyParams: ['start_image_url', 'end_image_url (optional)', 'duration (3-45)', 'resolution (480p | 1080p)'],
      },
      textToVideo: {
        falEndpoint: 'kling/v4.5-preview/text-to-video',
        backendId: 'kling-4.5-t2v',
        keyParams: ['prompt', 'duration (3-45)', 'resolution (480p | 1080p)', 'aspect_ratio'],
      },
      draftToVideo: {
        falEndpoint: 'kling/v4.5-preview/draft-to-video',
        backendId: 'kling-4.5-i2v',
        keyParams: ['draft_id (valid 14 days)'],
        notes: 'Promotes an approved 480p Draft render directly to 1080p while preserving exact motion timing and composition.',
      },
    },
    pricingUsdPerSec: {
      draft480p: KLING45_DRAFT_RATE_USD,
      render1080p: KLING45_1080P_RATE_USD,
      draftTo1080pPromotion: KLING45_1080P_RATE_USD,
    },
  },

  coreFormula: {
    summary:
      'Structure prompts from immutable visual anchors down to timed action beats, landmark-grounded camera moves, optional native audio, and concise guardrails. Never waste prompt tokens on API parameters (resolution, aspect ratio, clip length).',
    sections: [
      {
        order: 1,
        tag: '[Master Scene Context & Immutable Subject Anchors]',
        purpose: 'Lock art style, environment, lighting, and permanent character identity traits once at the top so multi-shot cuts never drift.',
        example:
          'Theatrical 2D anime sakuga in a rain-drenched shrine courtyard lit by cold moonlight and amber lanterns. Subjects: Ren (spiky raven hair, crimson scarf, indigo haori, drawn katana); Kuro (silver ponytail, black shoulder armor, twin odachi).',
      },
      {
        order: 2,
        tag: '[Timed Beats / Multi-Shot Timeline]',
        purpose: 'For clips >= 6s or multi-beat sequences, script explicit Shot N (start-end s) intervals matching durationSec: Setup -> Build-up -> Turning Point / Climax.',
        example:
          'Shot 1 (0-4s): ... Shot 2 (4-10s): ... Shot 3 (10-15s): ...',
      },
      {
        order: 3,
        tag: '[Camera Direction]',
        purpose: 'Assign exactly ONE primary camera move per beat, always paired with a foreground/environment landmark and an explicit speed/stability modifier.',
        example:
          'Smooth slow tracking glide past rain-slicked stone lanterns; never stack "static shot" with "orbiting" or "push-in" with "pull-back".',
      },
      {
        order: 4,
        tag: '[Sound & Dialogue Brief]',
        purpose: 'Include ONLY when generating native Kling audio: timestamped quoted dialogue (Character says: "...") plus ambience, foley, and score. Omit completely when using external studio audio mix.',
        example:
          'At 2s, Hana says: "I thought leaving would hurt less." Ambience: harbor wind. Foley: soft footsteps. Music: solo piano.',
      },
      {
        order: 5,
        tag: '[Exclusions]',
        purpose: 'Short, clean visual guardrails at the end.',
        example: 'Exclusions: no text, no subtitles, no watermark.',
      },
    ],
  },

  cameraVocabulary: {
    tracking: {
      label: 'Tracking Shot',
      description: 'Camera moves alongside, ahead of, or behind a moving subject to preserve physical momentum.',
      speedStabilityModifiers: ['smooth slow tracking', 'steady handheld tracking', 'rapid lateral tracking'],
      landmarkExample: 'smooth lateral tracking glide past rain-slicked wooden veranda posts',
      bestFor: 'Running pursuits, sword approaches, walking dialogue across a street.',
      avoidPairingWith: ['locked-down', 'static shot', 'whip-pan'],
    },
    orbit: {
      label: 'Orbit / Arc Shot',
      description: 'Camera sweeps circularly around a focal subject or clash to showcase 3D volume and staging.',
      speedStabilityModifiers: ['slow sweeping 90-degree orbit', 'rapid 180-degree sakuga orbit', 'steady tight arc'],
      landmarkExample: 'sweeping 180-degree orbit weaving between vermilion torii pillars and drifting embers',
      bestFor: 'Duel clashes, power-up reveals, dramatic emotional confrontations.',
      avoidPairingWith: ['locked-down', 'static shot', 'pull-back', 'whip-pan'],
    },
    'fly-through': {
      label: 'Fly-Through',
      description: 'Continuous forward aerial glide threading through architectural or natural openings.',
      speedStabilityModifiers: ['smooth soaring fly-through', 'rapid diving fly-through', 'gliding low-altitude pass'],
      landmarkExample: 'smooth soaring fly-through beneath fluttering festival banners and iron cable towers',
      bestFor: 'World establishing shots, rooftops chases, entering a massive arena.',
      avoidPairingWith: ['locked-down', 'pull-back', 'static shot'],
    },
    'push-in': {
      label: 'Dolly Push-In',
      description: 'Physical forward travel toward the subject to intensify focus or emotional realization.',
      speedStabilityModifiers: ['slow steady push-in', 'smooth intimate push-in', 'rapid crash push-in'],
      landmarkExample: 'slow steady push-in gliding past glowing paper lanterns toward her eyes',
      bestFor: 'Emotional turning points, blade lock-ups, dramatic reveals of intent.',
      avoidPairingWith: ['pull-back', 'locked-down', 'orbit'],
    },
    'pull-back': {
      label: 'Dolly Pull-Back',
      description: 'Physical backward retreat from a detail to reveal scale, isolation, or surrounding threats.',
      speedStabilityModifiers: ['smooth slow pull-back', 'sweeping wide pull-back', 'steady retreating dolly'],
      landmarkExample: 'smooth slow pull-back through a shattered window frame to expose the burning skyline',
      bestFor: 'Aftermath beats, loneliness reveals, transitioning from close-up to battleground.',
      avoidPairingWith: ['push-in', 'locked-down', 'fly-through'],
    },
    crane: {
      label: 'Crane / Jib Rise or Drop',
      description: 'Vertical elevation change sweeping smoothly up or down over the set.',
      speedStabilityModifiers: ['slow rising crane reveal', 'sweeping descending crane', 'steady high jib rise'],
      landmarkExample: 'slow rising crane clearing the cedar pagoda eaves to expose the sunlit valley',
      bestFor: 'Opening/closing vistas, towering antagonists, vertical cityscapes.',
      avoidPairingWith: ['locked-down', 'static shot', 'whip-pan'],
    },
    'whip-pan': {
      label: 'Whip-Pan',
      description: 'High-velocity horizontal camera snap with directional motion blur linking two visual targets.',
      speedStabilityModifiers: ['rapid whip-pan right', 'snappy whip-pan left'],
      landmarkExample: 'rapid whip-pan across streaking alley neon signs onto the rooftop sniper',
      bestFor: 'Sudden ambush reactions, projectile impacts, kinetic sakuga cut transitions.',
      avoidPairingWith: ['locked-down', 'slow push-in', 'orbit', 'tracking'],
    },
    'locked-down': {
      label: 'Locked-Down Tripod',
      description: 'Completely steady fixed camera frame where all energy comes from subject motion and environment.',
      speedStabilityModifiers: ['locked-down wide frame', 'locked-down symmetrical composition'],
      landmarkExample: 'locked-down frame anchored by foreground swaying bamboo stalks while duelists sprint across mid-ground',
      bestFor: 'Precision comedy beats, silhouetted sprints crossing frame, architectural stillness with active weather/subject motion.',
      avoidPairingWith: ['tracking', 'orbit', 'push-in', 'pull-back', 'crane', 'fly-through', 'whip-pan'],
    },
  },

  multiShotRules: {
    recommendedThresholdSec: 6,
    requiredWarningThresholdSec: 12,
    beatSyntax: 'Shot N (startSec-endSec s): [framing], [single camera move + landmark], [active motion & emotion shift].',
    pacingArc: ['Setup (establish spatial geography and immediate living motion)', 'Build-up (escalate velocity, tension, or emotional proximity)', 'Turning Point / Climax (decisive impact, revelation, or settled aftermath)'],
    beatDurationGuidance: {
      actionSakugaSec: '2 to 5 seconds per beat for crisp kinetic rhythm',
      emotionalDramaSec: '4 to 8 seconds per beat for readable micro-expressions and lip-sync',
      establishingVistaSec: '4 to 6 seconds per beat for smooth parallax sweep',
    },
    invariants: [
      'Every beat endSec must be strictly greater than startSec and <= configured durationSec (max 45s).',
      'Keep beat transitions contiguous (no unscripted multi-second dead gaps).',
      'Declare permanent character outfits, hair, and weapons once in the Master Scene Context rather than mutating them mid-clip.',
      'In i2v mode, anchor Shot 1 directly to the motion continuing out of start_image_url (and converge smoothly toward end_image_url if supplied).',
    ],
  },

  animeSakugaBestPractices: [
    'Lead with physical secondary motion: streaming scarves, hair follow-through, coat tails, rain splashes, drifting embers, and dust kick-up.',
    'Describe cel-shaded lighting interaction explicitly (rim-light color, cast shadows, specular glints on metal blades and eyes).',
    'Use concrete animation language ("brief monochrome impact flash", "dynamic smear arcs", "layered parallax debris") instead of vague quality buzzwords.',
    'Keep each shot focused on 1-2 clear readable silhouettes rather than overcrowding 6 characters into a single 4-second beat.',
    'When using external AnimeFlux Studio dialogue/SFX/music stems, set includeNativeAudio=false so the model devotes full capacity to visual pacing without unsolicited mouth flaps.',
  ],

  antiFreezeRules: {
    principle:
      'Kling 4.5 interprets opening static words literally and can freeze the entire clip or beat. Never open a prompt or beat with static anchors—always lead with active motion verbs and environmental drift.',
    bannedOpeningPatterns: [
      'stillness',
      'frozen',
      'motionless',
      'stands still',
      'standing still',
      'unmoving',
      'completely still',
      'dead still',
      'remains still',
    ],
    rewrites: [
      {
        bad: 'Stillness hangs over the shrine as Ren stands frozen in the rain.',
        good: 'Raindrops rebound off stone lanterns as wind whips Ren’s crimson scarf and he shifts weight onto his lead foot.',
      },
      {
        bad: 'Shot 1 (0-4s): Hana is motionless on the platform looking out.',
        good: 'Shot 1 (0-4s): Sea breeze lifts Hana’s chestnut hair across her cheek as she exhales softly and turns toward the horizon.',
      },
    ],
  },

  moderationSafetyMap: [
    {
      trigger: 'bare in his hand / bare in her hand',
      risk: 'Known fal.ai 422 model_moderated false positive on the word "bare".',
      safeAlternative: 'drawn katana gripped firmly in hand / unsheathed steel in his grip',
    },
    {
      trigger: 'naked blade / naked steel',
      risk: 'Triggers nudity/NSFW text filter despite martial context.',
      safeAlternative: 'unsheathed blade / gleaming steel edge / drawn katana',
    },
    {
      trigger: 'severed head / decapitated / dismembered / eviscerated',
      risk: 'Triggers extreme graphic violence filter (422 model_moderated).',
      safeAlternative: 'shattered armor flying in a burst of sparks / dramatic monochrome silhouette impact frame',
    },
    {
      trigger: 'gushing blood / bloodbath / guts spilling / arterial spray',
      risk: 'Triggers graphic gore moderation rejection.',
      safeAlternative: 'crimson splash across the torn sleeve / scarlet maple leaves scattering across the clash',
    },
  ],

  draftTo1080pWorkflow: {
    summary:
      'Iterate cheaply in 480p Draft Mode ($0.049/s — 4x cheaper than 1080p), then promote the approved draft_id directly to 1080p ($0.197/s) within 14 days without re-rolling motion.',
    steps: [
      '1. Build structured prompt via format_kling45_prompt and confirm lint grade A (safeForSubmission=true).',
      '2. Render initial takes at resolution="480p" ($0.049/s: 10s = $0.49, 15s = $0.735, 30s = $1.47).',
      '3. Inspect camera parallax, beat transitions, subject consistency, and timing against your storyboard/audio mix.',
      '4. Promote the winning draft_id via kling/v4.5-preview/draft-to-video (valid for 14 days) to render locked 1080p output ($0.197/s: 10s = $1.97, 15s = $2.955, 30s = $5.91).',
    ],
  },

  templates: {
    animeActionDuel: {
      name: 'Anime Action Duel (15s Multi-Shot Sakuga)',
      mode: TEMPLATE_ANIME_ACTION_DUEL_INPUT.mode,
      recommendedDurationSec: TEMPLATE_ANIME_ACTION_DUEL_INPUT.durationSec,
      description: 'Three-beat shrine courtyard katana clash demonstrating Setup -> Build-up -> Climax pacing, landmark-anchored camera moves, and external audio mix discipline.',
      structuredInput: TEMPLATE_ANIME_ACTION_DUEL_INPUT,
    },
    emotionalDialogueClimax: {
      name: 'Emotional Dialogue Climax (12s Native Audio)',
      mode: TEMPLATE_EMOTIONAL_DIALOGUE_INPUT.mode,
      recommendedDurationSec: TEMPLATE_EMOTIONAL_DIALOGUE_INPUT.durationSec,
      description: 'Two-beat golden-hour coastal station confession with timestamped native dialogue, natural micro-expressions, and gentle sea-breeze motion.',
      structuredInput: TEMPLATE_EMOTIONAL_DIALOGUE_INPUT,
    },
    cinematicEstablishing: {
      name: 'Cinematic Establishing Vista (10s T2V Fly-Through)',
      mode: TEMPLATE_CINEMATIC_ESTABLISHING_INPUT.mode,
      recommendedDurationSec: TEMPLATE_CINEMATIC_ESTABLISHING_INPUT.durationSec,
      description: 'Two-beat dawn mountainside city fly-through and rising crane reveal built for rich layered parallax depth.',
      structuredInput: TEMPLATE_CINEMATIC_ESTABLISHING_INPUT,
    },
  },
} as const;

export type KlingPromptGuideSection = keyof typeof KLING45_PROMPT_GUIDE;

export const KLING45_GUIDE_SECTIONS = Object.keys(KLING45_PROMPT_GUIDE) as [
  KlingPromptGuideSection,
  ...KlingPromptGuideSection[],
];

// ---------------------------------------------------------------------------
// Linter internals
// ---------------------------------------------------------------------------

interface ParsedBeatSpan {
  index: number;
  startSec: number;
  endSec: number;
  text: string;
}

const FREEZE_OPENING_REGEX =
  /\b(stillness|frozen|motionless|stands?\s+still|standing\s+still|unmoving|completely\s+still|dead\s+still|remains?\s+still|held\s+still|freezes?\s+in\s+place|stand\s+frozen|stands\s+frozen)\b/i;

const MODERATION_RULES: Array<{ pattern: RegExp; label: string; suggestion: string }> = [
  {
    pattern: /\bbare\s+in\s+(?:his|her|their|its|the)\s+hands?\b/i,
    label: '"bare in [pronoun] hand"',
    suggestion: 'Replace with "drawn katana gripped firmly in hand" or "unsheathed steel in hand".',
  },
  {
    pattern: /\bnaked\s+(?:blade|steel|sword|katana|edge|weapon|flame|torso|chest|body)\b/i,
    label: '"naked [blade/steel/body]"',
    suggestion: 'Replace with "unsheathed blade", "gleaming steel edge", or "drawn katana".',
  },
  {
    pattern: /\b(?:severed\s+head|decapitat(?:ed|ion|es|ing)|dismember(?:ed|ment|ing)|eviscerat(?:ed|ion|ing)|mutilat(?:ed|ion|ing))\b/i,
    label: 'graphic dismemberment/decapitation wording',
    suggestion: 'Replace with stylized anime impact cues like "shattered armor flying in a spark burst" or "monochrome silhouette impact frame".',
  },
  {
    pattern: /\b(?:gushing\s+blood|bloodbath|guts\s+spilling|entrails|arterial\s+spray|flesh\s+ripped|graphic\s+gore)\b/i,
    label: 'graphic gore wording',
    suggestion: 'Replace with safe cinematic anime equivalents like "crimson splash across the sleeve" or "scarlet petals scattering on impact".',
  },
  {
    pattern: /\b(?:nude|nudity|unclothed|topless|explicit\s+sex)\b/i,
    label: 'nudity/explicit wording',
    suggestion: 'Remove nudity/explicit descriptors and describe safe stylized attire or silhouette lighting.',
  },
];

const API_PARAM_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\b(?:4k|8k|2k|1080p|720p|480p|ultra\s*hd|uhd|full\s*hd|fhd)\b/gi, label: 'resolution token' },
  {
    pattern: /\b(?:16:9|9:16|21:9|4:3|1:1|aspect\s+ratio|vertical\s+format|widescreen\s+format|landscape\s+format|portrait\s+format)\b/gi,
    label: 'aspect ratio/format token',
  },
  {
    pattern: /\b\d+(?:\.\d+)?\s*(?:-|\s)?(?:seconds?(?:\s+(?:long|clip|video|duration))?|sec\s+(?:long|clip|video)|fps)\b/gi,
    label: 'duration/fps token',
  },
];

const CAMERA_STATIC_REGEX =
  /\b(?:locked[-\s]?down|locked[-\s]?off|static\s+(?:shot|camera|frame)|stationary\s+camera|fixed\s+(?:camera|tripod))\b/i;

const CAMERA_MOVEMENT_TYPES: Array<{ id: string; label: string; regex: RegExp }> = [
  { id: 'orbit', label: 'orbit', regex: /\b(?:orbit(?:s|ing)?|360[-\s]?degree\s+arc|180[-\s]?degree\s+arc|circling\s+camera)\b/i },
  { id: 'tracking', label: 'tracking', regex: /\b(?:tracking\s+(?:shot|camera|glide|pan|move)|dolly\s+track(?:ing)?|lateral\s+tracking|follow(?:ing)?\s+camera)\b/i },
  { id: 'push-in', label: 'push-in', regex: /\b(?:push[-\s]?in|pushing\s+in|dolly[-\s]?in|dollying\s+in|zoom(?:ing)?\s+in)\b/i },
  { id: 'pull-back', label: 'pull-back', regex: /\b(?:pull[-\s]?back|pulling\s+back|dolly[-\s]?out|dollying\s+out|zoom(?:ing)?\s+out|retreating\s+dolly)\b/i },
  { id: 'crane', label: 'crane', regex: /\b(?:crane\s+(?:up|down|rise|drop|reveal|shot|move)|jib\s+(?:rise|drop|up|down)|rising\s+crane|descending\s+crane)\b/i },
  { id: 'fly-through', label: 'fly-through', regex: /\b(?:fly[-\s]?through|soaring\s+aerial|drone\s+fly)\b/i },
  { id: 'whip-pan', label: 'whip-pan', regex: /\b(?:whip[-\s]?pan(?:ning)?|swish[-\s]?pan)\b/i },
];

const VISUAL_ANCHOR_REGEX =
  /\b(?:hair|eyes|scarf|haori|kimono|jacket|coat|cloak|armor|dress|uniform|shirt|skirt|trousers|boots|katana|blade|sword|lantern|rooftop|courtyard|station|forest|city|street|shrine|bridge|sunset|moonlight|rain|snow|mist|anime|sakuga|cel[-\s]?shad|subjects?:|setting:)\b/i;

function parseTimedBeats(prompt: string): ParsedBeatSpan[] {
  const regex = /(?:^|[\n.;])\s*(?:Shot|Beat)\s*(\d+)\s*\(\s*(\d+(?:\.\d+)?)\s*s?\s*(?:[-–—]|to)\s*(\d+(?:\.\d+)?)\s*s?\s*\)\s*:/gi;
  const matches: Array<{ index: number; startSec: number; endSec: number; matchStart: number; bodyStart: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = regex.exec(prompt)) !== null) {
    matches.push({
      index: Number(m[1]),
      startSec: Number(m[2]),
      endSec: Number(m[3]),
      matchStart: m.index,
      bodyStart: m.index + m[0].length,
    });
  }
  return matches.map((cur, i) => {
    const nextStart = i + 1 < matches.length ? matches[i + 1].matchStart : prompt.length;
    const rawBody = prompt.slice(cur.bodyStart, nextStart);
    // Trim trailing top-level sections (Sound & Dialogue / Exclusions) from the final beat slice
    const sectionCutoff = rawBody.search(/\n\s*(?:Sound\s*&\s*Dialogue|Audio|Exclusions?)\s*:/i);
    const body = (sectionCutoff >= 0 ? rawBody.slice(0, sectionCutoff) : rawBody).trim();
    return {
      index: cur.index,
      startSec: cur.startSec,
      endSec: cur.endSec,
      text: body,
    };
  });
}

function scoreToGrade(score: number): LintGrade {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 60) return 'D';
  return 'F';
}

function estimateTokenCount(text: string, wordCount: number): number {
  if (!text) return 0;
  return Math.max(Math.ceil(wordCount * 1.33), Math.ceil(text.length / 4));
}

function roundSec(val: number): number {
  return Number(val.toFixed(2));
}

function formatSecLabel(sec: number): string {
  return Number.isInteger(sec) ? String(sec) : String(Number(sec.toFixed(2)));
}

// ---------------------------------------------------------------------------
// Public Linter: lintKling45Prompt
// ---------------------------------------------------------------------------

export function lintKling45Prompt(
  prompt: string,
  opts?: { durationSec?: number; mode?: 'i2v' | 't2v' },
): KlingPromptLintResult {
  const trimmed = prompt.trim();
  const wordCount = trimmed ? trimmed.split(/\s+/).length : 0;
  const estimatedTokens = estimateTokenCount(trimmed, wordCount);
  const issues: KlingPromptLintIssue[] = [];
  let penalty = 0;

  const addIssue = (issue: KlingPromptLintIssue, deduct: number) => {
    issues.push(issue);
    penalty += deduct;
  };

  if (!trimmed) {
    addIssue(
      {
        severity: 'error',
        code: 'EMPTY_PROMPT',
        message: 'Prompt is empty.',
        suggestion: 'Provide master scene context, visual subject anchors, active beat actions, and camera direction.',
      },
      100,
    );
  } else {
    if (wordCount < 10) {
      addIssue(
        {
          severity: 'warn',
          code: 'PROMPT_TOO_SHORT',
          message: `Prompt has only ${wordCount} word(s), leaving motion, lighting, and camera behavior under-specified.`,
          suggestion: 'Add immutable subject traits, lighting, active motion verbs, and a landmark-anchored camera move.',
        },
        15,
      );
    }

    if (estimatedTokens > KLING45_MAX_PROMPT_TOKENS) {
      addIssue(
        {
          severity: 'error',
          code: 'TOKEN_LIMIT_EXCEEDED',
          message: `Estimated token count (${estimatedTokens}) exceeds Kling 4.5 Preview limit (${KLING45_MAX_PROMPT_TOKENS}).`,
          suggestion: 'Tighten beat descriptions and remove redundant phrasing to stay under 16,000 tokens.',
        },
        40,
      );
    }

    const beats = parseTimedBeats(trimmed);

    // 1. Freeze / Static Trap detection (clip opening + beat openings + body fallback)
    const openingSlice = trimmed.slice(0, 180);
    const openingFreezeMatch = openingSlice.match(FREEZE_OPENING_REGEX);
    let freezeReported = false;
    if (openingFreezeMatch) {
      freezeReported = true;
      addIssue(
        {
          severity: 'error',
          code: 'FREEZE_TRAP_OPENING',
          message: `Opening contains static freeze-trap wording ("${openingFreezeMatch[0]}"), which can freeze the entire Kling 4.5 clip.`,
          suggestion: 'Lead immediately with change and active motion verbs (wind, breathing, shifting weight, drifting rain/leaves).',
        },
        25,
      );
    }

    for (const beat of beats) {
      const beatLead = beat.text.slice(0, 140);
      const beatFreeze = beatLead.match(FREEZE_OPENING_REGEX);
      if (beatFreeze) {
        freezeReported = true;
        addIssue(
          {
            severity: 'error',
            code: 'FREEZE_TRAP_BEAT',
            message: `Shot ${beat.index} (${formatSecLabel(beat.startSec)}-${formatSecLabel(beat.endSec)}s) opens with static wording ("${beatFreeze[0]}"), risking a mid-clip freeze.`,
            suggestion: `Start Shot ${beat.index} with an active physical verb or living atmospheric motion.`,
          },
          20,
        );
      }
    }

    if (!freezeReported) {
      const bodyFreeze = trimmed.match(FREEZE_OPENING_REGEX);
      if (bodyFreeze) {
        addIssue(
          {
            severity: 'warn',
            code: 'FREEZE_TRAP_STATIC_PHRASE',
            message: `Prompt uses static wording ("${bodyFreeze[0]}") that can dampen motion continuity.`,
            suggestion: 'Replace static descriptors with active micro-motion (e.g. chest rising, cloak rippling, eyes darting).',
          },
          12,
        );
      }
    }

    // 2. Moderation false-positive triggers (fal.ai 422 model_moderated)
    for (const rule of MODERATION_RULES) {
      const match = trimmed.match(rule.pattern);
      if (match) {
        addIssue(
          {
            severity: 'error',
            code: 'MODERATION_TRIGGER',
            message: `Detected moderation false-positive trigger "${match[0]}" (${rule.label}), known to cause fal.ai 422 model_moderated failures.`,
            suggestion: rule.suggestion,
          },
          30,
        );
      }
    }

    // 3. Contradictory camera moves (checked per beat so multi-shot cuts can change cameras cleanly)
    const cameraScopes =
      beats.length > 0
        ? beats.map((b) => ({ label: `Shot ${b.index} (${formatSecLabel(b.startSec)}-${formatSecLabel(b.endSec)}s)`, text: b.text }))
        : [{ label: 'Prompt', text: trimmed }];

    for (const scope of cameraScopes) {
      const hasStaticCamera = CAMERA_STATIC_REGEX.test(scope.text);
      const activeMoves = CAMERA_MOVEMENT_TYPES.filter((m) => m.regex.test(scope.text));

      if (hasStaticCamera && activeMoves.length > 0) {
        addIssue(
          {
            severity: 'error',
            code: 'CONTRADICTORY_CAMERA_MOVES',
            message: `${scope.label} combines a static/locked-down camera with active movement (${activeMoves.map((m) => m.label).join(', ')}).`,
            suggestion: 'Pick ONE camera behavior per beat: either locked-down tripod OR a single smooth move with a foreground landmark.',
          },
          22,
        );
      } else {
        const moveIds = new Set(activeMoves.map((m) => m.id));
        if (moveIds.has('push-in') && moveIds.has('pull-back')) {
          addIssue(
            {
              severity: 'error',
              code: 'CONTRADICTORY_CAMERA_MOVES',
              message: `${scope.label} stacks opposing dolly directions (push-in and pull-back) in the same shot.`,
              suggestion: 'Split push-in and pull-back into separate timed beats, keeping one main camera move per shot.',
            },
            22,
          );
        } else if (activeMoves.length >= 2) {
          addIssue(
            {
              severity: 'warn',
              code: 'STACKED_CAMERA_MOVES',
              message: `${scope.label} stacks multiple primary camera moves (${activeMoves.map((m) => m.label).join(' + ')}).`,
              suggestion: 'Use one primary camera move per beat with an explicit speed/stability modifier and environment landmark.',
            },
            12,
          );
        }
      }
    }

    // 4. API-parameter waste (resolution, aspect ratio, clip length / fps in prompt)
    const wastedHits: string[] = [];
    for (const entry of API_PARAM_PATTERNS) {
      const found = trimmed.match(entry.pattern);
      if (found) {
        for (const token of found) {
          if (!wastedHits.includes(token)) wastedHits.push(token);
        }
      }
    }
    if (wastedHits.length > 0) {
      addIssue(
        {
          severity: 'warn',
          code: 'WASTED_API_PARAMETERS',
          message: `Prompt includes API-controlled parameter strings (${wastedHits.join(', ')}). fal.ai configures resolution, duration, and aspect ratio via API fields.`,
          suggestion: 'Remove resolution, aspect ratio, fps, and clip-duration strings from the prompt text so tokens focus on visual direction.',
        },
        12,
      );
    }

    // 5. Beat timing, bounds & multi-shot coverage
    const maxAllowedSec = opts?.durationSec ?? KLING45_MAX_DURATION_SEC;

    if (opts?.durationSec !== undefined && opts.durationSec >= 12 && beats.length === 0) {
      addIssue(
        {
          severity: 'warn',
          code: 'MISSING_TIMED_BEATS',
          message: `Clip duration is ${opts.durationSec}s (>= 12s) with zero timed beats, risking drift and pacing collapse.`,
          suggestion: 'Split into explicit timed beats: Shot 1 (0-4s): ..., Shot 2 (4-9s): ..., Shot 3 (9-15s): ... matching durationSec.',
        },
        15,
      );
    }

    if (beats.length > 0) {
      const sortedBeats = [...beats].sort((a, b) => a.startSec - b.startSec);
      for (const b of sortedBeats) {
        if (b.endSec <= b.startSec) {
          addIssue(
            {
              severity: 'error',
              code: 'INVALID_BEAT_RANGE',
              message: `Shot ${b.index} has invalid time range (${formatSecLabel(b.startSec)}-${formatSecLabel(b.endSec)}s).`,
              suggestion: 'Ensure every beat has endSec strictly greater than startSec.',
            },
            20,
          );
        }
        if (b.endSec > maxAllowedSec + 0.05) {
          addIssue(
            {
              severity: 'error',
              code: opts?.durationSec !== undefined ? 'BEAT_EXCEEDS_DURATION' : 'BEAT_EXCEEDS_MODEL_MAX',
              message: `Shot ${b.index} ends at ${formatSecLabel(b.endSec)}s, exceeding ${opts?.durationSec !== undefined ? `configured durationSec (${opts.durationSec}s)` : `Kling 4.5 maximum (${KLING45_MAX_DURATION_SEC}s)`}.`,
              suggestion: `Adjust beat timestamps so the final beat ends at or before ${maxAllowedSec}s.`,
            },
            20,
          );
        }
      }

      for (let i = 1; i < sortedBeats.length; i++) {
        const prev = sortedBeats[i - 1];
        const cur = sortedBeats[i];
        if (cur.startSec < prev.endSec - 0.05) {
          addIssue(
            {
              severity: 'warn',
              code: 'BEAT_OVERLAP',
              message: `Shot ${cur.index} (${formatSecLabel(cur.startSec)}s) overlaps with Shot ${prev.index} (ends ${formatSecLabel(prev.endSec)}s).`,
              suggestion: 'Make consecutive beat timestamps contiguous so each shot has a clean cut point.',
            },
            10,
          );
        } else if (cur.startSec - prev.endSec > 1.5) {
          addIssue(
            {
              severity: 'warn',
              code: 'BEAT_COVERAGE_GAP',
              message: `Unscripted ${roundSec(cur.startSec - prev.endSec)}s gap between Shot ${prev.index} (${formatSecLabel(prev.endSec)}s) and Shot ${cur.index} (${formatSecLabel(cur.startSec)}s).`,
              suggestion: 'Close multi-second gaps between beats to prevent unpredictable filler motion.',
            },
            8,
          );
        }
      }

      if (opts?.durationSec !== undefined) {
        const lastEnd = Math.max(...sortedBeats.map((b) => b.endSec));
        if (opts.durationSec - lastEnd > 2.0) {
          addIssue(
            {
              severity: 'warn',
              code: 'BEAT_TRAILING_GAP',
              message: `Timed beats stop at ${formatSecLabel(lastEnd)}s, leaving ${roundSec(opts.durationSec - lastEnd)}s unscripted before durationSec (${opts.durationSec}s).`,
              suggestion: `Extend the final beat or add a closing beat covering ${formatSecLabel(lastEnd)}-${opts.durationSec}s.`,
            },
            8,
          );
        }
      }
    }

    // 6. Missing visual subject / scene anchors
    if (wordCount >= 10 && !VISUAL_ANCHOR_REGEX.test(trimmed)) {
      addIssue(
        {
          severity: 'warn',
          code: 'MISSING_SUBJECT_ANCHORS',
          message: 'Prompt lacks concrete visual identity or environment anchors (hair, outfit, props, setting, or lighting).',
          suggestion: 'Define permanent subject traits (hair, clothing, color accents) and setting details once at the top of the prompt.',
        },
        10,
      );
    }
  }

  const score = Math.max(0, Math.min(100, Math.round(100 - penalty)));
  const grade = scoreToGrade(score);
  const hasErrors = issues.some((i) => i.severity === 'error');
  const safeForSubmission = !hasErrors && score >= 60;

  if (safeForSubmission) {
    log.info('prompt.linted', {
      score,
      grade,
      wordCount,
      estimatedTokens,
      issueCount: issues.length,
      safeForSubmission,
      mode: opts?.mode,
      durationSec: opts?.durationSec,
    });
  } else {
    log.warn('prompt.lint_flagged', {
      score,
      grade,
      wordCount,
      estimatedTokens,
      issueCount: issues.length,
      errorCodes: issues.filter((i) => i.severity === 'error').map((i) => i.code),
      mode: opts?.mode,
      durationSec: opts?.durationSec,
    });
  }

  return {
    score,
    grade,
    wordCount,
    estimatedTokens,
    issues,
    safeForSubmission,
  };
}

// ---------------------------------------------------------------------------
// Anti-freeze helper for structured beat actions
// ---------------------------------------------------------------------------

function applyAntiFreezeAction(action: string): { text: string; adjusted: boolean } {
  const trimmed = action.trim();
  if (!FREEZE_OPENING_REGEX.test(trimmed.slice(0, 140))) {
    return { text: trimmed, adjusted: false };
  }
  const cleaned = trimmed
    .replace(
      /^(?:in\s+)?(?:complete\s+|dead\s+|total\s+)?stillness\b[,;:\s-]*(?:as\s+|while\s+|hangs?\s+over[^,.;]*[,;:\s-]*)?/i,
      'Ambient air stirs across the scene as ',
    )
    .replace(
      /\b(?:stands?\s+still|standing\s+still|stand\s+frozen|stands?\s+frozen|is\s+frozen|remains?\s+still|completely\s+still|dead\s+still|motionless|unmoving|frozen)\b/gi,
      'shifts weight subtly with steady breathing',
    )
    .replace(/\s{2,}/g, ' ')
    .trim();

  const capitalized = cleaned.length > 0 ? cleaned[0].toUpperCase() + cleaned.slice(1) : trimmed;
  return { text: capitalized, adjusted: true };
}

function ensurePeriod(text: string): string {
  const t = text.trim();
  if (!t) return '';
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

// ---------------------------------------------------------------------------
// Public Formatter: formatKling45Prompt
// ---------------------------------------------------------------------------

export function formatKling45Prompt(rawInput: KlingPromptInput): KlingPromptFormatResult {
  const input = klingPromptInputSchema.parse(rawInput);
  const resolution = input.resolution ?? '480p';
  const backendId = input.mode === 'i2v' ? 'kling-4.5-i2v' : 'kling-4.5-t2v';

  const estimatedDraftCostUsd = estimateVideoCostUsd(backendId, '480p', input.durationSec);
  const estimated1080pCostUsd = estimateVideoCostUsd(backendId, '1080p', input.durationSec);

  // Validate beat ranges & compute beat coverage summary
  const sortedBeats = [...input.beats].sort((a, b) => a.startSec - b.startSec);
  for (let i = 0; i < sortedBeats.length; i++) {
    const b = sortedBeats[i];
    if (b.endSec <= b.startSec) {
      throw new Error(
        `Invalid beat #${i + 1}: endSec (${b.endSec}) must be strictly greater than startSec (${b.startSec}).`,
      );
    }
  }

  let exceedsDuration = false;
  let hasGaps = false;
  let hasOverlaps = false;

  // Compute merged union coverage within [0, durationSec]
  const intervals: Array<[number, number]> = [];
  for (let i = 0; i < sortedBeats.length; i++) {
    const b = sortedBeats[i];
    if (b.endSec > input.durationSec + 0.05) exceedsDuration = true;
    if (i > 0) {
      const prev = sortedBeats[i - 1];
      if (b.startSec < prev.endSec - 0.05) hasOverlaps = true;
      if (b.startSec - prev.endSec > 1.5) hasGaps = true;
    }
    const clampedStart = Math.max(0, Math.min(input.durationSec, b.startSec));
    const clampedEnd = Math.max(clampedStart, Math.min(input.durationSec, b.endSec));
    intervals.push([clampedStart, clampedEnd]);
  }
  if (sortedBeats.length > 0) {
    const firstStart = sortedBeats[0].startSec;
    const lastEnd = Math.max(...sortedBeats.map((b) => b.endSec));
    if (firstStart > 1.5 || input.durationSec - lastEnd > 2.0) {
      hasGaps = true;
    }
  }

  let totalCoveredSec = 0;
  if (intervals.length > 0) {
    intervals.sort((a, b) => a[0] - b[0]);
    let [curStart, curEnd] = intervals[0];
    for (let i = 1; i < intervals.length; i++) {
      const [s, e] = intervals[i];
      if (s <= curEnd) {
        curEnd = Math.max(curEnd, e);
      } else {
        totalCoveredSec += curEnd - curStart;
        curStart = s;
        curEnd = e;
      }
    }
    totalCoveredSec += curEnd - curStart;
  }
  totalCoveredSec = roundSec(totalCoveredSec);
  const coverageRatio = input.durationSec > 0 ? Number((totalCoveredSec / input.durationSec).toFixed(4)) : 0;

  // Build prompt sections following the verified Kling 4.5 Preview formula
  const sections: string[] = [];

  // 1. Master Scene Context & Immutable Subject Anchors
  const contextLines: string[] = [];
  const stylePart =
    input.directorStyleKeywords && input.directorStyleKeywords.length > 0
      ? `${input.style.trim()}, featuring ${input.directorStyleKeywords.map((k) => k.trim()).join(', ')}`
      : input.style.trim();
  const modeLead =
    input.mode === 'i2v'
      ? `Continuing fluid motion directly from the opening frame in ${stylePart}`
      : `${stylePart[0].toUpperCase()}${stylePart.slice(1)}`;
  contextLines.push(ensurePeriod(`${modeLead}. Setting: ${input.setting.trim()}`));

  if (input.lighting) {
    contextLines.push(`Lighting: ${ensurePeriod(input.lighting)}`);
  }

  if (input.subjects.length > 0) {
    const anchors = input.subjects.map((s) => `${s.name.trim()} (${s.traits.trim()})`).join('; ');
    contextLines.push(`Subjects: ${ensurePeriod(anchors)}`);
  }

  sections.push(contextLines.join('\n'));

  // 2. Timed Beats & Landmark-Anchored Camera Direction
  const beatSummaryEntries: KlingBeatSummaryEntry[] = [];
  if (sortedBeats.length > 0) {
    const beatLines: string[] = [];
    for (let i = 0; i < sortedBeats.length; i++) {
      const beat = sortedBeats[i];
      const shotNum = i + 1;
      const { text: activeAction, adjusted } = applyAntiFreezeAction(beat.action);

      const cameraClause = beat.landmark
        ? `${beat.cameraMove.trim()} ${beat.landmark.trim()}`
        : beat.cameraMove.trim();
      const framingPart = beat.shotType ? `${beat.shotType.trim()}, ${cameraClause}` : cameraClause;
      const emotionPart = beat.emotionShift ? ` Emotion shift: ${beat.emotionShift.trim()}` : '';

      beatLines.push(
        `Shot ${shotNum} (${formatSecLabel(beat.startSec)}-${formatSecLabel(beat.endSec)}s): ${framingPart}. ${ensurePeriod(activeAction)}${emotionPart ? ensurePeriod(emotionPart) : ''}`,
      );

      beatSummaryEntries.push({
        index: shotNum,
        startSec: beat.startSec,
        endSec: beat.endSec,
        durationSec: roundSec(beat.endSec - beat.startSec),
        shotType: beat.shotType,
        cameraMove: beat.cameraMove.trim(),
        hasLandmark: Boolean(beat.landmark?.trim()),
        antiFreezeAdjusted: adjusted,
      });
    }
    sections.push(beatLines.join('\n'));
  }

  // 3. Sound & Dialogue Brief (ONLY when includeNativeAudio === true)
  if (input.includeNativeAudio && input.audioBrief) {
    const audioParts: string[] = [];
    if (input.audioBrief.dialogue && input.audioBrief.dialogue.length > 0) {
      const sortedDialogue = [...input.audioBrief.dialogue].sort((a, b) => a.atSec - b.atSec);
      const dialogueStr = sortedDialogue
        .map((d) => `At ${formatSecLabel(d.atSec)}s, ${d.speaker.trim()} says: "${d.line.trim()}"`)
        .join(' ');
      audioParts.push(dialogueStr);
    }
    if (input.audioBrief.ambience) audioParts.push(`Ambience: ${ensurePeriod(input.audioBrief.ambience)}`);
    if (input.audioBrief.foley) audioParts.push(`Foley: ${ensurePeriod(input.audioBrief.foley)}`);
    if (input.audioBrief.music) audioParts.push(`Music: ${ensurePeriod(input.audioBrief.music)}`);
    if (audioParts.length > 0) {
      sections.push(`Sound & Dialogue: ${audioParts.join(' ')}`);
    }
  }

  // 4. Exclusions (default clean guardrails unless explicitly passed empty [])
  const exclusions =
    input.exclusions === undefined ? ['no text', 'no subtitles', 'no watermark'] : input.exclusions;
  const dedupedExclusions = Array.from(new Set(exclusions.map((e) => e.trim()).filter(Boolean)));
  if (dedupedExclusions.length > 0) {
    sections.push(`Exclusions: ${dedupedExclusions.join(', ')}.`);
  }

  const prompt = sections.join('\n\n');
  const lint = lintKling45Prompt(prompt, { durationSec: input.durationSec, mode: input.mode });

  const beatSummary: KlingBeatSummary = {
    count: beatSummaryEntries.length,
    totalCoveredSec,
    coverageRatio,
    exceedsDuration,
    hasGaps,
    hasOverlaps,
    beats: beatSummaryEntries,
  };

  log.info('prompt.formatted', {
    mode: input.mode,
    durationSec: input.durationSec,
    resolution,
    beatCount: beatSummary.count,
    coverageRatio,
    score: lint.score,
    grade: lint.grade,
    estimatedDraftCostUsd,
    estimated1080pCostUsd,
  });

  return {
    prompt,
    mode: input.mode,
    durationSec: input.durationSec,
    resolution,
    estimatedDraftCostUsd,
    estimated1080pCostUsd,
    lint,
    beatSummary,
  };
}
