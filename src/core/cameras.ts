import * as THREE from 'three';
import { BoneName, CameraPreset, CameraPresetId } from './types';

export const ANIME_CAMERA_STOCKPILE: CameraPreset[] = [
  // --- DYNAMIC & ACTION (SAKUGA MOVES) ---
  {
    id: 'sakuga_orbit',
    name: 'Sakuga Orbit',
    category: 'Action',
    lensMm: 32,
    dutchDeg: 8,
    anchorBone: 'chest',
    description: 'Dynamic 32mm action arc sweeping around the character',
    promptClause: 'dynamic 32mm sakuga camera orbiting rapidly around the subject with kinetic parallax',
    isAnimated: true,
  },
  {
    id: 'crash_zoom',
    name: 'Crash Zoom Push',
    category: 'Action',
    lensMm: 28,
    dutchDeg: -4,
    anchorBone: 'head',
    description: 'Fast anime push-in from 24mm wide to 72mm tight on impact',
    promptClause: 'high-energy anime crash zoom pushing rapidly from medium wide into intense close-up',
    isAnimated: true,
  },
  {
    id: 'impact_shake',
    name: 'Impact Shake',
    category: 'Action',
    lensMm: 32,
    dutchDeg: -5,
    anchorBone: 'chest',
    description: 'Heavy damped handheld trauma shake timed to the action peak',
    promptClause: 'kinetic 32mm handheld action shot with visceral impact camera shake on climax',
    isAnimated: true,
  },
  {
    id: 'tracking_run_side',
    name: 'Side Sprint Track',
    category: 'Action',
    lensMm: 40,
    dutchDeg: 4,
    anchorBone: 'chest',
    description: 'Parallel side-on tracking camera pacing a forward dash',
    promptClause: 'fast 40mm lateral tracking shot racing alongside the character with speed-line parallax',
    isAnimated: true,
  },
  {
    id: 'sky_drop_dive',
    name: 'Sky-Drop Plunge',
    category: 'Action',
    lensMm: 24,
    dutchDeg: -10,
    anchorBone: 'chest',
    description: 'Sweeping high-to-low vertical crane plunge following a leap/slash',
    promptClause: 'sweeping 24mm vertical crane plunge diving from overhead into a low-angle climax',
    isAnimated: true,
  },
  {
    id: 'dolly_vertigo',
    name: 'Dolly Vertigo',
    category: 'Dynamic',
    lensMm: 45,
    dutchDeg: 0,
    anchorBone: 'head',
    description: 'Simultaneous dolly-out + zoom-in for anime shock / realization',
    promptClause: 'dramatic anime dolly-zoom vertigo effect warping background perspective behind the character',
    isAnimated: true,
  },
  {
    id: 'pull_back_reveal',
    name: 'Pull-Back Reveal',
    category: 'Dynamic',
    lensMm: 35,
    dutchDeg: 0,
    anchorBone: 'hips',
    description: 'Slow eased dolly back and up from the group to a high wide that shows the whole place: a closing beat',
    promptClause: 'slow steady 35mm camera pull-back, dollying away and rising from the characters to a high wide shot that reveals the whole setting',
    isAnimated: true,
  },
  {
    id: 'whip_pan_reveal',
    name: 'Whip Pan Reveal',
    category: 'Dynamic',
    lensMm: 35,
    dutchDeg: 3,
    anchorBone: 'chest',
    description: 'High-speed horizontal whip pan snapping onto the character',
    promptClause: 'snappy 35mm whip pan snapping rapidly onto the subject with kinetic motion blur',
    isAnimated: true,
  },

  // --- ANGLES (DRAMATIC PERSPECTIVE) ---
  {
    id: 'low_angle_hero',
    name: 'Low-Angle Hero',
    category: 'Angle',
    lensMm: 24,
    dutchDeg: -6,
    anchorBone: 'chest',
    description: '24mm wide hero low-angle looking up for monumental scale',
    promptClause: 'dramatic low-angle 24mm wide hero shot looking up with subtle -6 degree tilt',
  },
  {
    id: 'worms_eye_tower',
    name: "Worm's-Eye Tower",
    category: 'Angle',
    lensMm: 18,
    dutchDeg: 0,
    anchorBone: 'hips',
    description: 'Ultra-wide 18mm ground-skimming upward shot for extreme foreshortening',
    promptClause: 'extreme 18mm ground-level worm-eye upward shot with exaggerated anime foreshortening',
  },
  {
    id: 'dutch_tension',
    name: 'Dutch Tension',
    category: 'Angle',
    lensMm: 35,
    dutchDeg: 15,
    anchorBone: 'chest',
    description: '35mm medium close-up with 15° Dutch roll for unease/combat',
    promptClause: 'tense 35mm medium shot with pronounced 15 degree Dutch angle roll',
  },
  {
    id: 'diagonal_slash_tilt',
    name: 'Diagonal Slash Tilt',
    category: 'Angle',
    lensMm: 28,
    dutchDeg: -24,
    anchorBone: 'chest',
    description: 'Steep -24° tilted combat angle aligned with diagonal sword arcs',
    promptClause: 'aggressive 28mm combat shot with steep -24 degree diagonal Dutch tilt',
  },
  {
    id: 'fisheye_menace',
    name: 'Anime Fisheye ECU',
    category: 'Angle',
    lensMm: 15,
    dutchDeg: 5,
    anchorBone: 'head',
    description: 'Ultra-wide 15mm close to face — iconic unhinged/power-up anime lens',
    promptClause: 'ultra-wide 15mm fisheye close-up right in front of the face with dramatic anime lens distortion',
  },
  {
    id: 'high_angle_vulnerable',
    name: 'High-Angle Isolation',
    category: 'Angle',
    lensMm: 35,
    dutchDeg: 0,
    anchorBone: 'chest',
    description: 'Elevated 45° downward shot emphasizing isolation or aftermath',
    promptClause: 'elevated 35mm high-angle shot looking down at the character in the expanse below',
  },
  {
    id: 'god_eye',
    name: 'God-Eye Top-Down',
    category: 'Angle',
    lensMm: 28,
    dutchDeg: 0,
    anchorBone: 'hips',
    description: '28mm overhead bird-eye framing looking straight down',
    promptClause: 'striking 28mm overhead god-eye top-down shot looking straight down at the action',
  },

  // --- FRAMING (CLASSIC ANIME COMPOSITIONS) ---
  {
    id: 'eye_strip_ecu',
    name: 'Eye-Strip ECU',
    category: 'Framing',
    lensMm: 85,
    dutchDeg: 0,
    anchorBone: 'head',
    description: '85mm telephoto extreme close-up locked to eyes/face',
    promptClause: '85mm telephoto extreme close-up tightly framing the character eyes and fierce expression',
  },
  {
    id: 'bust_portrait',
    name: 'Bust Dialogue',
    category: 'Framing',
    lensMm: 50,
    dutchDeg: 0,
    anchorBone: 'head',
    description: 'Clean 50mm anime dialogue/reaction bust framing',
    promptClause: 'clean 50mm anime bust portrait framing head and shoulders with balanced headroom',
  },
  {
    id: 'profile_silhouette',
    name: 'Side Profile 90°',
    category: 'Framing',
    lensMm: 85,
    dutchDeg: 0,
    anchorBone: 'head',
    description: 'Crisp 90° side-profile shot (classic Eva/Bebop contemplative beat)',
    promptClause: 'crisp 85mm 90-degree side profile shot highlighting character silhouette and wind-swept hair',
  },
  {
    id: 'cowboy_shot',
    name: 'Cowboy Standoff',
    category: 'Framing',
    lensMm: 40,
    dutchDeg: 0,
    anchorBone: 'hips',
    description: '40mm mid-thigh up framing ideal for weapon draw standoffs',
    promptClause: 'classic 40mm anime cowboy shot framed from mid-thigh up for a tense standoff',
  },
  {
    id: 'weapon_focus',
    name: 'Blade / Hand Focus',
    category: 'Framing',
    lensMm: 65,
    dutchDeg: -8,
    anchorBone: 'rightLowerArm',
    description: 'Tight 65mm insert shot anchored on weapon hand / katana hilt',
    promptClause: 'tight 65mm insert close-up locked on the weapon hand and gleaming katana blade',
  },
  {
    id: 'foot_stomp_low',
    name: 'Boot Stomp ECU',
    category: 'Framing',
    lensMm: 35,
    dutchDeg: -4,
    anchorBone: 'leftLowerLeg',
    description: 'Floor-level close-up on boots bracing before an explosive dash',
    promptClause: 'floor-level 35mm close-up on boots planting firmly against the ground before impact',
  },
  {
    id: 'over_the_shoulder',
    name: 'Over-the-Shoulder',
    category: 'Framing',
    lensMm: 50,
    dutchDeg: 2,
    anchorBone: 'head',
    description: '50mm behind-shoulder perspective looking past the character',
    promptClause: '50mm over-the-shoulder perspective looking past the character silhouette into the scene',
  },
  {
    id: 'back_hero_reveal',
    name: 'Back-View Horizon',
    category: 'Framing',
    lensMm: 28,
    dutchDeg: 0,
    anchorBone: 'chest',
    description: 'Behind-the-back heroic silhouette facing the stage horizon',
    promptClause: 'cinematic 28mm rear silhouette shot behind the character facing out toward the horizon',
  },
  {
    id: 'telephoto_duel',
    name: 'Telephoto Compression',
    category: 'Framing',
    lensMm: 100,
    dutchDeg: 0,
    anchorBone: 'chest',
    description: '100mm long lens flattening background into dramatic anime layers',
    promptClause: '100mm telephoto compressed side-angle anime shot with shallow depth of field',
  },
  {
    id: 'wide_establishing',
    name: 'Wide Establishing',
    category: 'Framing',
    lensMm: 22,
    dutchDeg: 0,
    anchorBone: 'hips',
    description: '22mm architectural wide framing showing full body and stage',
    promptClause: 'sweeping 22mm wide establishing shot grounding the character within the full environment',
  },
];

