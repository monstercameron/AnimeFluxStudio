import * as THREE from 'three';
import { clampPoseToHumanLimits, HUMAN_BONE_LIMITS } from '../core/anatomy';
import { BONE_LIST, BoneName, CharacterConfig, PoseData, Vec3 } from '../core/types';
import { clonePose } from '../core/timing';
import { AnimeDummyRig } from './AnimeDummyRig';

/**
 * Headless forward kinematics + fast analytical 2-bone limb IK + high-level constraints
 * (lookAt, plantFeet, two-hand weapon grip) on the real AnimeDummyRig hierarchy (no WebGL needed).
 * Runs identically in Node MCP tools and at 60fps in the interactive Stage viewport.
 */

export type LimbId = 'leftArm' | 'rightArm' | 'leftLeg' | 'rightLeg';

export const LIMB_DEFS: Record<
  LimbId,
  {
    upper: BoneName;
    lower: BoneName;
    end: BoneName;
    effector: THREE.Vector3;
    endEffector: THREE.Vector3;
    label: string;
    isLeg: boolean;
  }
> = {
  // Hand: the grip / prop socket (under leftHand/rightHand at y=-0.25 from forearm)
  leftArm: {
    upper: 'leftUpperArm',
    lower: 'leftLowerArm',
    end: 'leftHand',
    effector: new THREE.Vector3(0, -0.28, 0.055),
    endEffector: new THREE.Vector3(0, -0.03, 0.055),
    label: 'left hand grip',
    isLeg: false,
  },
  rightArm: {
    upper: 'rightUpperArm',
    lower: 'rightLowerArm',
    end: 'rightHand',
    effector: new THREE.Vector3(0, -0.28, 0.055),
    endEffector: new THREE.Vector3(0, -0.03, 0.055),
    label: 'right hand grip',
    isLeg: false,
  },
  // Foot: bottom of the boot sole (under leftFoot/rightFoot at y=-0.41 from shin), so y = 0 plants the foot
  leftLeg: {
    upper: 'leftUpperLeg',
    lower: 'leftLowerLeg',
    end: 'leftFoot',
    effector: new THREE.Vector3(0, -0.459, 0.045),
    endEffector: new THREE.Vector3(0, -0.049, 0.045),
    label: 'left foot sole',
    isLeg: true,
  },
  rightLeg: {
    upper: 'rightUpperLeg',
    lower: 'rightLowerLeg',
    end: 'rightFoot',
    effector: new THREE.Vector3(0, -0.459, 0.045),
    endEffector: new THREE.Vector3(0, -0.049, 0.045),
    label: 'right foot sole',
    isLeg: true,
  },
};

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

