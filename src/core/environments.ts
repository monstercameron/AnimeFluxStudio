import { EnvironmentSettings, StageProp, StagePropKind, TimeOfDay, WeatherKind } from './types';

export interface StagePropKindDef {
  kind: StagePropKind;
  name: string;
  description: string;
  defaultColor: string;
}

export const STAGE_PROP_KINDS: StagePropKindDef[] = [
  { kind: 'pillar', name: 'Pillar', description: 'Round column, 0.5m wide, 1m tall at scale 1 (scale Y = height in meters)', defaultColor: '#2b354b' },
  { kind: 'wall', name: 'Wall', description: 'Flat wall section 2m wide x 1m tall x 0.2m deep', defaultColor: '#334155' },
  { kind: 'crate', name: 'Crate', description: 'Wooden crate 0.6m cube', defaultColor: '#6b4f3a' },
  { kind: 'rock', name: 'Rock', description: 'Low boulder about 0.9m wide', defaultColor: '#475569' },
  { kind: 'tree', name: 'Tree', description: 'Trunk with a conical canopy, about 3m tall', defaultColor: '#166534' },
  { kind: 'bamboo', name: 'Bamboo Cluster', description: 'Cluster of five 4m bamboo stalks', defaultColor: '#3f6212' },
  { kind: 'lantern', name: 'Stone Lantern', description: 'Post lantern about 1.2m tall', defaultColor: '#94a3b8' },
  { kind: 'torii', name: 'Torii Gate', description: 'Shrine gate 2.4m wide, 2.8m tall', defaultColor: '#b91c1c' },
  { kind: 'weapon_rack', name: 'Katana Weapon Rack', description: 'Dojo sword stand holding two horizontal katanas (1.1m wide, 0.9m tall)', defaultColor: '#5c3a21' },
  { kind: 'wooden_fence', name: 'Courtyard Bamboo Fence', description: 'Traditional Japanese slatted bamboo fence section (2.4m wide, 1.3m tall)', defaultColor: '#6b5b3e' },
  { kind: 'shrine_bell', name: 'Temple Bell Stand (Bonsho)', description: 'Timber roofed belfry frame with hanging bronze temple bell (1.8m wide, 2.5m tall)', defaultColor: '#4a3728' },
  { kind: 'water_basin', name: 'Stone Water Basin (Tsukubai)', description: 'Carved courtyard stone basin with bamboo water spout (0.8m wide, 0.75m tall)', defaultColor: '#64748b' },
  { kind: 'platform', name: 'Platform', description: 'Raised deck 2m x 2m x 0.3m', defaultColor: '#3b2f2a' },
  { kind: 'stairs', name: 'Stairs', description: 'Four steps rising 0.6m over 1.2m depth, 1.6m wide', defaultColor: '#57534e' },
];

export function getStagePropKindDef(kind: StagePropKind): StagePropKindDef {
  return STAGE_PROP_KINDS.find((k) => k.kind === kind) ?? STAGE_PROP_KINDS[0];
}

export interface EnvironmentPreset {
  id: string;
  name: string;
  environmentName: string;
  description: string;
  settings: EnvironmentSettings;
  stageProps: StageProp[];
}

function prop(
  id: string,
  kind: StagePropKind,
  position: [number, number, number],
  opts: { scale?: [number, number, number]; rotationYDeg?: number; color?: string; label?: string } = {}
): StageProp {
  return {
    id,
    kind,
    label: opts.label ?? getStagePropKindDef(kind).name,
    position,
    rotationYDeg: opts.rotationYDeg ?? 0,
    scale: opts.scale ?? [1, 1, 1],
    color: opts.color ?? getStagePropKindDef(kind).defaultColor,
  };
}

