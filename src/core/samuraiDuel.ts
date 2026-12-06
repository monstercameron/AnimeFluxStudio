import { cloneEnvironment, cloneStageProps, getEnvironmentPreset } from './environments';
import { getPresetPose } from './poses';
import {
  ActorTrack,
  BoneName,
  CameraCut,
  CameraPresetId,
  EasingType,
  FxMacroId,
  FxMacroInstance,
  Keyframe,
  PoseData,
  ShotState,
  Vec3,
} from './types';

/*
 * TWIN SAMURAI DUEL — 60s directed at a 15fps "drawn on ones" cadence.
 *
 * Timing grammar used throughout (1 frame = 1/15 s ≈ 67ms):
 *   - Every key sits exactly on the 15fps frame grid (see `at()`), so poses change on drawings.
 *   - Anticipation: a coil pose that accelerates into the strike ('easeIn'); contacts recoil out ('snapOut').
 *   - Strikes travel in 1–3 frames; contact poses hold, with hitstop FX freezing the frame.
 *   - Follow-through overshoots, then settles ('overshoot' / 'snapOut').
 *   - Moving holds: long beats drift a few degrees ('easeInOut') so nothing reads as a statue,
 *     except deliberate dead-still freezes before and after the final cut.
 *   - Reactions land one frame after the hit that causes them.
 * Each easing describes the move from that key to the next one.
 */

const FPS = 15;

/** Seconds (+ extra frames) snapped onto the 15fps drawing grid. */
function at(sec: number, frames = 0): number {
  return Math.round(sec * FPS + frames) / FPS;
}

type BoneDelta = Partial<Record<BoneName, Vec3>>;

/** Preset pose staged at `pos` (preset vertical bob kept), turned by `yawDeg`, plus additive bone deltas. */
function stagedPose(presetId: string, pos: Vec3, yawDeg: number, delta?: BoneDelta): PoseData {
  const p = getPresetPose(presetId);
  p.rootPos = [pos[0], pos[1] + p.rootPos[1], pos[2]];
  p.bones.hips[1] += yawDeg;
  if (delta) {
    for (const [bone, d] of Object.entries(delta) as [BoneName, Vec3][]) {
      const cur = p.bones[bone];
      p.bones[bone] = [cur[0] + d[0], cur[1] + d[1], cur[2] + d[2]];
    }
  }
  return p;
}

const STEP_LEFT: BoneDelta = { leftUpperLeg: [-24, 0, 0], leftLowerLeg: [34, 0, 0], rightUpperLeg: [10, 0, 0] };
const STEP_RIGHT: BoneDelta = { rightUpperLeg: [-24, 0, 0], rightLowerLeg: [34, 0, 0], leftUpperLeg: [10, 0, 0] };

function mergeDelta(a?: BoneDelta, b?: BoneDelta): BoneDelta | undefined {
  if (!a) return b;
  if (!b) return a;
  const out: BoneDelta = { ...a };
  for (const [bone, d] of Object.entries(b) as [BoneName, Vec3][]) {
    const cur = out[bone] ?? [0, 0, 0];
    out[bone] = [cur[0] + d[0], cur[1] + d[1], cur[2] + d[2]];
  }
  return out;
}

/** Keyframe track builder for one actor. `baseYaw` is the actor's facing (0 = +Z). */
class Track {
  readonly keyframes: Keyframe[] = [];
  private n = 0;

  constructor(private prefix: string, private baseYaw: number) {}

  key(
    time: number,
    label: string,
    easing: EasingType,
    preset: string,
    pos: Vec3,
    yaw = 0,
    delta?: BoneDelta
  ): this {
    this.n += 1;
    this.keyframes.push({
      id: `${this.prefix}-kf-${this.n}`,
      time: at(time),
      label,
      easing,
      pose: stagedPose(preset, pos, this.baseYaw + yaw, delta),
    });
    return this;
  }

  /** Deliberate stepping walk: alternating lifted-leg keys with a small vertical bob. */
  walk(
    start: number,
    from: Vec3,
    to: Vec3,
    steps: number,
    framesPerStep: number,
    preset: string,
    yawFrom: number,
    yawTo: number,
    label: string,
    delta?: BoneDelta
  ): this {
    for (let i = 0; i < steps; i++) {
      const t = (i + 0.5) / steps;
      const pos: Vec3 = [
        from[0] + (to[0] - from[0]) * t,
        from[1] + (to[1] - from[1]) * t + 0.015,
        from[2] + (to[2] - from[2]) * t,
      ];
      const yaw = yawFrom + (yawTo - yawFrom) * t;
      this.key(
        at(start, i * framesPerStep),
        `${label} — step ${i + 1}`,
        'easeInOut',
        preset,
        pos,
        yaw,
        mergeDelta(delta, i % 2 === 0 ? STEP_LEFT : STEP_RIGHT)
      );
    }
    return this.key(at(start, steps * framesPerStep), `${label} — planted`, 'easeInOut', preset, to, yawTo, delta);
  }

  build(): Keyframe[] {
    const sorted = [...this.keyframes].sort((a, b) => a.time - b.time);
    for (let i = 1; i < sorted.length; i++) {
      if (Math.abs(sorted[i].time - sorted[i - 1].time) < 1e-6) {
        throw new Error(`Duplicate keyframe time ${sorted[i].time}s on ${this.prefix}: "${sorted[i].label}"`);
      }
    }
    return sorted;
  }
}

