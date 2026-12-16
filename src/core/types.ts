export type BoneName =
  | 'hips'
  | 'spine'
  | 'chest'
  | 'neck'
  | 'head'
  | 'leftUpperArm'
  | 'leftLowerArm'
  | 'leftHand'
  | 'rightUpperArm'
  | 'rightLowerArm'
  | 'rightHand'
  | 'leftUpperLeg'
  | 'leftLowerLeg'
  | 'leftFoot'
  | 'rightUpperLeg'
  | 'rightLowerLeg'
  | 'rightFoot';

export const BONE_LIST: { name: BoneName; label: string; group: string }[] = [
  { name: 'hips', label: 'Hips (Root)', group: 'Core' },
  { name: 'spine', label: 'Spine', group: 'Core' },
  { name: 'chest', label: 'Chest', group: 'Core' },
  { name: 'neck', label: 'Neck', group: 'Head' },
  { name: 'head', label: 'Head', group: 'Head' },
  { name: 'leftUpperArm', label: 'L Upper Arm', group: 'Arms' },
  { name: 'leftLowerArm', label: 'L Forearm', group: 'Arms' },
  { name: 'leftHand', label: 'L Wrist / Hand', group: 'Arms' },
  { name: 'rightUpperArm', label: 'R Upper Arm', group: 'Arms' },
  { name: 'rightLowerArm', label: 'R Forearm', group: 'Arms' },
  { name: 'rightHand', label: 'R Wrist / Hand', group: 'Arms' },
  { name: 'leftUpperLeg', label: 'L Thigh', group: 'Legs' },
  { name: 'leftLowerLeg', label: 'L Shin', group: 'Legs' },
  { name: 'leftFoot', label: 'L Ankle / Foot', group: 'Legs' },
  { name: 'rightUpperLeg', label: 'R Thigh', group: 'Legs' },
  { name: 'rightLowerLeg', label: 'R Shin', group: 'Legs' },
  { name: 'rightFoot', label: 'R Ankle / Foot', group: 'Legs' },
];

export type Vec3 = [number, number, number]; // degrees for bone rotations, meters for rootPos

export interface PoseData {
  rootPos: Vec3;
  bones: Record<BoneName, Vec3>;
}

export type ProportionPreset = 'shonen' | 'seinen' | 'shojo' | 'chibi' | 'child';
export type HairProxyStyle = 'spiky' | 'long' | 'ponytail' | 'none';
export type PropId =
  | 'none'
  | 'katana'
  | 'bokken'
  | 'wakizashi'
  | 'odachi'
  | 'saya'
  | 'naginata'
  | 'yari'
  | 'bo_staff'
  | 'kanabo'
  | 'yumi'
  | 'shuriken'
  | 'tessen'
  | 'paper_lantern'
  | 'sake_gourd'
  | 'scroll'
  | 'kasa_hat'
  | 'greatsword'
  | 'longsword'
  | 'scimitar'
  | 'rapier'
  | 'energy_saber'
  | 'dagger'
  | 'kunai'
  | 'pistol'
  | 'revolver'
  | 'smg'
  | 'rifle'
  | 'sniper_rifle'
  | 'shotgun'
  | 'raygun'
  | 'phone'
  | 'flip_phone'
  | 'scanner'
  | 'datapad'
  | 'scouter'
  | 'visor'
  | 'binoculars'
  | 'book'
  | 'umbrella'
  | 'coffee_cup'
  | 'briefcase'
  | 'staff';

export interface CharacterPalette {
  skin: string;
  hair: string;
  outfitPrimary: string;
  outfitSecondary: string;
  accent: string;
}

export interface CharacterConfig {
  id: string;
  name: string;
  proportion: ProportionPreset;
  hairStyle: HairProxyStyle;
  showCloak: boolean;
  showKatana: boolean;
  rightHandProp?: PropId;
  leftHandProp?: PropId;
  palette: CharacterPalette;
  semanticOffset?: number; // shifts semantic mask palette per character
}

/**
 * How a keyframe moves to the NEXT key:
 *  - easeInOut: smooth spline. Velocity stays continuous through in-between keys and only
 *    settles at extremes (auto-clamped Hermite), so chains of keys read as one flowing move.
 *  - easeIn: starts from rest and accelerates into the next key (anticipation into a strike).
 *  - snapOut: leaves fast and settles (follow-through / recoil after contact).
 *  - overshoot: settles past the target and back.
 *  - linear: constant speed.
 *  - hold: stepped, the pose holds and pops on the next key.
 */
