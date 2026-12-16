// Footing: keeps feet planted where the keys put them on the ground, so a body that travels or turns
// between keys steps instead of skating. Baked once per shot like the collision track: for every
// sample the legs are solved with IK against where each foot is locked, then playback only swaps the
// leg rotations in. A foot is released and stepped (a short lifted swing) when it would drift too far
// from where the keys want it or the leg can no longer reach; only one foot steps at a time unless the
// other runs out of reach. Fast root travel (a scripted power dash or lunge) keeps the keys' feet, so
// those moves slide as authored.

import * as THREE from 'three';
import { evaluateActorPose } from '../core/playback';
import type { BoneName, PoseData, ShotState, Vec3 } from '../core/types';
import { applyTrackOffset, collisionTrackHz, sampleCollisionTrack, type CollisionTrack } from './collision';
import { HUMAN_BONE_LIMITS } from '../core/anatomy';
import { AnimeDummyRig } from './AnimeDummyRig';
import { LIMB_DEFS, type LimbId } from './ikSolver';

const LEG_BONES: BoneName[] = ['leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot'];
const LEG_STRIDE = LEG_BONES.length * 3;
const FEET: Array<{ limb: LimbId; upper: BoneName; lower: BoneName; foot: BoneName }> = [
  { limb: 'leftLeg', upper: 'leftUpperLeg', lower: 'leftLowerLeg', foot: 'leftFoot' },
  { limb: 'rightLeg', upper: 'rightUpperLeg', lower: 'rightLowerLeg', foot: 'rightFoot' },
];

/** Tunables, in metres and seconds (lengths scale with the character's leg). */
export const FOOTING = {
  /** A sole this close to the ground counts as standing on it. */
  contactY: 0.05,
  /** A planted foot stays planted until the keys lift it past this (hysteresis, so a foot keyed to hover
   * around contactY doesn't flip between planted and free on alternate frames). */
  releaseY: 0.09,
  /** Root speed (m/s, horizontal) from which a move counts as a dash: the keys' feet are kept. */
  dashSpeed: 3.2,
  /** Step when the planted foot is this far (x leg length) from where the keys put it. */
  driftLegs: 0.34,
  /** Step regardless of the other foot when the hip-to-foot distance passes this (x leg length). */
  reachLegs: 0.985,
  /** A step must move the foot at least this far (x leg length), or the foot stays planted. */
  minStepLegs: 0.05,
  /** How long a step's swing takes (long enough to read as a step at 12-15 fps, not a twitch). */
  swingSec: 0.28,
  /** How long footing takes to take a foot from the keys or give it back. */
  blendSec: 0.12,
  /** How high a stepping foot lifts (x leg length). */
  liftLegs: 0.075,
  /** A step lands ahead of where the keys put the foot by the body's velocity times this. */
  leadSec: 0.16,
  /** Counter-rotate locked ankle X pitch so planted boots sit flat on the ground in deep lunges. */
  levelLockedFeet: true,
};

export interface FootingTrack {
  hz: number;
  samples: number;
  /** Per actor: samples x 18 leg+foot rotations in degrees (left upper/lower/foot, right upper/lower/foot). */
  legs: Record<string, Float32Array>;
  /** Per actor: bit 0 = left foot held by footing, bit 1 = right foot. */
  held: Record<string, Uint8Array>;
}

type FootState =
  | { kind: 'free' }
  | { kind: 'locked'; at: THREE.Vector3 }
  /** plant: a step that lands and plants (else the foot is being handed back to the keys) */
  | { kind: 'swing'; from: THREE.Vector3; t0: number; dur: number; lift: number; plant: boolean };

const smooth = (u: number) => u * u * (3 - 2 * u);
const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

/** Counter-pitch (degrees around local +X) that levels a boot sole parallel to the XZ ground plane. */
function computeLevelFootPitchDeg(shinWorldQuat: THREE.Quaternion, respectAnatomy: boolean, footBone: BoneName): number {
  const footFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(shinWorldQuat);
  const footUp = new THREE.Vector3(0, 1, 0).applyQuaternion(shinWorldQuat);
  let rxDeg = Math.atan2(footFwd.y, footUp.y) * R2D;
  if (respectAnatomy) {
    const lim = HUMAN_BONE_LIMITS[footBone];
    rxDeg = Math.max(lim.min[0], Math.min(lim.max[0], rxDeg));
  }
  return rxDeg;
}