export function getCameraPreset(id: CameraPresetId): CameraPreset {
  return ANIME_CAMERA_STOCKPILE.find((c) => c.id === id) ?? ANIME_CAMERA_STOCKPILE[0];
}

// Convert 35mm full-frame focal length (mm) to vertical FOV (degrees)
export function lensMmToFovDeg(lensMm: number): number {
  const sensorHeightMm = 24;
  return (2 * Math.atan(sensorHeightMm / (2 * lensMm)) * 180) / Math.PI;
}

export interface EvaluatedCameraTransform {
  position: THREE.Vector3;
  target: THREE.Vector3;
  fovDeg: number;
  rollDeg: number;
  effectiveLensMm: number;
}

const WORLD_UP = new THREE.Vector3(0, 1, 0);

export function evaluateAnimeCamera(
  presetId: CameraPresetId,
  boneWorldPositions: Record<BoneName, THREE.Vector3>,
  normalizedTime: number, // 0..1 across shot
  facingDeg = 0 // subject facing: offsets are authored for a subject facing +Z and rotated by this yaw
): EvaluatedCameraTransform {
  const preset = getCameraPreset(presetId);
  const anchor = (boneWorldPositions[preset.anchorBone] ?? new THREE.Vector3(0, 1.1, 0)).clone();
  const t = Math.max(0, Math.min(1, normalizedTime));

  const offset = new THREE.Vector3(0.4, 0.2, 2.8);
  // Target offset relative to the anchor, in the subject's frame (rotated with `offset`).
  const target = new THREE.Vector3();
  let lensMm = preset.lensMm;
  let rollDeg = preset.dutchDeg;

  switch (presetId) {
    // Dynamic & Action
    case 'sakuga_orbit': {
      const angle = -0.75 + t * 2.1;
      const radius = 2.65 - Math.sin(t * Math.PI) * 0.45;
      offset.set(Math.sin(angle) * radius, -0.15 + Math.sin(t * Math.PI) * 0.35, Math.cos(angle) * radius);
      rollDeg = preset.dutchDeg * Math.sin(t * Math.PI * 1.2);
      break;
    }
    case 'crash_zoom': {
      const punch = 1 - Math.pow(1 - t, 3);
      lensMm = 24 + punch * 48;
      offset.set(0.35 * (1 - punch * 0.6), -0.12 + punch * 0.1, 2.9 - punch * 1.15);
      target.y += 0.08;
      break;
    }
    case 'impact_shake': {
      // Heavy damped trauma peaking around t=0.55..0.75
      const burst = Math.exp(-Math.pow((t - 0.62) / 0.14, 2));
      const sx = Math.sin(t * 78) * 0.16 * burst;
      const sy = Math.cos(t * 93) * 0.12 * burst;
      offset.set(0.55 + sx, -0.2 + sy, 2.25 - burst * 0.25);
      rollDeg = preset.dutchDeg + Math.sin(t * 64) * 7 * burst;
      break;
    }
    case 'tracking_run_side': {
      offset.set(2.85, 0.05, 0.35 - t * 0.2);
      target.y += 0.05;
      break;
    }
    case 'sky_drop_dive': {
      const ease = 1 - Math.pow(1 - t, 2.4);
      offset.set(0.8 - ease * 0.35, 3.1 - ease * 3.55, 1.55 + ease * 0.75);
      rollDeg = -14 + ease * 8;
      break;
    }
    case 'dolly_vertigo': {
      // Dolly out while zooming in so subject stays roughly constant size as BG warps
      const p = Math.sin(t * Math.PI * 0.5);
      lensMm = 24 + p * 56; // 24mm -> 80mm
      const dist = 1.25 * (lensMm / 24);
      offset.set(0.1, 0.02, dist);
      target.y += 0.05;
      break;
    }
    case 'pull_back_reveal': {
      // Smooth both ways (no snap at either end): a held, unhurried leaving
      const e = t * t * (3 - 2 * t);
      offset.set(0.55 + e * 0.9, 0.55 + e * 2.9, 2.7 + e * 6.3);
      target.y += 0.2 - e * 0.35;
      break;
    }
    case 'whip_pan_reveal': {
      const snap = Math.min(1, t * 2.6);
      const ease = 1 - Math.pow(1 - snap, 4);
      const yawOffset = (1 - ease) * 3.2;
      offset.set(0.45, 0.08, 2.35);
      target.x -= yawOffset;
      rollDeg = (1 - ease) * 14 + preset.dutchDeg;
      break;
    }

    // Angles
    case 'low_angle_hero':
      offset.set(0.65, -0.58, 2.15);
      target.y += 0.18;
      break;
    case 'worms_eye_tower':
      offset.set(0.25, -0.82, 1.45);
      target.y += 0.45;
      break;
    case 'dutch_tension':
      offset.set(-0.85, 0.12, 2.15);
      target.x += 0.12;
      break;
    case 'diagonal_slash_tilt':
      offset.set(0.95, -0.25, 2.1);
      target.y += 0.05;
      break;
    case 'fisheye_menace':
      offset.set(0.08, 0.04, 0.62);
      target.y += 0.04;
      break;
    case 'high_angle_vulnerable':
      offset.set(1.35, 1.85, 2.15);
      target.y -= 0.15;
      break;
    case 'god_eye':
      offset.set(0.05, 3.35, 0.25);
      target.set(0, 0, 0);
      break;

    // Framing
    case 'eye_strip_ecu':
      offset.set(0.06, 0.04, 1.32);
      target.y += 0.05;
      break;
    case 'bust_portrait':
      offset.set(0.22, 0.02, 1.55);
      target.y -= 0.05;
      break;
    case 'profile_silhouette':
      offset.set(1.85, 0.05, 0.05);
      target.y += 0.02;
      break;
    case 'cowboy_shot':
      offset.set(0.42, 0.08, 2.55);
      target.y += 0.25;
      break;
    case 'weapon_focus':
      offset.set(-0.65, -0.05, 1.15);
      break;
    case 'foot_stomp_low':
      offset.set(0.55, -0.18, 1.05);
      target.y -= 0.22;
      break;
    case 'over_the_shoulder':
      offset.set(-0.62, 0.14, -1.35);
      target.set(0.35, -0.05, 2.2);
      break;
    case 'back_hero_reveal':
      offset.set(-0.35, 0.05, -2.35);
      target.set(0.1, 0.15, 1.5);
      break;
    case 'telephoto_duel':
      offset.set(4.8, 0.15, 2.2);
      target.y += 0.08;
      break;
    case 'wide_establishing':
      offset.set(1.6, 0.55, 4.4);
      target.y += 0.15;
      break;
  }

  if (facingDeg !== 0) {
    const yaw = (facingDeg * Math.PI) / 180;
    offset.applyAxisAngle(WORLD_UP, yaw);
    target.applyAxisAngle(WORLD_UP, yaw);
  }

  return {
    position: anchor.clone().add(offset),
    target: anchor.clone().add(target),
    fovDeg: lensMmToFovDeg(lensMm),
    rollDeg,
    effectiveLensMm: Math.round(lensMm),
  };
}