// Recurring additive tweaks
const BREATH_IN: BoneDelta = { spine: [-2, 0, 0], chest: [-3, 0, 0], head: [-3, 0, 0] };
const COIL_DEEP: BoneDelta = { hips: [6, 0, 0], spine: [5, 0, 0], leftUpperLeg: [-8, 0, 0], leftLowerLeg: [10, 0, 0] };
const OVERHEAD_DOWN: BoneDelta = {
  leftUpperArm: [88, 0, 0],
  rightUpperArm: [88, 0, 0],
  spine: [22, 0, 0],
  chest: [20, 0, 0],
};
const SLASH_FOLLOW: BoneDelta = { rightUpperArm: [40, 0, 0], spine: [6, 0, 0], chest: [6, 0, 0] };
const CHIBURI_WINDUP: BoneDelta = { rightUpperArm: [-50, 0, 0] };
const CHIBURI_FLICK: BoneDelta = { rightUpperArm: [30, 0, -20], rightLowerArm: [40, 0, 0] };

// Contact frames shared by choreography, FX and camera cuts
const C_FIRST_CLASH = at(9.4);
const C_SHOVE = at(14.0);
const C_CUT1 = at(20.0, 8);
const C_CUT2 = at(21.2);
const C_CUT3 = at(21.2, 8);
const C_RIPOSTE = at(22.6);
const C_KICK = at(25.2);
const C_OVERHEAD = at(27.6);
const C_THROW = at(29.0);
const C_LAUNCH = at(32.0);
const C_SKY_CLASH = at(34.0);
const C_LANDING = at(35.2);
const C_FINAL_CUT = at(53.0, 2);