/**
 * Puts a foot on a target by turning the thigh and bending the knee; the shin's side angles stay as
 * keyed, and the thigh's twist is drawn toward the keyed twist so the knee keeps pointing where the
 * animator had it unless the foot needs otherwise (a body turning over a planted foot). Damped least
 * squares from `seed` (the previous sample's answer, else the keys): close targets give close answers,
 * so the leg can't flip between solutions from one frame to the next.
 * Returns [thigh x, thigh y, thigh z, knee x] in degrees, within the joint limits when anatomy is respected.
 */
function solveLeg(
  body: AnimeDummyRig,
  upperName: BoneName,
  lowerName: BoneName,
  effector: THREE.Vector3,
  target: THREE.Vector3,
  keyedUpper: Vec3,
  keyedLower: Vec3,
  seed: number[] | null,
  respectAnatomy: boolean
): number[] {
  const upper = body.bones[upperName];
  const lower = body.bones[lowerName];
  upper.parent!.updateWorldMatrix(true, false);
  const goal = target.clone().applyMatrix4(upper.parent!.matrixWorld.clone().invert());
  const limU = HUMAN_BONE_LIMITS[upperName];
  const limL = HUMAN_BONE_LIMITS[lowerName];
  const lo = respectAnatomy ? [limU.min[0], limU.min[1], limU.min[2], limL.min[0]] : [-180, -90, -180, -10];
  const hi = respectAnatomy ? [limU.max[0], limU.max[1], limU.max[2], limL.max[0]] : [180, 90, 180, 170];
  const keyed = [keyedUpper[0], keyedUpper[1], keyedUpper[2], keyedLower[0]];
  // The shin's side angles as the renderer will show them (it clamps when anatomy is respected)
  const clampTo = (v: number, j: number) => (respectAnatomy ? Math.max(limL.min[j], Math.min(limL.max[j], v)) : v);
  const shinY = clampTo(keyedLower[1], 1);
  const shinZ = clampTo(keyedLower[2], 2);
  const mU = new THREE.Matrix4();
  const mL = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const fk = (p: number[]) => {
    mU.compose(upper.position, q.setFromEuler(e.set(p[0] * D2R, p[1] * D2R, p[2] * D2R)), upper.scale);
    mL.compose(lower.position, q.setFromEuler(e.set(p[3] * D2R, shinY * D2R, shinZ * D2R)), lower.scale);
    return effector.clone().applyMatrix4(mL).applyMatrix4(mU);
  };
  const clampP = (p: number[]) => p.map((v, j) => Math.max(lo[j], Math.min(hi[j], v)));
  // Errors in metres-ish (parent space); a whisper of pull toward the keyed angles settles straight-leg cases
  // (twist is pulled harder, so it is used only as much as the foot needs)
  const reg = [0.02 / 90, 0.06 / 90, 0.02 / 90, 0.02 / 90];
  const resid = (p: number[]) => {
    const d = fk(p).sub(goal);
    return [d.x, d.y, d.z, ...p.map((v, j) => (v - keyed[j]) * reg[j])];
  };
  const cost = (r: number[]) => r.reduce((s, v) => s + v * v, 0);
  let p = clampP(seed ?? keyed);
  let r = resid(p);
  let c = cost(r);
  let mu = 1e-3;
  for (let it = 0; it < 30 && c > 1e-8; it++) {
    // Jacobian by central differences (degrees)
    const J: number[][] = [];
    for (let j = 0; j < 4; j++) {
      const a = [...p], b = [...p];
      a[j] += 0.05;
      b[j] -= 0.05;
      const ra = resid(a), rb = resid(b);
      J.push(ra.map((v, m) => (v - rb[m]) / 0.1));
    }
    // (JtJ + mu I) dp = -Jt r
    const ix = [0, 1, 2, 3];
    const A = ix.map((x) => ix.map((y) => J[x].reduce((s, v, m) => s + v * J[y][m], 0) + (x === y ? mu : 0)));
    const g = ix.map((x) => -J[x].reduce((s, v, m) => s + v * r[m], 0));
    const dp = solveLinear(A, g);
    if (!dp) break;
    const np = clampP(p.map((v, j) => v + Math.max(-20, Math.min(20, dp[j]))));
    const nr = resid(np);
    const nc = cost(nr);
    if (nc < c) {
      p = np;
      r = nr;
      c = nc;
      mu = Math.max(1e-7, mu * 0.3);
      if (Math.max(...dp.map(Math.abs)) < 0.01) break;
    } else {
      mu *= 10;
      if (mu > 1e3) break;
    }
  }
  return p;
}