const COURTYARD_PILLARS: StageProp[] = [
  prop('pillar-nw', 'pillar', [-4.2, 0, -5.0], { scale: [1, 4.4, 1] }),
  prop('pillar-ne', 'pillar', [4.2, 0, -5.0], { scale: [1, 4.4, 1] }),
  prop('pillar-sw', 'pillar', [-4.2, 0, 5.0], { scale: [1, 4.4, 1] }),
  prop('pillar-se', 'pillar', [4.2, 0, 5.0], { scale: [1, 4.4, 1] }),
  prop('pillar-w', 'pillar', [-6.0, 0, 0.0], { scale: [1, 3.2, 1] }),
  prop('pillar-e', 'pillar', [6.0, 0, 0.0], { scale: [1, 3.2, 1] }),
];

const MOONLIT_SETTINGS: EnvironmentSettings = {
  presetId: 'moonlit_courtyard',
  timeOfDay: 'night',
  weather: 'clear',
  skyColor: '#101521',
  groundColor: '#1e2536',
  gridVisible: true,
  ambientColor: '#c7d8ff',
  ambientIntensity: 0.6,
  keyLightColor: '#e0f2fe',
  keyLightIntensity: 1.55,
  keyLightAzimuthDeg: 51,
  keyLightElevationDeg: 51,
  rimLightColor: '#f43f5e',
  rimLightIntensity: 0.75,
  fogColor: '#101521',
  fogDensity: 0,
};