function buildKuro(): Keyframe[] {
  const k = new Track('kuro', 0); // starts at -Z, faces +Z toward Shiro

  // ACT 1 · Rain Standoff (0–9s): stillness, breathing, a slow sink into iai
  k.key(0, 'Rain Standoff', 'easeInOut', 'wind_gaze_sky', [0, 0, -2.4])
    .key(1.8, 'Breath In', 'easeInOut', 'wind_gaze_sky', [0, 0.01, -2.4], 0, BREATH_IN)
    .key(3.2, 'Breath Out', 'snapOut', 'wind_gaze_sky', [0, 0, -2.4])
    .key(at(3.2, 3), 'Eyes Lock On', 'easeInOut', 'wind_gaze_sky', [0, 0, -2.4], 0, {
      neck: [16, 0, 0],
      head: [24, 0, 0],
    })
    .key(4.6, 'Hand to Hilt', 'easeInOut', 'ready_stance', [0, 0, -2.36])
    .key(6.0, 'Sink into Iai', 'easeInOut', 'sword_draw', [0, 0, -2.32])
    .key(7.6, 'Hilt Tension', 'easeInOut', 'sword_draw', [0, -0.04, -2.3], 0, { rightLowerArm: [-6, 0, 0], chest: [3, 0, 0] })
    .key(8.6, 'Coil', 'easeIn', 'sword_draw', [0, -0.08, -2.3], -4, COIL_DEEP);

  // ACT 2 · First Clash & Blade Lock (9–20s)
  k.key(9.0, 'Explosive Push-Off', 'linear', 'dash_lean', [0, -0.04, -1.95])
    .key(at(9.0, 4), 'Closing Dash', 'snapOut', 'dash_lean', [0, -0.06, -1.0])
    .key(C_FIRST_CLASH, 'First Slash — Contact', 'snapOut', 'midair_slash', [-0.05, -0.24, -0.72])
    .key(at(9.4, 5), 'Follow-Through', 'snapOut', 'midair_slash', [-0.08, -0.3, -0.64], 0, SLASH_FOLLOW)
    .key(10.2, 'Blade Lock Brace', 'easeInOut', 'guard_parry', [-0.08, 0, -0.52], 8)
    .key(12.0, 'Lock — Press Forward', 'easeInOut', 'guard_parry', [-0.06, -0.05, -0.44], 10, {
      spine: [8, 0, 0],
      chest: [6, 0, 0],
      leftUpperLeg: [-10, 0, 0],
      leftLowerLeg: [10, 0, 0],
    })
    .key(13.6, 'Lock — Strain', 'easeIn', 'guard_parry', [-0.05, -0.07, -0.4], 12, {
      spine: [10, 0, 0],
      chest: [8, 0, 0],
      head: [-6, 0, 0],
      leftUpperLeg: [-12, 0, 0],
      leftLowerLeg: [12, 0, 0],
    })
    .key(C_SHOVE, 'Break-Lock Hilt Shove', 'snapOut', 'uppercut_punch', [0.02, 0, -0.32], 14)
    .key(at(14.0, 4), 'Shove Follow-Through', 'easeInOut', 'uppercut_punch', [0.02, 0.02, -0.28], 14, { chest: [-6, 0, 0] })
    .key(15.0, 'Reset Guard', 'snapOut', 'ready_stance', [-0.1, 0, -0.62], 6)
    .walk(15.4, [-0.1, 0, -0.62], [-0.95, 0, -1.0], 5, 9, 'ready_stance', 6, 44, 'Circle Left')
    .key(19.2, 'Lower Stance', 'easeIn', 'sword_draw', [-1.0, -0.02, -1.02], 44);

  // ACT 3 · High-Speed Exchange (20–32s): three-cut flurry, riposte, counter kick, overhead block
  k.key(20.0, 'Flank Sprint', 'linear', 'sprint_naruto', [-0.75, -0.02, -0.78], 34)
    .key(at(20.0, 5), 'Wind-Up 1', 'easeIn', 'overhead_cleave', [-0.12, 0, -0.42], 12)
    .key(C_CUT1, 'Cleave — Contact 1', 'snapOut', 'overhead_cleave', [-0.08, -0.06, -0.32], 10, OVERHEAD_DOWN)
    .key(at(20.0, 11), 'Recover', 'easeInOut', 'ready_stance', [-0.1, -0.03, -0.4], 10)
    .key(21.0, 'Wind-Up 2', 'easeIn', 'sword_draw', [-0.08, 0, -0.38], 10)
    .key(C_CUT2, 'Horizontal Cut — Contact 2', 'snapOut', 'midair_slash', [-0.06, -0.38, -0.3], 8)
    .key(at(21.2, 3), 'Re-Chamber', 'easeIn', 'overhead_cleave', [-0.06, 0, -0.34], 8)
    .key(C_CUT3, 'Downward Cut — Contact 3', 'easeInOut', 'overhead_cleave', [-0.05, -0.08, -0.28], 6, OVERHEAD_DOWN)
    .key(22.3, 'Overextended', 'easeIn', 'overhead_cleave', [-0.05, -0.1, -0.26], 6, {
      ...OVERHEAD_DOWN,
      spine: [26, 0, 0],
      chest: [24, 0, 0],
    })
    .key(at(22.6, 1), 'Riposte Lands — Knocked Back', 'snapOut', 'recoil_hit', [-0.1, 0, -0.75], 8)
    .key(at(22.6, 5), 'Skid', 'overshoot', 'slide_brake', [-0.12, 0, -1.25], 12)
    .key(23.4, 'Glare', 'easeInOut', 'ready_stance', [-0.12, 0, -1.3], 4, { head: [8, 0, 0] })
    .key(24.6, 'Coil for Kick', 'easeIn', 'ready_stance', [-0.1, -0.08, -1.2], 4, {
      hips: [10, 0, 0],
      leftUpperLeg: [-20, 0, 0],
      leftLowerLeg: [30, 0, 0],
    })
    .key(25.0, 'Leaping Approach', 'snapOut', 'leap_launch', [-0.05, 0.05, -0.6], 0)
    .key(C_KICK, 'Counter High Kick — Contact', 'snapOut', 'high_kick', [0, 0.1, -0.35], 10)
    .key(at(25.2, 4), 'Kick Follow-Through', 'snapOut', 'high_kick', [0, 0.02, -0.3], 10, { rightUpperLeg: [20, 0, 0] })
    .key(25.8, 'Land in Guard', 'easeInOut', 'ready_stance', [0, 0, -0.45], 0)
    .key(27.0, 'Read the Overhead', 'easeInOut', 'guard_parry', [0, -0.02, -0.5])
    .key(27.4, 'Brace', 'easeIn', 'guard_parry', [0, -0.08, -0.48], 0, { spine: [6, 0, 0] })
    .key(C_OVERHEAD, 'Cross-Guard Block — Contact', 'easeInOut', 'guard_parry', [0, -0.15, -0.55], 0, {
      spine: [-6, 0, 0],
      head: [8, 0, 0],
      leftUpperLeg: [-12, 0, 0],
      leftLowerLeg: [22, 0, 0],
      rightLowerLeg: [18, 0, 0],
    })
    .key(28.6, 'Buckling', 'easeIn', 'guard_parry', [0, -0.2, -0.58], 0, {
      spine: [-8, 0, 0],
      head: [10, 0, 0],
      leftUpperLeg: [-16, 0, 0],
      leftLowerLeg: [30, 0, 0],
      rightLowerLeg: [24, 0, 0],
    })
    .key(C_THROW, 'Throw Off the Blade', 'snapOut', 'uppercut_punch', [0, 0, -0.45], 6)
    .key(at(29.0, 4), 'Backstep', 'overshoot', 'slide_brake', [0, 0, -1.1], 8)
    .key(29.8, 'Settle', 'easeInOut', 'ready_stance', [0, 0, -1.2])
    .key(30.8, 'Coil for Sky Leap', 'easeInOut', 'hero_landing', [0.05, 0, -1.0])
    .key(31.6, 'Deepest Coil', 'easeIn', 'hero_landing', [0.05, -0.04, -0.98], 0, { spine: [6, 0, 0] });

  // ACT 4 · Aerial Exchange (32–40s): launch, hang at the apex, sky clash, crater landing
  k.key(C_LAUNCH, 'Skyward Launch', 'snapOut', 'leap_launch', [0.05, 0.1, -0.85])
    .key(at(32.0, 5), 'Rising', 'easeInOut', 'leap_launch', [0, 1.0, -0.7], 0, { leftUpperLeg: [30, 0, 0], leftLowerLeg: [-30, 0, 0] })
    .key(32.8, 'Aerial Tuck Flip', 'easeInOut', 'wall_kick_flip', [-0.1, 1.2, -0.55], 20)
    .key(33.6, 'Apex — Blade Cocked', 'easeIn', 'sword_draw', [-0.05, 1.95, -0.5], 10)
    .key(at(33.6, 3), 'Dive', 'linear', 'dash_lean', [-0.02, 1.75, -0.38], 6)
    .key(C_SKY_CLASH, 'Sky Clash — Contact', 'snapOut', 'midair_slash', [0, 1.1, -0.38], 8)
    .key(at(34.0, 7), 'Blown Apart', 'snapOut', 'recoil_hit', [-0.05, 1.45, -1.0], 8)
    .key(at(34.0, 12), 'Falling', 'linear', 'recoil_hit', [-0.1, 0.9, -1.4], 8, { spine: [10, 0, 0] })
    .key(C_LANDING, 'Crater Landing — Impact', 'snapOut', 'hero_landing', [-0.15, 0, -1.7], 6)
    .key(at(35.2, 4), 'Shockwave Settle', 'easeInOut', 'hero_landing', [-0.15, -0.04, -1.7], 6, { spine: [6, 0, 0], head: [8, 0, 0] })
    .key(36.8, 'Breathing Hard', 'snapOut', 'hero_landing', [-0.15, -0.02, -1.7], 6, { spine: [2, 0, 0] })
    .key(37.4, 'Rise from Dust', 'easeInOut', 'ready_stance', [-0.15, 0, -1.75], 4)
    .key(38.4, 'Chiburi — Wind-Up', 'easeIn', 'ready_stance', [-0.12, 0, -1.78], 2, CHIBURI_WINDUP)
    .key(at(38.4, 2), 'Chiburi — Flick Blade Clean', 'easeInOut', 'ready_stance', [-0.1, 0, -1.8], 0, CHIBURI_FLICK)
    .key(39.2, 'Eyes on Rival', 'easeInOut', 'ready_stance', [-0.1, 0, -1.8]);

  // ACT 5 · Final Standoff (40–53s): back to the marks, aura, the long silence
  k.walk(39.6, [-0.1, 0, -1.8], [0, 0, -2.35], 4, 8, 'ready_stance', 0, 0, 'Back to the Mark')
    .key(43.0, 'Stillness', 'snapOut', 'ready_stance', [0, 0, -2.35], 0, BREATH_IN)
    .key(at(43.0, 3), 'Crimson Aura Surge', 'easeInOut', 'power_charge', [0, 0, -2.35])
    .key(44.8, 'Aura Peak', 'easeInOut', 'power_charge', [0, 0.02, -2.35], 0, { chest: [-4, 0, 0], head: [-6, 0, 0] })
    .key(46.0, 'Exhale — Calm Returns', 'easeInOut', 'ready_stance', [0, 0, -2.35])
    .key(47.2, 'Final Iai Stance', 'easeInOut', 'sword_draw', [0, -0.02, -2.35])
    .key(49.6, 'Breath', 'easeInOut', 'sword_draw', [0, -0.04, -2.35], 0, { chest: [-2, 0, 0] })
    .key(51.4, 'Zero-Sound Hold', 'easeIn', 'sword_draw', [0, -0.07, -2.33], -4, { hips: [4, 0, 0], spine: [3, 0, 0] });

  // ACT 6 · Decisive Cross-Cut & Aftermath (53–60s)
  k.key(53.0, 'Lightning Step', 'linear', 'dash_lean', [0, -0.06, -1.2])
    .key(C_FINAL_CUT, 'Cross-Slash — Pass Through', 'linear', 'midair_slash', [0.18, -0.32, 0.4], -10)
    .key(at(53.0, 4), 'Past-Target Slide', 'snapOut', 'slide_brake', [0.25, 0, 1.9])
    .key(at(53.0, 8), 'Slide Stop — Frozen', 'snapOut', 'slide_brake', [0.25, -0.02, 2.25])
    .key(55.4, 'Frozen — Release', 'snapOut', 'slide_brake', [0.25, -0.02, 2.25])
    .key(at(55.4, 6), 'Straighten', 'easeInOut', 'ready_stance', [0.25, 0, 2.3])
    .key(56.4, 'Chiburi — Wind-Up', 'easeIn', 'ready_stance', [0.25, 0, 2.3], 0, CHIBURI_WINDUP)
    .key(at(56.4, 2), 'Chiburi — Flick', 'easeInOut', 'ready_stance', [0.25, 0, 2.3], 0, CHIBURI_FLICK)
    .key(57.4, 'Slow Sheathe', 'easeInOut', 'sword_draw', [0.25, 0.12, 2.32])
    .key(58.6, 'Click — Sheathed', 'snapOut', 'wind_gaze_sky', [0.25, 0, 2.35])
    .key(at(58.6, 4), 'Stand Tall in the Rain', 'easeInOut', 'wind_gaze_sky', [0.25, 0, 2.35], 0, { head: [10, 0, 0] })
    .key(60.0, 'Final Ronin Silhouette', 'hold', 'wind_gaze_sky', [0.25, 0.01, 2.35], 0, { head: [6, 0, 0], ...BREATH_IN });

  return k.build();
}