/** Solves A x = b (small dense system, Gaussian elimination with partial pivoting); null if singular. */
function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const m = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[piv][c])) piv = r;
    if (Math.abs(m[piv][c]) < 1e-14) return null;
    [m[c], m[piv]] = [m[piv], m[c]];
    for (let r = c + 1; r < n; r++) {
      const f = m[r][c] / m[c][c];
      for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let v = m[r][n];
    for (let k = r + 1; k < n; k++) v -= m[r][k] * x[k];
    x[r] = v / m[r][r];
  }
  return x;
}

/** Bakes the footing for every actor in slices (yield = one sample of one actor), for the viewport. */
export function* footingTrackJob(
  shot: ShotState,
  collision: CollisionTrack | null,
  chunk = 30,
  levelLockedFeet = FOOTING.levelLockedFeet
): Generator<number, FootingTrack, void> {
  const hz = collisionTrackHz(shot);
  const samples = Math.floor(shot.duration * hz) + 1;
  const legs: Record<string, Float32Array> = {};
  const held: Record<string, Uint8Array> = {};
  let n = 0;
  for (const actor of shot.actors) {
    const id = actor.character.id;
    const out = new Float32Array(samples * LEG_STRIDE);
    const flags = new Uint8Array(samples);
    const body = new AnimeDummyRig(actor.character);
    const look = (p: PoseData) => {
      body.applyPose(p, shot.respectAnatomy);
      const w = (b: BoneName) => body.bones[b].getWorldPosition(new THREE.Vector3());
      return {
        foot: FEET.map((f) => LIMB_DEFS[f.limb].endEffector.clone().applyMatrix4(body.bones[f.foot].matrixWorld)),
        hip: FEET.map((f) => w(f.upper)),
        knee: FEET.map((f) => w(f.lower)),
      };
    };
    const poseAt = (t: number): PoseData => {
      const p = evaluateActorPose(shot, actor, t);
      return collision ? applyTrackOffset(p, sampleCollisionTrack(collision, id, t)) : p;
    };
    const first = look(poseAt(0));
    const legLen = Math.max(0.3, [0, 1].reduce((sum, k) => sum + first.hip[k].distanceTo(first.knee[k]) + first.knee[k].distanceTo(first.foot[k]), 0) / 2);
    /** The last solved angles of each leg, so the next sample starts from them and cannot flip. */
    const prevSolve: Array<number[] | null> = [null, null];
    const drift = FOOTING.driftLegs * legLen;
    const reach = FOOTING.reachLegs * legLen;
    const lift = FOOTING.liftLegs * legLen;
    const minStep = FOOTING.minStepLegs * legLen;
    const state: FootState[] = [{ kind: 'free' }, { kind: 'free' }];
    const weight = [0, 0];
    const lastTarget: Array<THREE.Vector3 | null> = [null, null];
    /** Gives a foot back to the keys: it travels to where they have it, lifted by how far it has to go,
     * so a long hand-back reads as a quick step rather than a slide along the ground. */
    const handBack = (from: THREE.Vector3, to: THREE.Vector3, t0: number): FootState => {
      const far = Math.hypot(to.x - from.x, to.z - from.z);
      return { kind: 'swing', from: from.clone(), t0, dur: far > 0.15 * legLen ? 0.16 : 0.12, lift: Math.min(lift, 0.35 * far), plant: false };
    };
    let prevRoot: THREE.Vector3 | null = null;
    const vel = new THREE.Vector3();

    for (let i = 0; i < samples; i++) {
      const t = i / hz;
      const pose = poseAt(t);
      const rep = look(pose);
      const root = new THREE.Vector3(pose.rootPos[0], 0, pose.rootPos[2]);
      // Body velocity over the next sample (looks ahead so a dash is caught from its first frame)
      const ahead = poseAt(Math.min(shot.duration, t + 1 / hz));
      const nextRoot = new THREE.Vector3(ahead.rootPos[0], 0, ahead.rootPos[2]);
      vel.copy(nextRoot).sub(root).multiplyScalar(hz);
      if (prevRoot) vel.lerp(root.clone().sub(prevRoot).multiplyScalar(hz), 0.5);
      prevRoot = root;
      const fallen = Math.abs(pose.bones.hips[0]) >= 50 || Math.abs(pose.bones.hips[2]) >= 45;
      const dashing = vel.length() > FOOTING.dashSpeed || fallen;

      const keyFoot = rep.foot;
      const hipJoint = rep.hip;
      const down = keyFoot.map((p) => p.y < FOOTING.contactY);
      const stays = keyFoot.map((p) => p.y < FOOTING.releaseY);
      const targets: Array<THREE.Vector3 | null> = [null, null];

      // Decide each foot: dash keeps the keys; otherwise lock, hold, or step
      const wantsStep = [false, false];
      const urgent = [false, false];
      for (let k = 0; k < 2; k++) {
        const s = state[k];
        if (dashing) {
          // A dash takes the keys' feet (the hand-over below blends them across)
          state[k] = { kind: 'free' };
          continue;
        }
        if (s.kind === 'locked') {
          if (!stays[k]) {
            // The keys lift this foot: let it go, easing from where it stood
            state[k] = handBack(s.at, keyFoot[k], t);
            continue;
          }
          const flat = Math.hypot(s.at.x - keyFoot[k].x, s.at.z - keyFoot[k].z);
          // Out of reach only counts when the planted spot is further than where the keys put the foot:
          // a nearly straight standing leg is already close to full reach, and stepping in place would
          // just lift and set the foot down again over and over.
          const lockedReach = hipJoint[k].distanceTo(s.at);
          const keyedReach = hipJoint[k].distanceTo(keyFoot[k]);
          urgent[k] = lockedReach > reach && lockedReach > keyedReach + 0.02 * legLen;
          // A step has to move the foot somewhere; one that would land where it already stands is skipped
          wantsStep[k] = flat > minStep && (urgent[k] || flat > drift);
        }
      }
      // One foot steps at a time: the one furthest off goes first, the other waits unless out of reach
      const swinging = state.some((s) => s.kind === 'swing');
      const order = [0, 1].sort((a, b) => {
        const sa = state[a], sb = state[b];
        const da = sa.kind === 'locked' ? sa.at.distanceTo(keyFoot[a]) : 0;
        const db = sb.kind === 'locked' ? sb.at.distanceTo(keyFoot[b]) : 0;
        return db - da;
      });
      let started = swinging;
      for (const k of order) {
        const s = state[k];
        if (s.kind !== 'locked' || !wantsStep[k]) continue;
        if (started && !urgent[k]) continue;
        state[k] = { kind: 'swing', from: s.at.clone(), t0: t, dur: FOOTING.swingSec, lift, plant: true };
        started = true;
      }

      for (let k = 0; k < 2; k++) {
        const s = state[k];
        if (s.kind === 'free') {
          if (down[k] && !dashing) {
            state[k] = { kind: 'locked', at: new THREE.Vector3(keyFoot[k].x, Math.max(0, Math.min(FOOTING.contactY, keyFoot[k].y)), keyFoot[k].z) };
            targets[k] = (state[k] as { at: THREE.Vector3 }).at;
          }
        } else if (s.kind === 'locked') {
          targets[k] = s.at;
        } else {
          const u = Math.min(1, (t - s.t0) / s.dur);
          // Land ahead of where the keys put the foot, by the body's velocity, so it passes under the body
          const lead = vel.clone().multiplyScalar(FOOTING.leadSec);
          if (lead.length() > 0.3 * legLen) lead.setLength(0.3 * legLen);
          // The path is fixed when the swing starts, so the foot can't jump if the keys change their mind
          const plants = s.plant;
          const land = keyFoot[k].clone().add(plants ? lead.multiplyScalar(1 - u) : new THREE.Vector3());
          // A step that will plant comes down to the height it is planted at, so planting doesn't drop it
          if (plants) land.y = Math.max(0, Math.min(FOOTING.contactY, land.y));
          const p = s.from.clone().lerp(land, smooth(u));
          p.y += s.lift * Math.sin(Math.PI * u);
          if (u >= 1) {
            if (s.plant && stays[k] && !dashing) {
              const at = new THREE.Vector3(keyFoot[k].x, Math.max(0, Math.min(FOOTING.contactY, keyFoot[k].y)), keyFoot[k].z);
              state[k] = { kind: 'locked', at };
              targets[k] = at;
            } else if (s.plant) {
              // The step came down but the keys have the foot up (or a dash began): hand it back smoothly
              state[k] = handBack(p, keyFoot[k], t);
              targets[k] = p;
            } else {
              // Handed back: the foot is exactly where the keys have it, so footing lets go at once
              state[k] = { kind: 'free' };
              targets[k] = null;
              weight[k] = 0;
              lastTarget[k] = null;
            }
          } else {
            targets[k] = p;
          }
        }
      }

      // Hand-over: footing's hold on each foot fades in and out instead of switching, so a foot that is
      // given back to the keys (or taken from them) blends across rather than popping in one frame
      for (let k = 0; k < 2; k++) {
        const goal = targets[k] ? 1 : 0;
        if (targets[k]) lastTarget[k] = targets[k]!.clone();
        const step = 1 / (hz * FOOTING.blendSec);
        weight[k] = goal > weight[k] ? Math.min(goal, weight[k] + step) : Math.max(goal, weight[k] - step);
        targets[k] = weight[k] > 0 && lastTarget[k] ? keyFoot[k].clone().lerp(lastTarget[k]!, smooth(weight[k])) : null;
      }

      // Solve the legs that footing holds; the rest stay as keyed
      // (the body still holds the keyed pose from look() above: the solve reads the hips from it)
      const bones = { ...pose.bones };
      let flag = 0;
      const shinQuat = new THREE.Quaternion();
      for (let k = 0; k < 2; k++) {
        const f = FEET[k];
        const target = targets[k];
        if (!target || target.distanceTo(keyFoot[k]) < 0.002) {
          prevSolve[k] = null;
        } else {
          flag |= 1 << k;
          const angles = solveLeg(body, f.upper, f.lower, LIMB_DEFS[f.limb].effector, target, pose.bones[f.upper], pose.bones[f.lower], prevSolve[k], shot.respectAnatomy);
          prevSolve[k] = angles;
          bones[f.upper] = [angles[0], angles[1], angles[2]];
          bones[f.lower] = [angles[3], pose.bones[f.lower][1], pose.bones[f.lower][2]];
        }
        // Optionally counter-rotate locked ankles so planted boots sit flat instead of tilting into the ground
        if (levelLockedFeet && weight[k] > 0 && state[k].kind === 'locked') {
          const keyedFoot = pose.bones[f.foot] ?? [0, 0, 0];
          if (Math.abs(keyedFoot[0]) < 1e-3) {
            const ur = bones[f.upper];
            const lr = bones[f.lower];
            body.bones[f.upper].rotation.set(ur[0] * D2R, ur[1] * D2R, ur[2] * D2R);
            body.bones[f.lower].rotation.set(lr[0] * D2R, lr[1] * D2R, lr[2] * D2R);
            body.bones[f.lower].updateWorldMatrix(true, false);
            body.bones[f.lower].getWorldQuaternion(shinQuat);
            const levelX = computeLevelFootPitchDeg(shinQuat, shot.respectAnatomy, f.foot);
            bones[f.foot] = [levelX * smooth(weight[k]), keyedFoot[1], keyedFoot[2]];
          }
        }
      }
      const solved = { ...pose, bones };
      const o = i * LEG_STRIDE;
      LEG_BONES.forEach((b, j) => {
        const r = solved.bones[b] ?? [0, 0, 0];
        out[o + j * 3] = r[0];
        out[o + j * 3 + 1] = r[1];
        out[o + j * 3 + 2] = r[2];
      });
      flags[i] = flag;
      n++;
      if (n % chunk === 0) yield n;
    }
    legs[id] = out;
    held[id] = flags;
  }
  return { hz, samples, legs, held };
}

