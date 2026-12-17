import { z } from 'zod';

export const editingShotIntentSchema = z.enum([
  'action_fight',
  'dialogue_drama',
  'establishing_atmosphere',
  'emotional_climax',
  'suspense_thriller',
  'flashback_memory',
  'montage_transition',
]);
export type EditingShotIntent = z.infer<typeof editingShotIntentSchema>;

export interface EditingStrategy {
  id: string;
  name: string;
  intents: EditingShotIntent[];
  murchRuleTier:
    | '1. Emotion (51%)'
    | '2. Story (23%)'
    | '3. Rhythm (10%)'
    | '4. Eye-Trace (7%)'
    | '5. 2D Planarity (5%)'
    | '6. 3D Space / 180° Axis (4%)';
  /** Why this matters cognitively and emotionally to a human audience. */
  audiencePsychology: string;
  /** Concrete shot-design & editing playbook the agent should execute. */
  execution: {
    framingAndScale: string;
    cameraMotion: string;
    timingAndRhythm: string;
    audioBridge: string;
    cutEdgeRule: string;
  };
  /** Valid AnimeFlux Studio knobs that realize this strategy cleanly. */
  studioHints: {
    cameraPresets: string[];
    cadence: '1s (fluid 24fps)' | '2s (classic anime 12fps)' | '3s (dramatic hold 8fps)';
    preferredTransitions: string[];
    fxMacros?: string[];
  };
  /** Common AI-editing failure modes this strategy prevents. */
  avoidPitfalls: string[];
}

export const MURCH_RULE_OF_SIX = [
  {
    rank: 1,
    principle: 'Emotion',
    weightPct: 51,
    question: 'Does this cut stay true to what the audience should feel right now?',
    rule: 'Never sacrifice emotional truth for mechanical continuity or rigid symmetry.',
  },
  {
    rank: 2,
    principle: 'Story',
    weightPct: 23,
    question: 'Does the new shot reveal new narrative information or raise/shift dramatic stakes?',
    rule: 'Every cut must earn its existence — cut only when the shot has finished delivering its beat.',
  },
  {
    rank: 3,
    principle: 'Rhythm',
    weightPct: 10,
    question: 'Does the cut land on an organic heartbeat matching scene tension (staccato vs. breathing Ma)?',
    rule: 'Vary shot durations deliberately; uniform 5s-5s-5s cuts feel robotic and hypnotic in the wrong way.',
  },
  {
    rank: 4,
    principle: 'Eye-Trace',
    weightPct: 7,
    question: 'Does the next shot place its focal point where the viewer’s eye already is?',
    rule: 'Keep the audience’s gaze anchored across rapid cuts so they never lose track of the impact or face.',
  },
  {
    rank: 5,
    principle: '2D Plane of Screen',
    weightPct: 5,
    question: 'Do graphic lines, screen-left/screen-right momentum, and scale contrast read cleanly in 2D?',
    rule: 'Pair contrasting shot scales (Wide -> Close-Up, never flat Medium -> Medium jump cuts).',
  },
  {
    rank: 6,
    principle: '3D Spatial Continuity',
    weightPct: 4,
    question: 'Does the audience intuitively understand where every character is in 3D space (180° axis)?',
    rule: 'Establish geography early; only cross the 180° line intentionally (via a neutral bridge or camera move) when disorientation serves emotion.',
  },
] as const;