function buildShiro(): Keyframe[] {
  const s = new Track('shiro', 180); // starts at +Z, faces -Z toward Kuro

  // ACT 1 · Rain Standoff
  s.key(0, 'Calm Rival Stance', 'easeInOut', 'arms_crossed_cool', [0, 0, 2.4])
    .key(2.2, 'Rain Drips', 'snapOut', 'arms_crossed_cool', [0, -0.01, 2.4], 0, { head: [6, 0, 0] })
    .key(2.6, 'Uncross — Thumb on Tsuba', 'easeInOut', 'ready_stance', [0, 0, 2.38])
    .key(3.8, 'Weight Shift', 'easeInOut', 'ready_stance', [0.05, -0.02, 2.36], -6, { spine: [0, 4, 0] })
    .key(5.4, 'Mirror Iai Stance', 'easeInOut', 'sword_draw', [0, 0, 2.3])
    .key(7.2, 'Breath Release', 'easeInOut', 'sword_draw', [0, -0.03, 2.28], 0, { chest: [-3, 0, 0], head: [-3, 0, 0] })
    .key(8.6, 'Coil', 'easeIn', 'sword_draw', [0, -0.08, 2.3], 4, COIL_DEEP);

  // ACT 2 · First Clash & Blade Lock
  s.key(9.0, 'Counter Dash', 'linear', 'dash_lean', [0, -0.04, 1.95])
    .key(at(9.0, 4), 'Closing Dash', 'snapOut', 'dash_lean', [0, -0.06, 1.0])
    .key(C_FIRST_CLASH, 'Deflecting Parry — Contact', 'snapOut', 'guard_parry', [0.05, 0, 0.72])
    .key(at(9.4, 5), 'Parry Skid', 'snapOut', 'guard_parry', [0.08, -0.02, 0.84], 0, { spine: [-6, 0, 0], chest: [-6, 0, 0] })
    .key(10.2, 'Blade Lock Press', 'easeInOut', 'guard_parry', [0.08, 0, 0.56], 8)
    .key(12.0, 'Lock — Giving Ground', 'easeInOut', 'guard_parry', [0.08, -0.04, 0.6], 10, { spine: [-4, 0, 0], rightUpperLeg: [8, 0, 0] })
    .key(13.6, 'Lock — Strain', 'easeIn', 'guard_parry', [0.08, -0.06, 0.62], 10, { spine: [-6, 0, 0], head: [-6, 0, 0] })
    .key(at(14.0, 1), 'Shoved Back', 'snapOut', 'recoil_hit', [0.1, 0, 1.1])
    .key(at(14.0, 5), 'Skid Brake', 'overshoot', 'slide_brake', [0.15, 0, 1.6], 18)
    .key(15.0, 'Skid Recovery', 'easeInOut', 'slide_brake', [0.15, 0, 1.7], 18)
    .key(15.4, 'Rise to Guard', 'easeInOut', 'ready_stance', [0.15, 0, 1.6], 10)
    .walk(16.0, [0.15, 0, 1.6], [0.95, 0, 1.0], 4, 9, 'ready_stance', 10, 44, 'Circle Right')
    .key(19.2, 'Set Feet', 'easeIn', 'ready_stance', [1.0, -0.05, 0.98], 44, { hips: [6, 0, 0], leftUpperLeg: [-10, 0, 0], leftLowerLeg: [14, 0, 0] });

  // ACT 3 · High-Speed Exchange
  s.key(20.0, 'Pivot Intercept', 'snapOut', 'ready_stance', [0.45, 0, 0.7], 30)
    .key(at(20.0, 4), 'Guard Up', 'easeIn', 'guard_parry', [0.08, 0, 0.56], 12)
    .key(C_CUT1, 'Parry 1 — Contact', 'snapOut', 'guard_parry', [0.08, -0.03, 0.6], 10, { chest: [-6, 0, 0], head: [-4, 0, 0] })
    .key(at(20.0, 11), 'Absorb', 'snapOut', 'guard_parry', [0.07, 0, 0.58], 10)
    .key(21.0, 'Read Horizontal', 'easeIn', 'guard_parry', [0.07, -0.04, 0.58], 8, { hips: [0, -14, 0] })
    .key(C_CUT2, 'Parry 2 — Contact', 'snapOut', 'guard_parry', [0.07, -0.06, 0.62], 8, { hips: [0, -20, 0], chest: [-6, -10, 0] })
    .key(at(21.2, 3), 'Shift Weight', 'easeIn', 'guard_parry', [0.06, -0.04, 0.58], 6)
    .key(C_CUT3, 'Parry 3 — Turn the Blade', 'easeInOut', 'guard_parry', [0.06, -0.08, 0.56], 6, { chest: [-8, 0, 0], head: [-6, 0, 0] })
    .key(22.2, 'Slip Inside', 'easeIn', 'sword_draw', [0.05, -0.02, 0.45], 6)
    .key(C_RIPOSTE, 'Riposte Slash — Contact', 'snapOut', 'midair_slash', [0.05, -0.38, 0.3], 4)
    .key(at(22.6, 5), 'Follow-Through', 'snapOut', 'midair_slash', [0.05, -0.4, 0.26], 4, SLASH_FOLLOW)
    .key(23.4, 'Reset Guard', 'easeInOut', 'ready_stance', [0.05, 0, 0.55])
    .key(24.6, 'Advance', 'easeIn', 'ready_stance', [0.05, -0.02, 0.36], 0, { hips: [0, -8, 0] })
    .key(at(25.2, 1), 'Kicked — Knockback', 'snapOut', 'recoil_hit', [0.1, 0.06, 0.85], -4)
    .key(at(25.2, 5), 'Tumble Skid', 'overshoot', 'slide_brake', [0.15, 0, 1.5], 10)
    .key(26.0, 'Recover', 'easeInOut', 'ready_stance', [0.15, -0.03, 1.5], 0, { head: [10, 0, 0], spine: [10, 0, 0] })
    .key(26.8, 'Charge', 'linear', 'dash_lean', [0.1, -0.04, 1.3])
    .key(27.2, 'Overhead Wind-Up', 'easeIn', 'overhead_cleave', [0.05, 0.08, 0.75])
    .key(C_OVERHEAD, 'Relentless Overhead — Contact', 'easeInOut', 'overhead_cleave', [0.05, -0.05, 0.5], 0, {
      leftUpperArm: [80, 0, 0],
      rightUpperArm: [80, 0, 0],
      spine: [20, 0, 0],
      chest: [18, 0, 0],
    })
    .key(28.6, 'Bear Down', 'easeIn', 'overhead_cleave', [0.05, -0.08, 0.46], 0, {
      leftUpperArm: [84, 0, 0],
      rightUpperArm: [84, 0, 0],
      spine: [26, 0, 0],
      chest: [22, 0, 0],
    })
    .key(at(29.0, 1), 'Thrown Off Balance', 'snapOut', 'shock_step_back', [0.1, 0, 0.85], 12)
    .key(at(29.0, 5), 'Stumble', 'overshoot', 'slide_brake', [0.12, 0, 1.2], 8)
    .key(29.8, 'Regain Footing', 'easeInOut', 'ready_stance', [0.1, 0, 1.2])
    .key(30.8, 'Spring Crouch', 'easeInOut', 'hero_landing', [0.1, 0, 1.0])
    .key(31.6, 'Deepest Coil', 'easeIn', 'hero_landing', [0.1, -0.04, 0.98], 0, { spine: [6, 0, 0] });

  // ACT 4 · Aerial Exchange
  s.key(C_LAUNCH, 'Mirror Sky Leap', 'snapOut', 'leap_launch', [0.1, 0.1, 0.85])
    .key(at(32.0, 5), 'Rising', 'easeInOut', 'leap_launch', [0.1, 1.0, 0.7], 0, { leftUpperLeg: [30, 0, 0], leftLowerLeg: [-30, 0, 0] })
    .key(32.8, 'Inverted Sky Flip', 'easeInOut', 'wall_kick_flip', [0.2, 1.22, 0.55], -20)
    .key(33.6, 'Apex — Blade Cocked', 'easeIn', 'sword_draw', [0.1, 1.95, 0.5], -8)
    .key(at(33.6, 3), 'Dive', 'linear', 'dash_lean', [0.05, 1.75, 0.4], -4)
    .key(C_SKY_CLASH, 'Sky Clash — Contact', 'snapOut', 'midair_slash', [0.05, 1.1, 0.38], 8)
    .key(at(34.0, 7), 'Blown Apart', 'snapOut', 'recoil_hit', [0.1, 1.45, 1.0], 8)
    .key(at(34.0, 12), 'Falling', 'linear', 'recoil_hit', [0.15, 0.9, 1.4], 8, { spine: [10, 0, 0] })
    .key(C_LANDING, 'Shockwave Landing — Impact', 'snapOut', 'hero_landing', [0.2, 0, 1.7], 10)
    .key(at(35.2, 4), 'Shockwave Settle', 'easeInOut', 'hero_landing', [0.2, -0.04, 1.7], 10, { spine: [8, 0, 0], head: [10, 0, 0] })
    .key(37.6, 'Slow to Rise', 'snapOut', 'hero_landing', [0.2, -0.02, 1.7], 10, { spine: [4, 0, 0] })
    .key(38.2, 'Rise, Shoulders Heavy', 'easeInOut', 'ready_stance', [0.2, 0, 1.72], 4, { spine: [6, 0, 0], head: [6, 0, 0] })
    .key(39.4, 'Steady Breathing', 'easeInOut', 'ready_stance', [0.15, 0, 1.75], 0, BREATH_IN);

  // ACT 5 · Final Standoff
  s.walk(40.0, [0.15, 0, 1.75], [0, 0, 2.35], 4, 8, 'ready_stance', 0, 0, 'Back to the Mark')
    .key(44.4, 'Stillness', 'snapOut', 'ready_stance', [0, 0, 2.35], 0, BREATH_IN)
    .key(at(44.4, 3), 'Azure Aura Surge', 'easeInOut', 'power_charge', [0, 0, 2.35])
    .key(46.0, 'Aura Peak', 'easeInOut', 'power_charge', [0, 0.02, 2.35], 0, { chest: [-4, 0, 0], head: [-6, 0, 0] })
    .key(47.2, 'Calm Returns', 'easeInOut', 'ready_stance', [0, 0, 2.35])
    .key(48.0, 'Final Iai Stance', 'easeInOut', 'sword_draw', [0, -0.02, 2.35])
    .key(50.0, 'Breath', 'easeInOut', 'sword_draw', [0, -0.04, 2.35], 0, { chest: [-2, 0, 0] })
    .key(51.4, 'Zero-Sound Hold', 'easeIn', 'sword_draw', [0, -0.07, 2.33], 4, { hips: [4, 0, 0], spine: [3, 0, 0] });

  // ACT 6 · Decisive Cross-Cut & Aftermath
  s.key(53.0, 'Lightning Step', 'linear', 'dash_lean', [0, -0.06, 1.2])
    .key(C_FINAL_CUT, 'Cross-Slash — Pass Through', 'linear', 'midair_slash', [-0.18, -0.32, -0.4], 10)
    .key(at(53.0, 4), 'Past-Target Slide', 'snapOut', 'slide_brake', [-0.25, 0, -1.9])
    .key(at(53.0, 8), 'Back-to-Back — Frozen', 'snapOut', 'slide_brake', [-0.25, -0.02, -2.25])
    .key(54.8, 'Frozen — Release', 'snapOut', 'slide_brake', [-0.25, -0.02, -2.25])
    .key(at(54.8, 3), 'Wound Opens', 'easeInOut', 'shock_step_back', [-0.25, 0, -2.3])
    .key(55.8, 'Stagger', 'snapOut', 'shock_step_back', [-0.22, -0.06, -2.32], 0, { spine: [12, 0, 0], head: [14, 0, 0] })
    .key(56.2, 'Knee Drops', 'overshoot', 'kneel_exhausted', [-0.2, 0, -2.35])
    .key(at(56.2, 4), 'Kneel', 'easeInOut', 'kneel_exhausted', [-0.2, 0, -2.35])
    .key(57.6, 'Head Bows', 'easeInOut', 'kneel_exhausted', [-0.2, 0, -2.35], 0, { head: [10, 0, 0], neck: [8, 0, 0] })
    .key(60.0, 'Final Kneel Hold', 'hold', 'kneel_exhausted', [-0.2, -0.01, -2.35], 0, { head: [12, 0, 0], neck: [10, 0, 0], spine: [4, 0, 0] });

  return s.build();
}

