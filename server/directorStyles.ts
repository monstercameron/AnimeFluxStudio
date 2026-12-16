import { z } from 'zod';
import { ANIME_CAMERA_STOCKPILE } from '../src/core/cameras';
import { reverbPresets, type ReverbPreset } from '../src/core/sequenceAudio';
import type { AnimeCadence, CameraPresetId } from '../src/core/types';
import { createLogger } from './logger';

const log = createLogger('director-styles');

export const DIRECTOR_MEDIUMS = ['anime', 'live-action', 'both'] as const;
export type DirectorMedium = (typeof DIRECTOR_MEDIUMS)[number];

export const SCENE_TYPES = ['dialogue', 'action', 'emotionalClimax', 'establishing'] as const;
export type SceneType = (typeof SCENE_TYPES)[number];

export const DIRECTOR_TRANSITIONS = ['cut', 'dissolve', 'wipe', 'fade', 'dip_to_white'] as const;
export type DirectorTransitionKind = (typeof DIRECTOR_TRANSITIONS)[number];

export const directorMediumSchema = z.enum(DIRECTOR_MEDIUMS);
export const sceneTypeSchema = z.enum(SCENE_TYPES);
export const directorTransitionSchema = z.enum(DIRECTOR_TRANSITIONS);

export interface DirectorCameraLanguage {
  preferredLensesMm: number[];
  framingPrinciples: string[];
  movementStyle: string;
  signatureShots: string[];
}

export interface DirectorEditingAndPacing {
  cutRhythm: string;
  holdDuration: string;
  transitionHabits: string;
  tensionRelease: string;
}

export interface DirectorLightingAndColor {
  palette: string[];
  contrastCurve: string;
  atmosphericMotifs: string[];
  shadowHighlightStrategy: string;
}

export interface DirectorSoundAndSilence {
  musicRole: string;
  sfxApproach: string;
  silenceUse: string;
  spatialDesign: string;
}

export interface DirectorColorGrade {
  temperature: number;
  tint: number;
  contrast: number;
  saturation: number;
  brightness: number;
  vignette: number;
  bloom: number;
  grain: number;
}

export interface DirectorStudioRecipe {
  cameraPresets: CameraPresetId[];
  cadence: AnimeCadence;
  colorGrade: DirectorColorGrade;
  reverbPreset: ReverbPreset;
  transitions: DirectorTransitionKind[];
}

export interface DirectorSceneTips {
  dialogue: string;
  action: string;
  emotionalClimax: string;
  establishing: string;
}

export interface DirectorStyle {
  id: string;
  name: string;
  aliases: string[];
  era: string;
  medium: DirectorMedium;
  tags: string[];
  summary: string;
  cameraLanguage: DirectorCameraLanguage;
  blockingAndStaging: string[];
  editingAndPacing: DirectorEditingAndPacing;
  lightingAndColor: DirectorLightingAndColor;
  soundAndSilence: DirectorSoundAndSilence;
  studioRecipe: DirectorStudioRecipe;
  promptKeywords: string[];
  sceneDirectingTips: DirectorSceneTips;
}

export const listDirectorStylesInput = z.object({
  query: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .optional()
    .describe('Optional keyword search across director names, eras, philosophies, tags, lighting, and prompt keywords.'),
  tag: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .optional()
    .describe('Optional style tag filter (e.g. "samurai", "sakuga", "symmetry", "neon", "atmospheric", "horror").'),
  medium: directorMediumSchema
    .optional()
    .describe('Optional medium filter: "anime", "live-action", or "both".'),
});
export type ListDirectorStylesOptions = z.infer<typeof listDirectorStylesInput>;

export const getDirectorStyleInput = z.object({
  director: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .describe('Director slug, full name, or partial name/studio alias (e.g. "akira-kurosawa", "ufotable", "Shinkai", "del toro").'),
  sceneType: sceneTypeSchema
    .optional()
    .describe('Optional scene type to highlight actionable directing guidance ("dialogue", "action", "emotionalClimax", "establishing").'),
});

export const blendDirectorStylesInput = z.object({
  directors: z
    .array(z.string().trim().min(1).max(120))
    .min(2)
    .max(3)
    .describe('2 to 3 director slugs, names, or studio aliases to synthesize (e.g. ["akira-kurosawa", "ufotable", "makoto-shinkai"]).'),
  sceneType: sceneTypeSchema
    .optional()
    .describe('Optional target scene type ("dialogue", "action", "emotionalClimax", "establishing") to tailor the blended brief.'),
  weights: z
    .array(z.number().positive().finite())
    .min(2)
    .max(3)
    .optional()
    .describe('Optional positive relative weights matching the directors array (normalized automatically; defaults to equal weighting).'),
});
export type BlendDirectorStylesOptions = z.infer<typeof blendDirectorStylesInput>;

export interface BlendedDirectorMember {
  id: string;
  name: string;
  medium: DirectorMedium;
  weight: number;
}

export interface BlendedDirectorBrief {
  directors: BlendedDirectorMember[];
  sceneType: SceneType | null;
  directingBrief: {
    summary: string;
    cameraLanguage: {
      preferredLensesMm: number[];
      framingPrinciples: string[];
      movementStyle: string;
      signatureShots: string[];
    };
    blockingAndStaging: string[];
    editingAndPacing: string;
    lightingAndColor: {
      palette: string[];
      contrastAndAtmosphere: string;
    };
    soundAndSilence: string;
    sceneDirection: string;
    allSceneDirections: DirectorSceneTips;
  };
  studioRecipe: DirectorStudioRecipe;
  promptKeywords: string[];
  promptClause: string;
}

export const VALID_CAMERA_PRESET_IDS = new Set<CameraPresetId>(
  ANIME_CAMERA_STOCKPILE.map((preset) => preset.id),
);
export const VALID_REVERB_PRESETS = new Set<ReverbPreset>(reverbPresets);

