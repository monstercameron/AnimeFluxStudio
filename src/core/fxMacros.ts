import { FxMacroId, FxMacroInstance } from './types';

export interface FxMacroDef {
  id: FxMacroId;
  name: string;
  shortName: string;
  category: 'Camera' | 'Timing' | 'Visual';
  defaultDuration: number;
  color: string;
  description: string;
  promptCue: string;
}

export const FX_MACRO_LIBRARY: FxMacroDef[] = [
  {
    id: 'screenshake_heavy',
    name: 'Heavy Screenshake',
    shortName: 'Shake',
    category: 'Camera',
    defaultDuration: 0.45,
    color: '#f43f5e',
    description: 'Violent damped 3D camera trauma (X/Y/Roll) on heavy clashes',
    promptCue: 'visceral heavy camera shake on impact',
  },
  {
    id: 'screenshake_micro',
    name: 'Tension Tremble',
    shortName: 'Tremble',
    category: 'Camera',
    defaultDuration: 1.0,
    color: '#fb923c',
    description: 'High-frequency micro-tremor for blade locks and aura charge',
    promptCue: 'high-tension micro camera tremor vibrating with energy',
  },
  {
    id: 'zoom_punch',
    name: 'Impact Zoom Punch',
    shortName: 'ZoomPunch',
    category: 'Camera',
    defaultDuration: 0.35,
    color: '#38bdf8',
    description: 'Snappy FOV punch-in and elastic recoil on strike contact',
    promptCue: 'snappy impact zoom punch-in',
  },
  {
    id: 'hitstop_freeze',
    name: 'Hitstop Freeze',
    shortName: 'Hitstop',
    category: 'Timing',
    defaultDuration: 0.3,
    color: '#a855f7',
    description: 'Freezes fighters mid-contact for dramatic anime impact weight',
    promptCue: 'dramatic anime hitstop freeze-frame on contact',
  },
  {
    id: 'impact_frame',
    name: 'Sakuga Impact Frame',
    shortName: 'ImpactFrm',
    category: 'Visual',
    defaultDuration: 0.2,
    color: '#f8fafc',
    description: 'Stark high-contrast inverted B&W flash frames (Bones/Trigger style)',
    promptCue: 'stark black-and-white sakuga impact flash frames',
  },
  {
    id: 'slash_flash',
    name: 'Diagonal Slash Flash',
    shortName: 'SlashFX',
    category: 'Visual',
    defaultDuration: 0.28,
    color: '#ec4899',
    description: 'Razor-sharp glowing diagonal sword arc tearing across the frame',
    promptCue: 'blinding diagonal katana slash arc with sparks',
  },
  {
    id: 'speed_lines',
    name: 'Manga Speed Lines',
    shortName: 'SpeedLines',
    category: 'Visual',
    defaultDuration: 1.4,
    color: '#22d3ee',
    description: 'Radial anime concentration / speed lines framing high-velocity dashes',
    promptCue: 'intense radial anime speed lines streaking past the edges',
  },
  {
    id: 'chromatic_hit',
    name: 'Chromatic Shockwave',
    shortName: 'Chroma',
    category: 'Visual',
    defaultDuration: 0.4,
    color: '#818cf8',
    description: 'RGB split shockwave + dark vignette pulse on knockback',
    promptCue: 'kinetic chromatic aberration shockwave ripple',
  },
];

export function getFxMacroDef(id: FxMacroId): FxMacroDef {
  return FX_MACRO_LIBRARY.find((m) => m.id === id) ?? FX_MACRO_LIBRARY[0];
}

export interface EvaluatedFxState {
  shakeOffset: [number, number]; // world meters
  shakeRollDeg: number;
  zoomPunchFovDelta: number; // negative = zoom in
  hitstopTimeOverride: number | null; // pose time while a hitstop freezes / catches up (see hitstopPoseTime)
  impactFrameStrength: number; // 0..1
  slashFlashProgress: number; // 0 = inactive, >0..1 = active
  speedLinesStrength: number; // 0..1
  chromaticStrength: number; // 0..1
  activeLabels: string[];
}

/**
 * Animation time while hitstops play: the pose freezes on the contact frame for the hitstop,
 * then runs slightly fast for a short catch-up window so it rejoins the timeline without the
 * pop a plain skip would cause. Returns null when no hitstop affects `timeSec`.
 */
export function hitstopPoseTime(macros: FxMacroInstance[], timeSec: number): number | null {
  for (const m of macros) {
    if (m.macroId !== 'hitstop_freeze') continue;
    const s = m.startTime;
    const d = Math.max(0, m.duration);
    if (timeSec < s) continue;
    if (timeSec <= s + d) return s;
    const catchUp = Math.max(0.2, d * 2);
    if (timeSec < s + d + catchUp) return s + ((timeSec - s - d) * (d + catchUp)) / catchUp;
  }
  return null;
}

export function evaluateFxMacrosAtTime(
  macros: FxMacroInstance[],
  timeSec: number
): EvaluatedFxState {
  const out: EvaluatedFxState = {
    shakeOffset: [0, 0],
    shakeRollDeg: 0,
    zoomPunchFovDelta: 0,
    hitstopTimeOverride: null,
    impactFrameStrength: 0,
    slashFlashProgress: 0,
    speedLinesStrength: 0,
    chromaticStrength: 0,
    activeLabels: [],
  };

  out.hitstopTimeOverride = hitstopPoseTime(macros, timeSec);

  for (const m of macros) {
    if (timeSec < m.startTime || timeSec > m.startTime + m.duration) continue;
    const localT = (timeSec - m.startTime) / Math.max(0.001, m.duration); // 0..1
    const decay = Math.pow(1 - localT, 1.8);
    const amp = m.intensity;
    const def = getFxMacroDef(m.macroId);
    out.activeLabels.push(def.shortName);

    switch (m.macroId) {
      case 'screenshake_heavy': {
        out.shakeOffset[0] += Math.sin(timeSec * 92) * 0.22 * decay * amp;
        out.shakeOffset[1] += Math.cos(timeSec * 114) * 0.16 * decay * amp;
        out.shakeRollDeg += Math.sin(timeSec * 77) * 6.5 * decay * amp;
        break;
      }
      case 'screenshake_micro': {
        out.shakeOffset[0] += Math.sin(timeSec * 150) * 0.045 * amp;
        out.shakeOffset[1] += Math.cos(timeSec * 173) * 0.035 * amp;
        out.shakeRollDeg += Math.sin(timeSec * 130) * 1.4 * amp;
        break;
      }
      case 'zoom_punch': {
        const pulse = Math.sin(localT * Math.PI);
        out.zoomPunchFovDelta -= 14 * pulse * amp;
        break;
      }
      case 'hitstop_freeze': {
        out.zoomPunchFovDelta -= 4 * amp;
        break;
      }
      case 'impact_frame': {
        // Strobe sharply on first 65% of macro
        out.impactFrameStrength = Math.max(out.impactFrameStrength, localT < 0.65 ? amp : amp * 0.35);
        break;
      }
      case 'slash_flash': {
        out.slashFlashProgress = Math.max(out.slashFlashProgress, localT);
        break;
      }
      case 'speed_lines': {
        const env = Math.sin(Math.min(1, localT * 4) * (Math.PI / 2)) * Math.min(1, (1 - localT) * 4);
        out.speedLinesStrength = Math.max(out.speedLinesStrength, env * amp);
        break;
      }
      case 'chromatic_hit': {
        out.chromaticStrength = Math.max(out.chromaticStrength, decay * amp);
        break;
      }
    }
  }

  return out;
}