export const ENVIRONMENT_PRESETS: EnvironmentPreset[] = [
  {
    id: 'moonlit_courtyard',
    name: 'Moonlit Courtyard',
    environmentName: 'Moonlit Stone Courtyard',
    description: 'Cool moonlight, crimson rim light, six stone pillars. The original Anime Bones stage.',
    settings: MOONLIT_SETTINGS,
    stageProps: COURTYARD_PILLARS,
  },
  {
    id: 'moonlit_bamboo_courtyard',
    name: 'Moonlit Bamboo Courtyard (Rain)',
    environmentName: 'Moonlit Bamboo Courtyard in Pouring Rain',
    description: 'The samurai duel stage: pillared courtyard ringed by bamboo, stone lanterns, light rain haze.',
    settings: {
      ...MOONLIT_SETTINGS,
      presetId: 'moonlit_bamboo_courtyard',
      weather: 'rain',
      skyColor: '#0c111c',
      groundColor: '#1b2232',
      gridVisible: false,
      keyLightAzimuthDeg: 60,
      keyLightElevationDeg: 48,
      fogColor: '#0f1522',
      fogDensity: 0.035,
    },
    stageProps: [
      ...COURTYARD_PILLARS,
      prop('bamboo-n1', 'bamboo', [-2.2, 0, -7.2]),
      prop('bamboo-n2', 'bamboo', [1.4, 0, -7.6], { rotationYDeg: 40 }),
      prop('bamboo-n3', 'bamboo', [3.6, 0, -7.0], { rotationYDeg: 80 }),
      prop('bamboo-s1', 'bamboo', [-3.0, 0, 7.4], { rotationYDeg: 15 }),
      prop('bamboo-s2', 'bamboo', [0.8, 0, 7.8], { rotationYDeg: 65 }),
      prop('bamboo-w1', 'bamboo', [-7.6, 0, -2.6], { rotationYDeg: 25 }),
      prop('bamboo-e1', 'bamboo', [7.6, 0, 2.4], { rotationYDeg: 50 }),
      prop('lantern-w', 'lantern', [-3.1, 0, 0.6], { rotationYDeg: 90 }),
      prop('lantern-e', 'lantern', [3.1, 0, -0.6], { rotationYDeg: -90 }),
      prop('rock-1', 'rock', [-2.6, 0, 3.4], { scale: [1.2, 0.8, 1] }),
    ],
  },
  {
    id: 'sunset_rooftop',
    name: 'Sunset Rooftop',
    environmentName: 'City Rooftop at Golden-Hour Sunset',
    description: 'Warm low sun, long shadows, crates and parapet walls, magenta sky.',
    settings: {
      presetId: 'sunset_rooftop',
      timeOfDay: 'sunset',
      weather: 'clear',
      skyColor: '#f59e6b',
      groundColor: '#6b4a3f',
      gridVisible: false,
      ambientColor: '#ffd6b0',
      ambientIntensity: 0.55,
      keyLightColor: '#ffb067',
      keyLightIntensity: 1.9,
      keyLightAzimuthDeg: -70,
      keyLightElevationDeg: 14,
      rimLightColor: '#c026d3',
      rimLightIntensity: 0.6,
      fogColor: '#f0a37a',
      fogDensity: 0.012,
    },
    stageProps: [
      prop('parapet-n', 'wall', [0, 0, -6], { scale: [5, 1, 1], color: '#7c5b4f' }),
      prop('parapet-w', 'wall', [-6, 0, 0], { scale: [5, 1, 1], rotationYDeg: 90, color: '#7c5b4f' }),
      prop('crate-1', 'crate', [3.2, 0, -2.4]),
      prop('crate-2', 'crate', [3.8, 0, -2.0], { rotationYDeg: 25 }),
      prop('crate-3', 'crate', [3.4, 0.6, -2.2], { rotationYDeg: 10 }),
      prop('vent-platform', 'platform', [-3.4, 0, 3.0], { scale: [1, 1.5, 0.8], color: '#52525b' }),
    ],
  },
  {
    id: 'snowy_shrine',
    name: 'Snowy Mountain Shrine',
    environmentName: 'Snow-Covered Mountain Shrine at Dawn',
    description: 'Pale dawn light, falling snow, red torii gate, stone lanterns, stairs.',
    settings: {
      presetId: 'snowy_shrine',
      timeOfDay: 'dawn',
      weather: 'snow',
      skyColor: '#cbd5e1',
      groundColor: '#e2e8f0',
      gridVisible: false,
      ambientColor: '#e0e7ff',
      ambientIntensity: 0.8,
      keyLightColor: '#fde68a',
      keyLightIntensity: 1.2,
      keyLightAzimuthDeg: 120,
      keyLightElevationDeg: 22,
      rimLightColor: '#93c5fd',
      rimLightIntensity: 0.5,
      fogColor: '#e2e8f0',
      fogDensity: 0.03,
    },
    stageProps: [
      prop('torii', 'torii', [0, 0, -4.5]),
      prop('stairs', 'stairs', [0, 0, -6.4], { rotationYDeg: 180 }),
      prop('lantern-l', 'lantern', [-1.8, 0, -3.2]),
      prop('lantern-r', 'lantern', [1.8, 0, -3.2]),
      prop('tree-1', 'tree', [-5.2, 0, -1.5], { color: '#14532d' }),
      prop('tree-2', 'tree', [5.4, 0, 1.0], { scale: [1.2, 1.3, 1.2], color: '#14532d' }),
      prop('rock-1', 'rock', [3.0, 0, 3.6]),
    ],
  },
  {
    id: 'neon_alley_night',
    name: 'Neon Alley (Rain)',
    environmentName: 'Rain-Slick Neon Back Alley at Night',
    description: 'Narrow alley, cyan key and magenta rim neon, wet ground, crates.',
    settings: {
      presetId: 'neon_alley_night',
      timeOfDay: 'night',
      weather: 'rain',
      skyColor: '#0b0b1a',
      groundColor: '#1a1a2e',
      gridVisible: false,
      ambientColor: '#6366f1',
      ambientIntensity: 0.45,
      keyLightColor: '#22d3ee',
      keyLightIntensity: 1.5,
      keyLightAzimuthDeg: 90,
      keyLightElevationDeg: 35,
      rimLightColor: '#f472b6',
      rimLightIntensity: 1.1,
      fogColor: '#1e1b4b',
      fogDensity: 0.045,
    },
    stageProps: [
      prop('wall-w', 'wall', [-2.6, 0, 0], { scale: [6, 4, 1], rotationYDeg: 90, color: '#27272a' }),
      prop('wall-e', 'wall', [2.6, 0, 0], { scale: [6, 4, 1], rotationYDeg: 90, color: '#27272a' }),
      prop('crate-1', 'crate', [-1.9, 0, 3.2]),
      prop('crate-2', 'crate', [-1.8, 0.6, 3.4], { rotationYDeg: 20 }),
      prop('crate-3', 'crate', [1.9, 0, -3.6], { rotationYDeg: 35 }),
    ],
  },
  {
    id: 'sunlit_dojo',
    name: 'Sunlit Dojo',
    environmentName: 'Wooden Dojo Hall in Afternoon Sun',
    description: 'Bright interior, warm wood floor, wall panels and support pillars.',
    settings: {
      presetId: 'sunlit_dojo',
      timeOfDay: 'day',
      weather: 'clear',
      skyColor: '#f5e6c8',
      groundColor: '#a16207',
      gridVisible: false,
      ambientColor: '#fff7ed',
      ambientIntensity: 0.9,
      keyLightColor: '#fffbeb',
      keyLightIntensity: 1.4,
      keyLightAzimuthDeg: 30,
      keyLightElevationDeg: 55,
      rimLightColor: '#fcd34d',
      rimLightIntensity: 0.4,
      fogColor: '#f5e6c8',
      fogDensity: 0,
    },
    stageProps: [
      prop('wall-n', 'wall', [0, 0, -5], { scale: [5, 3, 1], color: '#d6c3a1' }),
      prop('wall-w', 'wall', [-5, 0, 0], { scale: [5, 3, 1], rotationYDeg: 90, color: '#d6c3a1' }),
      prop('wall-e', 'wall', [5, 0, 0], { scale: [5, 3, 1], rotationYDeg: 90, color: '#d6c3a1' }),
      prop('post-1', 'pillar', [-4.6, 0, -4.6], { scale: [0.8, 3, 0.8], color: '#78350f' }),
      prop('post-2', 'pillar', [4.6, 0, -4.6], { scale: [0.8, 3, 0.8], color: '#78350f' }),
    ],
  },
];