function round3(v: THREE.Vector3): Vec3 {
  return [Number(v.x.toFixed(3)), Number(v.y.toFixed(3)), Number(v.z.toFixed(3))];
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export interface JointReport {
  bones: Record<BoneName, Vec3>;
  effectors: Record<LimbId, Vec3>;
  facingDeg: number;
  limbLengths: Record<LimbId, number>;
}

export interface LimbSolveResult {
  pose: PoseData;
  errorM: number;
  reached: boolean;
  maxReachM: number;
  effector: Vec3;
}

export interface FullPoseIkRequest {
  rootPos?: Vec3;
  facingDeg?: number;
  rightHand?: Vec3;
  leftHand?: Vec3;
  rightFoot?: Vec3;
  leftFoot?: Vec3;
  rightWrist?: Vec3;
  leftWrist?: Vec3;
  rightAnkle?: Vec3;
  leftAnkle?: Vec3;
  poleHints?: Partial<Record<LimbId, Vec3>>;
  lookAt?: Vec3;
  chestLookWeight?: number;
  gripRightProp?: boolean;
  gripOffsetM?: number;
  plantFeet?: boolean;
  groundY?: number;
}

export interface FullPoseIkResult {
  pose: PoseData;
  limbs: Partial<Record<LimbId, { errorM: number; reached: boolean; achieved: Vec3 }>>;
  effectors: Record<LimbId, Vec3>;
}

export class HeadlessRig {
  private rig: AnimeDummyRig;

  constructor(character: CharacterConfig) {
    this.rig = new AnimeDummyRig(character);
  }

  setPose(pose: PoseData) {
    // Unclamped: callers clamp explicitly so reports show exactly what is stored
    this.rig.applyPose(pose, false);
  }

  effectorWorld(limb: LimbId): THREE.Vector3 {
    const def = LIMB_DEFS[limb];
    this.rig.root.updateMatrixWorld(true);
    return def.endEffector.clone().applyMatrix4(this.rig.bones[def.end].matrixWorld);
  }

  /** World position of the secondary grip point on the right-hand weapon hilt (for two-handed stances). */
  rightPropGripWorld(offsetAlongHilt = -0.1): THREE.Vector3 {
    this.rig.root.updateMatrixWorld(true);
    const sockets = this.rig.getPropSockets();
    const right = sockets.find((s) => s.side === 'right');
    if (right) {
      return new THREE.Vector3(0, offsetAlongHilt, 0).applyMatrix4(right.group.matrixWorld);
    }
    return this.effectorWorld('rightArm');
  }

  report(pose: PoseData): JointReport {
    this.setPose(pose);
    const bones = {} as Record<BoneName, Vec3>;
    const world = this.rig.getBoneWorldPositions();
    for (const b of BONE_LIST) bones[b.name] = round3(world[b.name]);
    const effectors = {} as Record<LimbId, Vec3>;
    const limbLengths = {} as Record<LimbId, number>;
    for (const limb of Object.keys(LIMB_DEFS) as LimbId[]) {
      const e = this.effectorWorld(limb);
      effectors[limb] = round3(e);
      const def = LIMB_DEFS[limb];
      const upper = world[def.upper];
      const lower = world[def.lower];
      limbLengths[limb] = Number((upper.distanceTo(lower) + lower.distanceTo(e)).toFixed(3));
    }
    return { bones, effectors, facingDeg: pose.bones.hips[1], limbLengths };
  }

  /**
   * Fast analytical 2-bone IK (law of cosines + anatomical pole vector) with optional micro-polish.
   * Runs in <0.15ms so it drives 60fps interactive viewport gizmos AND headless MCP calls identically.
   */
  solveLimb(
    basePose: PoseData,
    limb: LimbId,
    target: Vec3,
    respectAnatomy: boolean,
    poleHint?: Vec3,
    fastOnly = false
  ): LimbSolveResult {
    const def = LIMB_DEFS[limb];
    const pose = clonePose(basePose);
    const tgt = new THREE.Vector3(target[0], target[1], target[2]);
    const limU = HUMAN_BONE_LIMITS[def.upper];
    const limL = HUMAN_BONE_LIMITS[def.lower];
    const lo = respectAnatomy ? [limU.min[0], limU.min[1], limU.min[2], limL.min[0]] : [-360, -360, -360, -360];
    const hi = respectAnatomy ? [limU.max[0], limU.max[1], limU.max[2], limL.max[0]] : [360, 360, 360, 360];

    const applyParams = (p: number[]) => {
      pose.bones[def.upper] = [p[0], p[1], p[2]];
      pose.bones[def.lower] = [p[3], pose.bones[def.lower][1], pose.bones[def.lower][2]];
      this.rig.bones[def.upper].rotation.set(p[0] * DEG2RAD, p[1] * DEG2RAD, p[2] * DEG2RAD);
      const lr = pose.bones[def.lower];
      this.rig.bones[def.lower].rotation.set(p[3] * DEG2RAD, lr[1] * DEG2RAD, lr[2] * DEG2RAD);
    };

    // --- 1. Analytical 2-bone solution in upper bone's parent space ---
    this.setPose(pose);
    this.rig.root.updateMatrixWorld(true);

    const upperBone = this.rig.bones[def.upper];
    const lowerBone = this.rig.bones[def.lower];
    const parentBone = upperBone.parent!;
    parentBone.updateWorldMatrix(true, false);

    const world = this.rig.getBoneWorldPositions();
    const rootPosW = world[def.upper].clone();
    const midPosW = world[def.lower].clone();
    const effPosW = this.effectorWorld(limb);

    const upperLen = Math.max(1e-4, rootPosW.distanceTo(midPosW));
    const lowerLen = Math.max(1e-4, midPosW.distanceTo(effPosW));
    const maxReachM = upperLen + lowerLen;

    // Convert target into parent bone's local coordinate frame
    const invParent = parentBone.matrixWorld.clone().invert();
    const localOrigin = upperBone.position.clone();
    const localTarget = tgt.clone().applyMatrix4(invParent);
    const toTarget = localTarget.clone().sub(localOrigin);
    const rawDist = toTarget.length();
    const clampedDist = clamp(rawDist, Math.abs(upperLen - lowerLen) + 1e-4, maxReachM - 1e-4);

    // Law of cosines for knee/elbow hinge angle
    const cosInterior = clamp(
      (upperLen * upperLen + lowerLen * lowerLen - clampedDist * clampedDist) / (2 * upperLen * lowerLen),
      -1,
      1
    );
    const interior = Math.acos(cosInterior);
    // In AnimeDummyRig: knees bend +X (shin goes backward -Z), elbows bend -X (forearm goes forward +Z)
    const hingeSign = def.isLeg ? 1 : -1;
    const bendAngle = Math.PI - interior;
    const analyticHingeDeg = clamp(hingeSign * bendAngle * RAD2DEG, lo[3], hi[3]);

    // Angle between upper bone and root->target vector
    const cosAlpha = clamp(
      (upperLen * upperLen + clampedDist * clampedDist - lowerLen * lowerLen) / (2 * upperLen * clampedDist),
      -1,
      1
    );
    const alpha = Math.acos(cosAlpha);

    // Determine anatomical pole direction (where the knee/elbow points) in parent local space
    let poleDir: THREE.Vector3;
    if (poleHint) {
      poleDir = new THREE.Vector3(poleHint[0], poleHint[1], poleHint[2]).applyMatrix4(invParent).sub(localOrigin);
    } else if (def.isLeg) {
      // Knees bend forward (+Z) and very slightly outward
      poleDir = new THREE.Vector3(limb === 'leftLeg' ? 0.15 : -0.15, 0, 1);
    } else {
      // Elbows point backward (-Z) and outward (+/-X)
      poleDir = new THREE.Vector3(limb === 'leftArm' ? 0.65 : -0.65, -0.25, -0.85);
    }
    if (poleDir.lengthSq() < 1e-6) poleDir.set(0, 0, def.isLeg ? 1 : -1);
    poleDir.normalize();

    const dirToTarget = rawDist > 1e-5 ? toTarget.clone().divideScalar(rawDist) : new THREE.Vector3(0, -1, 0);
    // Bend axis perpendicular to dirToTarget and poleDir
    let bendAxis = new THREE.Vector3().crossVectors(dirToTarget, poleDir);
    if (bendAxis.lengthSq() < 1e-6) {
      bendAxis = new THREE.Vector3(1, 0, 0);
    } else {
      bendAxis.normalize();
    }
    // Desired upper-limb direction (from shoulder/hip to elbow/knee)
    const desiredUpperDir = dirToTarget.clone().applyAxisAngle(bendAxis, alpha).normalize();

    // Build orthonormal basis for upper bone where local -Y aligns with desiredUpperDir
    // and local +Z aligns with the plane normal (so knee +X bends backward / elbow -X bends forward)
    const yAxis = desiredUpperDir.clone().negate();
    let xAxis = new THREE.Vector3().crossVectors(yAxis, poleDir);
    if (xAxis.lengthSq() < 1e-6) xAxis.set(1, 0, 0);
    else xAxis.normalize();
    // For legs, +Z should point toward poleDir (knee forward); for arms, -Z points toward poleDir (elbow back)
    if (def.isLeg) {
      // zAxis = xAxis x yAxis -> check dot with poleDir
      const zTest = new THREE.Vector3().crossVectors(xAxis, yAxis);
      if (zTest.dot(poleDir) < 0) xAxis.negate();
    } else {
      const zTest = new THREE.Vector3().crossVectors(xAxis, yAxis);
      if (zTest.dot(poleDir) > 0) xAxis.negate();
    }
    const zAxis = new THREE.Vector3().crossVectors(xAxis, yAxis).normalize();
    const rotMat = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
    const euler = new THREE.Euler().setFromRotationMatrix(rotMat, 'XYZ');

    const analyticParams = [
      clamp(euler.x * RAD2DEG, lo[0], hi[0]),
      clamp(euler.y * RAD2DEG, lo[1], hi[1]),
      clamp(euler.z * RAD2DEG, lo[2], hi[2]),
      analyticHingeDeg,
    ];

    applyParams(analyticParams);
    let bestErr = this.effectorWorld(limb).distanceTo(tgt);

    // --- 2. Fast micro-polish (accounts for effector Z-offset & joint limits) ---
    if (bestErr > 0.004) {
      const start = [...pose.bones[def.upper], pose.bones[def.lower][0]];
      const cost = (p: number[]) => {
        applyParams(p);
        const d = this.effectorWorld(limb).distanceTo(tgt);
        let reg = 0;
        for (let i = 0; i < 4; i++) reg += ((p[i] - start[i]) / 180) ** 2;
        return d * d + 0.0002 * reg;
      };
      const p = [...analyticParams];
      let bestCost = cost(p);
      const minStep = fastOnly ? 0.5 : 0.05;
      const maxIter = fastOnly ? 6 : 24;
      for (let step = fastOnly ? 8 : 16; step >= minStep; step /= 2) {
        let improved = true;
        let guard = 0;
        while (improved && guard++ < maxIter) {
          improved = false;
          for (let i = 0; i < 4; i++) {
            for (const dir of [1, -1]) {
              const trial = [...p];
              trial[i] = clamp(trial[i] + dir * step, lo[i], hi[i]);
              if (trial[i] === p[i]) continue;
              const c = cost(trial);
              if (c < bestCost - 1e-10) {
                bestCost = c;
                p[i] = trial[i];
                improved = true;
              }
            }
          }
        }
      }
      applyParams(p.map((v) => Number(v.toFixed(2))));
    } else {
      applyParams(analyticParams.map((v) => Number(v.toFixed(2))));
    }

    const eff = this.effectorWorld(limb);
    const errorM = eff.distanceTo(tgt);
    return {
      pose,
      errorM: Number(errorM.toFixed(4)),
      reached: errorM < 0.012,
      maxReachM: Number(maxReachM.toFixed(3)),
      effector: round3(eff),
    };
  }

  /**
   * Aims the head (and optionally a fraction of the chest) at a world-space point, within anatomy limits.
   */
  solveLookAt(basePose: PoseData, target: Vec3, respectAnatomy: boolean, chestWeight = 0.35): PoseData {
    const pose = clonePose(basePose);
    this.setPose(pose);
    this.rig.root.updateMatrixWorld(true);

    const tgt = new THREE.Vector3(target[0], target[1], target[2]);
    const headPos = new THREE.Vector3();
    this.rig.bones.head.getWorldPosition(headPos);
    const toTgtW = tgt.clone().sub(headPos);
    if (toTgtW.lengthSq() < 1e-6) return pose;

    // Convert direction into spine's world frame (parent of chest) so lookAt stays accurate in crouches/lunges
    const spineQuat = new THREE.Quaternion();
    this.rig.bones.spine.getWorldQuaternion(spineQuat);
    const localDir = toTgtW.clone().applyQuaternion(spineQuat.clone().invert()).normalize();

    const yawDeg = Math.atan2(localDir.x, localDir.z) * RAD2DEG;
    const horiz = Math.max(1e-4, Math.hypot(localDir.x, localDir.z));
    // In Three.js XYZ Euler, looking UP (+Y) is negative X pitch
    const pitchDeg = -Math.atan2(localDir.y, horiz) * RAD2DEG;

    const w = clamp(chestWeight, 0, 0.7);
    const limC = HUMAN_BONE_LIMITS.chest;
    const limH = HUMAN_BONE_LIMITS.head;

    const chestYaw = respectAnatomy ? clamp(yawDeg * w, limC.min[1], limC.max[1]) : yawDeg * w;
    const chestPitch = respectAnatomy ? clamp(pitchDeg * w * 0.6, limC.min[0], limC.max[0]) : pitchDeg * w * 0.6;
    pose.bones.chest = [Number(chestPitch.toFixed(2)), Number(chestYaw.toFixed(2)), pose.bones.chest[2]];

    const remYaw = yawDeg - chestYaw;
    const remPitch = pitchDeg - chestPitch;
    const headYaw = respectAnatomy ? clamp(remYaw, limH.min[1], limH.max[1]) : remYaw;
    const headPitch = respectAnatomy ? clamp(remPitch, limH.min[0], limH.max[0]) : remPitch;
    pose.bones.head = [Number(headPitch.toFixed(2)), Number(headYaw.toFixed(2)), pose.bones.head[2]];

    return respectAnatomy ? clampPoseToHumanLimits(pose) : pose;
  }

  /**
   * 1-call full-body constraint solver for LLMs and interactive posing:
   * applies root/facing, optional lookAt, right/left hands (or two-handed weapon grip), and feet / ground planting.
   */
  solvePoseIK(basePose: PoseData, req: FullPoseIkRequest, respectAnatomy: boolean): FullPoseIkResult {
    let pose = clonePose(basePose);
    const limbs: FullPoseIkResult['limbs'] = {};

    if (req.rootPos) pose.rootPos = [...req.rootPos];
    if (req.facingDeg !== undefined) pose.bones.hips = [pose.bones.hips[0], req.facingDeg, pose.bones.hips[2]];
    if (req.rightWrist) pose.bones.rightHand = [...req.rightWrist];
    if (req.leftWrist) pose.bones.leftHand = [...req.leftWrist];
    if (req.rightAnkle) pose.bones.rightFoot = [...req.rightAnkle];
    if (req.leftAnkle) pose.bones.leftFoot = [...req.leftAnkle];
    if (respectAnatomy && (req.rightWrist || req.leftWrist || req.rightAnkle || req.leftAnkle)) {
      pose = clampPoseToHumanLimits(pose);
    }

    if (req.lookAt) {
      pose = this.solveLookAt(pose, req.lookAt, respectAnatomy, req.chestLookWeight ?? 0.35);
    }

    if (req.rightHand) {
      const r = this.solveLimb(pose, 'rightArm', req.rightHand, respectAnatomy, req.poleHints?.rightArm);
      pose = r.pose;
      limbs.rightArm = { errorM: r.errorM, reached: r.reached, achieved: r.effector };
    }

    if (req.gripRightProp) {
      this.setPose(pose);
      const gripW = this.rightPropGripWorld(req.gripOffsetM ?? -0.1);
      const r = this.solveLimb(pose, 'leftArm', [gripW.x, gripW.y, gripW.z], respectAnatomy, req.poleHints?.leftArm);
      pose = r.pose;
      limbs.leftArm = { errorM: r.errorM, reached: r.reached, achieved: r.effector };
    } else if (req.leftHand) {
      const r = this.solveLimb(pose, 'leftArm', req.leftHand, respectAnatomy, req.poleHints?.leftArm);
      pose = r.pose;
      limbs.leftArm = { errorM: r.errorM, reached: r.reached, achieved: r.effector };
    }

    const groundY = req.groundY ?? 0;
    const currentEff = req.plantFeet ? this.report(pose).effectors : null;

    const leftFootTarget: Vec3 | undefined =
      req.leftFoot ?? (req.plantFeet && currentEff ? [currentEff.leftLeg[0], groundY, currentEff.leftLeg[2]] : undefined);
    const rightFootTarget: Vec3 | undefined =
      req.rightFoot ?? (req.plantFeet && currentEff ? [currentEff.rightLeg[0], groundY, currentEff.rightLeg[2]] : undefined);

    if (leftFootTarget) {
      const r = this.solveLimb(pose, 'leftLeg', leftFootTarget, respectAnatomy, req.poleHints?.leftLeg);
      pose = r.pose;
      limbs.leftLeg = { errorM: r.errorM, reached: r.reached, achieved: r.effector };
    }
    if (rightFootTarget) {
      const r = this.solveLimb(pose, 'rightLeg', rightFootTarget, respectAnatomy, req.poleHints?.rightLeg);
      pose = r.pose;
      limbs.rightLeg = { errorM: r.errorM, reached: r.reached, achieved: r.effector };
    }

    if (respectAnatomy) pose = clampPoseToHumanLimits(pose);
    return { pose, limbs, effectors: this.report(pose).effectors };
  }

  /** Converts a point given relative to the actor (x = actor's left, y = up, z = forward) into world space. */
  static actorRelativeToWorld(pose: PoseData, local: Vec3): Vec3 {
    const yaw = pose.bones.hips[1] * DEG2RAD;
    const v = new THREE.Vector3(local[0], local[1], local[2]).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    return [pose.rootPos[0] + v.x, v.y, pose.rootPos[2] + v.z];
  }
}

export const LIMB_LABELS: Record<LimbId, string> = Object.fromEntries(
  Object.entries(LIMB_DEFS).map(([k, v]) => [k, v.label])
) as Record<LimbId, string>;