export const DIRECTOR_STYLES: readonly DirectorStyle[] = [
  // 1. Akira Kurosawa
  {
    id: 'akira-kurosawa',
    name: 'Akira Kurosawa',
    aliases: ['kurosawa', 'tenno', 'seven samurai'],
    era: '1943–1993',
    medium: 'live-action',
    tags: ['samurai', 'action', 'weather', 'blocking', 'telephoto', 'deep-focus', 'epic', 'classical'],
    summary:
      'Treats human emotion as an extension of natural forces, fusing geometric deep-focus ensemble blocking with multi-camera telephoto compression. Every frame is anchored by elemental motion—rain, wind, smoke, banners—so cuts happen inside kinetic momentum rather than between static poses.',
    cameraLanguage: {
      preferredLensesMm: [28, 50, 100, 135, 200],
      framingPrinciples: [
        'Triangular multi-plane depth staging with foreground tension, midground action, and background horizon.',
        'Long telephoto compression (100–200mm) flattening combatants, rain sheets, and horse riders into dense graphic layers.',
        'Strict adherence to the 180-degree axis punctuated by purposeful axial cuts stepping closer along the same sightline.',
        'Architectural framing through sliding shoji screens, eaves, and rain curtains to divide moral allegiances.',
      ],
      movementStyle:
        'Disciplined lateral tracking shots matching character stride speed, abruptly arresting into rock-steady locked tableaux on dramatic pivots.',
      signatureShots: [
        'Telephoto duel compression across rain-lashed mud or tall grass',
        'Three-step axial punch-in on a warrior realizing betrayal',
        'Lateral sprint tracking parallel to charging samurai through bamboo or mist',
        'Low-horizon wide tableau under churning clouds and windblown flags',
      ],
    },
    blockingAndStaging: [
      'Stage ensembles as shifting triangles: when one actor sits or steps forward, two others rebalance the geometry automatically.',
      'Give every major beat a physical transition—unsheathing, kneeling, stepping into rain—so emotional shifts read purely through silhouette.',
      'Contrast motionless stillness of a master against chaotic peripheral movement (wind, dust, panicked crowds).',
      'Use elevation changes (porches, mounds, ruined gates) to map hierarchy without a single expository line.',
    ],
    editingAndPacing: {
      cutRhythm: 'Cut strictly on movement—the start of a draw, a head snap, a running stride—carrying kinetic vector seamlessly across edits.',
      holdDuration: 'Patient 5–10s contemplative holds before explosive 0.4–1.2s action bursts.',
      transitionHabits: 'Signature crisp horizontal or diagonal wipe transitions bridging time, geography, and chapter beats with theatrical finality.',
      tensionRelease: 'Extends pre-clash silence until weather noise dominates, then resolves the entire duel in a single devastating strike.',
    },
    lightingAndColor: {
      palette: ['storm-slate', 'wet charcoal', 'warm cedar', 'vermilion banner', 'ash silver'],
      contrastCurve: 'Rich high-contrast tonal separation with deep velvety blacks and sculpted rim-lit rain highlights.',
      atmosphericMotifs: ['driving rain backlit against dark timber', 'drifting battlefield mist', 'windblown embers and tall grass', 'heavy overcast storm skies'],
      shadowHighlightStrategy: 'Crush background shadows to throw backlit weather particles and blade glints into crisp relief.',
    },
    soundAndSilence: {
      musicRole: 'Sparse, rhythmic percussion or ironic counterpoint; never wallpaper over physical tension.',
      sfxApproach: 'Hyper-tactile environmental beds—pounding rain, mud squelch, wind howling through reeds, razor-clean steel draw.',
      silenceUse: 'Sudden total drop of weather or score at the instant of lethal decision, amplifying a single heartbeat or blade hiss.',
      spatialDesign: 'Wide courtyard and open-air depth where offscreen clatter and distant war drums build dread.',
    },
    studioRecipe: {
      cameraPresets: ['telephoto_duel', 'wide_establishing', 'cowboy_shot', 'tracking_run_side', 'weapon_focus'],
      cadence: 2,
      colorGrade: {
        temperature: -0.08,
        tint: -0.02,
        contrast: 1.24,
        saturation: 0.78,
        brightness: -0.04,
        vignette: 0.28,
        bloom: 0.08,
        grain: 0.34,
      },
      reverbPreset: 'courtyard',
      transitions: ['cut', 'wipe', 'fade'],
    },
    promptKeywords: [
      'Kurosawa samurai cinematography',
      '100mm telephoto compression',
      'driving backlit rain',
      'geometric triangular blocking',
      'high-contrast wet charcoal palette',
      'windblown tall grass and mist',
      'kinetic movement on the cut',
      'classic 35mm film grain',
    ],
    sceneDirectingTips: {
      dialogue: 'Stage speakers at staggered depths in a single deep-focus frame rather than rapid shot-reverse-shot; let one character pace across the axis while weather swells outside.',
      action: 'Hold a wide or telephoto standoff in near-total stillness while rain lashes the silhouettes, then explode into a 2-cut lateral track and a razor-clean weapon insert.',
      emotionalClimax: 'Use an axial step-in over three beats as the character drops to their knees, letting falling rain or drifting smoke carry the grief without melodramatic score.',
      establishing: 'Open on a low-horizon wide tableau anchored by strong architectural beams or torii geometry, with wind-driven foliage establishing direction of travel.',
    },
  },

  // 2. Hayao Miyazaki
  {
    id: 'hayao-miyazaki',
    name: 'Hayao Miyazaki',
    aliases: ['miyazaki', 'studio ghibli', 'ghibli', 'spirited away', 'mononoke'],
    era: '1979–present',
    medium: 'anime',
    tags: ['anime', 'ma', 'nature', 'humanist', 'wind', 'hand-crafted', 'adventure', 'warm'],
    summary:
      'Builds living, breathable worlds through ma—deliberate pauses of quiet observation—where wind, clouds, food, and tiny physical gestures carry equal soul to the plot. Motion feels tactile and weighty, honoring gravity, inertia, and childlike wonder over flashy camera trickery.',
    cameraLanguage: {
      preferredLensesMm: [28, 35, 50],
      framingPrinciples: [
        'Eye-level humanist perspective placing characters comfortably inside generous painted landscapes.',
        'Clear spatial geography with low-clutter horizons so drifting clouds and foliage breathe.',
        'Naturalistic foreground framing (window sills, tree branches, laundry lines) grounding magical sights in domestic reality.',
        'Uncluttered silhouettes that read effortlessly against pastel skies or lush foliage.',
      ],
      movementStyle:
        'Gentle gliding pans across multi-plane painted panoramas, buoyant swoops during flight, and grounded static locks during intimate domestic moments.',
      signatureShots: [
        'Quiet profile beside a train window watching flooded horizons drift by',
        'Wide sunlit meadow pan where wind ripples grass and hair in unison',
        'Tactile close-up of hands preparing food, tying boots, or tending machinery',
        'Soaring wide reveal rising effortlessly above billowing cumulus clouds',
      ],
    },
    blockingAndStaging: [
      'Choreograph secondary tactile business—adjusting a satchel, brushing dust, catching breath—so characters inhabit the space.',
      'Give transitions between scenes a breathing beat (ma): a character pausing on stairs, looking up at the sky, or listening to rain.',
      'Stage movement with real weight, overshoot, and wind resistance (hair lifting, skirts billowing, heavy machinery rattling).',
      'Let characters cross deep landscapes from background to foreground so scale is felt organically.',
    ],
    editingAndPacing: {
      cutRhythm: 'Unrushed, musical breathing rhythm that alternates brisk purposeful travel with unhurried reflective pauses.',
      holdDuration: 'Generous 3–6s holds on atmospheric details (steam rising, ripples on water, drifting clouds).',
      transitionHabits: 'Clean straight cuts within scenes; soft lyrical dissolves bridging journeys, seasons, and dreamlike thresholds.',
      tensionRelease: 'Lets awe or quiet domestic warmth deflate dread rather than relying on constant adrenaline.',
    },
    lightingAndColor: {
      palette: ['cerulean sky', 'sunlit meadow green', 'warm ochre', 'terracotta', 'soft cream cloud'],
      contrastCurve: 'Open, luminous midtones with gentle lifted shadows and painterly sunlit warmth.',
      atmosphericMotifs: ['sun-drenched cumulus clouds', 'wind-swept grass and hair', 'dappled forest shafts', 'floating dust motes and rising kitchen steam'],
      shadowHighlightStrategy: 'Keep shadows colorful (cool indigo or soft olive) rather than dead black; let sunlight kiss edges gently.',
    },
    soundAndSilence: {
      musicRole: 'Lyrical orchestral motifs (piano, strings, woodwinds) reserved for emotional swells and flight, never overused.',
      sfxApproach: 'Rich foley poetry—creaking floorboards, sizzling pans, bicycle bells, wind rushing through leaves, distant train hum.',
      silenceUse: 'Sacred ma pauses where only ambient breeze, cicadas, or footsteps remain so the audience feels the space.',
      spatialDesign: 'Natural open-air warmth with soft wooden interior acoustics.',
    },
    studioRecipe: {
      cameraPresets: ['wide_establishing', 'bust_portrait', 'profile_silhouette', 'pull_back_reveal', 'back_hero_reveal'],
      cadence: 2,
      colorGrade: {
        temperature: 0.14,
        tint: -0.04,
        contrast: 0.96,
        saturation: 1.14,
        brightness: 0.05,
        vignette: 0.08,
        bloom: 0.18,
        grain: 0.14,
      },
      reverbPreset: 'room',
      transitions: ['cut', 'dissolve', 'fade'],
    },
    promptKeywords: [
      'Studio Ghibli painterly anime aesthetic',
      'lush watercolor background art',
      'ma quiet breathing stillness',
      'wind-swept hair and meadow grass',
      'warm sunlit humanist palette',
      'billowing cumulus clouds',
      'tactile hand-drawn weight',
      'soft pastel daylight',
    ],
    sceneDirectingTips: {
      dialogue: 'Hold a relaxed two-shot or gentle bust portrait while characters share tea or walk together; insert a 2-second cutaway to wind in the trees between emotional lines.',
      action: 'Ground chase or flight choreography in physical momentum—running skips, gripping ledges, wind buffeting clothing—using sweeping wide pans over frantic micro-cuts.',
      emotionalClimax: 'Pull back slightly to let the character stand small against an immense luminous sky or sea, letting tears or a quiet embrace land on an unhurried piano chord.',
      establishing: 'Open with a serene multi-plane wide establishing shot where clouds, birds, or drifting steam animate the world before the protagonist even enters frame.',
    },
  },

  // 3. Makoto Shinkai
  {
    id: 'makoto-shinkai',
    name: 'Makoto Shinkai',
    aliases: ['shinkai', 'your name', 'kimi no na wa', 'suzume', '5 centimeters per second'],
    era: '2002–present',
    medium: 'anime',
    tags: ['anime', 'skies', 'lighting', 'bloom', 'melancholy', 'romance', 'montage', 'volumetric'],
    summary:
      'Turns light, weather, and astronomical time into emotional yearning, setting solitary silhouettes against hyper-detailed volumetric skies and golden-hour haze. His camera pairs photorealistic optical flare and shallow depth of field with surging lyrical montage sequences.',
    cameraLanguage: {
      preferredLensesMm: [24, 35, 50, 85],
      framingPrinciples: [
        'Low-third horizon placement dedicating 70–80% of the frame to luminous twilight or comet-streaked skies.',
        'Isolated single-figure silhouettes framed by train platforms, pedestrian overpasses, or glowing vending machines.',
        'Crisp optical depth of field with foreground cherry petals, rain droplets, or bokeh streetlights framing the face.',
        'Symmetrical split-screen or mirrored stair/doorway compositions conveying longing across distance.',
      ],
      movementStyle:
        'Slow, aching vertical tilts up into vast heavens, graceful slow-motion arcs around embracing silhouettes, and lyrical parallax glides.',
      signatureShots: [
        'Back-lit silhouette facing a magenta-amber twilight sky with blazing lens flare',
        '85mm shallow-DOF close-up of glistening eyes catching sunset rim light',
        'Overhead crane drift across rain-slicked Tokyo crosswalks and power lines',
        'Pull-back reveal from a tiny rooftop figure into towering cumulonimbus anvil clouds',
      ],
    },
    blockingAndStaging: [
      'Place characters at physical thresholds—railroad crossings, stair landings, sliding train doors—that separate or reunite them.',
      'Have characters reach toward light, turn back simultaneously, or pass each other along opposing diagonals.',
      'Use wind-tossed hair, fluttering scarves, and drifting rain/petals to animate otherwise delicate, restrained body poses.',
      'Keep foreground objects close to lens (glass rails, wet leaves, phone screens) to create layered parallax depth.',
    ],
    editingAndPacing: {
      cutRhythm: 'Alternates aching, poetic slow holds with brisk rhythmic montage bursts synced directly to vocal rock or piano swells.',
      holdDuration: '2–5s glowing light-study holds, accelerating to 0.6–1.2s emotional flashbacks during musical crescendos.',
      transitionHabits: 'Frequent luminous dip-to-white light flashes, soft cross-dissolves across shifting cloud time-lapses, and match cuts on turning heads.',
      tensionRelease: 'Builds yearning through near-misses and speeding trains before erupting into blinding magic-hour catharsis.',
    },
    lightingAndColor: {
      palette: ['magic-hour magenta', 'cerulean zenith', 'molten amber', 'electric violet dusk', 'specular white bloom'],
      contrastCurve: 'Crisp modern digital clarity with radiant specular bloom, saturated sky gradients, and clean dark silhouettes.',
      atmosphericMotifs: ['volumetric crepuscular god-rays', 'anamorphic lens flares and chromatic halation', 'raindrops catching neon reflections', 'glittering twilight starfields'],
      shadowHighlightStrategy: 'Push highlights into dreamy halation bloom while painting shadows in luminous deep indigo and violet.',
    },
    soundAndSilence: {
      musicRole: 'Piano-led ambient motifs erupting into soaring J-rock / orchestral anthems during montage climaxes.',
      sfxApproach: 'Crystalline modern Japanese soundscape—railroad crossing chimes, cicada drone, rain tapping umbrellas, distant train rush.',
      silenceUse: 'Abrupt breath-held silence right as two characters recognize each other, broken by a single shimmering piano note.',
      spatialDesign: 'Expansive open-air shimmer with delicate dreamlike reverb tails on whispered internal monologue.',
    },
    studioRecipe: {
      cameraPresets: ['back_hero_reveal', 'wide_establishing', 'profile_silhouette', 'eye_strip_ecu', 'pull_back_reveal'],
      cadence: 2,
      colorGrade: {
        temperature: 0.18,
        tint: 0.14,
        contrast: 1.08,
        saturation: 1.28,
        brightness: 0.04,
        vignette: 0.18,
        bloom: 0.58,
        grain: 0.06,
      },
      reverbPreset: 'dream',
      transitions: ['dissolve', 'dip_to_white', 'cut'],
    },
    promptKeywords: [
      'Makoto Shinkai hyper-luminous sky',
      'volumetric golden-hour twilight rays',
      'radiant anamorphic lens flare and bloom',
      'solitary silhouette against colossal clouds',
      'magenta and cerulean dusk gradient',
      'glistening rain bokeh reflections',
      'ultra-detailed modern anime background art',
      'lyrical emotional montage lighting',
    ],
    sceneDirectingTips: {
      dialogue: 'Frame speakers in crisp backlit 90-degree profiles or gentle over-the-shoulder bokeh so the glowing sky and drifting clouds participate in every pause.',
      action: 'Make urgent sprints across stairs or rain-soaked streets feel lyrical via floating parallax camera glides, flying water droplets, and blinding light flashes on impact.',
      emotionalClimax: 'Hold a tight eye-strip close-up catching golden rim light, cut to a sweeping back-view horizon as clouds part, and bridge the reunion with a radiant dip-to-white.',
      establishing: 'Dedicate 75% of a 22mm wide frame to towering sunlit clouds or twilight streaks over power lines and commuter trains, anchoring scale with tiny silhouettes.',
    },
  },

  // 4. Satoshi Kon
  {
    id: 'satoshi-kon',
    name: 'Satoshi Kon',
    aliases: ['kon', 'perfect blue', 'paprika', 'millennium actress', 'paranoia agent'],
    era: '1997–2010',
    medium: 'anime',
    tags: ['anime', 'psychological', 'match-cut', 'surreal', 'montage', 'mirrors', 'thriller', 'editing'],
    summary:
      'Treats the film edit itself as a psychological portal, collapsing memory, performance, and waking reality through razor-sharp graphic match cuts. Every mirror, monitor, train window, and doorway becomes a trapdoor reframing identity in real time.',
    cameraLanguage: {
      preferredLensesMm: [24, 35, 50, 85],
      framingPrinciples: [
        'Dense frame-within-frame nesting using bathroom mirrors, TV monitors, train windows, and stage curtains.',
        'Graphic alignment across disparate locations so a head turn, doorway, or falling object matches exact screen coordinates.',
        'Claustrophobic tight framing that suddenly cracks open into impossible surreal depth.',
        'Grounded observational realism in character proportions so surreal ruptures feel genuinely unsettling.',
      ],
      movementStyle:
        'Seamless momentum-matched camera pushes and lateral glides that pass through glass, doors, or mirrors directly into another era or dream.',
      signatureShots: [
        'Dolly-zoom vertigo snapping a mundane room into psychological dread',
        'Mirror close-up where the reflection lags or stares back independently',
        'Continuous running side-track transforming backgrounds across three time periods in one motion',
        'Dutch-tilted cramped hallway framing a character cornered by glowing screens',
      ],
    },
    blockingAndStaging: [
      'Choreograph identical micro-actions (opening a door, reaching for a switch, turning a corner) across two different realities to bridge them invisibly.',
      'Stage characters facing reflective surfaces so two versions of the self occupy the frame simultaneously.',
      'Use crowded urban interiors (tiny apartments, subway cars, dressing rooms) to compress personal space before surreal expansion.',
      'Break the axis of action deliberately only at the exact second the protagonist loses grip on reality.',
    ],
    editingAndPacing: {
      cutRhythm: 'Virtuosic associative match-cut engine—cutting on identical shapes, motion vectors, eye blinks, or sound bridges so reality mutates mid-breath.',
      holdDuration: 'Brisk 1.2–3s rhythmic shots interrupted by eerie 4s holds on a reflection that should not move.',
      transitionHabits: 'Almost exclusively invisible hard cuts powered by graphic continuity and sound-bridge overlaps rather than soft dissolves.',
      tensionRelease: 'Escalates disorientation via accelerating reality-swaps until the protagonist slams awake into harsh fluorescent stillness.',
    },
    lightingAndColor: {
      palette: ['fluorescent sickly cyan', 'crimson theater velvet', 'cobalt night', 'warm tungsten lamp', 'stark monitor glow'],
      contrastCurve: 'Grounded naturalism in waking scenes colliding with hyper-saturated dream crimson and cold greenish-cyan anxiety.',
      atmosphericMotifs: ['reflective glass panes and puddles', 'flickering CRT/LED glow', 'drifting carnival lights', 'overlapping silhouettes in mirrors'],
      shadowHighlightStrategy: 'Use practical domestic light sources (fridge doors, bathroom bulbs, screens) carving sharp psychological shadows.',
    },
    soundAndSilence: {
      musicRole: 'Hypnotic electronic-choral loops and kaleidoscopic synths (Susumu Hirasawa style) that bleed across reality cuts.',
      sfxApproach: 'Acoustic sound bridges—a camera shutter becoming a gunshot, a subway rumble becoming a crowd roar—locking impossible cuts together.',
      silenceUse: 'Uncanny acoustic vacuum right before a hallucination cracks through mundane room tone.',
      spatialDesign: 'Tight interior apartment echoes mutating instantaneously into cavernous surreal flashback reverb.',
    },
    studioRecipe: {
      cameraPresets: ['dolly_vertigo', 'dutch_tension', 'tracking_run_side', 'eye_strip_ecu', 'over_the_shoulder'],
      cadence: 2,
      colorGrade: {
        temperature: -0.12,
        tint: 0.08,
        contrast: 1.18,
        saturation: 1.08,
        brightness: -0.03,
        vignette: 0.34,
        bloom: 0.16,
        grain: 0.22,
      },
      reverbPreset: 'flashback',
      transitions: ['cut', 'dip_to_white', 'dissolve'],
    },
    promptKeywords: [
      'Satoshi Kon psychological anime cinematography',
      'graphic match-cut reality transition',
      'mirror reflection duality framing',
      'claustrophobic Tokyo apartment neon glow',
      'surreal dreamscape intrusion',
      'dolly vertigo paranoia perspective',
      'grounded realistic cel animation',
      'fluorescent cyan and theater crimson shadows',
    ],
    sceneDirectingTips: {
      dialogue: 'Frame the conversation through a mirror or glass pane so both faces overlap; cut on a blink or cup placement into a slightly altered room to seed unease.',
      action: 'Use a side-tracking sprint where every passing pillar wipes cleanly into a new dream setting while preserving exact stride cadence and screen position.',
      emotionalClimax: 'Trigger a dolly-vertigo push-in as reflective surfaces fracture around the protagonist, cutting rapidly between past and present postures on matching gestures.',
      establishing: 'Open on a dense mundane urban reflection—a puddle, train window, or monitor—then rack focus through the glass directly into the waking scene.',
    },
  },

  // 5. Hideaki Anno
  {
    id: 'hideaki-anno',
    name: 'Hideaki Anno',
    aliases: ['anno', 'evangelion', 'eva', 'gainax', 'khara', 'shin godzilla'],
    era: '1988–present',
    medium: 'both',
    tags: ['anime', 'live-action', 'geometric', 'static-hold', 'psychological', 'mecha', 'industrial', 'brutalist'],
    summary:
      'Turns minimalist graphic composition and agonizingly held stillness into psychological confrontation, pitting fragile human silhouettes against brutalist industrial infrastructure and colossal silhouettes. Cuts oscillate violently between 30-second static silence and machine-gun percussive montage.',
    cameraLanguage: {
      preferredLensesMm: [18, 24, 35, 85],
      framingPrinciples: [
        'Stark architectural geometry slicing the frame with utility poles, overhead powerlines, elevator seams, and railway tracks.',
        'Radical dead-space composition trapping tiny characters in extreme corners or sterile centered boxes.',
        'Extreme worm-eye 18mm upward angles turning buildings and titans into oppressive monoliths.',
        'Unflinching 90-degree flat profiles and clinical surveillance-style high angles stripping away comfort.',
      ],
      movementStyle:
        'Predominantly rock-solid tripod locks and austere locked-off frames, shattered suddenly by violent handheld tremors or rapid graphic jump cuts.',
      signatureShots: [
        'Locked 30-second elevator two-shot where nobody moves or speaks',
        'Extreme worm-eye 18mm shot looking up through tangled powerlines at a towering titan',
        'Crisp 90-degree silhouette profile against glaring orange sunset',
        'Rapid 3-frame typographic/flash-cut psychological montage with black-and-white title cards',
      ],
    },
    blockingAndStaging: [
      'Separate characters by vast empty floor space or rigid architectural dividers (glass walls, desks, stairwell railings) to visualize emotional alienation.',
      'Hold actors frozen in awkward, defensive postures—slouched shoulders, averted eyes, folded arms—for uncomfortable lengths.',
      'Place towering machinery or brutalist concrete beams directly behind the head to visually crush the character.',
      'Contrast stiff, bureaucratic stillness with sudden animalistic explosions of limb extension in combat.',
    ],
    editingAndPacing: {
      cutRhythm: 'Extreme rhythmic polarity: agonizing motionless holds juxtaposed with percussive 2-to-6-frame subliminal shock cuts.',
      holdDuration: 'Uncompromising 8–45s static holds forcing the viewer to sit inside awkward silence and ambient hum.',
      transitionHabits: 'Blunt razor-sharp hard cuts, stark black title-card interruptions, and jarring jump cuts along the same angle.',
      tensionRelease: 'Refuses conventional relief; pressure mounts through stillness until it detonates in visceral screaming or sudden silence.',
    },
    lightingAndColor: {
      palette: ['industrial concrete gray', 'apocalyptic amber sunset', 'warning-stripe red', 'sterile fluorescent white', 'deep ink black'],
      contrastCurve: 'Graphic high-contrast separation with stark pools of overhead light, harsh silhouettes, and deep black negative space.',
      atmosphericMotifs: ['tangled silhouettes of utility powerlines', 'blinding summer cicada glare', 'emergency red command-center strobes', 'drifting ash and steam vents'],
      shadowHighlightStrategy: 'Cast dramatic half-face chiaroscuro shadows and stark backlighting that reduces bodies to vulnerable black cutouts.',
    },
    soundAndSilence: {
      musicRole: 'Ironic classical choral/strings during apocalypse or driving timpani-brass march cues for tactical tension.',
      sfxApproach: 'Relentless, hypnotic real-world industrial drones—summer cicadas, fluorescent tube buzz, elevator hum, heavy hydraulic locks.',
      silenceUse: 'Weaponized silence lasting tens of seconds so a single breath or swallowed sigh hits like thunder.',
      spatialDesign: 'Cold cavernous concrete bunker acoustics contrasting with claustrophobic dry headphone-isolation interiors.',
    },
    studioRecipe: {
      cameraPresets: ['worms_eye_tower', 'profile_silhouette', 'high_angle_vulnerable', 'fisheye_menace', 'wide_establishing'],
      cadence: 3,
      colorGrade: {
        temperature: 0.04,
        tint: -0.06,
        contrast: 1.32,
        saturation: 0.92,
        brightness: -0.05,
        vignette: 0.36,
        bloom: 0.14,
        grain: 0.24,
      },
      reverbPreset: 'hall',
      transitions: ['cut', 'fade', 'dip_to_white'],
    },
    promptKeywords: [
      'Hideaki Anno stark geometric framing',
      'silhouetted utility poles and powerlines',
      'extreme 18mm worm-eye brutalist scale',
      'agonizing static architectural composition',
      'high-contrast apocalyptic amber and ink black',
      'clinical high-angle isolation',
      'psychological chiaroscuro silhouette',
      'industrial concrete negative space',
    ],
    sceneDirectingTips: {
      dialogue: 'Lock the camera on a wide austere architectural frame or a 90-degree profile split by a pillar; let 6 seconds of cicada drone or elevator hum hang before the reply.',
      action: 'Alternate extreme worm-eye upward shots of massive silhouettes with raw kinetic impact shakes and 2-frame monochrome impact flashes.',
      emotionalClimax: 'Push into an uncomfortably close fisheye or locked static face with zero score, punctuating internal breakdown with rapid flash cuts of stark geometry.',
      establishing: 'Frame an unmoving industrial skyline pierced by utility poles, powerlines, and stark concrete shadows against a glaring amber sky.',
    },
  },

  // 6. Haruo Sotozaki / ufotable
  {
    id: 'haruo-sotozaki-ufotable',
    name: 'Haruo Sotozaki / ufotable',
    aliases: ['ufotable', 'sotozaki', 'haruo sotozaki', 'demon slayer', 'kimetsu no yaiba', 'fate', 'unlimited blade works'],
    era: '2007–present',
    medium: 'anime',
    tags: ['anime', 'sakuga', 'action', '3d-camera', 'particles', 'combat', 'dynamic', 'elemental'],
    summary:
      'Marries hand-drawn key animation with fully 3D-tracked virtual camera choreography, weaving continuously around combatants through volumetric debris and painterly elemental trails. Lighting leans into dramatic nocturnal contrast where glowing blades, embers, and moonlight carve razor-sharp depth.',
    cameraLanguage: {
      preferredLensesMm: [20, 24, 32, 50],
      framingPrinciples: [
        'Full 3D environmental spatial continuity where characters leap across multi-level rooftops, beams, and collapsing floors.',
        'Aggressive diagonal horizon tilts aligned directly with sword arcs and elemental ribbons.',
        'Dynamic foreground parallax objects (splintering wood, flying sparks, swirling water/flames) zipping past the lens.',
        'Tight anticipation inserts on gripping hands, tensed feet, and focused eyes before an unbroken orbital combo.',
      ],
      movementStyle:
        'Fluid 3D-tracked continuous camera orbits, diving vertical crane plunges, and razor-fast whip-pans snapping between parries without losing spatial orientation.',
      signatureShots: [
        'Continuous 360-degree sakuga orbit tracking a flaming katana arc through dark night mist',
        'Sky-drop vertical plunge diving from rooftop eaves straight into ground-shattering impact',
        'Whip-pan snap from an enemy windup directly onto a blade parry bursting with sparks',
        'Low-angle foot-stomp brace exploding into high-speed lateral dash with trailing embers',
      ],
    },
    blockingAndStaging: [
      'Design combat in three vertical tiers—ground dash, mid-air clash, rooftop launch—so the 3D camera can swoop dynamically.',
      'Choreograph clean anticipation beats (foot plant, hilt breath, eye flash) immediately before hyper-kinetic multi-hit flurries.',
      'Use swirling elemental ribbons (water, fire, lightning, petals) as readable visual trails charting exact blade trajectory.',
      'Anchor every flurry with a distinct impact landing pose so the eye always recovers clear combat geography.',
    ],
    editingAndPacing: {
      cutRhythm: 'Smooth, unbroken 3–6s 3D-camera action takes punctuated by blisteringly fast 0.3–0.6s clash cuts and brief 2-frame hitstop freezes.',
      holdDuration: 'Crisp 1.5–2.5s dramatic stance holds building breath before kinetic unleash.',
      transitionHabits: 'Seamless kinetic whip-pan match cuts, explosive impact-frame white/ink flashes, and sweeping flame/smoke wipes.',
      tensionRelease: 'Compresses breath into a quiet slow-motion anticipation beat, then detonates in full-frame glowing elemental catharsis.',
    },
    lightingAndColor: {
      palette: ['midnight indigo', 'molten flame orange', 'electric cyan', 'moonlit silver', 'deep obsidian shadow'],
      contrastCurve: 'Rich theatrical darks with high-dynamic-range glowing highlights and crisp rim-light separation.',
      atmosphericMotifs: ['painterly elemental flame/water trails', 'drifting glowing embers and dust sparks', 'volumetric moonlight shafts', 'shattering splinter debris'],
      shadowHighlightStrategy: 'Keep environments moody and shadowed so luminous elemental VFX and blade highlights bloom dramatically.',
    },
    soundAndSilence: {
      musicRole: 'Sweeping hybrid orchestral-choral and traditional Japanese percussion/shakuhachi scores cresting precisely on climax strikes.',
      sfxApproach: 'Hyper-layered impact design—bass sub-drops on footsteps, crystalline blade rings, roaring elemental whooshes.',
      silenceUse: 'Split-second vacuum hush at the apex of a breath technique right before the sub-bass detonation.',
      spatialDesign: 'Wide theatrical surround motion matching the 3D sweeping camera.',
    },
    studioRecipe: {
      cameraPresets: ['sakuga_orbit', 'sky_drop_dive', 'whip_pan_reveal', 'diagonal_slash_tilt', 'foot_stomp_low', 'weapon_focus'],
      cadence: 1,
      colorGrade: {
        temperature: -0.06,
        tint: 0.04,
        contrast: 1.28,
        saturation: 1.24,
        brightness: -0.04,
        vignette: 0.3,
        bloom: 0.46,
        grain: 0.08,
      },
      reverbPreset: 'dojo',
      transitions: ['cut', 'dip_to_white', 'wipe'],
    },
    promptKeywords: [
      'ufotable 3D-tracked sakuga combat camera',
      'sweeping elemental flame and water ink trails',
      'high-contrast moonlit nocturnal atmosphere',
      'drifting glowing embers and volumetric sparks',
      'kinetic whip-pan and diagonal slash tilt',
      'crisp theatrical anime compositing bloom',
      'hyper-detailed dynamic lighting rim glow',
      'explosive impact frame climax',
    ],
    sceneDirectingTips: {
      dialogue: 'Use subtle drifting depth-of-field dust motes and moody rim lighting on clean bust/OTS framings to keep quiet talk feeling cinema-grade.',
      action: 'Chain foot_stomp_low anticipation into a continuous sakuga_orbit or sky_drop_dive, layering glowing elemental trails and a split-second impact flash on contact.',
      emotionalClimax: 'Drop into slow-motion mid-leap with a glowing backlit silhouette, swell choral strings, and resolve with a blazing diagonal slash and dip-to-white.',
      establishing: 'Sweep a smooth 3D aerial crane over moonlit rooftops, mist-shrouded forests, or lantern-lit courtyards with drifting sparks establishing vertical combat terrain.',
    },
  },

  // 7. Hiroyuki Imaishi / Studio Trigger
  {
    id: 'hiroyuki-imaishi-trigger',
    name: 'Hiroyuki Imaishi / Studio Trigger',
    aliases: ['imaishi', 'studio trigger', 'trigger', 'gurren lagann', 'kill la kill', 'promare', 'edgerunners'],
    era: '2004–present',
    medium: 'anime',
    tags: ['anime', 'sakuga', 'stylized', 'foreshortening', 'limited-animation', 'comedy', 'explosive', 'graphic'],
    summary:
      'Rejects polite realism in favor of pure graphic velocity—combining snappy limited-frame poses on 3s and 4s with extreme foreshortened perspective and explosive smear frames. Comedic timing and apocalyptic action share the exact same snappy silhouette-first punctuation.',
    cameraLanguage: {
      preferredLensesMm: [15, 18, 24, 28],
      framingPrinciples: [
        'Extreme forced-perspective foreshortening pushing fists, boots, or blades massive against the lens while heads shrink dramatically.',
        'Bold graphic negative space turning backgrounds into stark flat pop-art gradients, starbursts, or neon diagonals.',
        'Hard silhouette poses readable in 1/12th of a second without internal detail.',
        'Aggressive diagonal composition and unapologetic Dutch tilts driving eye-line velocity.',
      ],
      movementStyle:
        'Snappy crash zooms, lightning-fast linear camera whips, and violent rhythmic impact shakes snapping hard onto held hero poses.',
      signatureShots: [
        'Ultra-wide 15mm fisheye menace thrusting a grinning face or fist straight into the lens',
        'Crash zoom snapping from deadpan wide into blazing cross-shaped Trigger star-glint eyes',
        'Worm-eye extreme upward hero pose towering against a neon starburst sky',
        'Stark black-and-white monochrome impact flash holding for 2 frames before neon explosion',
      ],
    },
    blockingAndStaging: [
      'Push every pose past anatomical realism into razor-sharp curves, jagged angular arcs, and unmistakable silhouettes.',
      'Use deadpan motionless pauses (zero in-betweens) immediately followed by instantaneous teleport-like snappy poses.',
      'Stage rivalries as massive scale escalations—tiny fighter perched atop towering rubble or colossal weapon arcs.',
      'Embrace comedic squash-and-stretch and rigid cutout slide gag motion to whip audience energy sky-high.',
    ],
    editingAndPacing: {
      cutRhythm: 'Percussive, hyper-caffeinated pop-punk rhythm alternating 0.2s impact bursts with snappy 1s comedic deadpan freezes.',
      holdDuration: 'Punchy 0.4–1.5s graphic pose holds; rapid 1–3 frame smear/impact bursts.',
      transitionHabits: 'Explosive star-flash dip-to-white bursts, jagged graphic wipes, and hard jump cuts with zero polite transitions.',
      tensionRelease: 'Never simmers quietly—escalates absurdity and hype relentlessly until the screen literally shatters with color.',
    },
    lightingAndColor: {
      palette: ['electric magenta', 'acid cyan', 'canary yellow', 'stark ink black', 'blazing scarlet'],
      contrastCurve: 'Graphic pop-art cel contrast with razor-hard cel shadow bands and glowing neon rim flares.',
      atmosphericMotifs: ['four-point Trigger lens star glints', 'blocky geometric smoke puffs and debris cubes', 'neon speed-line voids', 'monochrome black-white impact frames'],
      shadowHighlightStrategy: 'Drop midtone realism entirely—use bold two-tone cel shadows, stark black silhouettes, and neon highlights.',
    },
    soundAndSilence: {
      musicRole: 'Hyper-energetic punk rock, brass-synth anthems, and bombastic vocal drops slammed directly onto pose hits.',
      sfxApproach: 'Exaggerated retro-arcade and cartoonishly colossal impacts—whip-cracks, laser chimes, earth-splitting bass booms.',
      silenceUse: 'Sudden comic record-scratch dead silence for 0.6s right before a punchline or megaton explosion.',
      spatialDesign: 'Dry, punchy, in-your-face arcade mix with dramatic reverb only on god-scale screams.',
    },
    studioRecipe: {
      cameraPresets: ['fisheye_menace', 'crash_zoom', 'worms_eye_tower', 'impact_shake', 'diagonal_slash_tilt'],
      cadence: 3,
      colorGrade: {
        temperature: 0.08,
        tint: 0.16,
        contrast: 1.38,
        saturation: 1.36,
        brightness: 0.03,
        vignette: 0.22,
        bloom: 0.34,
        grain: 0.06,
      },
      reverbPreset: 'dojo',
      transitions: ['cut', 'dip_to_white', 'wipe'],
    },
    promptKeywords: [
      'Studio Trigger Hiroyuki Imaishi sakuga style',
      'extreme 15mm foreshortened perspective',
      'snappy limited-frame graphic poses',
      'neon pop-art cel contrast',
      'four-point star glint lens flare',
      'stark black-and-white impact frame',
      'cubic stylized explosion debris',
      'explosive kinetic speed lines',
    ],
    sceneDirectingTips: {
      dialogue: 'Snap between wildly exaggerated crash-zoom reactions and deadpan flat wide cutouts; accentuate key lines with a crisp 4-point eye star glint.',
      action: 'Animate on snappy 3s with zero soft easing—jump straight from extreme anticipation coil to hyper-foreshortened impact_shake and monochrome flash.',
      emotionalClimax: 'Stack escalating worm-eye hero low angles with blazing neon sky gradients, rapid crash zooms, and a roaring anthemic drop.',
      establishing: 'Open with an ultra-graphic tilted architectural vista drenched in electric magenta/cyan gradients and sharp geometric clouds.',
    },
  },

  // 8. Mamoru Hosoda
  {
    id: 'mamoru-hosoda',
    name: 'Mamoru Hosoda',
    aliases: ['hosoda', 'studio chizu', 'summer wars', 'wolf children', 'the girl who leapt through time', 'belle'],
    era: '1999–present',
    medium: 'anime',
    tags: ['anime', 'flat-shaded', 'summer', 'clouds', 'negative-space', 'orbit', 'coming-of-age', 'clean'],
    summary:
      'Strips character animation of fussy cel shading to celebrate pure kinetic linework and bold silhouettes set against vast, clean negative space and towering summer clouds. Exuberant circular camera orbits and wide architectural vistas turn everyday coming-of-age emotions into sweeping physical joy.',
    cameraLanguage: {
      preferredLensesMm: [24, 32, 40, 50],
      framingPrinciples: [
        'Generous, airy white or sky-blue negative space allowing flat-colored figures to pop effortlessly.',
        'Crisp architectural perspective grids—school hallways, bridges, infinite virtual white voids.',
        'Clean full-body framing showcasing expressive running, leaping, and bicycling posture.',
        'Balanced low-horizon wide shots crowned by sculptural sunlit summer cumulonimbus clouds.',
      ],
      movementStyle:
        'Exuberant 360-degree circular tracking orbits around running or celebrating characters, balanced by serene, crisp static wide frames.',
      signatureShots: [
        'Joyful circular orbit sweeping around characters spinning or sprinting down a hill',
        'Wide flat-lit silhouette framed against colossal billowing summer thunderheads',
        'Clean architectural side-track pacing a bicycle or sprint across a riverside bridge',
        'High-angle overview of characters sprawling across clean white virtual space or tatami',
      ],
    },
    blockingAndStaging: [
      'Choreograph big, readable full-body physicality—leaping, tumbling, sprinting headlong down slopes—so emotion lives in silhouette.',
      'Use open floor plans and uncluttered courtyards where family ensembles cluster and scatter organically.',
      'Stage characters facing perpendicular to vast horizons or sliding shoji doorways to let daylight wash the room.',
      'Let characters move completely across a locked wide frame from edge to edge to convey real distance and time passing.',
    ],
    editingAndPacing: {
      cutRhythm: 'Crisp, springy rhythm—calm observational scenes punctuated by exhilarating rhythmic montage sequences of growth and sprint.',
      holdDuration: 'Clean 2–4s breathing wide shots alternating with brisk 0.8–1.5s energetic physical cuts.',
      transitionHabits: 'Crisp straight cuts, bright airy dip-to-white daylight transitions, and kinetic match cuts on leaping motion.',
      tensionRelease: 'Builds breathless domestic or virtual chaos before breaking open into triumphant sunlit expanse.',
    },
    lightingAndColor: {
      palette: ['summer azure sky', 'crisp cloud white', 'warm skin flat-cel', 'vermilion accent', 'sun-bleached tatami gold'],
      contrastCurve: 'Clean, airy high-key clarity with minimal character shadow clutter and luminous bright skies.',
      atmosphericMotifs: ['towering sculptural summer cumulonimbus clouds', 'clean infinite white cyberspace grids', 'shimmering riverside heat haze', 'sunlit open-window breeze'],
      shadowHighlightStrategy: 'Keep character figures shadowless or minimally flat-shaded while letting crisp architectural cast shadows ground them.',
    },
    soundAndSilence: {
      musicRole: 'Buoyant piano, acoustic guitar, and sweeping melodic strings underscoring physical momentum and family warmth.',
      sfxApproach: 'Crisp summer clarity—cicadas, bicycle chains, sneakers hitting asphalt, fluttering curtains, clean digital chimes.',
      silenceUse: 'Brief sunlit stillness after a wild leap or confession so wind and distant summer hum fill the pause.',
      spatialDesign: 'Bright, open outdoor airiness alternating with warm wooden Japanese countryside house acoustics.',
    },
    studioRecipe: {
      cameraPresets: ['sakuga_orbit', 'wide_establishing', 'tracking_run_side', 'god_eye', 'back_hero_reveal'],
      cadence: 2,
      colorGrade: {
        temperature: 0.1,
        tint: -0.02,
        contrast: 1.02,
        saturation: 1.16,
        brightness: 0.08,
        vignette: 0.04,
        bloom: 0.22,
        grain: 0.04,
      },
      reverbPreset: 'courtyard',
      transitions: ['cut', 'dip_to_white', 'dissolve'],
    },
    promptKeywords: [
      'Mamoru Hosoda clean flat-shaded anime style',
      'bold shadowless character silhouettes',
      'colossal sculpted summer cumulonimbus clouds',
      'expansive clean negative space',
      'exuberant circular camera orbit',
      'bright airy sunlit daylight palette',
      'crisp expressive full-body motion',
      'minimalist architectural perspective',
    ],
    sceneDirectingTips: {
      dialogue: 'Hold a clean wide or mid-shot with generous sunlit background space; let characters fidget, walk around the room, or lean out windows rather than trading tight static close-ups.',
      action: 'Use clean lateral sprints and buoyant 360-degree sakuga_orbit sweeps where full-body leaps read crisply against bright uncluttered sky or white digital space.',
      emotionalClimax: 'Orbit smoothly around the character laughing or crying in open daylight, opening into a towering cloud-crowned horizon with a bright dip-to-white.',
      establishing: 'Compose a wide architectural vista with clean perspective lines and a monumental sunlit cumulus cloud bank filling the upper two-thirds.',
    },
  },

  // 9. Denis Villeneuve
  {
    id: 'denis-villeneuve',
    name: 'Denis Villeneuve',
    aliases: ['villeneuve', 'dune', 'blade runner 2049', 'arrival', 'sicario'],
    era: '1998–present',
    medium: 'live-action',
    tags: ['live-action', 'brutalist', 'scale', 'atmospheric', 'fog', 'sci-fi', 'slow-burn', 'minimalist'],
    summary:
      'Dwarfs human figures inside monolithic brutalist geometry and thick atmospheric haze, building dread and awe through patient, inexorable camera push-ins. Color palettes stay rigorously restrained so a single shaft of amber dust or neon mist carries mythic weight.',
    cameraLanguage: {
      preferredLensesMm: [24, 28, 35, 50, 75],
      framingPrinciples: [
        'Monumental brutalist architectural scale reducing characters to tiny, resolute silhouettes against immense slabs or deserts.',
        'Clean geometric negative space steeped in fog, dust storms, rain, or snow.',
        'Minimalist, disciplined compositions stripped of visual clutter so every line points toward the focal monolith.',
        'Unflinching centered portraits where micro-expressions carry colossal weight.',
      ],
      movementStyle:
        'Hypnotic, glacially steady dolly push-ins and majestic slow aerial glides; zero frivolous handheld jitter unless violence suddenly erupts.',
      signatureShots: [
        'Tiny silhouette facing a monolithic structure emerging through dense orange dust haze',
        'Glacial slow push-in toward a stoic face bathed in cold skylight',
        'Top-down god-eye reveal of geometric convoy or architectural labyrinth',
        'Pull-back reveal shrinking a solitary survivor inside an infinite fog-choked landscape',
      ],
    },
    blockingAndStaging: [
      'Stage characters along severe straight axes—walking deliberately toward colossal thresholds or standing solitary in vast chambers.',
      'Minimize busy hand gestures; rely on posture, slow turns, and deliberate gaze shifts.',
      'Use scale contrasts relentlessly: place a lone figure at the extreme bottom edge beneath colossal shadows or rising craft.',
      'Keep violence blunt, brief, and unsentimental—over before the viewer even settles.',
    ],
    editingAndPacing: {
      cutRhythm: 'Meditative, architectural cadence where every cut feels carved in stone, letting dread accumulate across long quiet stretches.',
      holdDuration: 'Commanding 5–12s atmospheric holds allowing scale and sub-bass pressure to physically envelop the viewer.',
      transitionHabits: 'Deliberate straight cuts and slow, heavy fades to black; occasional hypnotic visual-motif dissolves.',
      tensionRelease: 'Sustains oppressive atmospheric pressure through sound and stillness before delivering stark, awe-struck visual revelations.',
    },
    lightingAndColor: {
      palette: ['desert ochre dust', 'brutalist slate gray', 'muted bone sand', 'amber haze', 'deep charcoal shadow'],
      contrastCurve: 'Rich velvety shadow floor with softened atmospheric highlight rolloff and restrained desaturated harmony.',
      atmosphericMotifs: ['dense backlit dust storms and fog banks', 'volumetric skylight shafts in concrete halls', 'drifting ash and rain mist', 'monolithic shadow silhouettes'],
      shadowHighlightStrategy: 'Bathe scenes in single-hue environmental light (amber fog, cold gray overcast) so silhouettes carve cleanly into atmospheric depth.',
    },
    soundAndSilence: {
      musicRole: 'Tectonic sub-bass drones, brass horns, and ghostly textural scores (Zimmer/Jóhannsson lineage) functioning as architectural weight.',
      sfxApproach: 'Physical, ominous low-frequency vibration—wind scouring stone, distant engine hums, echoing concrete footsteps.',
      silenceUse: 'Sudden decompression into eerie wind-swept quiet that amplifies every tiny breath or metallic click.',
      spatialDesign: 'Colossal cathedral/canyon cavernous reverberation emphasizing immense scale and isolation.',
    },
    studioRecipe: {
      cameraPresets: ['wide_establishing', 'pull_back_reveal', 'back_hero_reveal', 'god_eye', 'high_angle_vulnerable'],
      cadence: 2,
      colorGrade: {
        temperature: 0.12,
        tint: -0.04,
        contrast: 1.18,
        saturation: 0.68,
        brightness: -0.08,
        vignette: 0.42,
        bloom: 0.24,
        grain: 0.2,
      },
      reverbPreset: 'hall',
      transitions: ['cut', 'fade', 'dissolve'],
    },
    promptKeywords: [
      'Denis Villeneuve brutalist monumental scale',
      'thick atmospheric fog and amber dust haze',
      'tiny human silhouette against colossal architecture',
      'slow hypnotic dolly push-in',
      'restrained desaturated ochre and slate palette',
      'oppressive minimalist framing',
      'volumetric skylight beams in concrete haze',
      'cinematic anamorphic grandeur',
    ],
    sceneDirectingTips: {
      dialogue: 'Hold long, austere frames in dim skylight or haze with restrained camera push-ins; let pauses between lines breathe over a subtle low-frequency drone.',
      action: 'Favor stark visual geography and brutal physical clarity over frenetic cutting—open with an ominous overhead god-eye before concise, heavy strikes in thick dust.',
      emotionalClimax: 'Pull back slowly from a solitary figure until monumental environment and drifting atmospheric mist swallow the frame over swelling sub-bass.',
      establishing: 'Hold a 6-second 22mm wide establishing shot where monolithic architecture barely emerges through layered fog or backlit desert dust.',
    },
  },

  // 10. Christopher Nolan
  {
    id: 'christopher-nolan',
    name: 'Christopher Nolan',
    aliases: ['nolan', 'inception', 'interstellar', 'oppenheimer', 'the dark knight', 'dunkirk', 'tenet'],
    era: '1998–present',
    medium: 'live-action',
    tags: ['live-action', 'imax', 'cross-cut', 'temporal', 'practical', 'thriller', 'epic', 'rhythmic'],
    summary:
      'Constructs cinema like interlocking clockwork, cross-cutting multiple parallel timelines or scales so tension ratchets upward in relentless rhythmic propulsion. Grounded IMAX 65mm wide-angle lensing and practical physical blocking give cerebral concepts visceral tactile mass.',
    cameraLanguage: {
      preferredLensesMm: [18, 24, 35, 50, 65],
      framingPrinciples: [
        'Grand IMAX-inspired wide-angle framing immersing the viewer directly inside physical space and height.',
        'Crisp, functional clarity—always foregrounding clocks, vehicles, corridors, and tactical spatial stakes.',
        'Intimate 50–65mm close-ups locked tightly to eyes and hands operating practical mechanisms.',
        'Clean geometric symmetry during institutional briefings contrasting with visceral low-angle physical stunts.',
      ],
      movementStyle:
        'Propulsive forward tracking shots, confident handheld immediacy during tactical crises, and soaring wide aerials anchored to real-world physics.',
      signatureShots: [
        'IMAX-scale wide establishing shot plunging down a canyon, skyscraper facade, or ocean horizon',
        'Tight 65mm insert on a ticking watch, detonator, or spinning totem',
        'Forward push-in across parallel converging corridors synchronized across three timelines',
        'Low-angle practical vehicle/actor collision framed with zero digital floatiness',
      ],
    },
    blockingAndStaging: [
      'Stage multiple simultaneous spatial layers (e.g. corridor fight, exterior chase, quiet command room) with distinct color/lighting temperatures so cross-cuts stay crystal clear.',
      'Anchor dialogue scenes with purposeful walking-and-talking or tactile interaction with plans, models, or instruments.',
      'Keep combat and movement heavy, practical, and subject to real gravity and spatial constraints.',
      'Use clear directional vectors across parallel strands so all threads visually converge at the climax.',
    ],
    editingAndPacing: {
      cutRhythm: 'Signature accelerating cross-cut engine—interweaving 2–4 parallel threads whose shot durations shorten progressively toward simultaneous climax.',
      holdDuration: 'Crisp 2–4s setup shots tightening relentlessly to 0.5–1.2s interlocking cuts at peak convergence.',
      transitionHabits: 'Precision rhythmic hard cuts bridged by relentless musical pulse and dialogue sound overlaps (J-cuts/L-cuts).',
      tensionRelease: 'Builds a Shepard-tone spiral of escalating deadlines before snapping into sudden resonant aftermath.',
    },
    lightingAndColor: {
      palette: ['cool steel blue', 'crisp tungsten amber', 'slate concrete', 'natural daylight ivory', 'deep shadow navy'],
      contrastCurve: 'Crisp photochemical 65mm contrast—clean dark blacks, tactile skin tones, minimal gimmicky bloom.',
      atmosphericMotifs: ['harsh natural daylight and cold overcast seas', 'practical fluorescent and sodium streetlights', 'sparks and real debris', 'sharp crisp shadows'],
      shadowHighlightStrategy: 'Differentiate parallel timelines cleanly by temperature (e.g. icy steel blue vs. warm tungsten amber) while preserving crisp detail.',
    },
    soundAndSilence: {
      musicRole: 'Relentless rhythmic ticking, ostinato strings, and rising Shepard-tone brass propelling every edit forward.',
      sfxApproach: 'Thunderous, hyper-physical practical sound—roaring turbines, shattering glass, echoing gunshots, resonant clock ticks.',
      silenceUse: 'Sudden vacuum-of-space or shockwave silence at the exact instant of ignition or revelation.',
      spatialDesign: 'Monumental theatrical clarity with tight dry interior focus during briefings and massive exterior roar during set pieces.',
    },
    studioRecipe: {
      cameraPresets: ['wide_establishing', 'low_angle_hero', 'over_the_shoulder', 'tracking_run_side', 'weapon_focus', 'eye_strip_ecu'],
      cadence: 1,
      colorGrade: {
        temperature: -0.14,
        tint: -0.04,
        contrast: 1.22,
        saturation: 0.86,
        brightness: -0.02,
        vignette: 0.24,
        bloom: 0.06,
        grain: 0.22,
      },
      reverbPreset: 'hall',
      transitions: ['cut', 'fade'],
    },
    promptKeywords: [
      'Christopher Nolan IMAX 65mm scale',
      'grounded practical physical cinematography',
      'cool steel blue and warm tungsten contrast',
      'crisp photochemical film texture',
      'parallel cross-cut rhythmic tension',
      'monumental wide-angle architectural depth',
      'sharp tactile close-up inserts',
      'tense ticking clockwork momentum',
    ],
    sceneDirectingTips: {
      dialogue: 'Use brisk over-the-shoulder coverage with L-cut dialogue spilling across locations so exposition drives forward momentum like a thriller.',
      action: 'Cross-cut cleanly between two escalating physical fronts with distinct color temperatures, anchoring each hit with grounded tracking shots and tactile prop inserts.',
      emotionalClimax: 'Accelerate cross-cutting down to sub-second beats atop a rising ticking ostinato, then drop suddenly to dead silence on a single tight eye-strip close-up.',
      establishing: 'Open on a crisp 22mm IMAX-scale architectural or natural expanse grounding time, weather, and tactical geography immediately.',
    },
  },

  // 11. Quentin Tarantino
  {
    id: 'quentin-tarantino',
    name: 'Quentin Tarantino',
    aliases: ['tarantino', 'pulp fiction', 'kill bill', 'inglourious basterds', 'django'],
    era: '1992–present',
    medium: 'live-action',
    tags: ['live-action', 'dialogue', 'tension', 'grindhouse', 'low-angle', 'snap-zoom', 'needle-drop', 'kinetic'],
    summary:
      'Stretches everyday conversations across razor-thin tables into unbearable suspense, then detonates the room with sudden, operatic grindhouse violence. Bold low-angle hero framing, 1970s crash zooms, and ironic vintage needle-drops turn every standoff into theatrical spectacle.',
    cameraLanguage: {
      preferredLensesMm: [24, 35, 50, 75],
      framingPrinciples: [
        'Iconic trunk-shot / worm-eye low angles peering up at looming figures.',
        'Classic wide-screen anamorphic two-shots anchoring tense across-the-table power duels.',
        'Split-diopter depth tricks keeping a foreground weapon/glass and background suspect simultaneously razor-sharp.',
        'Bold close-up inserts on props—cigarettes, boots, teacups, katana hilts—telegraphing lethal intent.',
      ],
      movementStyle:
        'Unbroken slow circling table tracks during verbal chess matches, violently broken by sudden 70s Shaw-Brothers crash zooms and whip-pans.',
      signatureShots: [
        'Low-angle trunk shot looking up at two armed characters in silhouette',
        '360-degree slow table orbit ratcheting tension during casual conversation',
        'Grindhouse crash zoom snapping violently onto a startled face or drawn weapon',
        'Classic cowboy mid-thigh standoff framed in crisp anamorphic widescreen',
      ],
    },
    blockingAndStaging: [
      'Seat antagonists face-to-face across a table with everyday props (drinks, food, pipes) used to delay and weaponize timing.',
      'Have the dominant speaker rise and circle behind the seated target, shifting elevation and screen control.',
      'Telegraph hidden danger beneath the table or just off-frame so the audience feels the fuse burning.',
      'Pivot instantaneously from casual banter into explosive, unrestrained physical mayhem with zero softening.',
    ],
    editingAndPacing: {
      cutRhythm: 'Patient, theatrical 5–10 minute dialogue build-ups shattered by hyper-kinetic 0.3–1s violence and chapter-card punctuation.',
      holdDuration: 'Indulgent 4–8s conversational holds letting actors savor cadence before sudden violent snap cuts.',
      transitionHabits: 'Crisp hard cuts, bold stylized chapter title cards, occasional retro iris/wipe homages, and sudden musical needle-drop cuts.',
      tensionRelease: 'Tightens polite conversational dread until a single micro-slip triggers instant bloody release.',
    },
    lightingAndColor: {
      palette: ['warm kodak gold', 'crimson splash', 'sun-baked ochre', 'deep shadow walnut', 'vintage neon'],
      contrastCurve: 'Rich 35mm Kodak photochemical saturation with punchy reds, warm golden highlights, and bold shadow density.',
      atmosphericMotifs: ['sun-drenched vintage diner/tavern interiors', 'cigarette smoke shafts', 'stark backlit silhouette showdowns', 'vivid stylized blood/color accents'],
      shadowHighlightStrategy: 'Keep interiors richly warm and tactile; switch dramatically to stark colored silhouettes during stylized martial-arts homages.',
    },
    soundAndSilence: {
      musicRole: 'Curated, ironic vintage needle-drops (surf rock, Ennio Morricone spaghetti western, soul, Japanese garage rock) dictating scene swagger.',
      sfxApproach: 'Exaggerated, tactile 70s cinema foley—crisp lighter clicks, leather creaks, razor-sharp blade rings, thunderous gunshots.',
      silenceUse: 'Strips all music away during long interrogation scenes so only cutlery clinks and measured footsteps fill the room.',
      spatialDesign: 'Intimate wooden tavern/diner room resonance exploding into stylized widescreen theatrical punch.',
    },
    studioRecipe: {
      cameraPresets: ['low_angle_hero', 'cowboy_shot', 'crash_zoom', 'foot_stomp_low', 'weapon_focus', 'whip_pan_reveal'],
      cadence: 2,
      colorGrade: {
        temperature: 0.22,
        tint: 0.02,
        contrast: 1.24,
        saturation: 1.22,
        brightness: 0.01,
        vignette: 0.28,
        bloom: 0.12,
        grain: 0.32,
      },
      reverbPreset: 'room',
      transitions: ['cut', 'wipe', 'fade'],
    },
    promptKeywords: [
      'Tarantino anamorphic widescreen staging',
      'low-angle trunk shot hero framing',
      '70s grindhouse crash zoom',
      'warm Kodak 35mm film saturation',
      'tense across-the-table standoff blocking',
      'cowboy standoff silhouette',
      'bold crimson and golden amber palette',
      'tactile vintage cinema grain',
    ],
    sceneDirectingTips: {
      dialogue: 'Hold long measured shots across a table while one character calmly eats or pours tea; drop in a crisp prop close-up (weapon_focus or foot_stomp_low) to spike unspoken dread.',
      action: 'Snap abruptly from stillness into a grindhouse crash_zoom and whip_pan_reveal, staging bold cowboy standoffs and razor-clean kinetic impacts.',
      emotionalClimax: 'Strip away score until the verbal checkmate lands, then drop an iconic swaggering needle-drop over a low-angle hero victory silhouette.',
      establishing: 'Open with a confident sun-drenched wide widescreen tableau or crisp retro chapter title introducing a grounded, textured tavern or roadhouse.',
    },
  },

  // 12. Wong Kar-wai
  {
    id: 'wong-kar-wai',
    name: 'Wong Kar-wai',
    aliases: ['wkw', 'in the mood for love', 'chungking express', 'fallen angels', 'christopher doyle'],
    era: '1988–present',
    medium: 'live-action',
    tags: ['live-action', 'neon', 'romance', 'melancholy', 'step-printing', 'intimate', 'shadows', 'poetic'],
    summary:
      'Turns urban longing and fleeting time into tactile dream-memory through step-printed shutter drag, lush emerald-crimson neon shadows, and voyeuristic frame-within-frame doorways. Every glance lingers just past touch, drenched in smoke, rain, and melancholic musical loops.',
    cameraLanguage: {
      preferredLensesMm: [18, 28, 50, 85],
      framingPrinciples: [
        'Voyeuristic frame-within-frame concealment peering through doorways, mirrors, curtains, and narrow corridors.',
        'Intimate off-center close-ups leaving heavy shadowed negative space where an absent lover ought to stand.',
        'Expressive foreground obstructions (lamp shades, steam, glass panes, blurred shoulders) creating aching physical distance.',
        'Ultra-wide close proximity in frantic night chases contrasting with lush telephoto compression in longing scenes.',
      ],
      movementStyle:
        'Languid gliding slow-motion corridor tracks and dreamy step-printed handheld drifts where neon lights smear like watercolor ribbons.',
      signatureShots: [
        'Slow-motion side-profile passing in a rain-lit narrow Hong Kong noodle alley',
        'Voyeuristic doorway frame catching a melancholic silhouette in emerald-gold shadow',
        'Step-printed handheld close-up surrounded by streaking neon trails in a night diner',
        '85mm intimate close-up of hands nearly brushing against patterned wallpaper',
      ],
    },
    blockingAndStaging: [
      'Stage characters passing inches apart along narrow stairwells and corridors without ever quite colliding.',
      'Conceal half of a character behind doorframes, pillars, or cigarette smoke to embody secrecy and longing.',
      'Choreograph quiet, repetitive rituals—buying noodles, checking clocks, leaning against brick walls—to make elapsed time palpable.',
      'Anchor intimate conversations by having both characters look away or at reflections rather than directly at each other.',
    ],
    editingAndPacing: {
      cutRhythm: 'Rhythmic poetic drift—languid slow-motion reveries interleaved with jagged step-printed bursts of urban isolation.',
      holdDuration: 'Lush 4–8s hypnotic slow-motion holds letting a glance or drift of smoke ache across the beat.',
      transitionHabits: 'Dreamy cross-dissolves, lyrical fade-to-black chapter pauses, and jump cuts skipping awkwardly across sleepless nights.',
      tensionRelease: 'Never fully resolves desire; lets emotional tension linger in bittersweet musical echo and empty corridors.',
    },
    lightingAndColor: {
      palette: ['neon emerald green', 'velvet crimson', 'tungsten amber', 'midnight indigo', 'sodium streetlamp gold'],
      contrastCurve: 'Deep sensual shadow pools with richly saturated jewel-tone highlights and lush film halation.',
      atmosphericMotifs: ['step-printed shutter-drag motion smears', 'curling cigarette smoke in sodium light', 'rain-streaked neon windows', 'patterned vintage corridor wallpapers'],
      shadowHighlightStrategy: 'Embrace deep moody shadows tinted emerald or amber; let neon and practical lamps bloom softly around skin and silk.',
    },
    soundAndSilence: {
      musicRole: 'Hypnotic repeating string waltzes (Shigeru Umebayashi) or dreamy indie-pop loops anchoring emotional memory.',
      sfxApproach: 'Intimate nocturnal urban textures—clacking heels on wet stairs, sizzling wok steam, ticking wall clocks, distant rain.',
      silenceUse: 'Soft muffled acoustic withdrawal during slow-motion eye contact so only the recurring waltz remains.',
      spatialDesign: 'Warm, humid, close-walled apartment and narrow alleyway resonance with dreamy nostalgic decay.',
    },
    studioRecipe: {
      cameraPresets: ['profile_silhouette', 'over_the_shoulder', 'bust_portrait', 'eye_strip_ecu', 'dutch_tension'],
      cadence: 4,
      colorGrade: {
        temperature: 0.16,
        tint: -0.14,
        contrast: 1.2,
        saturation: 1.3,
        brightness: -0.07,
        vignette: 0.44,
        bloom: 0.48,
        grain: 0.36,
      },
      reverbPreset: 'dream',
      transitions: ['dissolve', 'fade', 'cut'],
    },
    promptKeywords: [
      'Wong Kar-wai dreamy neon cinematography',
      'step-printed shutter-drag motion blur',
      'saturated emerald green and velvet crimson shadows',
      'voyeuristic doorway frame-within-frame',
      'melancholic intimate close-up in rain',
      'curling smoke under sodium streetlamps',
      'lush 35mm halation bloom and grain',
      'nocturnal Hong Kong longing atmosphere',
    ],
    sceneDirectingTips: {
      dialogue: 'Shoot past a foreground doorframe or mirror edge in an intimate bust or OTS framing; have speakers gaze sideways while neon amber and emerald tint their profiles.',
      action: 'Use stepped cadence (on 4s) with trailing neon motion blur and close-quarters Dutch-tilted tracking through rain-soaked alleys so movement feels feverish and dreamlike.',
      emotionalClimax: 'Drop into lush slow-motion profile as two figures nearly touch in a narrow hallway, swelling a repeating string waltz and dissolving gently into empty shadowed space.',
      establishing: 'Frame a rain-streaked nocturnal alley or glowing diner window soaked in emerald-gold neon reflection and drifting steam.',
    },
  },

  // 13. Wes Anderson
  {
    id: 'wes-anderson',
    name: 'Wes Anderson',
    aliases: ['anderson', 'grand budapest hotel', 'moonrise kingdom', 'fantastic mr fox', 'royal tenenbaums'],
    era: '1996–present',
    medium: 'live-action',
    tags: ['live-action', 'symmetry', 'pastel', 'whip-pan', 'diorama', 'deadpan', 'storybook', 'comedy'],
    summary:
      'Constructs meticulously curated storybook dioramas governed by dead-center axial symmetry, crisp 90-degree whip-pans, and lateral tracking shots gliding past dollhouse cross-sections. Underneath the pastel precision and deadpan staging beats a tender, bittersweet ache for lost worlds.',
    cameraLanguage: {
      preferredLensesMm: [24, 28, 40, 50],
      framingPrinciples: [
        'Uncompromising dead-center one-point axial symmetry locking characters, doors, and props onto the exact vertical midline.',
        'Flat orthogonal planes parallel to the lens—avoiding oblique 3/4 angles in favor of crisp architectural elevation views.',
        'Direct-to-lens deadpan portrait alignment where subjects address the camera head-on.',
        'Signature 90-degree overhead flat-lay insert shots displaying curated props, letters, maps, and toolkits.',
      ],
      movementStyle:
        'Precision lateral dollhouse dolly tracks across cutaway rooms, snap 90-degree or 180-degree whip-pans linking speakers, and exact axial push-ins.',
      signatureShots: [
        'Dead-center symmetrical portrait framed in pastel hotel lobby or train compartment',
        'Crisp 90-degree whip-pan snapping cleanly from one deadpan speaker to another',
        'God-eye overhead flat-lay of meticulously arranged props, books, and tools',
        'Lateral side-tracking diorama gliding past five cutaway rooms in one take',
      ],
    },
    blockingAndStaging: [
      'Place actors squarely on exact marks along the center axis or in balanced symmetrical pairs.',
      'Choreograph brisk, metronomic turns, synchronized head snaps, and precise prop handoffs.',
      'Stage multi-room choreography along a single flat horizontal plane so a lateral dolly sweeps through every beat seamlessly.',
      'Keep facial delivery stoic and deadpan even during absurd crises or heartfelt confessions.',
    ],
    editingAndPacing: {
      cutRhythm: 'Metronomic, clockwork storybook tempo—snappy rhythmic montages punctuated by sudden tender stillness.',
      holdDuration: 'Crisp 1.5–3.5s composed tableaux letting the viewer admire architectural geometry and visual gags.',
      transitionHabits: 'Signature whip-pan match transitions, crisp straight axial cuts, and whimsical typographic chapter cards.',
      tensionRelease: 'Deflates melodrama with dry deadpan timing, letting sudden understated sincerity hit unexpectedly hard.',
    },
    lightingAndColor: {
      palette: ['millennial blush pink', 'mustard ochre', 'powder mint teal', 'vintage vermilion', 'warm parchment cream'],
      contrastCurve: 'Soft, even storybook illumination with clean open shadows and curated harmonious pastel saturation.',
      atmosphericMotifs: ['immaculate handcrafted miniature-like sets', 'vintage Futura typography and luggage tags', 'crisp golden afternoon sun', 'curated symmetrical props'],
      shadowHighlightStrategy: 'Avoid harsh murky shadows—keep lighting warm, balanced, and painterly like an illustrated hardcover plate.',
    },
    soundAndSilence: {
      musicRole: 'Chamber harpsichord, French pop, British Invasion classics, and whimsical percussion (Alexandre Desplat) keeping brisk clockwork charm.',
      sfxApproach: 'Crisp, hyper-clean tactile foley—typewriter keys, elevator bells, luggage clasps, brisk footsteps on parquet.',
      silenceUse: 'Sudden 1-second awkward deadpan pauses right after an absurdly frank admission.',
      spatialDesign: 'Dry, crisp storybook clarity with intimate wooden parlor acoustics.',
    },
    studioRecipe: {
      cameraPresets: ['bust_portrait', 'whip_pan_reveal', 'god_eye', 'tracking_run_side', 'wide_establishing'],
      cadence: 2,
      colorGrade: {
        temperature: 0.18,
        tint: 0.08,
        contrast: 1.0,
        saturation: 1.24,
        brightness: 0.06,
        vignette: 0.08,
        bloom: 0.14,
        grain: 0.18,
      },
      reverbPreset: 'room',
      transitions: ['cut', 'wipe', 'fade'],
    },
    promptKeywords: [
      'Wes Anderson dead-center axial symmetry',
      'pastel storybook blush and mustard palette',
      'flat orthogonal dollhouse diorama framing',
      'crisp 90-degree whip-pan choreography',
      'overhead flat-lay curated props',
      'deadpan symmetrical portrait staging',
      'soft even illustrated daylight',
      'handcrafted miniature architectural precision',
    ],
    sceneDirectingTips: {
      dialogue: 'Align speakers dead-center in matching orthogonal bust portraits and link lines via crisp whip_pan_reveal snaps rather than loose over-the-shoulder angles.',
      action: 'Stage chases as brisk lateral side-tracking dioramas across cutaway rooms with synchronized turns and deadpan prop inserts.',
      emotionalClimax: 'Hold an unblinking dead-center close-up with a slow subtle axial push-in as a stoic character delivers one unadorned heartbreaking sentence.',
      establishing: 'Present a flat, perfectly symmetrical frontal facade of the building or landscape in warm pastel afternoon light, like an architectural elevation.',
    },
  },

  // 14. Stanley Kubrick
  {
    id: 'stanley-kubrick',
    name: 'Stanley Kubrick',
    aliases: ['kubrick', 'the shining', '2001', 'a clockwork orange', 'barry lyndon', 'full metal jacket'],
    era: '1953–1999',
    medium: 'live-action',
    tags: ['live-action', 'symmetry', 'one-point-perspective', 'steadicam', 'clinical', 'horror', 'sci-fi', 'wide-angle'],
    summary:
      'Weaponizes ruthless one-point perspective and cold geometric symmetry to trap characters inside architectural systems larger than human sanity. Hypnotic low-slung Steadicam glides and unsettlingly wide close-ups turn sterile corridors into labyrinths of dread.',
    cameraLanguage: {
      preferredLensesMm: [18, 24, 28, 50],
      framingPrinciples: [
        'Strict one-point architectural perspective converging directly behind the subject down endless corridors or halls.',
        'Clinical, coldly balanced symmetry stripping away comforting visual warmth.',
        'Unsettling wide-angle (18–24mm) proximity in close-ups—notably the tilted-head "Kubrick Stare" looking up through the brow.',
        'Architectural framing through practical light grids, ceiling panels, and stark doorways.',
      ],
      movementStyle:
        'Hypnotic, floating low-slung Steadicam tracking gliding relentlessly behind or ahead of walking figures, plus slow inexorable zooms.',
      signatureShots: [
        'Low-slung Steadicam glide trailing down a stark one-point perspective corridor',
        'Unsettling 18mm wide-angle close-up capturing the downward-tilted Kubrick Stare',
        'Clinical symmetrical wide tableau lit purely by practical overhead light boxes',
        'Slow reverse zoom revealing a solitary figure swallowed by monumental interior geometry',
      ],
    },
    blockingAndStaging: [
      'March characters strictly along the central vanishing-point corridor axis to evoke inevitability and entrapment.',
      'Stage confrontations as rigid geometric standoffs—two silhouettes balanced symmetrically inside a vast sterile room.',
      'Direct actors into deliberate, eerie stillness broken by sudden ritualized or unhinged outbursts.',
      'Use practical architectural spaces (bathrooms, control decks, ballrooms) where every light fixture is visible in frame.',
    ],
    editingAndPacing: {
      cutRhythm: 'Measured, hypnotic classical tempo—refusing frantic coverage so dread seeps in through duration and geometry.',
      holdDuration: 'Unrelenting 6–15s symmetrical holds and extended unbroken Steadicam tracking shots.',
      transitionHabits: 'Crisp disciplined cuts, iconic associative match cuts across eons, and ominous slow dissolves.',
      tensionRelease: 'Allows unsettling geometric calm to stretch far past comfort before rupturing with chilling abruptness.',
    },
    lightingAndColor: {
      palette: ['sterile fluorescent white', 'blood-red accent', 'cold steel cyan', 'amber candlelight', 'obsidian void'],
      contrastCurve: 'Crisp high-precision tonal range—clinical practical whites balanced against deep cavernous blacks.',
      atmosphericMotifs: ['visible geometric ceiling light panels', 'endless repeating corridor patterns', 'candlelit baroque interiors', 'cold reflective tile and glass'],
      shadowHighlightStrategy: 'Light with motivated practical sources inside the frame (fluorescent grids, candelabras, red instrument glow) creating stark sculptural depth.',
    },
    soundAndSilence: {
      musicRole: 'Iconic classical masterpieces (Ligeti, Strauss, Penderecki, Bartók) deployed with chilling ironic counterpoint.',
      sfxApproach: 'Hyper-real repetitive ambient dread—tricycle wheels alternating carpet/wood, breathing inside a spacesuit, echoing footsteps.',
      silenceUse: 'Absolute, clinical acoustic vacuum amplifying the weight of breathing or a single echoing footfall.',
      spatialDesign: 'Cavernous cold hall resonance contrasting with claustrophobic helmet/room interior intimacy.',
    },
    studioRecipe: {
      cameraPresets: ['wide_establishing', 'fisheye_menace', 'pull_back_reveal', 'back_hero_reveal', 'high_angle_vulnerable'],
      cadence: 1,
      colorGrade: {
        temperature: -0.16,
        tint: -0.04,
        contrast: 1.24,
        saturation: 0.88,
        brightness: -0.04,
        vignette: 0.34,
        bloom: 0.14,
        grain: 0.24,
      },
      reverbPreset: 'hall',
      transitions: ['cut', 'dissolve', 'fade'],
    },
    promptKeywords: [
      'Stanley Kubrick one-point perspective corridor',
      'cold clinical architectural symmetry',
      'hypnotic low-slung Steadicam tracking',
      'unsettling 18mm wide-angle close-up',
      'motivated practical overhead fluorescent light grid',
      'chilling geometric negative space',
      'stark crimson accent against sterile white',
      'unflinching 35mm theatrical clarity',
    ],
    sceneDirectingTips: {
      dialogue: 'Stage both characters along rigid symmetrical marks in a stark room; cut cleanly between clinical centered medium shots with no handheld warmth.',
      action: 'Track smoothly behind or ahead of the pursuit down a vanishing-point corridor, keeping camera motion eerily calm even as panic escalates.',
      emotionalClimax: 'Push into an unsettling ultra-wide close-up (fisheye_menace) with chin tucked and eyes locked upward, scored by eerie dissonant strings or dead breathing silence.',
      establishing: 'Compose a ruthless one-point perspective wide shot centered on a towering doorway or infinite geometric hallway lit by practical fixtures.',
    },
  },

  // 15. Steven Spielberg
  {
    id: 'steven-spielberg',
    name: 'Steven Spielberg',
    aliases: ['spielberg', 'jurassic park', 'raiders', 'indiana jones', 'jaws', 'et', 'schindler'],
    era: '1971–present',
    medium: 'live-action',
    tags: ['live-action', 'oner', 'wonder', 'rim-light', 'blocking', 'adventure', 'geography', 'emotional'],
    summary:
      'Masters seamless visual storytelling through the "Spielberg oner"—choreographing actors and a fluid moving camera so a single unbroken shot glides effortlessly from wide geography into intimate emotional close-up. Wonder-lit shafts of backlight and crystal-clear action geography make every beat immediately legible and deeply felt.',
    cameraLanguage: {
      preferredLensesMm: [24, 28, 35, 50],
      framingPrinciples: [
        'Crystal-clear visual geography: the audience always knows where every character, doorway, and threat sits in space.',
        'Fluid foreground-to-background staging where an actor stepping toward lens turns a wide shot into an instant close-up.',
        'The iconic "Spielberg face"—a slow, earnest push-in on an awe-struck face lit by glowing off-screen light.',
        'Child-height or low eye-level camera placement amplifying wonder and towering adventure scale.',
      ],
      movementStyle:
        'Graceful, invisible dolly/crane choreography motivated strictly by actor movement—gliding smoothly between multiple compositions in one uninterrupted take.',
      signatureShots: [
        'The Spielberg oner: fluid dolly move shifting from wide room geography to tight foreground reaction without cutting',
        'Slow push-in on an awe-struck face bathed in warm golden backlight ("Spielberg face")',
        'Backlit silhouette emerging through mist and volumetric headlight or doorway shafts',
        'Dolly-zoom vertigo snap on sudden dawning horror (Jaws beach realization)',
      ],
    },
    blockingAndStaging: [
      'Move actors dynamically across depth planes (stepping toward or away from lens) to execute internal edits inside a single camera move.',
      'Re-frame continuously using foreground shoulders, props, and windows so every beat feels effortlessly discovered.',
      'Stage action sequences as clear cause-and-effect chains (threat spotted → obstacle → clever improvisation → narrow escape).',
      'Always reveal the emotional reaction on the protagonist face before showing the full spectacle they are beholding.',
    ],
    editingAndPacing: {
      cutRhythm: 'Invisible, emotionally intuitive propulsion—long choreographed oners for narrative flow, tightening into razor-clear rhythmic cuts during set pieces.',
      holdDuration: 'Fluid 4–12s choreographed oners balanced with crisp 1–2.5s reaction-and-spectacle beats.',
      transitionHabits: 'Seamless motivated straight cuts, classic visual match cuts, and warm evocative dissolves.',
      tensionRelease: 'Builds breathless suspense through delayed reveals and rising reaction shots before paying off with soaring wonder or triumph.',
    },
    lightingAndColor: {
      palette: ['warm wonder amber', 'cool moonlit cyan', 'luminous backlight ivory', 'rich adventure earth', 'deep cinema shadow'],
      contrastCurve: 'Classic Hollywood theatrical depth—rich shadows pierced by unmistakable glowing rim light and volumetric beams.',
      atmosphericMotifs: ['strong volumetric backlight shafts through mist/haze', 'glowing rim-lit silhouettes', 'flashlight beams cutting dark rooms', 'rain-slicked nocturnal sheen'],
      shadowHighlightStrategy: 'Carve figures out of dark backgrounds with crisp luminous rim lighting and shafts of atmospheric mist.',
    },
    soundAndSilence: {
      musicRole: 'Soaring leitmotif-driven orchestral storytelling (John Williams lineage) guiding awe, mischief, and heartbreak with melodic clarity.',
      sfxApproach: 'Iconic, crystal-clear storytelling sound cues—rippling water glass, distant footsteps, crackling whip, swelling ambient breeze.',
      silenceUse: 'Breath-held hush right before a grand reveal so the orchestral theme blooms on the exact frame of wonder.',
      spatialDesign: 'Warm, inviting theatrical soundstage depth with unmistakable directional clarity.',
    },
    studioRecipe: {
      cameraPresets: ['wide_establishing', 'over_the_shoulder', 'dolly_vertigo', 'low_angle_hero', 'pull_back_reveal', 'bust_portrait'],
      cadence: 1,
      colorGrade: {
        temperature: 0.12,
        tint: -0.02,
        contrast: 1.14,
        saturation: 1.08,
        brightness: 0.01,
        vignette: 0.22,
        bloom: 0.3,
        grain: 0.2,
      },
      reverbPreset: 'hall',
      transitions: ['cut', 'dissolve', 'fade'],
    },
    promptKeywords: [
      'Spielberg wonder-lit cinematography',
      'volumetric backlight shafts through mist',
      'luminous rim-lit silhouettes',
      'fluid unbroken oner blocking choreography',
      'crystal-clear adventure visual geography',
      'awe-struck face push-in lighting',
      'classic 35mm theatrical warmth and shadow depth',
      'cinematic flashlight beam atmosphere',
    ],
    sceneDirectingTips: {
      dialogue: 'Choreograph a single fluid shot where the speaker crosses from deep background to a tight foreground over-the-shoulder, shifting power without a single cut.',
      action: 'Establish spatial geography in one clean wide shot first, then string clear cause-and-effect beats with low-angle hero framing and crisp reaction inserts.',
      emotionalClimax: 'Hold on the character awe-struck face first with warm rim lighting and a slow push-in (or dolly_vertigo for shock) before revealing the grand vista behind them.',
      establishing: 'Sweep smoothly into a misty, backlit wide establishing shot where beams of light and clear landmarks immediately orient the viewer.',
    },
  },

  // 16. Martin Scorsese
  {
    id: 'martin-scorsese',
    name: 'Martin Scorsese',
    aliases: ['scorsese', 'goodfellas', 'taxi driver', 'raging bull', 'wolf of wall street', 'the departed'],
    era: '1967–present',
    medium: 'live-action',
    tags: ['live-action', 'kinetic', 'whip-pan', 'tracking-shot', 'freeze-frame', 'obsession', 'crime', 'visceral'],
    summary:
      'Channels the feverish inner pulse of obsessed protagonists through kinetic whip-pans, aggressive push-ins, freeze-frame punctuation, and bravura unbroken tracking shots. Visceral, musical editing (Thelma Schoonmaker style) turns social ambition, paranoia, and violence into intoxicating cinema.',
    cameraLanguage: {
      preferredLensesMm: [24, 32, 40, 50, 85],
      framingPrinciples: [
        'Subjective psychological framing pulling the viewer directly inside the protagonist paranoia or euphoria.',
        'Dynamic foreground crowds, neon bar lights, and kinetic clutter framing intimate whispered schemes.',
        'Expressive top-down god-eye aftermath shots hovering coldly above moral ruin.',
        'Aggressive crash push-ins isolating a character sudden obsession or flash of rage.',
      ],
      movementStyle:
        'Electrifying kinetic choreography—bravura unbroken Steadicam tracking shots through bustling spaces, lightning whip-pans, and intense push-ins.',
      signatureShots: [
        'Bravura unbroken tracking shot gliding through back hallways into a crowded main room',
        'Lightning whip-pan snapping from a casual joke to a furious stare across a bar',
        'Sudden freeze-frame mid-motion paired with wry confessional voiceover',
        'Slow-motion backlit entrance drenched in crimson bar light and rock guitar',
      ],
    },
    blockingAndStaging: [
      'Stage characters moving through dense, living social ecosystems (kitchens, clubs, back alleys) where status is read in who steps aside.',
      'Give dialogue overlapping, explosive naturalistic energy with rapid hand gestures, leaning in, and sudden physical intimidation.',
      'Isolate the protagonist abruptly in the middle of a noisy crowd via a sudden push-in and slow-motion shift.',
      'Stage violence as raw, clumsy, visceral eruptions—never tidy or sanitized.',
    ],
    editingAndPacing: {
      cutRhythm: 'Electrifying rock-and-roll montage velocity—jazzy jump cuts, sudden slow-motion drops, and hard freeze-frame stings.',
      holdDuration: 'Restless 1–3s kinetic cuts contrasted with exhilarating 15–60s unbroken Steadicam tracking tours.',
      transitionHabits: 'Punchy whip-pan cuts, rhythmic freeze-frame breaks, iris/fade classical nods, and musical smash cuts.',
      tensionRelease: 'Escalates manic euphoria or paranoid chatter relentlessly until sudden brutal shock or cold overhead quiet.',
    },
    lightingAndColor: {
      palette: ['crimson nightclub glow', 'warm amber tungsten', 'gritty street concrete', 'deep shadow espresso', 'flashbulb white'],
      contrastCurve: 'Punchy 35mm New York grit—deep rich blacks, glowing practical neon/tungsten accents, visceral skin texture.',
      atmosphericMotifs: ['crimson bar and stage lighting', 'steam rising from city grates', 'camera flashbulb bursts', 'smoke-filled nocturnal interiors'],
      shadowHighlightStrategy: 'Paint nocturnal interiors in rich warm amber and blood crimson while letting stark overhead lamps cast hard moral shadows.',
    },
    soundAndSilence: {
      musicRole: 'Propulsive classic rock, soul, doo-wop, and operatic needle-drops driving montage rhythm like a heartbeat.',
      sfxApproach: 'Visceral, tactile street and bar density—clinking glasses, overlapping chatter, brutal heavy impacts, roaring engines.',
      silenceUse: 'Sudden total audio drop into muffled subjective ringing during moments of jealous rage or shock.',
      spatialDesign: 'Lively, crowded room resonance contrasting abruptly with claustrophobic internal voiceover intimacy.',
    },
    studioRecipe: {
      cameraPresets: ['whip_pan_reveal', 'crash_zoom', 'tracking_run_side', 'god_eye', 'dolly_vertigo', 'impact_shake'],
      cadence: 1,
      colorGrade: {
        temperature: 0.14,
        tint: 0.06,
        contrast: 1.26,
        saturation: 1.14,
        brightness: -0.04,
        vignette: 0.34,
        bloom: 0.22,
        grain: 0.34,
      },
      reverbPreset: 'room',
      transitions: ['cut', 'fade', 'dip_to_white'],
    },
    promptKeywords: [
      'Scorsese kinetic tracking shot energy',
      'whip-pan and aggressive obsessive push-in',
      'crimson nightclub and warm tungsten grit',
      'visceral 35mm New York film grain',
      'freeze-frame narrative punctuation',
      'smoke-hazed bustling bar atmosphere',
      'subjective paranoia dolly vertigo',
      'raw high-contrast dramatic lighting',
    ],
    sceneDirectingTips: {
      dialogue: 'Use snappy whip_pan_reveal cuts between overlapping speakers in a bustling room, punctuated by a sudden crash_zoom when someone crosses an unspoken line.',
      action: 'Keep combat raw and breathless with tight impact_shake proximity, sudden slow-motion crimson-lit bursts, and a cold god_eye aftermath beat.',
      emotionalClimax: 'Trigger a subjective dolly_vertigo push-in as ambient room noise drops to muffled ringing, freezing on the character obsessed expression.',
      establishing: 'Sweep continuously alongside the protagonist entering a crowded neon-and-amber space so social hierarchy unfolds in one electric tracking move.',
    },
  },

  // 17. David Fincher
  {
    id: 'david-fincher',
    name: 'David Fincher',
    aliases: ['fincher', 'se7en', 'zodiac', 'social network', 'fight club', 'gone girl', 'mindhunter'],
    era: '1992–present',
    medium: 'live-action',
    tags: ['live-action', 'precision', 'locked-camera', 'desaturated', 'teal-amber', 'thriller', 'clinical', 'match-action'],
    summary:
      'Operates the camera with surgical mechanical precision—never drifting arbitrarily, but locking seamlessly to a character head turn, stride, or hand motion. Low-key desaturated teal, olive, and amber shadows combine with invisible match-on-action cuts to create icy, hypnotic psychological tension.',
    cameraLanguage: {
      preferredLensesMm: [27, 32, 40, 50, 65],
      framingPrinciples: [
        'Ultra-clean, razor-leveled digital cinematography with zero accidental handheld wobble.',
        'Camera moves strictly glued to physical character momentum—starting and stopping on the exact frame a body moves or halts.',
        'Crisp geometric table, office, and hallway lines reinforcing institutional chill.',
        'Surgical overhead inserts and impossible seamless micro-glides through objects or stairwells.',
      ],
      movementStyle:
        'Precision robotic pan/tilt and smooth locked tracking synchronized 1:1 with character posture, eye line, and physical action.',
      signatureShots: [
        'Surgical camera tilt tracking a character sitting down in exact mechanical sync',
        'Crisp 40mm low-key interrogation over-the-shoulder bathed in sodium amber and cyan',
        'Smooth top-down god-eye track following a vehicle or walker through rain-slicked city blocks',
        'Tight clinical insert on evidence, handwriting, or glowing terminal screens',
      ],
    },
    blockingAndStaging: [
      'Rehearse actors to exact spatial marks so every lean, reach, and turn triggers a mathematically synced camera adjustment.',
      'Stage dialogue across clean architectural planes (interrogation tables, glass offices, dim apartments) with minimal wasted motion.',
      'Keep performances understated, controlled, and razor-sharp—letting tiny micro-hesitations betray dread or deception.',
      'Place practical desk lamps, blinds, and computer screens strategically to slice faces in cool/warm light.',
    ],
    editingAndPacing: {
      cutRhythm: 'Invisible, razor-sharp match-on-action flow—cutting cleanly mid-gesture so the viewer enters a hypnotic investigative trance.',
      holdDuration: 'Disciplined 2.5–5s controlled shots with zero sloppy overlap or gratuitous lingering.',
      transitionHabits: 'Seamless match-on-action straight cuts, crisp L-cuts carrying terse dialogue forward, and stark fades to black.',
      tensionRelease: 'Maintains a cool, relentless dread curve through clinical accumulation of detail rather than cheap jump scares.',
    },
    lightingAndColor: {
      palette: ['desaturated teal', 'sickly olive shadow', 'sodium amber lamp', 'clinical slate blue', 'ink charcoal'],
      contrastCurve: 'Controlled low-key contrast with deep crisp blacks, sculpted midtones, and tightly rolled highlights.',
      atmosphericMotifs: ['rain-beaded night glass', 'practical desk lamps and fluorescent tubes', 'sterile modern offices and dim basements', 'cool cyan-amber color separation'],
      shadowHighlightStrategy: 'Light with understated motivated practical fixtures—letting 70% of the room sink into cool desaturated teal-olive shadow.',
    },
    soundAndSilence: {
      musicRole: 'Minimalist, eerie industrial-ambient synth and piano pulses (Trent Reznor & Atticus Ross style) simmering beneath room tone.',
      sfxApproach: 'Hyper-clean, clinical micro-foley—pen scratches, keyboard clicks, HVAC hum, crisp footsteps on linoleum, rain tapping glass.',
      silenceUse: 'Sterile, oppressive room tone where quiet hums make every sharp consonant feel accusatory.',
      spatialDesign: 'Tight, dry institutional interior precision with crisp stereo clarity.',
    },
    studioRecipe: {
      cameraPresets: ['over_the_shoulder', 'bust_portrait', 'god_eye', 'tracking_run_side', 'weapon_focus'],
      cadence: 1,
      colorGrade: {
        temperature: -0.18,
        tint: -0.12,
        contrast: 1.2,
        saturation: 0.72,
        brightness: -0.09,
        vignette: 0.36,
        bloom: 0.04,
        grain: 0.1,
      },
      reverbPreset: 'room',
      transitions: ['cut', 'fade'],
    },
    promptKeywords: [
      'David Fincher surgical precision cinematography',
      'locked-to-subject camera motion',
      'desaturated teal olive and sodium amber palette',
      'low-key clinical shadow lighting',
      'razor-clean dark digital clarity',
      'motivated practical desk lamp glow',
      'rain-slicked nocturnal thriller atmosphere',
      'sterile geometric composition',
    ],
    sceneDirectingTips: {
      dialogue: 'Lock clean alternating over-the-shoulder and bust shots bathed in low-key sodium amber and cool cyan shadow; cut cleanly on subtle eye shifts or hand gestures.',
      action: 'Keep the camera glacially locked to the character center of mass during chases or strikes—zero sloppy camera shake, pure brutal surgical geometry.',
      emotionalClimax: 'Hold an unflinching, dimly lit close portrait with minimal camera creep as a cold ambient synth drone swells beneath quiet devastating truth.',
      establishing: 'Open with a crisp overhead god-eye or clinical locked architectural wide in nocturnal rain and cool desaturated streetlamp haze.',
    },
  },

  // 18. Ridley Scott
  {
    id: 'ridley-scott',
    name: 'Ridley Scott',
    aliases: ['scott', 'blade runner', 'alien', 'gladiator', 'kingdom of heaven'],
    era: '1977–present',
    medium: 'live-action',
    tags: ['live-action', 'atmospheric', 'volumetric', 'smoke', 'rain', 'silhouettes', 'operatic', 'sci-fi'],
    summary:
      'Paints air itself as a tangible physical medium, filling every set with drifting smoke, rain, steam, and dust pierced by razor-sharp shafts of volumetric backlight. Richly textured foreground silhouettes and operatic environmental scale make futuristic ships and ancient arenas feel lived-in and mythic.',
    cameraLanguage: {
      preferredLensesMm: [24, 35, 50, 75, 100],
      framingPrinciples: [
        'Dense layered depth built from silhouetted foreground grates, spinning fans, rain streaks, and atmospheric haze.',
        'Operatic wide architectural compositions showing colossal stained-glass, neon spires, or ancient colosseums.',
        'Strong rim-lit and backlit silhouettes turning armored figures or astronauts into iconic sculptures.',
        'Multi-camera long-lens coverage capturing dense textured chaos during battle.',
      ],
      movementStyle:
        'Majestic sweeping crane reveals across smoke-filled vistas, combined with muscular multi-camera kinetic cuts during combat.',
      signatureShots: [
        'Shafts of volumetric searchlight slicing through drifting smoke and Venetian blinds',
        'Backlit armored or trench-coated silhouette framed against towering backlit mist',
        'Sweeping wide establishing shot gliding over neon-drenched rain spires or smoky battlefield',
        'Tight telephoto profile with glowing airborne dust motes and sharp rim light',
      ],
    },
    blockingAndStaging: [
      'Position characters directly across beams of directional backlight so smoke swirls visibly around their silhouettes.',
      'Populate foregrounds with tactile environmental architecture—hanging chains, dripping pipes, banners, ironwork—creating rich visual density.',
      'Stage confrontations in grand mythic arenas or claustrophobic steam-choked corridors where environment shapes every move.',
      'Use swirling crowds, embers, or rain sheets to keep frames perpetually alive even when heroes stand still.',
    ],
    editingAndPacing: {
      cutRhythm: 'Operatic, tactile rhythm—lush slow atmospheric immersion alternating with visceral multi-angle combat flurries.',
      holdDuration: 'Savored 4–8s atmospheric tableaus giving smoke and light beams time to drift, tightening to brisk 0.5–1.2s battle cuts.',
      transitionHabits: 'Confident theatrical cuts, rich atmospheric dissolves through smoke/fire, and stately fades.',
      tensionRelease: 'Soaks the viewer in ominous, humid atmospheric dread before erupting into thunderous operatic spectacle.',
    },
    lightingAndColor: {
      palette: ['volumetric gold shaft', 'smoky steel blue', 'neon cyan rain', 'ember bronze', 'deep gothic obsidian'],
      contrastCurve: 'Rich theatrical chiaroscuro with deep velvety shadows and blazing volumetric light rays.',
      atmosphericMotifs: ['heavy atmospheric smoke and steam', 'volumetric light shafts through grates and blinds', 'driving nocturnal rain', 'drifting ash and glowing embers'],
      shadowHighlightStrategy: 'Backlight relentlessly through smoke and rain so every character carries a sculpted luminous edge against dark textured depth.',
    },
    soundAndSilence: {
      musicRole: 'Lush, mythic electronic synth vistas (Vangelis) or sweeping operatic orchestral elegies.',
      sfxApproach: 'Dense, tactile environmental immersion—hissing steam vents, pattering rain, clanking chains, roaring crowds, echoing steel.',
      silenceUse: 'Tense drifting atmospheric hums (distant vents, wind, dripping water) standing in for total silence.',
      spatialDesign: 'Cavernous, rain-echoing architectural expanse with heavy wet-air reverberation.',
    },
    studioRecipe: {
      cameraPresets: ['wide_establishing', 'back_hero_reveal', 'low_angle_hero', 'profile_silhouette', 'telephoto_duel'],
      cadence: 2,
      colorGrade: {
        temperature: -0.06,
        tint: -0.04,
        contrast: 1.26,
        saturation: 0.94,
        brightness: -0.06,
        vignette: 0.38,
        bloom: 0.38,
        grain: 0.28,
      },
      reverbPreset: 'hall',
      transitions: ['cut', 'dissolve', 'fade'],
    },
    promptKeywords: [
      'Ridley Scott atmospheric volumetric cinematography',
      'shafts of backlight piercing dense smoke and rain',
      'richly textured layered foreground silhouettes',
      'operatic monumental environmental scale',
      'chiaroscuro rim-lit figure in mist',
      'drifting embers and wet specular reflections',
      'tactile lived-in world-building detail',
      'anamorphic beam halation and 35mm grain',
    ],
    sceneDirectingTips: {
      dialogue: 'Position speakers across crisp volumetric shafts of light slicing through drifting smoke or rain blinds, using backlit profiles and subtle rim glow.',
      action: 'Layer drifting smoke, embers, and backlit rain into telephoto_duel and low_angle_hero shots so silhouettes clash inside tangible atmosphere.',
      emotionalClimax: 'Hold a backlit silhouette in drifting rain or sunlit dust with glowing rim light and sweeping elegiac synth/strings.',
      establishing: 'Open with a majestic wide vista veiled in atmospheric smoke or nocturnal rain, carved by bold searchlights or shafts of golden sun.',
    },
  },

  // 19. Bong Joon-ho
  {
    id: 'bong-joon-ho',
    name: 'Bong Joon-ho',
    aliases: ['bong', 'parasite', 'memories of murder', 'snowpiercer', 'the host'],
    era: '2000–present',
    medium: 'live-action',
    tags: ['live-action', 'blocking', 'vertical-hierarchy', 'genre-pivot', 'storyboard', 'irony', 'satire', 'thriller'],
    summary:
      'Turns architectural elevation—stairs, basements, glass walls, rain-flooded hills—into biting visual metaphors for class and power, executed with razor-sharp storyboarded shot economy. Scenes pivot effortlessly mid-beat from slapstick comedy to chilling dread using layered foreground/background irony.',
    cameraLanguage: {
      preferredLensesMm: [24, 32, 40, 50],
      framingPrinciples: [
        'Strict vertical spatial hierarchy: higher screen elevation and sunlit windows map dominance; stairs and basements map subjugation.',
        'Layered foreground/background irony where two contradictory realities share one crisp deep-focus frame.',
        'Architectural dividing lines (window mullions, doorways, table edges, staircases) splitting classes cleanly in frame.',
        'Zero wasted shots—every single composition is meticulously storyboarded to advance plot, irony, and spatial geography.',
      ],
      movementStyle:
        'Silky, purposeful crane and dolly glides descending staircases or sliding past architectural barriers to reveal hidden truths.',
      signatureShots: [
        'Smooth vertical descent following characters down endless rain-soaked stairs from sunlit luxury to basement flood',
        'Crisp deep-focus frame contrasting oblivious foreground luxury against frantic background hiding',
        'Sudden tonal-pivot push-in turning a comedic domestic beat into icy dread in one motion',
        'High-angle surveillance view exposing characters trapped inside rigid architectural lines',
      ],
    },
    blockingAndStaging: [
      'Block vertical levels deliberately: who stands on the upper landing, who crouches beneath the table, who climbs or descends.',
      'Stage simultaneous foreground comedy and background menace within the same shot so the audience sees the collision coming.',
      'Use doors, corners, and narrow blind spots for razor-timed near-misses and sudden tonal reversals.',
      'Never shoot superfluous coverage—block actors cleanly into exact storyboarded visual punchlines.',
    ],
    editingAndPacing: {
      cutRhythm: 'Razor-sharp, tightly engineered rhythm capable of whipping from jaunty heist montage to suffocating suspense within a single cut.',
      holdDuration: 'Economical 2–4s storyboarded beats, stretching deliberately to 6s during agonizing hiding-in-plain-sight moments.',
      transitionHabits: 'Witty graphic and conceptual match cuts, rhythmic montage cuts (e.g. peach-allergy heist), and razor-clean tonal smash cuts.',
      tensionRelease: 'Lulls the viewer with nimble dark humor right before yanking the floor out into gut-punching dread or pathos.',
    },
    lightingAndColor: {
      palette: ['warm minimalist architectural oak', 'fluorescent basement green', 'rain-soaked slate', 'clean glass daylight', 'stark shadow charcoal'],
      contrastCurve: 'Crisp modern precision—clean natural daylight in elite spaces contrasting sharply against greenish-amber subterranean grime.',
      atmosphericMotifs: ['vertical staircases and thresholds', 'torrential rain washing down urban slopes', 'clean glass walls dividing interior and garden', 'harsh basement fluorescent pools'],
      shadowHighlightStrategy: 'Encode social/emotional strata directly into lighting temperature: warm clean sunlit neutrals upstairs vs. sickly cool-green shadows below.',
    },
    soundAndSilence: {
      musicRole: 'Witty baroque classical strings for heist capers pivoting swiftly into eerie minimalist dread chords.',
      sfxApproach: 'Pin-sharp domestic and spatial foley—doorbell chimes, creaking stairs, frantic whispers, torrential rain, muffled footsteps overhead.',
      silenceUse: 'Suffocating held breath while characters hide inches away from discovery, broken by a single tiny creak.',
      spatialDesign: 'Sharp acoustic contrast between airy, resonant high-ceilinged halls and cramped damp basement rooms.',
    },
    studioRecipe: {
      cameraPresets: ['wide_establishing', 'high_angle_vulnerable', 'over_the_shoulder', 'pull_back_reveal', 'dutch_tension'],
      cadence: 2,
      colorGrade: {
        temperature: -0.04,
        tint: -0.08,
        contrast: 1.16,
        saturation: 0.94,
        brightness: -0.02,
        vignette: 0.24,
        bloom: 0.08,
        grain: 0.14,
      },
      reverbPreset: 'room',
      transitions: ['cut', 'dissolve', 'fade'],
    },
    promptKeywords: [
      'Bong Joon-ho vertical architectural hierarchy',
      'layered foreground and background visual irony',
      'staircase and doorway spatial framing',
      'warm minimalist daylight vs basement green shadows',
      'razor-sharp storyboarded shot economy',
      'mid-scene comedic-to-thriller tonal pivot',
      'crisp deep-focus ensemble blocking',
      'rain-soaked urban class contrast',
    ],
    sceneDirectingTips: {
      dialogue: 'Divide speakers with an architectural line (window frame, stair banister, or elevation gap) so power hierarchy reads visually before a word is spoken.',
      action: 'Choreograph tight, claustrophobic hiding/pursuit geometry around corners, stairs, and tables with brisk ironic timing rather than glossy superheroics.',
      emotionalClimax: 'Pivot sharply from chaotic dark comedy into a quiet, devastating high-angle or pull-back reveal exposing the protagonist trapped at the bottom of the frame.',
      establishing: 'Frame an architectural cross-section or steep staircase clearly contrasting sunlit upper space against shadowed lower depths.',
    },
  },

  // 20. Guillermo del Toro
  {
    id: 'guillermo-del-toro',
    name: 'Guillermo del Toro',
    aliases: ['del toro', 'gdt', 'pans labyrinth', 'shape of water', 'crimson peak', 'hellboy', 'pacific rim'],
    era: '1993–present',
    medium: 'live-action',
    tags: ['live-action', 'gothic', 'amber-cyan', 'mythic', 'crane', 'fairy-tale', 'sculptural', 'fantasy'],
    summary:
      'Crafts dark fairy tales where monstrous beauty and human vulnerability meet inside sumptuous gothic architecture drenched in warm amber-gold versus deep cyan-teal color dichotomy. Graceful floating crane movements wipe behind foreground pillars to carry the viewer effortlessly between waking cruelty and mythic enchantment.',
    cameraLanguage: {
      preferredLensesMm: [24, 32, 40, 50],
      framingPrinciples: [
        'Sculptural mythic silhouettes framed beneath gothic arches, circular rose windows, and ornate clockwork geometry.',
        'Rigorous amber-gold vs. deep cyan-teal split lighting mapping magic/warmth against cold authoritarian reality.',
        'Tactile close-ups celebrating organic textures—carved stone, brass gears, rain-slicked scales, velvet, candlelight.',
        'Symmetrical fairy-tale tableaux that feel like illuminated dark-fantasy paintings.',
      ],
      movementStyle:
        'Constant, hypnotic floating crane and dolly glides—frequently using foreground pillars, trees, or shadows as seamless in-camera wipes between beats.',
      signatureShots: [
        'Graceful floating crane glide wiping past a dark foreground pillar directly into a candlelit mythic chamber',
        'Sculptural backlit silhouette framed inside a circular gothic window drenched in cyan moonlight',
        'Low-angle reverent reveal gazing up at a towering mythic creature bathed in amber and teal',
        'High-angle overhead descent spiraling into a labyrinthine floor mosaic',
      ],
    },
    blockingAndStaging: [
      'Stage characters with deliberate fairytale grace—curious approaches, outstretched hands, reverent stillness before mythic wonders.',
      'Use foreground vertical architecture (columns, tree trunks, arches) so smooth camera moves wipe naturally across time and mood.',
      'Contrast rigid, sharp-angled military/authoritarian postures against fluid, curved, organic creature and dreamer movement.',
      'Anchor every frame with ornate tactile props (keys, pocket watches, chalk, lanterns) carrying symbolic weight.',
    ],
    editingAndPacing: {
      cutRhythm: 'Enchanted, waltz-like visual flow—unbroken floating camera passages linking scenes like turning pages of an illustrated grimmoire.',
      holdDuration: 'Lush 4–8s gliding tableaux allowing ornate textures and mythic silhouettes to cast a spell.',
      transitionHabits: 'Signature foreground-object wipe transitions, velvety dissolves, and hypnotic match-movement cuts.',
      tensionRelease: 'Interweaves tender fairytale wonder with sudden visceral gothic cruelty, resolving in bittersweet mythic transcendence.',
    },
    lightingAndColor: {
      palette: ['candlelit amber gold', 'deep nocturnal cyan-teal', 'blood velvet crimson', 'oxidized bronze', 'moonlit silver'],
      contrastCurve: 'Rich painterly gothic chiaroscuro—deep velvety ink shadows cradling glowing warm amber keys and lush cyan fills.',
      atmosphericMotifs: ['drifting luminous dust motes and floating ash', 'rain streaming across stained glass', 'flickering lantern and candlelight', 'ornate gothic arches and swirling mist'],
      shadowHighlightStrategy: 'Split every frame cleanly into complementary warm amber-gold focal pools and cool deep cyan-teal shadow expanses.',
    },
    soundAndSilence: {
      musicRole: 'Haunting lullaby waltzes, solo cello, music boxes, and lush gothic strings (Javier Navarrete / Alexandre Desplat).',
      sfxApproach: 'Rich organic tactile foley—ticking clockwork, creaking ancient stone, whispering insects, crackling fire, heavy resonant rain.',
      silenceUse: 'Hushed storybook stillness broken by a delicate lullaby hum or distant creak of ancient wood.',
      spatialDesign: 'Lush stone-vaulted gothic hall reverberation wrapping whispers and footsteps in mythic atmosphere.',
    },
    studioRecipe: {
      cameraPresets: ['sky_drop_dive', 'low_angle_hero', 'wide_establishing', 'profile_silhouette', 'pull_back_reveal'],
      cadence: 2,
      colorGrade: {
        temperature: 0.08,
        tint: -0.06,
        contrast: 1.24,
        saturation: 1.18,
        brightness: -0.06,
        vignette: 0.4,
        bloom: 0.34,
        grain: 0.22,
      },
      reverbPreset: 'hall',
      transitions: ['wipe', 'dissolve', 'fade'],
    },
    promptKeywords: [
      'Guillermo del Toro gothic fairy-tale cinematography',
      'warm candlelit amber gold vs deep cyan-teal dichotomy',
      'sculptural mythic silhouette under gothic arch',
      'graceful floating crane camera motion',
      'drifting luminous dust motes and rain mist',
      'ornate clockwork and carved stone textures',
      'velvety chiaroscuro dark fantasy shadows',
      'lush theatrical halation glow',
    ],
    sceneDirectingTips: {
      dialogue: 'Float smoothly on a slow dolly across a foreground arch or lantern, splitting warm amber key light on the dreamer against cool cyan shadows behind.',
      action: 'Give mythic clashes operatic weight and sculptural clarity using sweeping low_angle_hero and diving crane angles through drifting rain, sparks, and shadow.',
      emotionalClimax: 'Pull back gracefully as warm golden light blooms around a tender embrace inside a cavernous cyan-shadowed vault over a haunting lullaby cello.',
      establishing: 'Glide gracefully past a silhouetted foreground pillar into a richly textured gothic courtyard or circular window glowing with amber and teal mist.',
    },
  },
];

