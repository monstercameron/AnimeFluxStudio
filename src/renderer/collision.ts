import * as THREE from 'three';
import { clampPoseToHumanLimits, HUMAN_BONE_LIMITS } from '../core/anatomy';
import { clonePose } from '../core/timing';
import { resolveEnvironment } from '../core/environments';
import { evaluatePoseAtTime } from '../core/timing';
import type { BoneName, PoseData, PropId, ShotState, StageProp, StagePropKind, Vec3 } from '../core/types';
import type { AnimeDummyRig } from './AnimeDummyRig';

/**
 * Collision detection and resolution for posed characters, their weapons, stage props and the
 * ground. Works on the real AnimeDummyRig hierarchy, so it runs the same in the Studio viewport
 * and headless in the MCP server.
 *
 * Bodies are approximated by capsules that follow the rig's mesh parts; props by vertical
 * cylinders and boxes. Resolution only moves character roots (never rewrites the authored limb
 * poses): characters are pushed apart, out of props and up out of the ground. Self-intersections
 * are reported, and fixSelfCollisions() can nudge the offending limb when baking keyframes.
 */

export type CollisionPart =
  | 'pelvis'
  | 'torso'
  | 'chest'
  | 'head'
  | 'leftUpperArm'
  | 'leftLowerArm'
  | 'rightUpperArm'
  | 'rightLowerArm'
  | 'leftUpperLeg'
  | 'leftLowerLeg'
  | 'rightUpperLeg'
  | 'rightLowerLeg'
  | 'leftFoot'
  | 'rightFoot'
  | 'rightBlade'
  | 'leftBlade';

export interface CollisionCapsule {
  actorId: string;
  part: CollisionPart;
  kind: 'body' | 'blade';
  a: THREE.Vector3;
  b: THREE.Vector3;
  r: number;
}

export type ContactKind = 'body' | 'blade' | 'clash' | 'self' | 'ground' | 'prop';

export interface CollisionContact {
  kind: ContactKind;
  actorId: string;
  part: CollisionPart;
  otherActorId?: string;
  otherPart?: CollisionPart;
  propId?: string;
  depth: number; // meters of interpenetration
  point: THREE.Vector3; // world, midway between the surfaces
  normal: THREE.Vector3; // pushes actorId's part out (away from the other thing)
}

// ---------------------------------------------------------------------------------------------
// Body capsules (bone-local endpoints and radii, matching AnimeDummyRig's mesh parts)

const BODY_CAPSULES: Array<{ part: CollisionPart; bone: BoneName; a: Vec3; b: Vec3; r: number }> = [
  { part: 'pelvis', bone: 'hips', a: [0, -0.01, 0], b: [0, 0.02, 0], r: 0.12 },
  { part: 'torso', bone: 'spine', a: [0, 0.03, 0], b: [0, 0.16, 0], r: 0.11 },
  { part: 'chest', bone: 'chest', a: [0, 0.06, 0], b: [0, 0.2, 0], r: 0.13 },
  { part: 'head', bone: 'head', a: [0, 0.1, 0], b: [0, 0.13, 0], r: 0.115 },
  { part: 'leftUpperArm', bone: 'leftUpperArm', a: [0, -0.04, 0], b: [0, -0.25, 0], r: 0.045 },
  { part: 'leftLowerArm', bone: 'leftLowerArm', a: [0, -0.03, 0], b: [0, -0.29, 0.01], r: 0.04 },
  { part: 'rightUpperArm', bone: 'rightUpperArm', a: [0, -0.04, 0], b: [0, -0.25, 0], r: 0.045 },
  { part: 'rightLowerArm', bone: 'rightLowerArm', a: [0, -0.03, 0], b: [0, -0.29, 0.01], r: 0.04 },
  { part: 'leftUpperLeg', bone: 'leftUpperLeg', a: [0, -0.05, 0], b: [0, -0.37, 0], r: 0.06 },
  { part: 'leftLowerLeg', bone: 'leftLowerLeg', a: [0, -0.04, 0], b: [0, -0.36, 0], r: 0.048 },
  { part: 'rightUpperLeg', bone: 'rightUpperLeg', a: [0, -0.05, 0], b: [0, -0.37, 0], r: 0.06 },
  { part: 'rightLowerLeg', bone: 'rightLowerLeg', a: [0, -0.04, 0], b: [0, -0.36, 0], r: 0.048 },
  { part: 'leftFoot', bone: 'leftFoot', a: [0, -0.015, -0.03], b: [0, -0.015, 0.12], r: 0.034 },
  { part: 'rightFoot', bone: 'rightFoot', a: [0, -0.015, -0.03], b: [0, -0.015, 0.12], r: 0.034 },
];