export const VIDEO_EDITING_STRATEGIES: readonly EditingStrategy[] = [
  {
    id: 'murch-emotion-and-reaction-first',
    name: 'Cut to the Listener (Emotion & Kuleshov Reaction)',
    intents: ['dialogue_drama', 'emotional_climax', 'suspense_thriller'],
    murchRuleTier: '1. Emotion (51%)',
    audiencePsychology:
      'Humans do not experience drama through the speaker’s mouth — they feel it by watching the listener absorb the blow. Cutting to the reaction before a line finishes multiplies emotional weight.',
    execution: {
      framingAndScale: 'Pair an Over-the-Shoulder (OTS) medium with an asymmetric tight close-up or eye-strip ECU on the listener.',
      cameraMotion: 'Hold nearly still or use a slow 3–4% push-in on the listener’s face during the heaviest syllable.',
      timingAndRhythm: 'Hold 0.6–1.4s past the end of the line so the audience reads micro-expressions (flinch, blink, clenched jaw).',
      audioBridge: 'Use an L-cut: let the speaker’s voice continue over the listener’s close-up, never clipping the final consonant.',
      cutEdgeRule: 'Never cut mid-word. Cut on a natural blink, breath inhale, or >= 150ms after the last spoken word.',
    },
    studioHints: {
      cameraPresets: ['over_the_shoulder', 'tight_closeup', 'eye_strip_ecu', 'slow_push_in'],
      cadence: '2s (classic anime 12fps)',
      preferredTransitions: ['Hard cut (with L-cut audio overlap)'],
    },
    avoidPitfalls: [
      'Ping-ponging mechanically back and forth on every line like a tennis match',
      'Cutting away the millisecond the last syllable ends, starving the reaction beat',
      'Cutting between two identical medium shots (causes flat jump-cut fatigue)',
    ],
  },
  {
    id: 'audio-leads-picture-jl-cuts',
    name: 'Audio Leads Picture (J-Cuts & L-Cuts)',
    intents: ['dialogue_drama', 'establishing_atmosphere', 'suspense_thriller', 'flashback_memory', 'montage_transition'],
    murchRuleTier: '3. Rhythm (10%)',
    audiencePsychology:
      'The human auditory cortex processes cues faster than visual scene-change parsing. Letting the next scene’s sound or dialogue enter 0.4–1.5s early pulls the viewer effortlessly across cuts without jarring "slide-show" seams.',
    execution: {
      framingAndScale: 'Enter on a grounded visual detail (hands, footsteps, weather, doorway) before revealing the speaker or wide vista.',
      cameraMotion: 'Maintain continuous kinetic drift across the audio bridge so the edit feels liquid.',
      timingAndRhythm: 'J-cut: bring incoming ambience, footsteps, or voice 0.5–1.5s early. L-cut: carry outgoing voice/reverb 0.5–1.2s into the next visual.',
      audioBridge: 'Keep continuous room/weather ambience running unbroken underneath cuts; never feed full musical score into V2V — mix score in 4-bus post.',
      cutEdgeRule: 'Verify every clip trim against word-level STT (`audit_sequence_dialogue_cuts`) with >= 150ms breath padding.',
    },
    studioHints: {
      cameraPresets: ['wide_establishing', 'medium_two_shot', 'over_the_shoulder'],
      cadence: '2s (classic anime 12fps)',
      preferredTransitions: ['Hard cut bridged by J-cut/L-cut', 'dissolve (0.4–0.8s for time passage)'],
    },
    avoidPitfalls: [
      'Hard-cutting both picture AND background rain/room tone simultaneously on every clip boundary',
      'Trimming video before the spoken line completes (verify with STT Dialogue Cut Guard)',
    ],
  },
  {
    id: 'three-beat-anime-escalation',
    name: 'Three-Beat Escalation (Stillness -> Micro-Tell -> Crash)',
    intents: ['action_fight', 'suspense_thriller', 'emotional_climax'],
    murchRuleTier: '3. Rhythm (10%)',
    audiencePsychology:
      'Constant maximum speed numbs the human nervous system within 6 seconds. Contrasting breathless stillness and tiny tells against sudden kinetic eruption makes a single strike feel ten times faster and heavier.',
    execution: {
      framingAndScale: 'Beat 1: Wide/medium tense standoff -> Beat 2: Extreme close-up micro-tell (twitching fingers, pupil dilate, shifting weight) -> Beat 3: Wide or low-angle explosive launch.',
      cameraMotion: 'Locked stillness (Beat 1–2) exploding into whip-pan, snap-zoom, or low-angle tracking (Beat 3).',
      timingAndRhythm: 'Stretch Beat 1–2 (2.5–4.5s) to coil spring tension, then unleash Beat 3 in 0.4–1.2s staccato bursts.',
      audioBridge: 'Drop ambience or score to near-silence / heartbeat drone right before Beat 3, then detonate full-spectrum impact SFX.',
      cutEdgeRule: 'Cut on the first frame of acceleration (match-on-action), never after the motion has already stalled.',
    },
    studioHints: {
      cameraPresets: ['wide_establishing', 'eye_strip_ecu', 'low_angle_hero', 'whip_pan_rush', 'dutch_impact'],
      cadence: '1s (fluid 24fps)',
      preferredTransitions: ['Hard cut on motion apex', 'impact flash (1–2 frames)'],
      fxMacros: ['impact_flash', 'speed_lines', 'camera_shake'],
    },
    avoidPitfalls: [
      'Running nonstop chaotic cuts with zero buildup or contrast',
      'Leaving 1–2 seconds of static AI stall frames at the end of an action shot',
    ],
  },
  {
    id: 'eye-trace-and-scale-contrast',
    name: 'Eye-Trace Continuity & Scale Contrast',
    intents: ['action_fight', 'dialogue_drama', 'montage_transition'],
    murchRuleTier: '4. Eye-Trace (7%)',
    audiencePsychology:
      'In fast cutting (< 2s per shot), the human eye takes ~250ms to re-acquire a new subject. Placing Shot B’s focal point in the same screen quadrant where Shot A’s eye/weapon/vector ended eliminates viewer fatigue and makes combat effortlessly readable.',
    execution: {
      framingAndScale: 'Alternate scales aggressively: Wide -> Tight -> Medium-Close -> ECU. Never cut Medium -> Medium on the same axis.',
      cameraMotion: 'Match motion vectors across cuts: if a strike sweeps left-to-right in Shot A, continue left-to-right momentum into Shot B.',
      timingAndRhythm: 'Cut 2–3 frames BEFORE an action finishes in Shot A and pick up 2–3 frames BEFORE contact in Shot B (overlap-on-action gives anime weight!).',
      audioBridge: 'Anchor visual impact with a crisp metallic/percussive transient aligned to the exact peak frame (within ±1 frame).',
      cutEdgeRule: 'Preserve consistent screen-left vs. screen-right actor positions across exchanges unless crossing via an overhead/neutral bridge.',
    },
    studioHints: {
      cameraPresets: ['dynamic_tracking', 'low_angle_hero', 'overhead_clash', 'tight_closeup'],
      cadence: '1s (fluid 24fps)',
      preferredTransitions: ['Hard cut on matching motion vector'],
      fxMacros: ['smear_arc', 'impact_flash'],
    },
    avoidPitfalls: [
      'Teleporting characters randomly between screen-left and screen-right across cuts',
      'Cutting between two shots of nearly identical focal length and framing',
    ],
  },
  {
    id: 'anime-ma-negative-space',
    name: 'Anime Ma (間) — Weaponized Breathing Room & Stillness',
    intents: ['establishing_atmosphere', 'emotional_climax', 'flashback_memory', 'dialogue_drama'],
    murchRuleTier: '1. Emotion (51%)',
    audiencePsychology:
      'Human audiences need cognitive space to metabolize grief, awe, or dread. Holding on environmental negative space (rain on stone, swaying power lines, empty sky, a dropped weapon) lets the viewer project their own emotion into the frame.',
    execution: {
      framingAndScale: 'Give environment 60–75% of the frame with the human silhouette small or off-center (rule-of-thirds / negative space).',
      cameraMotion: 'Locked tripod frame or ultra-slow linear drift (pan/tilt <= 2%/s). Zero jitter.',
      timingAndRhythm: 'Hold 3.5–6.5s uninterrupted — long enough to feel deliberate and poetic rather than accidental.',
      audioBridge: 'Let diegetic nature sound (rain, wind, cicadas, distant bell) or solo instrument breathe cleanly with no dialogue clutter.',
      cutEdgeRule: 'Enter and exit gently — use clean stillness, fade-in/out from black, or soft dissolve when transitioning acts.',
    },
    studioHints: {
      cameraPresets: ['wide_establishing', 'high_angle_isolation', 'slow_pan_vista'],
      cadence: '3s (dramatic hold 8fps)',
      preferredTransitions: ['Hard cut into silence', 'fade (1.0–2.0s)', 'dissolve (0.6–1.2s)'],
    },
    avoidPitfalls: [
      'Over-cutting an atmospheric beat before the audience registers the setting and mood',
      'Cramming expository dialogue over a visual moment that already says everything',
    ],
  },
  {
    id: 'spatial-180-geography-anchor',
    name: 'Establish Geography First (180° Axis & Threat Distance)',
    intents: ['action_fight', 'suspense_thriller', 'establishing_atmosphere'],
    murchRuleTier: '6. 3D Space / 180° Axis (4%)',
    audiencePsychology:
      'Suspense and combat stakes depend on the audience knowing how close danger is and whether escape is possible. If the viewer loses spatial geography, fear evaporates into confusion.',
    execution: {
      framingAndScale: 'Open with a clear Master/Two-Shot showing both subjects, obstacles, exits, and distance before punching into close-ups.',
      cameraMotion: 'Keep all cameras on one side of the invisible 180° line connecting the two combatants; use a tracking arc or overhead shot if shifting sides.',
      timingAndRhythm: 'Re-establish the wide geography every 3–5 tight shots whenever actors relocate significantly.',
      audioBridge: 'Pan footsteps, weapon scrapes, and environmental threats subtly left/right matching screen geography.',
      cutEdgeRule: 'Confirm with 3D pre-vis & `set_shot_layer_visibility` that actors do not clip props and spatial distance reads unmistakably.',
    },
    studioHints: {
      cameraPresets: ['wide_establishing', 'medium_two_shot', 'overhead_clash', 'over_the_shoulder'],
      cadence: '2s (classic anime 12fps)',
      preferredTransitions: ['Hard cut'],
    },
    avoidPitfalls: [
      'Starting a fight or ambush directly in disorienting tight close-ups with no spatial anchor',
      'Accidentally flipping eye-lines so two characters appear to look in the same direction instead of at each other',
    ],
  },
  {
    id: 'sakuga-impact-hold-and-hitstop',
    name: 'Sakuga Hit-Stop & Impact Frame Accent',
    intents: ['action_fight', 'emotional_climax'],
    murchRuleTier: '3. Rhythm (10%)',
    audiencePsychology:
      'A brief 2–4 frame freeze ("hit-stop") or 1–2 frame stark high-contrast impact flash tricks the human visual system into perceiving immense kinetic mass and shockwave force.',
    execution: {
      framingAndScale: 'Frame the decisive contact diagonally across the 16:9 frame (power diagonal) with clear silhouette separation.',
      cameraMotion: 'Snap into a brief 6–10px damped camera shake on impact, then hold wide so the aftermath collapse reads clearly.',
      timingAndRhythm: 'Anticipation coil (6–10f) -> ultra-fast smear strike (2–4f) -> hit-stop/impact flash (2–3f) -> follow-through aftermath (24–48f).',
      audioBridge: 'Drop low-end rumble 3 frames before contact, hit metallic crack + sub-bass boom dead-on the impact frame.',
      cutEdgeRule: 'Never cut away during the hit-stop; hold long enough for the audience to see the physical consequence (recoil, drop, knockback).',
    },
    studioHints: {
      cameraPresets: ['dutch_impact', 'low_angle_hero', 'dynamic_tracking', 'overhead_clash'],
      cadence: '1s (fluid 24fps)',
      preferredTransitions: ['1–2 frame high-key impact flash', 'Hard cut to aftermath wide'],
      fxMacros: ['impact_flash', 'camera_shake', 'smear_arc'],
    },
    avoidPitfalls: [
      'Overusing impact flashes on every minor parry (save them for decisive blows only!)',
      'Cutting off the aftermath recoil so the viewer never understands who won the exchange',
    ],
  },
  {
    id: 'subjective-dread-and-withheld-reveal',
    name: 'Subjective Dread & Withheld Threat Framing',
    intents: ['suspense_thriller', 'establishing_atmosphere'],
    murchRuleTier: '2. Story (23%)',
    audiencePsychology:
      'What the audience anticipates in the shadows is always scarier than an over-lit full-body reveal. Restricting the frame to the protagonist’s limited sightline makes the viewer share their vulnerability.',
    execution: {
      framingAndScale: 'Use foreground obstructions (doorframes, pillars, silhouettes), tight telephoto compression, and partial reveals (feet, shadows, eyes) before showing the full threat.',
      cameraMotion: 'Unstable handheld micro-drift or slow creeping push-in that traps the character against the frame edge.',
      timingAndRhythm: 'Stretch quiet anticipation beats (4–7s) with off-screen audio cues; keep the threat reveal brief and brutal.',
      audioBridge: 'Lead with off-screen spatial SFX (distant scrape, wet breath, humming silence) via J-cuts before turning the camera.',
      cutEdgeRule: 'Hold on the protagonist’s realization for a beat before cutting to what they see (eye-line -> object -> horrified reaction).',
    },
    studioHints: {
      cameraPresets: ['over_the_shoulder', 'tight_closeup', 'eye_strip_ecu', 'dutch_impact', 'slow_push_in'],
      cadence: '2s (classic anime 12fps)',
      preferredTransitions: ['Hard cut on sudden sound cue', 'fade'],
    },
    avoidPitfalls: [
      'Showing the monster/antagonist clearly in flat wide bright lighting too early',
      'Breaking tension with overly busy exposition dialogue',
    ],
  },
  {
    id: 'memory-sensory-bridge',
    name: 'Sensory Match-Cut & Memory Transition',
    intents: ['flashback_memory', 'montage_transition', 'emotional_climax'],
    murchRuleTier: '5. 2D Planarity (5%)',
    audiencePsychology:
      'Sudden flashbacks without a sensory anchor feel like a clumsy detour. Bridging present and past through a shared visual shape, light color, or sound makes the memory feel involuntary and deeply human.',
    execution: {
      framingAndScale: 'Match a graphic motif between Shot A and Shot B (e.g., cold raindrop -> warm summer sunlight, gripped hilt -> wooden practice sword).',
      cameraMotion: 'Match gentle motion direction across the dissolve or dip-to-white so the transition feels like blinking into a memory.',
      timingAndRhythm: 'Give the transition 0.45–0.75s of dip-to-white or cross-dissolve, plus a distinct warm/soft color & bloom shift.',
      audioBridge: 'Pre-lap nostalgic acoustic motif (cicadas, koto, childhood voice) 0.6s into the dip-to-white before the past fully appears.',
      cutEdgeRule: 'Always leave clear visual + acoustic contrast between present and past so the audience immediately knows the timeline shifted.',
    },
    studioHints: {
      cameraPresets: ['tight_closeup', 'wide_establishing', 'medium_two_shot'],
      cadence: '2s (classic anime 12fps)',
      preferredTransitions: ['dip_to_white (0.45–0.65s)', 'dissolve (0.6–1.0s)'],
    },
    avoidPitfalls: [
      'Hard-cutting into a flashback with the exact same color grade and lighting as the present',
      'Cutting out of a memory mid-sentence before its emotional thesis lands',
    ],
  },
  {
    id: 'montage-rhythmic-escalation',
    name: 'Rhythmic Montage & Graphic Progression',
    intents: ['montage_transition', 'action_fight'],
    murchRuleTier: '3. Rhythm (10%)',
    audiencePsychology:
      'Human viewers detect rhythmic acceleration subconsciously. Shortening shot lengths progressively (e.g., 3.0s -> 2.2s -> 1.5s -> 0.9s) builds inevitable momentum toward a climax without needing a single word of dialogue.',
    execution: {
      framingAndScale: 'Progress visual energy or proximity across the montage (distant -> closer -> hands/eyes -> decisive action).',
      cameraMotion: 'Keep consistent vector direction (all moving forward/right) so consecutive cuts compound momentum.',
      timingAndRhythm: 'Lock every montage cut to musical downbeats or percussion transients (`detect_audio_beats`).',
      audioBridge: 'Let one continuous musical/percussive bed unify the entire montage; drop music sharply at the final button shot.',
      cutEdgeRule: 'Every shot in a montage must communicate one instantly readable silhouette/idea in under 1.5s.',
    },
    studioHints: {
      cameraPresets: ['dynamic_tracking', 'tight_closeup', 'low_angle_hero', 'wide_establishing'],
      cadence: '1s (fluid 24fps)',
      preferredTransitions: ['Hard cut locked to downbeat', 'wipe (for stylized anime energy)'],
    },
    avoidPitfalls: [
      'Cutting randomly off-beat against a rhythmic score',
      'Packing complex cluttered staging into sub-1-second montage shots',
    ],
  },
];