/** Cut list: long takes in the standoffs, cutting on action (a frame before contact) in the fights. */
function buildCameraCuts(): CameraCut[] {
  const raw: [number, CameraPresetId, string, string][] = [
    // ACT 1 · shots shorten as tension builds
    [0.0, 'wide_establishing', 'midpoint', 'Act 1 · Rain Standoff'],
    [3.0, 'eye_strip_ecu', 'kuro', 'Act 1 · Kuro — Eyes Lock On'],
    [4.4, 'over_the_shoulder', 'kuro', "Act 1 · Over Kuro's Shoulder"],
    [5.6, 'bust_portrait', 'shiro', 'Act 1 · Shiro — Mirror Stance'],
    [6.8, 'weapon_focus', 'kuro', 'Act 1 · Thumb on the Tsuba'],
    [7.6, 'eye_strip_ecu', 'shiro', 'Act 1 · Shiro — Eyes'],
    [8.2, 'foot_stomp_low', 'kuro', 'Act 1 · Feet Dig In'],
    // ACT 2
    [9.0, 'crash_zoom', 'midpoint', 'Act 2 · The Charge'],
    [at(9.4, -1), 'impact_shake', 'midpoint', 'Act 2 · First Clash'],
    [10.2, 'sakuga_orbit', 'midpoint', 'Act 2 · Blade Lock Orbit'],
    [12.0, 'eye_strip_ecu', 'kuro', 'Act 2 · Kuro — Strain'],
    [13.0, 'eye_strip_ecu', 'shiro', 'Act 2 · Shiro — Strain'],
    [at(14.0, -1), 'diagonal_slash_tilt', 'midpoint', 'Act 2 · Break the Lock'],
    [15.2, 'telephoto_duel', 'midpoint', 'Act 2 · Circling'],
    [17.6, 'cowboy_shot', 'kuro', 'Act 2 · Kuro Circles'],
    [19.2, 'cowboy_shot', 'shiro', 'Act 2 · Shiro Sets His Feet'],
    // ACT 3 · fastest cutting of the film
    [20.0, 'tracking_run_side', 'kuro', 'Act 3 · Flank Sprint'],
    [at(20.0, 7), 'dutch_tension', 'midpoint', 'Act 3 · Cut One'],
    [at(21.2, -1), 'diagonal_slash_tilt', 'midpoint', 'Act 3 · Cut Two'],
    [at(21.2, 7), 'low_angle_hero', 'kuro', 'Act 3 · Cut Three'],
    [at(22.6, -1), 'impact_shake', 'midpoint', 'Act 3 · Riposte Lands'],
    [23.4, 'bust_portrait', 'kuro', 'Act 3 · Kuro — Glare'],
    [24.6, 'foot_stomp_low', 'kuro', 'Act 3 · Kick Coil'],
    [at(25.2, -1), 'crash_zoom', 'midpoint', 'Act 3 · Counter Kick'],
    [26.0, 'bust_portrait', 'shiro', 'Act 3 · Shiro — Recover'],
    [27.0, 'worms_eye_tower', 'shiro', 'Act 3 · Relentless Overhead'],
    [at(27.6, -1), 'impact_shake', 'midpoint', 'Act 3 · Cross-Guard Block'],
    [28.8, 'dutch_tension', 'midpoint', 'Act 3 · Throw Off & Reset'],
    [30.6, 'low_angle_hero', 'kuro', 'Act 3 · Coil for the Leap'],
    // ACT 4
    [32.0, 'worms_eye_tower', 'midpoint', 'Act 4 · Skyward Launch'],
    [33.0, 'sakuga_orbit', 'midpoint', 'Act 4 · Aerial Hang'],
    [at(34.0, -1), 'sky_drop_dive', 'midpoint', 'Act 4 · Sky Clash'],
    [34.8, 'god_eye', 'midpoint', 'Act 4 · Crater Landing'],
    [36.4, 'high_angle_vulnerable', 'shiro', 'Act 4 · Shiro Slow to Rise'],
    [37.6, 'low_angle_hero', 'kuro', 'Act 4 · Kuro Rises — Chiburi'],
    [39.4, 'wide_establishing', 'midpoint', 'Act 4 · Back to the Marks'],
    // ACT 5 · long holds, then shot/reverse-shot tightening into the strike
    [41.8, 'telephoto_duel', 'midpoint', 'Act 5 · Stillness'],
    [43.0, 'fisheye_menace', 'kuro', 'Act 5 · Crimson Aura'],
    [44.2, 'low_angle_hero', 'shiro', 'Act 5 · Azure Aura Answers'],
    [45.8, 'telephoto_duel', 'midpoint', 'Act 5 · Auras Across the Yard'],
    [47.2, 'profile_silhouette', 'kuro', 'Act 5 · Kuro — Final Breath'],
    [48.8, 'profile_silhouette', 'shiro', 'Act 5 · Shiro — Final Breath'],
    [50.4, 'dolly_vertigo', 'kuro', 'Act 5 · Zero-Sound'],
    [51.6, 'eye_strip_ecu', 'shiro', 'Act 5 · Shiro — Eyes'],
    [52.4, 'eye_strip_ecu', 'kuro', 'Act 5 · Kuro — Eyes'],
    // ACT 6
    [53.0, 'whip_pan_reveal', 'midpoint', 'Act 6 · Cross-Cut Flash'],
    [at(53.0, 4), 'wide_establishing', 'midpoint', 'Act 6 · Back to Back'],
    [54.8, 'bust_portrait', 'shiro', 'Act 6 · Shiro — The Wound Opens'],
    [56.0, 'high_angle_vulnerable', 'shiro', 'Act 6 · Shiro Falls to a Knee'],
    [57.2, 'low_angle_hero', 'kuro', 'Act 6 · Kuro — Sheathe'],
    [58.8, 'back_hero_reveal', 'kuro', 'Act 6 · Lone Victor'],
  ];
  return raw.map(([start, presetId, target, actLabel], i) => ({
    id: `c${i + 1}`,
    startTime: at(start),
    endTime: i + 1 < raw.length ? at(raw[i + 1][0]) : 60,
    presetId,
    targetActorId: target,
    actLabel,
  }));
}