export const DEFAULT_ENVIRONMENT_PRESET_ID = 'moonlit_courtyard';

export function getEnvironmentPreset(id: string): EnvironmentPreset | undefined {
  return ENVIRONMENT_PRESETS.find((p) => p.id === id);
}

/** Deep copies so callers can mutate freely. */
export function cloneEnvironment(settings: EnvironmentSettings): EnvironmentSettings {
  return { ...settings };
}

export function cloneStageProps(props: StageProp[]): StageProp[] {
  return props.map((p) => ({
    ...p,
    position: [p.position[0], p.position[1], p.position[2]],
    scale: [p.scale[0], p.scale[1], p.scale[2]],
  }));
}

export function defaultEnvironment(): { environment: EnvironmentSettings; stageProps: StageProp[] } {
  const preset = getEnvironmentPreset(DEFAULT_ENVIRONMENT_PRESET_ID)!;
  return { environment: cloneEnvironment(preset.settings), stageProps: cloneStageProps(preset.stageProps) };
}

/** Environment for a shot, falling back to the default stage for older shots that have none. */
export function resolveEnvironment(shot: { environment?: EnvironmentSettings; stageProps?: StageProp[] }): {
  environment: EnvironmentSettings;
  stageProps: StageProp[];
} {
  const fallback = shot.environment && shot.stageProps ? null : defaultEnvironment();
  return {
    environment: shot.environment ?? fallback!.environment,
    stageProps: shot.stageProps ?? fallback!.stageProps,
  };
}

const WEATHER_PHRASES: Record<WeatherKind, string> = {
  clear: 'clear air',
  rain: 'pouring rain and wet reflective ground',
  snow: 'drifting snowfall',
  petals: 'drifting cherry-blossom petals',
  embers: 'floating embers and ash',
  fog: 'thick rolling fog',
};

const TIME_PHRASES: Record<TimeOfDay, string> = {
  dawn: 'pale dawn light',
  day: 'bright daylight',
  sunset: 'warm golden-hour sunset light',
  night: 'cool moonlit night lighting',
};

/** Short natural-language description for prompts. */
export function describeEnvironment(env: EnvironmentSettings): string {
  return `${TIME_PHRASES[env.timeOfDay]}, ${WEATHER_PHRASES[env.weather]}`;
}