export const recommendEditingStrategiesInput = z.object({
  intent: editingShotIntentSchema
    .optional()
    .describe(
      'Primary shot intent ("action_fight", "dialogue_drama", "establishing_atmosphere", "emotional_climax", "suspense_thriller", "flashback_memory", "montage_transition"). Auto-inferred from title/description when omitted.'
    ),
  title: z.string().optional().describe('Shot or scene title (used to auto-infer intent when intent is omitted).'),
  description: z
    .string()
    .optional()
    .describe('Brief summary of what happens in the shot/scene and what the audience should feel.'),
  durationSec: z.number().positive().optional().describe('Planned shot duration in seconds.'),
  hasDialogue: z.boolean().optional().describe('Whether spoken dialogue occurs in this shot.'),
  actorCount: z.number().int().min(0).max(20).optional().describe('Number of characters visible in the shot.'),
  maxStrategies: z
    .number()
    .int()
    .min(1)
    .max(5)
    .default(4)
    .describe('How many optimal strategies to return (1 to 5, default 4).'),
});

export function inferShotIntent(opts: {
  intent?: EditingShotIntent;
  title?: string;
  description?: string;
  hasDialogue?: boolean;
  actorCount?: number;
}): EditingShotIntent {
  if (opts.intent) return opts.intent;
  const text = `${opts.title ?? ''} ${opts.description ?? ''}`.toLowerCase();
  if (/(flashback|memory|remember|years ago|childhood|dream|past|summers ago)/.test(text)) {
    return 'flashback_memory';
  }
  if (/(fight|duel|clash|strike|punch|boxing|combat|battle|spar|chase|slash|attack|brawl|breaker)/.test(text)) {
    return 'action_fight';
  }
  if (/(climax|death|dying|finale|sacrifice|fall|goodbye|farewell|tears|crying|final blow|collapse)/.test(text)) {
    return 'emotional_climax';
  }
  if (/(horror|dread|ambush|stalk|shadow|emergency|siren|panic|survival|thriller|tension|hiding|creep)/.test(text)) {
    return 'suspense_thriller';
  }
  if (/(montage|training|travel|passing time|sequence|prep)/.test(text)) {
    return 'montage_transition';
  }
  if (/(establish|arrival|dawn|dusk|sunset|sunrise|city|rain|temple|skyline|wide|intro|opening)/.test(text) && !opts.hasDialogue) {
    return 'establishing_atmosphere';
  }
  if (opts.hasDialogue || (opts.actorCount !== undefined && opts.actorCount >= 2)) {
    return 'dialogue_drama';
  }
  return 'establishing_atmosphere';
}