export type EasingType = 'linear' | 'snapOut' | 'overshoot' | 'easeInOut' | 'easeIn' | 'hold';
/** smooth: continuous motion at display rate. stepped: drawings held on the fps/cadence grid (anime "on 1s/2s"). */
export type PlaybackMode = 'smooth' | 'stepped';
/** off: no checks. detect: report/mark contacts. resolve: also push bodies apart, out of props and above ground. */
export type CollisionMode = 'off' | 'detect' | 'resolve';
export type AnimeCadence = 1 | 2 | 3 | 4;
export type RenderPassMode = 'guide' | 'flat' | 'mask' | 'depth' | 'edges';
export type AspectRatio = '16:9' | '9:16' | '21:9' | '1:1';
export type SeedanceTier = 'seedance-2.0' | 'seedance-2.0-fast' | 'seedance-2.5-us' | 'seedance-2.5-flash';

export interface Keyframe {
  id: string;
  time: number; // seconds
  label: string;
  easing: EasingType;
  /** Optional per-beat cadence override (1s/2s/3s/4s) in stepped mode; defaults to shot.cadence. */
  cadence?: AnimeCadence;
  pose: PoseData;
}

export interface ActorTrack {
  character: CharacterConfig;
  keyframes: Keyframe[];
}

export type CameraPresetId =
  | 'low_angle_hero'
  | 'eye_strip_ecu'
  | 'dutch_tension'
  | 'cowboy_shot'
  | 'over_the_shoulder'
  | 'god_eye'
  | 'telephoto_duel'
  | 'sakuga_orbit'
  | 'crash_zoom'
  | 'wide_establishing'
  | 'bust_portrait'
  | 'profile_silhouette'
  | 'foot_stomp_low'
  | 'weapon_focus'
  | 'back_hero_reveal'
  | 'worms_eye_tower'
  | 'high_angle_vulnerable'
  | 'fisheye_menace'
  | 'diagonal_slash_tilt'
  | 'dolly_vertigo'
  | 'pull_back_reveal'
  | 'whip_pan_reveal'
  | 'impact_shake'
  | 'tracking_run_side'
  | 'sky_drop_dive';

export type CameraCategory = 'Framing' | 'Angle' | 'Dynamic' | 'Action';

export interface CameraPreset {
  id: CameraPresetId;
  name: string;
  category: CameraCategory;
  lensMm: number;
  dutchDeg: number;
  anchorBone: BoneName;
  description: string;
  promptClause: string;
  isAnimated?: boolean;
}

export interface CameraCut {
  id: string;
  startTime: number;
  endTime: number;
  presetId: CameraPresetId;
  targetActorId: string | 'midpoint';
  actLabel: string;
  /** Optional end preset to smoothly interpolate into from startTime to endTime. */
  endPresetId?: CameraPresetId;
  /** Optional world-space start camera position [x, y, z]. */
  customPos?: Vec3;
  /** Optional world-space start camera look-at target [x, y, z]. */
  customTarget?: Vec3;
  /** Optional world-space end camera position [x, y, z] for dolly/crane/orbit motion. */
  endPos?: Vec3;
  /** Optional world-space end camera look-at target [x, y, z] for pan/tilt/tracking motion. */
  endTarget?: Vec3;
  /** Optional start focal length in 35mm equivalent mm. */
  fovMm?: number;
  /** Optional end focal length in 35mm equivalent mm for animated zoom / vertigo pull. */
  endFovMm?: number;
  /** Optional start Dutch roll in degrees. */
  dutchDeg?: number;
  /** Optional end Dutch roll in degrees. */
  endDutchDeg?: number;
  /** Easing curve for animated camera interpolation (default 'easeInOut'). */
  cameraEasing?: EasingType;
}

export type FxMacroId =
  | 'screenshake_heavy'
  | 'screenshake_micro'
  | 'zoom_punch'
  | 'hitstop_freeze'
  | 'impact_frame'
  | 'slash_flash'
  | 'speed_lines'
  | 'chromatic_hit';

export interface FxMacroInstance {
  id: string;
  macroId: FxMacroId;
  startTime: number;
  duration: number;
  intensity: number; // 0.2..1.5
}

export type StagePropKind =
  | 'pillar'
  | 'wall'
  | 'crate'
  | 'rock'
  | 'tree'
  | 'bamboo'
  | 'lantern'
  | 'torii'
  | 'weapon_rack'
  | 'wooden_fence'
  | 'shrine_bell'
  | 'water_basin'
  | 'platform'
  | 'stairs';