/** Blade span along the prop socket's +Y axis, for hand props that can cut or block. */
const BLADE_SPANS: Partial<Record<PropId, { from: number; to: number; r: number }>> = {
  katana: { from: 0.075, to: 0.99, r: 0.016 },
  bokken: { from: 0.06, to: 0.96, r: 0.018 },
  wakizashi: { from: 0.06, to: 0.68, r: 0.015 },
  odachi: { from: 0.1, to: 1.56, r: 0.02 },
  saya: { from: -0.08, to: 0.84, r: 0.022 },
  naginata: { from: -0.68, to: 1.62, r: 0.024 },
  yari: { from: -0.7, to: 1.62, r: 0.02 },
  bo_staff: { from: -0.54, to: 1.26, r: 0.019 },
  kanabo: { from: 0.12, to: 1.06, r: 0.055 },
  greatsword: { from: 0.1, to: 1.62, r: 0.045 },
  longsword: { from: 0.08, to: 1.15, r: 0.022 },
  scimitar: { from: 0.08, to: 0.92, r: 0.024 },
  rapier: { from: 0.08, to: 1.12, r: 0.012 },
  energy_saber: { from: 0.11, to: 1.09, r: 0.018 },
  dagger: { from: 0.05, to: 0.38, r: 0.016 },
  kunai: { from: 0.05, to: 0.27, r: 0.02 },
  staff: { from: -0.5, to: 1.23, r: 0.02 },
};

const _m = new THREE.Vector3();

function meanScale(obj: THREE.Object3D): number {
  obj.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), _m);
  return (Math.abs(_m.x) + Math.abs(_m.z)) / 2;
}