export interface ShotEditingRecommendation {
  detectedIntent: EditingShotIntent;
  humanAudienceGoal: string;
  recommendedCount: number;
  strategies: EditingStrategy[];
  universalChecks: string[];
}

const AUDIENCE_GOALS: Record<EditingShotIntent, string> = {
  action_fight:
    'Make every exchange readable in space, visceral in physical weight, and rhythmically contrasted between tension and explosion — never a confusing blur.',
  dialogue_drama:
    'Prioritize emotional subtext over mechanical speaker-switching: let the audience feel the reaction, preserve every spoken word cleanly, and bridge cuts with audio.',
  establishing_atmosphere:
    'Immerse the viewer in place, weather, and mood with deliberate breathing room (Ma) before asking them to process exposition.',
  emotional_climax:
    'Maximize emotional resonance (Murch #1 — 51%): hold on the decisive beat and its quiet aftermath so the audience genuinely feels the cost.',
  suspense_thriller:
    'Make the audience share the protagonist’s vulnerability by anchoring threat distance, withholding full reveals, and letting off-screen sound drive dread.',
  flashback_memory:
    'Signal the timeline shift unmistakably through sensory match-cuts, color/light warmth, and pre-lapped nostalgic sound so memory feels involuntary.',
  montage_transition:
    'Build progressive rhythmic momentum locked to audio beats with clear single-idea silhouettes that read in under 1.5 seconds.',
};

