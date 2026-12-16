import { BONE_LIST, BoneName, PoseData, Vec3 } from './types';

export interface BoneLimits {
  min: Vec3; // degrees [x, y, z]
  max: Vec3; // degrees [x, y, z]
}

// Realistic human anatomical range-of-motion (ROM) limits in degrees.
// Prevents backward elbows/knees, owl-neck twists, and limb-through-torso clipping.
export const HUMAN_BONE_LIMITS: Record<BoneName, BoneLimits> = {
  // Hips Y is the actor's facing (root yaw), not a joint, so it is effectively unbounded.
  // A character facing 180 deg can still twist +/-60 deg without being clamped.
  hips: { min: [-75, -720, -55], max: [75, 720, 55] },
  spine: { min: [-26, -35, -24], max: [42, 35, 24] },
  chest: { min: [-24, -40, -24], max: [34, 40, 24] },
  neck: { min: [-32, -50, -28], max: [38, 50, 28] },
  head: { min: [-35, -62, -30], max: [38, 62, 30] },

  // Shoulders: the outer envelope. Reaching inward (Z) and swinging across (Y) toward the other
  // side is only allowed once the arm is raised forward; see crossBodyReach below.
  leftUpperArm: { min: [-160, -85, -60], max: [75, 85, 118] },
  rightUpperArm: { min: [-160, -85, -118], max: [75, 85, 60] },

  // Elbows: hinge flexion only (negative X = bend forward, never hyperextend > 0).
  // Y is forearm twist (pronation and supination), about 80 degrees each way in a real arm.
  leftLowerArm: { min: [-142, -80, -8], max: [0, 80, 8] },
  rightLowerArm: { min: [-142, -80, -8], max: [0, 80, 8] },

  // Wrists: flexion/extension X [-75, 75], twist/pronation Y [-45, 45], radial/ulnar deviation Z [-35, 35]
  leftHand: { min: [-75, -45, -35], max: [75, 45, 35] },
  rightHand: { min: [-75, -45, -35], max: [75, 45, 35] },

  // Hips/Thighs: prevent thighs clipping through each other on Z
  leftUpperLeg: { min: [-122, -32, -6], max: [48, 42, 62] },
  rightUpperLeg: { min: [-122, -42, -62], max: [48, 32, 6] },

  // Knees: hinge flexion only (positive X = bend backward, never bend forward < 0)
  leftLowerLeg: { min: [0, -10, -4], max: [142, 10, 4] },
  rightLowerLeg: { min: [0, -10, -4], max: [142, 10, 4] },

  // Ankles: dorsiflexion/plantarflexion X [-45, 65], yaw Y [-25, 25], inversion/eversion Z [-30, 30]
  leftFoot: { min: [-45, -25, -30], max: [65, 25, 30] },
  rightFoot: { min: [-45, -25, -30], max: [65, 25, 30] },
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * How far an upper arm may reach across the front of the body. A hanging arm cannot move inward
 * (it would pass through the torso), but an arm raised forward can: that is how both hands meet
 * on a sword hilt. 0 with the arm down, 1 once it is raised 70 degrees forward.
 */
function crossBodyReach(flexX: number): number {
  return clamp((-flexX - 20) / 50, 0, 1);
}

export function clampBoneRotation(bone: BoneName, rot: Vec3): Vec3 {
  const lim = HUMAN_BONE_LIMITS[bone];
  const min: Vec3 = [...lim.min];
  const max: Vec3 = [...lim.max];
  if (bone === 'rightUpperArm' || bone === 'leftUpperArm') {
    const reach = crossBodyReach(clamp(rot[0], lim.min[0], lim.max[0]));
    const inwardZ = 8 + 52 * reach;
    const acrossY = 45 + 40 * reach;
    if (bone === 'rightUpperArm') {
      max[2] = inwardZ;
      max[1] = acrossY;
    } else {
      min[2] = -inwardZ;
      min[1] = -acrossY;
    }
  }
  return [clamp(rot[0], min[0], max[0]), clamp(rot[1], min[1], max[1]), clamp(rot[2], min[2], max[2])];
}

export function clampPoseToHumanLimits(pose: PoseData): PoseData {
  const bones = {} as Record<BoneName, Vec3>;
  for (const b of BONE_LIST) {
    bones[b.name] = clampBoneRotation(b.name, pose.bones[b.name] ?? [0, 0, 0]);
  }
  return {
    // Allow prone/supine fallen poses down to floor contact (hips base ~0.96 m -> min ~0.04 m) without underground sinks.
    rootPos: [pose.rootPos[0], Math.max(-0.92, pose.rootPos[1]), pose.rootPos[2]],
    bones,
  };
}