function round2(value: number): number {
  const rounded = Math.round((value + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function normalizeToken(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function buildSearchCorpus(director: DirectorStyle): string {
  return normalizeToken(
    [
      director.id,
      director.name,
      ...director.aliases,
      director.era,
      director.medium,
      ...director.tags,
      director.summary,
      director.cameraLanguage.movementStyle,
      ...director.cameraLanguage.framingPrinciples,
      ...director.cameraLanguage.signatureShots,
      ...director.blockingAndStaging,
      director.editingAndPacing.cutRhythm,
      director.editingAndPacing.transitionHabits,
      ...director.lightingAndColor.palette,
      ...director.lightingAndColor.atmosphericMotifs,
      ...director.promptKeywords,
    ].join(' '),
  );
}

const SEARCH_CORPUS_BY_ID = new Map<string, string>(
  DIRECTOR_STYLES.map((director) => [director.id, buildSearchCorpus(director)]),
);

/**
 * Browse and filter all 20 filmmaker & anime director styles by free-text query, tag, and/or medium.
 */
export function listDirectorStyles(options: ListDirectorStylesOptions = {}): DirectorStyle[] {
  const parsed = listDirectorStylesInput.parse(options);
  const queryTokens = parsed.query ? normalizeToken(parsed.query).split(' ').filter(Boolean) : [];
  const normTag = parsed.tag ? normalizeToken(parsed.tag) : null;

  const results = DIRECTOR_STYLES.filter((director) => {
    if (parsed.medium && director.medium !== parsed.medium) {
      return false;
    }
    if (normTag) {
      const hasTag = director.tags.some((t) => {
        const nt = normalizeToken(t);
        return nt === normTag || nt.includes(normTag) || normTag.includes(nt);
      });
      if (!hasTag) return false;
    }
    if (queryTokens.length > 0) {
      const corpus = SEARCH_CORPUS_BY_ID.get(director.id) ?? '';
      if (!queryTokens.every((token) => corpus.includes(token))) {
        return false;
      }
    }
    return true;
  });

  log.debug('list', {
    query: parsed.query,
    tag: parsed.tag,
    medium: parsed.medium,
    count: results.length,
  });

  return results;
}

/**
 * Look up a director style by exact slug ID, normalized slug, full name, alias, or fuzzy case-insensitive partial match.
 */
export function getDirectorStyle(idOrName: string): DirectorStyle | null {
  const raw = idOrName.trim();
  if (!raw) return null;

  const lower = raw.toLowerCase();
  const slug = slugify(raw);
  const norm = normalizeToken(raw);

  // 1. Exact ID or slug match
  const exactId = DIRECTOR_STYLES.find((d) => d.id === lower || d.id === slug);
  if (exactId) {
    log.debug('lookup.exact', { input: raw, matchedId: exactId.id });
    return exactId;
  }

  // 2. Exact name or alias match
  const exactNameOrAlias = DIRECTOR_STYLES.find(
    (d) =>
      normalizeToken(d.name) === norm ||
      d.aliases.some((alias) => normalizeToken(alias) === norm || slugify(alias) === slug),
  );
  if (exactNameOrAlias) {
    log.debug('lookup.alias', { input: raw, matchedId: exactNameOrAlias.id });
    return exactNameOrAlias;
  }

  // 3. Partial / fuzzy case-insensitive match on id, name, or aliases (best score wins)
  const inputTokens = norm.split(' ').filter(Boolean);
  let best: { director: DirectorStyle; score: number } | null = null;

  for (const director of DIRECTOR_STYLES) {
    const candidates = [director.id, director.name, ...director.aliases];
    let score = 0;

    for (const candidate of candidates) {
      const nc = normalizeToken(candidate);
      if (!nc) continue;
      if (nc.startsWith(norm)) {
        score = Math.max(score, 90);
      } else if (nc.includes(norm)) {
        score = Math.max(score, 75);
      } else if (norm.includes(nc) && nc.length >= 4) {
        score = Math.max(score, 65);
      } else if (inputTokens.length > 0 && inputTokens.every((tok) => nc.includes(tok))) {
        score = Math.max(score, 70);
      }
    }

    if (score > 0 && (!best || score > best.score)) {
      best = { director, score };
    }
  }

  log.debug('lookup.fuzzy', {
    input: raw,
    matchedId: best?.director.id ?? null,
    score: best?.score ?? 0,
  });

  return best?.director ?? null;
}

function dedupePreserveOrder<T>(items: T[]): T[] {
  const seen = new Set<T>();
  const out: T[] = [];
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

function weightedInterleave<T>(lists: T[][], weights: number[], limit: number): T[] {
  const scores = new Map<T, number>();
  lists.forEach((list, dirIdx) => {
    const w = weights[dirIdx];
    list.forEach((item, posIdx) => {
      const rankWeight = w * (1 / (1 + posIdx * 0.45));
      scores.set(item, (scores.get(item) ?? 0) + rankWeight);
    });
  });

  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([item]) => item);
}

/**
 * Synthesize 2 to 3 iconic directors into a unified directing brief, merged studio camera/color/reverb recipe,
 * blended 2-decimal precision color grade, and combined prompt keywords.
 */
export function blendDirectorStyles(options: BlendDirectorStylesOptions): BlendedDirectorBrief {
  const parsed = blendDirectorStylesInput.parse(options);

  if (parsed.weights && parsed.weights.length !== parsed.directors.length) {
    throw new Error(
      `weights length (${parsed.weights.length}) must match directors length (${parsed.directors.length}).`,
    );
  }

  const resolved: DirectorStyle[] = [];
  const seenIds = new Set<string>();

  for (const ref of parsed.directors) {
    const match = getDirectorStyle(ref);
    if (!match) {
      throw new Error(
        `Unknown director style "${ref}". Use list_director_styles to browse all 20 supported directors.`,
      );
    }
    if (seenIds.has(match.id)) {
      throw new Error(`Duplicate director "${match.name}" (${match.id}) cannot be blended with itself.`);
    }
    seenIds.add(match.id);
    resolved.push(match);
  }

  const rawWeights = parsed.weights ?? resolved.map(() => 1);
  const weightSum = rawWeights.reduce((acc, w) => acc + w, 0);
  const exactWeights = rawWeights.map((w) => w / weightSum);

  // Order entries by descending weight while preserving input order for ties
  const ordered = resolved
    .map((director, idx) => ({ director, exactWeight: exactWeights[idx], idx }))
    .sort((a, b) => b.exactWeight - a.exactWeight || a.idx - b.idx);

  const orderedDirectors = ordered.map((o) => o.director);
  const orderedWeights = ordered.map((o) => o.exactWeight);

  const members: BlendedDirectorMember[] = ordered.map((o) => ({
    id: o.director.id,
    name: o.director.name,
    medium: o.director.medium,
    weight: round2(o.exactWeight),
  }));

  // Blend color grade fields with uniform 2-decimal precision & valid outputControls bounds
  const blendField = (
    getter: (grade: DirectorColorGrade) => number,
    min: number,
    max: number,
  ): number => {
    const sum = ordered.reduce(
      (acc, entry) => acc + getter(entry.director.studioRecipe.colorGrade) * entry.exactWeight,
      0,
    );
    return round2(clamp(sum, min, max));
  };

  const colorGrade: DirectorColorGrade = {
    temperature: blendField((g) => g.temperature, -1, 1),
    tint: blendField((g) => g.tint, -1, 1),
    contrast: blendField((g) => g.contrast, 0, 2),
    saturation: blendField((g) => g.saturation, 0, 2),
    brightness: blendField((g) => g.brightness, -1, 1),
    vignette: blendField((g) => g.vignette, 0, 1),
    bloom: blendField((g) => g.bloom, 0, 1),
    grain: blendField((g) => g.grain, 0, 1),
  };

  // Weighted cadence rounded and clamped to valid AnimeCadence (1 | 2 | 3 | 4)
  const rawCadence = ordered.reduce(
    (acc, entry) => acc + entry.director.studioRecipe.cadence * entry.exactWeight,
    0,
  );
  const cadence = clamp(Math.round(rawCadence), 1, 4) as AnimeCadence;

  // Weighted vote for reverb preset
  const reverbVotes = new Map<ReverbPreset, number>();
  for (const entry of ordered) {
    const preset = entry.director.studioRecipe.reverbPreset;
    reverbVotes.set(preset, (reverbVotes.get(preset) ?? 0) + entry.exactWeight);
  }
  const reverbPreset = [...reverbVotes.entries()].sort((a, b) => b[1] - a[1])[0][0];

  // Merged camera presets, transitions, lenses, palettes, and prompt keywords
  const cameraPresets = weightedInterleave(
    orderedDirectors.map((d) => d.studioRecipe.cameraPresets),
    orderedWeights,
    6,
  );

  const transitions = weightedInterleave(
    orderedDirectors.map((d) => d.studioRecipe.transitions),
    orderedWeights,
    4,
  );

  const preferredLensesMm = weightedInterleave(
    orderedDirectors.map((d) => d.cameraLanguage.preferredLensesMm),
    orderedWeights,
    5,
  ).sort((a, b) => a - b);

  const framingPrinciples = weightedInterleave(
    orderedDirectors.map((d) => d.cameraLanguage.framingPrinciples),
    orderedWeights,
    6,
  );

  const signatureShots = weightedInterleave(
    orderedDirectors.map((d) => d.cameraLanguage.signatureShots),
    orderedWeights,
    5,
  );

  const blockingAndStaging = weightedInterleave(
    orderedDirectors.map((d) => d.blockingAndStaging),
    orderedWeights,
    6,
  );

  const palette = weightedInterleave(
    orderedDirectors.map((d) => d.lightingAndColor.palette),
    orderedWeights,
    6,
  );

  const atmosphericMotifs = weightedInterleave(
    orderedDirectors.map((d) => d.lightingAndColor.atmosphericMotifs),
    orderedWeights,
    5,
  );

  const promptKeywords = dedupePreserveOrder(
    weightedInterleave(
      orderedDirectors.map((d) => d.promptKeywords),
      orderedWeights,
      12,
    ),
  );

  const namesList = orderedDirectors.map((d) => d.name).join(' + ');
  const primary = orderedDirectors[0];
  const secondaryNames = orderedDirectors.slice(1).map((d) => d.name).join(' and ');

  const blendSceneTip = (type: SceneType): string =>
    orderedDirectors
      .map((d, i) => `[${d.name} ${Math.round(orderedWeights[i] * 100)}%] ${d.sceneDirectingTips[type]}`)
      .join(' ');

  const allSceneDirections: DirectorSceneTips = {
    dialogue: blendSceneTip('dialogue'),
    action: blendSceneTip('action'),
    emotionalClimax: blendSceneTip('emotionalClimax'),
    establishing: blendSceneTip('establishing'),
  };

  const sceneType = parsed.sceneType ?? null;
  const sceneDirection = sceneType
    ? allSceneDirections[sceneType]
    : `Anchor the overall sequence in ${primary.name}'s spatial discipline while infusing ${secondaryNames}'s atmospheric and rhythmic accents across dialogue, action, and climax beats.`;

  const brief: BlendedDirectorBrief = {
    directors: members,
    sceneType,
    directingBrief: {
      summary: `Hybrid directing brief fusing ${namesList}: lead visual spine from ${primary.name} (${Math.round(orderedWeights[0] * 100)}%), enriched with ${secondaryNames}. ${primary.summary}`,
      cameraLanguage: {
        preferredLensesMm,
        framingPrinciples,
        movementStyle: orderedDirectors.map((d) => `${d.name}: ${d.cameraLanguage.movementStyle}`).join(' | '),
        signatureShots,
      },
      blockingAndStaging,
      editingAndPacing: orderedDirectors
        .map((d) => `${d.name}: ${d.editingAndPacing.cutRhythm} (${d.editingAndPacing.holdDuration})`)
        .join(' | '),
      lightingAndColor: {
        palette,
        contrastAndAtmosphere: `${orderedDirectors
          .map((d) => `${d.name}: ${d.lightingAndColor.contrastCurve}`)
          .join(' ')} Motifs: ${atmosphericMotifs.join('; ')}.`,
      },
      soundAndSilence: orderedDirectors
        .map((d) => `${d.name}: ${d.soundAndSilence.musicRole} Silence: ${d.soundAndSilence.silenceUse}`)
        .join(' | '),
      sceneDirection,
      allSceneDirections,
    },
    studioRecipe: {
      cameraPresets,
      cadence,
      colorGrade,
      reverbPreset,
      transitions,
    },
    promptKeywords,
    promptClause: promptKeywords.slice(0, 8).join(', '),
  };

  log.info('blend', {
    directors: members.map((m) => m.id),
    weights: members.map((m) => m.weight),
    sceneType,
    cadence,
    reverbPreset,
  });

  return brief;
}