export function buildActorCapsules(rig: AnimeDummyRig, actorId: string): CollisionCapsule[] {
  rig.root.updateMatrixWorld(true);
  const out: CollisionCapsule[] = [];
  for (const def of BODY_CAPSULES) {
    const bone = rig.bones[def.bone];
    out.push({
      actorId,
      part: def.part,
      kind: 'body',
      a: new THREE.Vector3(...def.a).applyMatrix4(bone.matrixWorld),
      b: new THREE.Vector3(...def.b).applyMatrix4(bone.matrixWorld),
      r: def.r * meanScale(bone),
    });
  }
  for (const socket of rig.getPropSockets()) {
    const span = BLADE_SPANS[socket.propId];
    if (!span) continue;
    out.push({
      actorId,
      part: socket.side === 'right' ? 'rightBlade' : 'leftBlade',
      kind: 'blade',
      a: new THREE.Vector3(0, span.from, 0).applyMatrix4(socket.group.matrixWorld),
      b: new THREE.Vector3(0, span.to, 0).applyMatrix4(socket.group.matrixWorld),
      r: span.r,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Stage prop colliders

type PropPrim =
  | { type: 'cyl'; x: number; z: number; r: number; y0: number; y1: number }
  | { type: 'box'; c: Vec3; h: Vec3 };

const PROP_PRIMS: Record<StagePropKind, PropPrim[]> = {
  pillar: [{ type: 'cyl', x: 0, z: 0, r: 0.28, y0: 0, y1: 1 }],
  wall: [{ type: 'box', c: [0, 0.5, 0], h: [1, 0.5, 0.1] }],
  crate: [{ type: 'box', c: [0, 0.3, 0], h: [0.3, 0.3, 0.3] }],
  rock: [{ type: 'cyl', x: 0, z: 0, r: 0.4, y0: 0, y1: 0.5 }],
  tree: [
    { type: 'cyl', x: 0, z: 0, r: 0.14, y0: 0, y1: 1.4 },
    { type: 'cyl', x: 0, z: 0, r: 0.55, y0: 1.35, y1: 2.4 },
  ],
  bamboo: [
    { type: 'cyl', x: 0, z: 0, r: 0.045, y0: 0, y1: 4.2 },
    { type: 'cyl', x: 0.28, z: 0.12, r: 0.045, y0: 0, y1: 3.8 },
    { type: 'cyl', x: -0.22, z: 0.2, r: 0.045, y0: 0, y1: 4.4 },
    { type: 'cyl', x: 0.12, z: -0.26, r: 0.045, y0: 0, y1: 3.5 },
    { type: 'cyl', x: -0.3, z: -0.18, r: 0.045, y0: 0, y1: 3.9 },
  ],
  lantern: [
    { type: 'cyl', x: 0, z: 0, r: 0.08, y0: 0, y1: 0.8 },
    { type: 'box', c: [0, 0.93, 0], h: [0.15, 0.13, 0.15] },
    { type: 'cyl', x: 0, z: 0, r: 0.2, y0: 1.06, y1: 1.26 },
  ],
  torii: [
    { type: 'cyl', x: -1.1, z: 0, r: 0.12, y0: 0, y1: 2.6 },
    { type: 'cyl', x: 1.1, z: 0, r: 0.12, y0: 0, y1: 2.6 },
    { type: 'box', c: [0, 2.68, 0], h: [1.5, 0.08, 0.11] },
    { type: 'box', c: [0, 2.3, 0], h: [1.25, 0.055, 0.07] },
  ],
  weapon_rack: [{ type: 'box', c: [0, 0.42, 0], h: [0.56, 0.42, 0.18] }],
  wooden_fence: [{ type: 'box', c: [0, 0.66, 0], h: [1.2, 0.66, 0.07] }],
  shrine_bell: [
    { type: 'cyl', x: -0.75, z: 0, r: 0.09, y0: 0, y1: 2.2 },
    { type: 'cyl', x: 0.75, z: 0, r: 0.09, y0: 0, y1: 2.2 },
    { type: 'cyl', x: 0, z: 0, r: 0.36, y0: 0.89, y1: 1.67 },
  ],
  water_basin: [{ type: 'cyl', x: 0, z: 0, r: 0.4, y0: 0, y1: 0.72 }],
  platform: [{ type: 'box', c: [0, 0.15, 0], h: [1, 0.15, 1] }],
  stairs: [0, 1, 2, 3].map((i) => ({
    type: 'box' as const,
    c: [0, 0.075 * (i + 1), 0.45 - i * 0.3] as Vec3,
    h: [0.8, 0.075 * (i + 1), 0.15] as Vec3,
  })),
};

export interface PropCollider {
  propId: string;
  center: THREE.Vector3; // for broad phase
  radius: number;
  prims: Array<
    | { type: 'cyl'; x: number; z: number; r: number; y0: number; y1: number }
    | { type: 'box'; c: THREE.Vector3; h: Vec3; rotY: number }
  >;
}

export function buildPropColliders(props: StageProp[] | undefined): PropCollider[] {
  return (props ?? []).map((p) => {
    const rotY = (p.rotationYDeg * Math.PI) / 180;
    const [sx, sy, sz] = p.scale;
    const origin = new THREE.Vector3(...p.position);
    const toWorld = (x: number, y: number, z: number) =>
      new THREE.Vector3(x * sx, y * sy, z * sz).applyAxisAngle(new THREE.Vector3(0, 1, 0), rotY).add(origin);
    let radius = 0;
    const prims: PropCollider['prims'] = PROP_PRIMS[p.kind].map((prim) => {
      if (prim.type === 'cyl') {
        const c = toWorld(prim.x, 0, prim.z);
        const r = prim.r * Math.max(Math.abs(sx), Math.abs(sz));
        radius = Math.max(radius, c.distanceTo(origin) + r, prim.y1 * sy);
        return { type: 'cyl' as const, x: c.x, z: c.z, r, y0: origin.y + prim.y0 * sy, y1: origin.y + prim.y1 * sy };
      }
      const c = toWorld(prim.c[0], prim.c[1], prim.c[2]);
      const h: Vec3 = [prim.h[0] * Math.abs(sx), prim.h[1] * Math.abs(sy), prim.h[2] * Math.abs(sz)];
      radius = Math.max(radius, c.distanceTo(origin) + Math.hypot(h[0], h[1], h[2]));
      return { type: 'box' as const, c, h, rotY };
    });
    return { propId: p.id, center: origin, radius, prims };
  });
}

// ---------------------------------------------------------------------------------------------
// Narrow phase

/** Closest points between segments p1q1 and p2q2 (Ericson, Real-Time Collision Detection 5.1.9). */
function closestSegmentPoints(
  p1: THREE.Vector3,
  q1: THREE.Vector3,
  p2: THREE.Vector3,
  q2: THREE.Vector3,
  c1: THREE.Vector3,
  c2: THREE.Vector3
) {
  const d1 = new THREE.Vector3().subVectors(q1, p1);
  const d2 = new THREE.Vector3().subVectors(q2, p2);
  const r = new THREE.Vector3().subVectors(p1, p2);
  const a = d1.dot(d1);
  const e = d2.dot(d2);
  const f = d2.dot(r);
  let s = 0;
  let t = 0;
  if (a <= 1e-9 && e <= 1e-9) {
    s = t = 0;
  } else if (a <= 1e-9) {
    t = THREE.MathUtils.clamp(f / e, 0, 1);
  } else {
    const c = d1.dot(r);
    if (e <= 1e-9) {
      s = THREE.MathUtils.clamp(-c / a, 0, 1);
    } else {
      const b = d1.dot(d2);
      const denom = a * e - b * b;
      s = denom > 1e-9 ? THREE.MathUtils.clamp((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = THREE.MathUtils.clamp(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = THREE.MathUtils.clamp((b - c) / a, 0, 1);
      }
    }
  }
  c1.copy(p1).addScaledVector(d1, s);
  c2.copy(p2).addScaledVector(d2, t);
}

function capsuleVsCapsule(A: CollisionCapsule, B: CollisionCapsule): { depth: number; point: THREE.Vector3; normal: THREE.Vector3 } | null {
  const ca = new THREE.Vector3();
  const cb = new THREE.Vector3();
  closestSegmentPoints(A.a, A.b, B.a, B.b, ca, cb);
  const dist = ca.distanceTo(cb);
  const depth = A.r + B.r - dist;
  if (depth <= 0) return null;
  // Normal pushes A away from B
  const normal = dist > 1e-6 ? new THREE.Vector3().subVectors(ca, cb).divideScalar(dist) : new THREE.Vector3(1, 0, 0);
  const point = ca.clone().addScaledVector(normal, -(A.r - depth / 2));
  return { depth, point, normal };
}

/** Sphere vs prop primitive: depth and outward normal (pointing from the prop to the sphere). */
function sphereVsPrim(
  c: THREE.Vector3,
  r: number,
  prim: PropCollider['prims'][number]
): { depth: number; normal: THREE.Vector3 } | null {
  if (prim.type === 'cyl') {
    if (c.y + r <= prim.y0 || c.y - r >= prim.y1) return null;
    const dx = c.x - prim.x;
    const dz = c.z - prim.z;
    const d = Math.hypot(dx, dz);
    const side = r + prim.r - d;
    if (side <= 0) return null;
    const top = prim.y1 - (c.y - r);
    const n = d > 1e-6 ? new THREE.Vector3(dx / d, 0, dz / d) : new THREE.Vector3(1, 0, 0);
    // Resting on top (sphere center above the top, inside the footprint): push up
    if (c.y > prim.y1 && d < prim.r && top < side) return { depth: top, normal: new THREE.Vector3(0, 1, 0) };
    return { depth: side, normal: n };
  }
  // Oriented box (rotation about Y only)
  const local = c.clone().sub(prim.c).applyAxisAngle(new THREE.Vector3(0, 1, 0), -prim.rotY);
  const cl = new THREE.Vector3(
    THREE.MathUtils.clamp(local.x, -prim.h[0], prim.h[0]),
    THREE.MathUtils.clamp(local.y, -prim.h[1], prim.h[1]),
    THREE.MathUtils.clamp(local.z, -prim.h[2], prim.h[2])
  );
  const diff = local.clone().sub(cl);
  const dist = diff.length();
  let depth: number;
  let nLocal: THREE.Vector3;
  if (dist > 1e-6) {
    depth = r - dist;
    if (depth <= 0) return null;
    nLocal = diff.divideScalar(dist);
  } else {
    // Center inside the box: leave through the nearest face
    const faces = [
      { d: prim.h[0] - local.x, n: new THREE.Vector3(1, 0, 0) },
      { d: prim.h[0] + local.x, n: new THREE.Vector3(-1, 0, 0) },
      { d: prim.h[1] - local.y, n: new THREE.Vector3(0, 1, 0) },
      { d: prim.h[1] + local.y, n: new THREE.Vector3(0, -1, 0) },
      { d: prim.h[2] - local.z, n: new THREE.Vector3(0, 0, 1) },
      { d: prim.h[2] + local.z, n: new THREE.Vector3(0, 0, -1) },
    ].sort((p, q) => p.d - q.d);
    depth = r + faces[0].d;
    nLocal = faces[0].n;
  }
  return { depth, normal: nLocal.applyAxisAngle(new THREE.Vector3(0, 1, 0), prim.rotY) };
}

function capsuleVsProp(cap: CollisionCapsule, prop: PropCollider): { depth: number; point: THREE.Vector3; normal: THREE.Vector3 } | null {
  const len = cap.a.distanceTo(cap.b);
  const n = Math.min(8, Math.max(2, Math.ceil(len / Math.max(0.02, cap.r)) + 1));
  let best: { depth: number; point: THREE.Vector3; normal: THREE.Vector3 } | null = null;
  const c = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    c.lerpVectors(cap.a, cap.b, i / (n - 1));
    for (const prim of prop.prims) {
      const hit = sphereVsPrim(c, cap.r, prim);
      if (hit && (!best || hit.depth > best.depth)) {
        best = { depth: hit.depth, normal: hit.normal, point: c.clone().addScaledVector(hit.normal, -(cap.r - hit.depth / 2)) };
      }
    }
  }
  return best;
}

// Same-actor pairs worth checking (adjacent segments always touch at joints and are skipped)
const SELF_PAIRS: Array<[CollisionPart, CollisionPart]> = [
  ['leftLowerArm', 'pelvis'],
  ['leftLowerArm', 'torso'],
  ['leftLowerArm', 'chest'],
  ['leftLowerArm', 'head'],
  ['rightLowerArm', 'pelvis'],
  ['rightLowerArm', 'torso'],
  ['rightLowerArm', 'chest'],
  ['rightLowerArm', 'head'],
  ['leftUpperArm', 'head'],
  ['rightUpperArm', 'head'],
  ['leftLowerArm', 'leftUpperLeg'],
  ['rightLowerArm', 'rightUpperLeg'],
  ['leftLowerLeg', 'rightLowerLeg'],
  ['leftFoot', 'rightFoot'],
  ['leftFoot', 'rightLowerLeg'],
  ['rightFoot', 'leftLowerLeg'],
  ['leftLowerLeg', 'rightUpperLeg'],
  ['rightLowerLeg', 'leftUpperLeg'],
  ...(['pelvis', 'torso', 'chest', 'head', 'leftUpperLeg', 'rightUpperLeg', 'leftLowerLeg', 'rightLowerLeg'] as CollisionPart[]).flatMap(
    (p) =>
      [
        ['rightBlade', p],
        ['leftBlade', p],
      ] as Array<[CollisionPart, CollisionPart]>
  ),
];

export interface DetectOptions {
  includeSelf?: boolean;
  groundY?: number;
  minDepth?: number; // ignore contacts shallower than this (meters)
}

export interface CollisionActor {
  id: string;
  rig: AnimeDummyRig;
}

/** Every contact in the current rig poses. Contacts of a pair are reported once per part pair. */
export function detectContacts(
  actors: CollisionActor[],
  props: PropCollider[],
  opts: DetectOptions = {}
): CollisionContact[] {
  const groundY = opts.groundY ?? 0;
  const minDepth = opts.minDepth ?? 0.005;
  const caps = new Map(actors.map((a) => [a.id, buildActorCapsules(a.rig, a.id)]));
  const out: CollisionContact[] = [];

  // Actor vs actor
  for (let i = 0; i < actors.length; i++) {
    for (let j = i + 1; j < actors.length; j++) {
      const A = caps.get(actors[i].id)!;
      const B = caps.get(actors[j].id)!;
      const hipsA = A.find((c) => c.part === 'pelvis')!.a;
      const hipsB = B.find((c) => c.part === 'pelvis')!.a;
      if (hipsA.distanceTo(hipsB) > 4) continue; // broad phase: arms + blades reach < 2m each
      for (const ca of A) {
        for (const cb of B) {
          const hit = capsuleVsCapsule(ca, cb);
          if (!hit || hit.depth < minDepth) continue;
          const kind: ContactKind =
            ca.kind === 'blade' && cb.kind === 'blade' ? 'clash' : ca.kind === 'blade' || cb.kind === 'blade' ? 'blade' : 'body';
          out.push({ kind, actorId: ca.actorId, part: ca.part, otherActorId: cb.actorId, otherPart: cb.part, ...hit });
        }
      }
    }
  }

  for (const actor of actors) {
    const A = caps.get(actor.id)!;
    const byPart = new Map(A.map((c) => [c.part, c]));
    const hips = byPart.get('pelvis')!.a;

    // Self
    if (opts.includeSelf !== false) {
      for (const [p, q] of SELF_PAIRS) {
        const ca = byPart.get(p);
        const cb = byPart.get(q);
        if (!ca || !cb) continue;
        const hit = capsuleVsCapsule(ca, cb);
        if (hit && hit.depth >= minDepth) out.push({ kind: 'self', actorId: actor.id, part: p, otherActorId: actor.id, otherPart: q, ...hit });
      }
    }

    // Ground: the lowest point of each body part
    for (const c of A) {
      if (c.kind !== 'body') continue;
      const low = c.a.y < c.b.y ? c.a : c.b;
      const depth = groundY - (low.y - c.r);
      if (depth >= minDepth) {
        out.push({ kind: 'ground', actorId: actor.id, part: c.part, depth, point: new THREE.Vector3(low.x, groundY, low.z), normal: new THREE.Vector3(0, 1, 0) });
      }
    }

    // Stage props
    for (const prop of props) {
      if (prop.center.distanceTo(hips) > prop.radius + 2.2) continue;
      for (const c of A) {
        if (c.kind !== 'body') continue;
        const hit = capsuleVsProp(c, prop);
        if (hit && hit.depth >= minDepth) out.push({ kind: 'prop', actorId: actor.id, part: c.part, propId: prop.propId, ...hit });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Resolution (root offsets only)

export interface ResolveActor extends CollisionActor {
  pose: PoseData;
}

export interface ResolveOptions {
  respectAnatomy?: boolean;
  groundY?: number;
  iterations?: number;
  margin?: number; // extra clearance added to every push (meters)
  bodies?: boolean; // push characters apart (body and blade-into-body contacts)
  props?: boolean; // push characters out of stage props
  ground?: boolean; // lift characters out of the ground
}

export interface ResolveResult {
  poses: Record<string, PoseData>;
  corrections: Record<string, Vec3>; // world-space root offsets that were applied
  contacts: CollisionContact[]; // what remains after resolving (incl. self contacts and clashes)
}

function horizontal(v: THREE.Vector3): THREE.Vector3 | null {
  const h = new THREE.Vector3(v.x, 0, v.z);
  const l = h.length();
  return l > 1e-4 ? h.divideScalar(l) : null;
}

/**
 * Moves character roots so bodies (and blades into bodies) stop interpenetrating, nobody stands
 * inside a prop and nobody sinks below the ground. Leaves each rig in its resolved pose.
 * Blade-vs-blade contact (a clash) is intended and never pushed apart.
 */
export function resolveCollisions(actors: ResolveActor[], props: PropCollider[], opts: ResolveOptions = {}): ResolveResult {
  const respect = opts.respectAnatomy ?? true;
  const iterations = opts.iterations ?? 16;
  const margin = opts.margin ?? 0.004;
  const poses: Record<string, PoseData> = {};
  const offsets: Record<string, THREE.Vector3> = {};
  for (const a of actors) {
    poses[a.id] = clonePose(a.pose);
    offsets[a.id] = new THREE.Vector3();
    a.rig.applyPose(poses[a.id], respect);
  }

  const applyOffset = (a: ResolveActor, delta: THREE.Vector3) => {
    offsets[a.id].add(delta);
    const s = a.rig.root.scale;
    const p = poses[a.id];
    p.rootPos = [p.rootPos[0] + delta.x / (s.x || 1), p.rootPos[1] + delta.y / (s.y || 1), p.rootPos[2] + delta.z / (s.z || 1)];
    a.rig.applyPose(p, respect);
  };

  for (let it = 0; it < iterations; it++) {
    const contacts = detectContacts(actors, opts.props === false ? [] : props, { includeSelf: false, groundY: opts.groundY, minDepth: 0.002 });
    if (contacts.length === 0) break;
    let moved = false;

    if (opts.bodies !== false) {
      for (let i = 0; i < actors.length; i++) {
        for (let j = i + 1; j < actors.length; j++) {
          const A = actors[i];
          const B = actors[j];
          let deepest: CollisionContact | null = null;
          for (const c of contacts) {
            if (c.kind !== 'body' && c.kind !== 'blade') continue;
            if (c.actorId === A.id && c.otherActorId === B.id && (!deepest || c.depth > deepest.depth)) deepest = c;
          }
          if (!deepest) continue;
          const hipsA = A.rig.bones.hips.getWorldPosition(new THREE.Vector3());
          const hipsB = B.rig.bones.hips.getWorldPosition(new THREE.Vector3());
          // Push along the contact normal projected to the ground plane (characters slide, never float)
          // Always separate along the line between the hips (ground plane): monotone, so contacts
          // with opposing normals can't push the pair back and forth
          const n = horizontal(hipsA.clone().sub(hipsB)) ?? horizontal(deepest.normal) ?? new THREE.Vector3(1, 0, 0);
          const cos = Math.max(0.5, Math.abs(deepest.normal.dot(n)));
          const push = Math.min(0.3, deepest.depth / cos + margin);
          applyOffset(A, n.clone().multiplyScalar(push / 2));
          applyOffset(B, n.clone().multiplyScalar(-push / 2));
          moved = true;
        }
      }
    }

    for (const a of actors) {
      if (opts.props !== false) {
        let deepest: CollisionContact | null = null;
        for (const c of contacts) if (c.kind === 'prop' && c.actorId === a.id && (!deepest || c.depth > deepest.depth)) deepest = c;
        if (deepest) {
          const n = deepest.normal.y > 0.9 ? new THREE.Vector3(0, 1, 0) : horizontal(deepest.normal) ?? new THREE.Vector3(1, 0, 0);
          applyOffset(a, n.multiplyScalar(Math.min(0.6, deepest.depth + margin)));
          moved = true;
        }
      }
      if (opts.ground !== false) {
        let depth = 0;
        for (const c of contacts) if (c.kind === 'ground' && c.actorId === a.id) depth = Math.max(depth, c.depth);
        if (depth > 0) {
          applyOffset(a, new THREE.Vector3(0, Math.min(0.6, depth), 0));
          moved = true;
        }
      }
    }
    if (!moved) break;
  }

  const corrections: Record<string, Vec3> = {};
  for (const a of actors) {
    const o = offsets[a.id];
    corrections[a.id] = [Number(o.x.toFixed(4)), Number(o.y.toFixed(4)), Number(o.z.toFixed(4))];
  }
  const contacts = detectContacts(actors, props, { groundY: opts.groundY });
  return { poses, corrections, contacts };
}

// ---------------------------------------------------------------------------------------------
// Self-collision fix (for baking keyframes)

const PART_LIMB: Partial<Record<CollisionPart, { upper: BoneName; lower: BoneName }>> = {
  leftUpperArm: { upper: 'leftUpperArm', lower: 'leftLowerArm' },
  leftLowerArm: { upper: 'leftUpperArm', lower: 'leftLowerArm' },
  leftBlade: { upper: 'leftUpperArm', lower: 'leftLowerArm' },
  rightUpperArm: { upper: 'rightUpperArm', lower: 'rightLowerArm' },
  rightLowerArm: { upper: 'rightUpperArm', lower: 'rightLowerArm' },
  rightBlade: { upper: 'rightUpperArm', lower: 'rightLowerArm' },
  leftLowerLeg: { upper: 'leftUpperLeg', lower: 'leftLowerLeg' },
  leftFoot: { upper: 'leftUpperLeg', lower: 'leftLowerLeg' },
  rightLowerLeg: { upper: 'rightUpperLeg', lower: 'rightLowerLeg' },
  rightFoot: { upper: 'rightUpperLeg', lower: 'rightLowerLeg' },
};

function selfPenetration(rig: AnimeDummyRig, actorId: string): number {
  return detectContacts([{ id: actorId, rig }], [], { includeSelf: true, minDepth: 0.001 })
    .filter((c) => c.kind === 'self')
    .reduce((s, c) => s + c.depth * c.depth, 0);
}

/**
 * Nudges the limbs that intersect the actor's own body (arm through torso, blade through own
 * leg, legs crossing through each other) with the smallest rotation change that clears them,
 * inside anatomical limits. Root and other bones are untouched.
 */
export function fixSelfCollisions(
  rig: AnimeDummyRig,
  actorId: string,
  pose: PoseData,
  respectAnatomy = true
): { pose: PoseData; before: number; after: number; adjusted: BoneName[] } {
  let best = respectAnatomy ? clampPoseToHumanLimits(clonePose(pose)) : clonePose(pose);
  rig.applyPose(best, false);
  const before = selfPenetration(rig, actorId);
  if (before === 0) return { pose: best, before: 0, after: 0, adjusted: [] };

  const contacts = detectContacts([{ id: actorId, rig }], [], { includeSelf: true, minDepth: 0.001 }).filter((c) => c.kind === 'self');
  const limbs = new Map<string, { upper: BoneName; lower: BoneName }>();
  for (const c of contacts) {
    const limb = PART_LIMB[c.part] ?? (c.otherPart ? PART_LIMB[c.otherPart] : undefined);
    if (limb) limbs.set(limb.upper, limb);
  }
  const start = clonePose(best);
  const cost = (p: PoseData) => {
    rig.applyPose(p, false);
    let reg = 0;
    for (const limb of limbs.values()) {
      for (const bone of [limb.upper, limb.lower]) {
        for (let i = 0; i < 3; i++) reg += ((p.bones[bone][i] - start.bones[bone][i]) / 90) ** 2;
      }
    }
    return selfPenetration(rig, actorId) * 400 + reg * 0.02;
  };
  let bestCost = cost(best);
  for (const step of [12, 6, 3, 1.5]) {
    let improved = true;
    for (let pass = 0; pass < 6 && improved; pass++) {
      improved = false;
      for (const limb of limbs.values()) {
        const axes: Array<[BoneName, number]> = [
          [limb.upper, 0],
          [limb.upper, 1],
          [limb.upper, 2],
          [limb.lower, 0],
        ];
        for (const [bone, axis] of axes) {
          for (const dir of [1, -1]) {
            const trial = clonePose(best);
            trial.bones[bone][axis] += dir * step;
            if (respectAnatomy) {
              const lim = HUMAN_BONE_LIMITS[bone];
              trial.bones[bone][axis] = THREE.MathUtils.clamp(trial.bones[bone][axis], lim.min[axis], lim.max[axis]);
            }
            const c = cost(trial);
            if (c < bestCost - 1e-9) {
              best = trial;
              bestCost = c;
              improved = true;
            }
          }
        }
      }
    }
  }
  rig.applyPose(best, false);
  const after = selfPenetration(rig, actorId);
  return { pose: best, before, after, adjusted: [...limbs.values()].flatMap((l) => [l.upper, l.lower]) };
}

// ---------------------------------------------------------------------------------------------
// Baked, smoothed correction track (what playback uses)

/**
 * Root corrections for every actor sampled over the shot at `hz`, indexed by pose time and
 * stored in pose space (added straight to rootPos). Smoothed so characters ease apart a few
 * frames before contact instead of snapping, which per-frame resolution would do.
 */
export interface CollisionTrack {
  hz: number;
  samples: number;
  offsets: Record<string, Float32Array>; // samples * 3
}

export function collisionTrackHz(shot: ShotState): number {
  return shot.fps * Math.max(1, Math.ceil(60 / shot.fps));
}

/** Inputs that change the track; a different signature means rebake. */
export function collisionTrackSignature(shot: ShotState): string {
  return JSON.stringify([
    shot.duration,
    shot.fps,
    shot.respectAnatomy,
    shot.collisionMode ?? 'resolve',
    shot.actors.map((a) => [a.character, a.keyframes]),
    resolveEnvironment(shot).stageProps,
  ]);
}

function smoothTrack(raw: Float32Array, samples: number, hz: number): Float32Array {
  // 1. Dilate: each sample takes the largest correction within ±0.1s. The window is wider than
  //    the blur below (2.8 sigma), so the blur can't shrink a short spike and let bodies overlap.
  const k = Math.max(2, Math.round(0.1 * hz));
  const dil = new Float32Array(raw.length);
  for (let i = 0; i < samples; i++) {
    let best = i;
    let bestM = -1;
    for (let j = Math.max(0, i - k); j <= Math.min(samples - 1, i + k); j++) {
      const m = raw[j * 3] ** 2 + raw[j * 3 + 1] ** 2 + raw[j * 3 + 2] ** 2;
      if (m > bestM) {
        bestM = m;
        best = j;
      }
    }
    dil[i * 3] = raw[best * 3];
    dil[i * 3 + 1] = raw[best * 3 + 1];
    dil[i * 3 + 2] = raw[best * 3 + 2];
  }
  // 2. Gaussian blur (sigma ~0.036s): eases corrections in and out over a few frames
  const sigma = Math.max(0.7, k / 2.8);
  const rad = Math.ceil(sigma * 3);
  const w: number[] = [];
  for (let d = -rad; d <= rad; d++) w.push(Math.exp(-(d * d) / (2 * sigma * sigma)));
  const out = new Float32Array(raw.length);
  for (let i = 0; i < samples; i++) {
    let sw = 0;
    let x = 0;
    let y = 0;
    let z = 0;
    for (let d = -rad; d <= rad; d++) {
      const j = Math.min(samples - 1, Math.max(0, i + d));
      const wt = w[d + rad];
      sw += wt;
      x += dil[j * 3] * wt;
      y += dil[j * 3 + 1] * wt;
      z += dil[j * 3 + 2] * wt;
    }
    out[i * 3] = x / sw;
    out[i * 3 + 1] = y / sw;
    out[i * 3 + 2] = z / sw;
  }
  return out;
}

/**
 * Bakes the track in slices: each next() resolves up to `chunk` samples, so a UI can spread the
 * work across idle time. `rigs` must hold one rig per actor (they are posed as a side effect).
 */
export function* collisionTrackJob(
  shot: ShotState,
  rigs: Map<string, AnimeDummyRig>,
  chunk = 60
): Generator<number, CollisionTrack, void> {
  const hz = collisionTrackHz(shot);
  const samples = Math.floor(shot.duration * hz) + 1;
  const props = buildPropColliders(resolveEnvironment(shot).stageProps);
  const raw: Record<string, Float32Array> = {};
  for (const a of shot.actors) raw[a.character.id] = new Float32Array(samples * 3);
  for (let i = 0; i < samples; i++) {
    const t = i / hz;
    const actors = shot.actors
      .filter((a) => rigs.has(a.character.id))
      .map((a) => ({
        id: a.character.id,
        rig: rigs.get(a.character.id)!,
        pose: evaluatePoseAtTime(a.keyframes, t, shot.fps, shot.cadence, false),
      }));
    const res = resolveCollisions(actors, props, { respectAnatomy: shot.respectAnatomy });
    for (const a of actors) {
      const before = a.pose.rootPos;
      const after = res.poses[a.id].rootPos;
      raw[a.id][i * 3] = after[0] - before[0];
      raw[a.id][i * 3 + 1] = after[1] - before[1];
      raw[a.id][i * 3 + 2] = after[2] - before[2];
    }
    if ((i + 1) % chunk === 0) yield (i + 1) / samples;
  }
  const offsets: Record<string, Float32Array> = {};
  for (const id of Object.keys(raw)) offsets[id] = smoothTrack(raw[id], samples, hz);
  return { hz, samples, offsets };
}

export function bakeCollisionTrack(shot: ShotState, rigs: Map<string, AnimeDummyRig>): CollisionTrack {
  const job = collisionTrackJob(shot, rigs, Number.MAX_SAFE_INTEGER);
  let r = job.next();
  while (!r.done) r = job.next();
  return r.value;
}

/** Pose-space root offset for an actor at a pose time (linear between samples). */
export function sampleCollisionTrack(track: CollisionTrack, actorId: string, poseTime: number): Vec3 {
  const o = track.offsets[actorId];
  if (!o) return [0, 0, 0];
  const f = Math.max(0, Math.min(track.samples - 1, poseTime * track.hz));
  const i = Math.min(track.samples - 2, Math.floor(f));
  if (i < 0) return [o[0], o[1], o[2]];
  const u = f - i;
  return [
    o[i * 3] + (o[i * 3 + 3] - o[i * 3]) * u,
    o[i * 3 + 1] + (o[i * 3 + 4] - o[i * 3 + 1]) * u,
    o[i * 3 + 2] + (o[i * 3 + 5] - o[i * 3 + 2]) * u,
  ];
}

export function applyTrackOffset(pose: PoseData, offset: Vec3): PoseData {
  return { ...pose, rootPos: [pose.rootPos[0] + offset[0], pose.rootPos[1] + offset[1], pose.rootPos[2] + offset[2]] };
}