/**
 * Selects the 1–5 highest-leverage human-audience video editing & shot-design strategies
 * for a given shot context so an AI director/editor stays cognizant of audience psychology.
 */
export function recommendShotEditingStrategies(
  rawInput: z.input<typeof recommendEditingStrategiesInput>
): ShotEditingRecommendation {
  const input = recommendEditingStrategiesInput.parse(rawInput);
  const detectedIntent = inferShotIntent(input);
  const limit = Math.max(1, Math.min(5, input.maxStrategies ?? 4));

  const scored = VIDEO_EDITING_STRATEGIES.map((strategy, idx) => {
    let score = 0;
    const intentPos = strategy.intents.indexOf(detectedIntent);
    if (intentPos === 0) score += 100;
    else if (intentPos > 0) score += 70 - intentPos * 5;

    // Context-aware boosts
    if (input.hasDialogue) {
      if (strategy.id === 'murch-emotion-and-reaction-first') score += 35;
      if (strategy.id === 'audio-leads-picture-jl-cuts') score += 30;
    }
    if (input.actorCount !== undefined && input.actorCount >= 2) {
      if (strategy.id === 'spatial-180-geography-anchor') score += 22;
      if (strategy.id === 'eye-trace-and-scale-contrast') score += 15;
    }
    if (input.durationSec !== undefined && input.durationSec >= 10) {
      if (strategy.id === 'three-beat-anime-escalation') score += 12;
      if (strategy.id === 'eye-trace-and-scale-contrast') score += 10;
    }
    if (input.durationSec !== undefined && input.durationSec <= 5) {
      if (strategy.id === 'anime-ma-negative-space' && detectedIntent === 'establishing_atmosphere') score += 15;
      if (strategy.id === 'sakuga-impact-hold-and-hitstop' && detectedIntent === 'action_fight') score += 15;
    }

    return { strategy, score, idx };
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  const selected = scored.slice(0, limit).map((s) => s.strategy);

  const universalChecks = [
    'Murch Rule of Six priority: Emotion (51%) > Story (23%) > Rhythm (10%) > Eye-Trace (7%) > 2D Planarity (5%) > 3D Space (4%).',
    'Never cut a spoken line mid-word: keep >= 150ms breath padding and verify trims with `audit_sequence_dialogue_cuts`.',
    'V2V audio discipline: send ONLY clean character voices + 3D pre-vis + visual style refs + shot description into V2V — layer continuous ambience and full musical score in 4-bus editorial post.',
  ];

  return {
    detectedIntent,
    humanAudienceGoal: AUDIENCE_GOALS[detectedIntent],
    recommendedCount: selected.length,
    strategies: selected,
    universalChecks,
  };
}

/**
 * Compact version embedded automatically into `create_shot`, `add_shot_to_scene`, and `create_scene`
 * responses so the agent immediately sees 1–5 tailored strategies without bloating context tokens.
 */
export function compactShotEditingGuidance(
  rawInput: z.input<typeof recommendEditingStrategiesInput>
) {
  const rec = recommendShotEditingStrategies({ maxStrategies: 3, ...rawInput });
  return {
    intent: rec.detectedIntent,
    audienceGoal: rec.humanAudienceGoal,
    strategies: rec.strategies.map((s) => ({
      id: s.id,
      name: s.name,
      murchTier: s.murchRuleTier,
      whyForAudience: s.audiencePsychology,
      framing: s.execution.framingAndScale,
      rhythm: s.execution.timingAndRhythm,
      audioBridge: s.execution.audioBridge,
      cutRule: s.execution.cutEdgeRule,
      avoid: s.avoidPitfalls[0],
    })),
    tip: 'Call recommend_shot_editing_strategies for up to 5 full strategies or get_editing_style_guide for the complete guide.',
  };
}