function buildFx(): FxMacroInstance[] {
  const raw: [number, FxMacroId, number, number][] = [
    // [start, macro, duration (frames), intensity]
    [at(9.0), 'speed_lines', 6, 0.9],
    [C_FIRST_CLASH, 'impact_frame', 3, 1.0],
    [C_FIRST_CLASH, 'slash_flash', 4, 1.0],
    [C_FIRST_CLASH, 'hitstop_freeze', 4, 1.0],
    [at(9.4, 4), 'screenshake_heavy', 7, 1.0],
    [at(10.2), 'screenshake_micro', 51, 0.55],
    [C_SHOVE, 'chromatic_hit', 6, 0.9],
    [C_SHOVE, 'screenshake_heavy', 6, 0.8],
    [at(20.0), 'speed_lines', 8, 0.95],
    [C_CUT1, 'slash_flash', 3, 0.9],
    [C_CUT1, 'zoom_punch', 4, 0.6],
    [C_CUT2, 'slash_flash', 3, 0.9],
    [C_CUT2, 'zoom_punch', 3, 0.6],
    [C_CUT3, 'slash_flash', 3, 1.0],
    [C_CUT3, 'zoom_punch', 4, 0.8],
    [C_RIPOSTE, 'impact_frame', 2, 1.0],
    [C_RIPOSTE, 'hitstop_freeze', 3, 1.0],
    [at(22.6, 3), 'chromatic_hit', 6, 0.9],
    [at(22.6, 3), 'screenshake_heavy', 6, 0.9],
    [C_KICK, 'hitstop_freeze', 3, 1.0],
    [C_KICK, 'zoom_punch', 5, 1.0],
    [at(25.2, 3), 'screenshake_heavy', 7, 1.0],
    [C_OVERHEAD, 'impact_frame', 3, 1.0],
    [C_OVERHEAD, 'hitstop_freeze', 6, 1.0],
    [at(27.6, 6), 'screenshake_heavy', 9, 1.1],
    [at(27.6, 6), 'screenshake_micro', 15, 0.7],
    [C_THROW, 'chromatic_hit', 5, 0.8],
    [C_LAUNCH, 'speed_lines', 15, 1.0],
    [C_LAUNCH, 'screenshake_heavy', 5, 0.6],
    [C_SKY_CLASH, 'impact_frame', 4, 1.0],
    [C_SKY_CLASH, 'slash_flash', 5, 1.0],
    [C_SKY_CLASH, 'hitstop_freeze', 6, 1.0],
    [at(34.0, 6), 'chromatic_hit', 8, 1.0],
    [at(34.0, 6), 'screenshake_heavy', 8, 1.0],
    [C_LANDING, 'screenshake_heavy', 10, 1.2],
    [C_LANDING, 'zoom_punch', 5, 0.8],
    [at(43.0, 3), 'screenshake_micro', 27, 0.7],
    [at(43.0, 3), 'zoom_punch', 5, 0.5],
    [at(44.4, 3), 'screenshake_micro', 24, 0.6],
    [at(50.4), 'screenshake_micro', 39, 0.25],
    [at(53.0), 'speed_lines', 6, 1.0],
    [C_FINAL_CUT, 'impact_frame', 4, 1.0],
    [C_FINAL_CUT, 'slash_flash', 6, 1.0],
    [at(53.0, 6), 'chromatic_hit', 9, 1.0],
    [at(54.8), 'impact_frame', 2, 0.7],
    [at(54.8), 'chromatic_hit', 6, 0.8],
    [at(56.2, 1), 'screenshake_heavy', 5, 0.4],
    [at(58.6), 'zoom_punch', 3, 0.4],
  ];
  return raw
    .map(([startTime, macroId, frames, intensity], i) => ({
      id: `fx-${i + 1}`,
      macroId,
      startTime,
      duration: frames / FPS,
      intensity,
    }))
    .sort((a, b) => a.startTime - b.startTime);
}