export function bakeFootingTrack(
  shot: ShotState,
  collision: CollisionTrack | null,
  levelLockedFeet = FOOTING.levelLockedFeet
): FootingTrack {
  const job = footingTrackJob(shot, collision, Number.MAX_SAFE_INTEGER, levelLockedFeet);
  let r = job.next();
  while (!r.done) r = job.next();
  return r.value;
}

/** Leg + ankle rotations for an actor at a pose time (linear between samples); null where footing has none. */
export function sampleFootingTrack(track: FootingTrack, actorId: string, poseTime: number): Float32Array | null {
  const legs = track.legs[actorId];
  if (!legs) return null;
  const f = Math.max(0, Math.min(track.samples - 1, poseTime * track.hz));
  const i = Math.min(track.samples - 2, Math.floor(f));
  const out = new Float32Array(LEG_STRIDE);
  if (i < 0) {
    out.set(legs.subarray(0, LEG_STRIDE));
    return out;
  }
  const u = f - i;
  for (let j = 0; j < LEG_STRIDE; j++) {
    out[j] = legs[i * LEG_STRIDE + j] + (legs[i * LEG_STRIDE + LEG_STRIDE + j] - legs[i * LEG_STRIDE + j]) * u;
  }
  return out;
}

export function applyFooting(pose: PoseData, legs: Float32Array | null): PoseData {
  if (!legs) return pose;
  const bones = { ...pose.bones };
  LEG_BONES.forEach((b, j) => {
    bones[b] = [legs[j * 3], legs[j * 3 + 1], legs[j * 3 + 2]];
  });
  return { ...pose, bones };
}