/** A static set piece on the stage (blocking geometry for guide/mask/depth passes). */
export interface StageProp {
  id: string;
  kind: StagePropKind;
  label: string;
  position: Vec3; // meters, base of the prop sits at position[1]
  rotationYDeg: number;
  scale: Vec3; // multiplier on the kind's default size
  color: string; // guide-pass color
}

export type WeatherKind = 'clear' | 'rain' | 'snow' | 'petals' | 'embers' | 'fog';
export type TimeOfDay = 'dawn' | 'day' | 'sunset' | 'night';

/** Lighting, atmosphere and stage look. Drives the viewport and the Seedance prompt. */
export interface EnvironmentSettings {
  presetId: string;
  timeOfDay: TimeOfDay;
  weather: WeatherKind;
  skyColor: string;
  groundColor: string;
  gridVisible: boolean;
  ambientColor: string;
  ambientIntensity: number;
  keyLightColor: string;
  keyLightIntensity: number;
  keyLightAzimuthDeg: number; // 0 = from +Z, 90 = from +X
  keyLightElevationDeg: number; // 0 = horizon, 90 = overhead
  rimLightColor: string;
  rimLightIntensity: number;
  fogColor: string;
  fogDensity: number; // 0 = off, ~0.02 light haze, ~0.08 heavy fog
}

export type PhysicsEventKind = 'debris_burst' | 'projectile' | 'drop_prop' | 'shockwave';
export type PhysicsMaterialKind = 'wood' | 'stone' | 'bamboo' | 'metal' | 'glass' | 'sparks' | 'petals';
export type PhysicsShapeKind = 'splinter' | 'chunk' | 'shard' | 'spark' | 'petal' | 'prop';

/** A deterministic rigid-body kinetic event simulated by cannon-es and scrubbed with the timeline. */
export interface PhysicsEvent {
  id: string;
  kind: PhysicsEventKind;
  label: string;
  startTime: number;
  duration: number;
  material: PhysicsMaterialKind;
  shape: PhysicsShapeKind;
  propId?: PropId;
  origin: Vec3;
  velocity: Vec3;
  spread: number;
  spin: number;
  count: number;
  scale: number;
  gravity: number;
  bounciness: number;
  seed: number;
  color: string;
}

export const SHOT_LAYER_NAMES = ['actors', 'props', 'ground', 'sky', 'grid', 'contacts', 'actorWeapons'] as const;
export type ShotLayerName = (typeof SHOT_LAYER_NAMES)[number];

export interface ShotLayerVisibility {
  hiddenLayers?: ShotLayerName[];
  hiddenActorIds?: string[];
  hiddenPropIds?: string[];
}

export interface ShotState {
  title: string;
  duration: number; // seconds
  fps: number; // e.g., 15fps anime action
  cadence: AnimeCadence;
  aspectRatio: AspectRatio;
  passMode: RenderPassMode;
  /** Toggle real-time 3D cast shadows in the Screening viewport & exported guide pass (default true). */
  shadows?: boolean;
  seedanceTier: SeedanceTier;
  includeDepthPass: boolean;
  includeMaskPass: boolean;
  cameraPresetId: CameraPresetId;
  useAutoCameraCuts: boolean;
  cameraCuts: CameraCut[];
  fxMacros: FxMacroInstance[];
  lockToShotCamera: boolean;
  showGuides: boolean;
  respectAnatomy: boolean;
  playbackMode?: PlaybackMode; // default 'smooth'
  collisionMode?: CollisionMode; // default 'resolve'
  showCollisionContacts?: boolean; // red markers on remaining contacts (guide pass)
  hypeWarp: number; // 0.0 (strict) .. 1.5 (maximum Trigger/Gainax sakuga warp)
  actors: ActorTrack[];
  environmentName: string;
  stylePrompt: string;
  /** The scene and how it should feel, in a few sentences; opens the Seedance prompt after the style. */
  scenePrompt?: string;
  /** What must stay true all through the shot: each character's props (one sword, one scabbard, which hand holds what) and what never changes. Goes into the Seedance prompt. */
  continuityPrompt?: string;
  /** What each camera cut shows, by cut id: who stands where on screen and what each one does. Goes into that cut's beat of the Seedance prompt. */
  cutStaging?: Record<string, string>;
  /** Camera cuts (by id) that send no background picture of their own, because the picture they have does not show what their camera sees. */
  noPlateCuts?: string[];
  environment?: EnvironmentSettings;
  stageProps?: StageProp[];
  physicsEvents?: PhysicsEvent[];
  /** Optional 3D viewport / headless layer visibility state (hidden layers, actors, or stage props). */
  layerVisibility?: ShotLayerVisibility;
}