export function createSamuraiDuelShot(): ShotState {
  const actors: ActorTrack[] = [
    {
      character: {
        id: 'kuro',
        name: 'Kuro (Crimson Ronin)',
        proportion: 'shonen',
        hairStyle: 'spiky',
        showCloak: true,
        showKatana: true,
        rightHandProp: 'katana',
        leftHandProp: 'none',
        semanticOffset: 0,
        palette: {
          skin: '#f6d5be',
          hair: '#1e293b',
          outfitPrimary: '#334155',
          outfitSecondary: '#0f172a',
          accent: '#e11d48',
        },
      },
      keyframes: buildKuro(),
    },
    {
      character: {
        id: 'shiro',
        name: 'Shiro (Azure Blade)',
        proportion: 'seinen',
        hairStyle: 'ponytail',
        showCloak: true,
        showKatana: true,
        rightHandProp: 'katana',
        leftHandProp: 'none',
        semanticOffset: 1,
        palette: {
          skin: '#f8dcc8',
          hair: '#e2e8f0',
          outfitPrimary: '#f1f5f9',
          outfitSecondary: '#1e3a5f',
          accent: '#0ea5e9',
        },
      },
      keyframes: buildShiro(),
    },
  ];

  const env = getEnvironmentPreset('moonlit_bamboo_courtyard')!;

  return {
    title: 'Twin Samurai Duel — 60s @ 15fps Action',
    duration: 60.0,
    fps: 15, // 15 drawings per second: punchy limited-animation timing, not smooth 24/30fps CG
    cadence: 1,
    aspectRatio: '21:9',
    passMode: 'guide',
    seedanceTier: 'seedance-2.5-us',
    includeDepthPass: true,
    includeMaskPass: true,
    cameraPresetId: 'wide_establishing',
    useAutoCameraCuts: true,
    cameraCuts: buildCameraCuts(),
    fxMacros: buildFx(),
    lockToShotCamera: true,
    showGuides: true,
    respectAnatomy: true,
    playbackMode: 'smooth',
    collisionMode: 'resolve',
    showCollisionContacts: false,
    hypeWarp: 0.75,
    actors,
    environmentName: env.environmentName,
    stylePrompt:
      'High-contrast 2D theatrical samurai anime, gritty hand-drawn sumi-e ink lines, razor-sharp cel shading, dramatic rain & blade sparks, 15fps limited-animation timing with hard pose holds, smears and hitstop',
    environment: cloneEnvironment(env.settings),
    stageProps: cloneStageProps(env.stageProps),
  };
}

export function getActiveCameraCut(cuts: CameraCut[], timeSec: number): CameraCut | null {
  if (cuts.length === 0) return null;
  for (const c of cuts) {
    if (timeSec >= c.startTime && timeSec < c.endTime) return c;
  }
  return cuts[cuts.length - 1];
}
