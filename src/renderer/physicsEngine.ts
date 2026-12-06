import * as CANNON from 'cannon-es';
import * as THREE from 'three';
import type {
  PhysicsEvent,
  PhysicsMaterialKind,
  PhysicsShapeKind,
  PropId,
  StageProp,
  Vec3,
} from '../core/types';

/**
 * Deterministic, timeline-scrubbable 3D rigid-body physics engine powered by cannon-es.
 * Pre-bakes all PhysicsEvents against the ground plane and StageProps at fixed 60 Hz steps
 * (sampled at 30 fps) so scrubbing forward/backward and frame-by-frame video export are
 * 100% identical every time. Runs identically in browser WebGL and headless Node MCP.
 */

export interface BakedBodySpec {
  id: string;
  eventId: string;
  startTime: number;
  endTime: number;
  shape: PhysicsShapeKind;
  material: PhysicsMaterialKind;
  propId?: PropId;
  halfExtents: Vec3;
  color: string;
  scale: number;
}

export interface BakedBodySample {
  visible: boolean;
  pos: Vec3;
  quat: [number, number, number, number];
}

export interface BakedPhysicsTrack {
  signature: string;
  fps: number;
  duration: number;
  bodies: BakedBodySpec[];
  /** frames[frameIndex][bodyIndex] */
  frames: BakedBodySample[][];
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function physicsSignature(events: PhysicsEvent[] | undefined, stageProps: StageProp[] | undefined): string {
  const ev = events ?? [];
  if (ev.length === 0) return 'empty';
  return JSON.stringify({
    events: ev,
    props: (stageProps ?? []).map((p) => [p.id, p.kind, p.position, p.rotationYDeg, p.scale]),
  });
}

function addStagePropColliders(world: CANNON.World, stageProps: StageProp[], groundMat: CANNON.Material) {
  for (const p of stageProps) {
    const body = new CANNON.Body({ mass: 0, material: groundMat });
    const sx = Math.abs(p.scale[0] || 1);
    const sy = Math.abs(p.scale[1] || 1);
    const sz = Math.abs(p.scale[2] || 1);

    let hx = 0.4 * sx;
    let hy = 0.5 * sy;
    let hz = 0.4 * sz;
    let cy = hy;

    switch (p.kind) {
      case 'pillar':
        hx = 0.28 * sx;
        hy = 0.5 * sy;
        hz = 0.28 * sz;
        cy = hy;
        break;
      case 'wall':
        hx = 1.0 * sx;
        hy = 0.5 * sy;
        hz = 0.12 * sz;
        cy = hy;
        break;
      case 'crate':
        hx = 0.3 * sx;
        hy = 0.3 * sy;
        hz = 0.3 * sz;
        cy = hy;
        break;
      case 'rock':
        hx = 0.4 * sx;
        hy = 0.25 * sy;
        hz = 0.35 * sz;
        cy = hy;
        break;
      case 'wooden_fence':
        hx = 1.2 * sx;
        hy = 0.66 * sy;
        hz = 0.08 * sz;
        cy = hy;
        break;
      case 'weapon_rack':
        hx = 0.56 * sx;
        hy = 0.42 * sy;
        hz = 0.18 * sz;
        cy = hy;
        break;
      case 'water_basin':
        hx = 0.4 * sx;
        hy = 0.36 * sy;
        hz = 0.4 * sz;
        cy = hy;
        break;
      case 'platform':
        hx = 1.0 * sx;
        hy = 0.15 * sy;
        hz = 1.0 * sz;
        cy = hy;
        break;
      case 'lantern':
        hx = 0.2 * sx;
        hy = 0.6 * sy;
        hz = 0.2 * sz;
        cy = hy;
        break;
      case 'torii':
      case 'shrine_bell': {
        // Two side pillars
        const spread = p.kind === 'torii' ? 1.1 * sx : 0.75 * sx;
        const h = p.kind === 'torii' ? 1.3 * sy : 1.1 * sy;
        body.addShape(new CANNON.Box(new CANNON.Vec3(0.12 * sx, h, 0.12 * sz)), new CANNON.Vec3(-spread, h, 0));
        body.addShape(new CANNON.Box(new CANNON.Vec3(0.12 * sx, h, 0.12 * sz)), new CANNON.Vec3(spread, h, 0));
        body.position.set(p.position[0], p.position[1], p.position[2]);
        body.quaternion.setFromEuler(0, (p.rotationYDeg * Math.PI) / 180, 0);
        world.addBody(body);
        continue;
      }
      default:
        break;
    }

    body.addShape(new CANNON.Box(new CANNON.Vec3(hx, hy, hz)), new CANNON.Vec3(0, cy, 0));
    body.position.set(p.position[0], p.position[1], p.position[2]);
    body.quaternion.setFromEuler(0, (p.rotationYDeg * Math.PI) / 180, 0);
    world.addBody(body);
  }
}

function makePieceHalfExtents(shape: PhysicsShapeKind, scale: number, rand: () => number): Vec3 {
  const jitter = 0.72 + rand() * 0.56;
  const s = Math.max(0.15, scale) * jitter;
  switch (shape) {
    case 'splinter':
      return [0.025 * s, 0.015 * s, 0.18 * s];
    case 'chunk':
      return [0.065 * s, 0.055 * s, 0.06 * s];
    case 'shard':
      return [0.055 * s, 0.008 * s, 0.08 * s];
    case 'spark':
      return [0.014 * s, 0.014 * s, 0.06 * s];
    case 'petal':
      return [0.032 * s, 0.005 * s, 0.022 * s];
    case 'prop':
      return [0.08 * scale, 0.08 * scale, 0.22 * scale];
  }
}

/**
 * Deterministic bake of all physics events over `durationSec`.
 * Typically takes 10-40 ms for 40-100 debris bodies across a 60s shot.
 */
export function bakePhysicsTrack(
  events: PhysicsEvent[],
  stageProps: StageProp[],
  durationSec: number,
  sampleFps = 30
): BakedPhysicsTrack {
  const sig = physicsSignature(events, stageProps);
  const clampedDur = Math.max(0.5, Math.min(120, durationSec));
  if (!events.length) {
    return { signature: sig, fps: sampleFps, duration: clampedDur, bodies: [], frames: [] };
  }

  const world = new CANNON.World();
  world.gravity.set(0, -9.81, 0);
  world.broadphase = new CANNON.NaiveBroadphase();
  (world.solver as CANNON.GSSolver).iterations = 6;

  const groundMat = new CANNON.Material('ground');
  const dynamicMat = new CANNON.Material('dynamic');
  world.addContactMaterial(
    new CANNON.ContactMaterial(groundMat, dynamicMat, {
      friction: 0.45,
      restitution: 0.35,
    })
  );

  // Ground plane y = 0
  const groundBody = new CANNON.Body({ mass: 0, material: groundMat });
  groundBody.addShape(new CANNON.Plane());
  groundBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
  world.addBody(groundBody);

  addStagePropColliders(world, stageProps, groundMat);

  interface SimBody {
    spec: BakedBodySpec;
    event: PhysicsEvent;
    body: CANNON.Body;
    spawned: boolean;
    removed: boolean;
    customGravity: number;
    initPos: CANNON.Vec3;
    initVel: CANNON.Vec3;
    initAngVel: CANNON.Vec3;
    initQuat: CANNON.Quaternion;
  }

  const simBodies: SimBody[] = [];
  const shockwaves = events.filter((e) => e.kind === 'shockwave').map((e) => ({ event: e, fired: false }));
  const materialBuckets = new Map<string, CANNON.Material>();
  const getBodyMaterial = (friction: number, restitution: number): CANNON.Material => {
    const f = Math.round(friction * 20) / 20;
    const r = Math.round(Math.max(0, Math.min(0.95, restitution)) * 20) / 20;
    const key = `${f}:${r}`;
    let mat = materialBuckets.get(key);
    if (!mat) {
      mat = new CANNON.Material(`m-${key}`);
      materialBuckets.set(key, mat);
      world.addContactMaterial(new CANNON.ContactMaterial(groundMat, mat, { friction: f, restitution: r }));
    }
    return mat;
  };

  for (const ev of events) {
    if (ev.kind === 'shockwave') continue;
    const rand = mulberry32(ev.seed || 1337);
    const count = ev.kind === 'projectile' || ev.kind === 'drop_prop' ? 1 : Math.max(1, Math.min(60, Math.round(ev.count)));
    const endTime = Math.min(clampedDur + 0.5, ev.startTime + Math.max(0.25, ev.duration));
    const bodyMat = getBodyMaterial(ev.material === 'petals' ? 0.85 : 0.45, ev.bounciness);

    for (let i = 0; i < count; i++) {
      const half = makePieceHalfExtents(ev.shape, ev.scale, rand);
      const mass = ev.material === 'petals' || ev.material === 'sparks' ? 0.04 : ev.shape === 'prop' ? 1.2 : 0.35;

      const body = new CANNON.Body({
        mass,
        material: bodyMat,
        linearDamping: ev.material === 'petals' ? 0.65 : ev.material === 'sparks' ? 0.15 : 0.05,
        angularDamping: ev.material === 'petals' ? 0.5 : 0.08,
      });
      body.addShape(new CANNON.Box(new CANNON.Vec3(half[0], half[1], half[2])));

      // Slight origin jitter for bursts so pieces don't overlap on frame 0
      const jitterR = count > 1 ? 0.14 * ev.scale : 0;
      const ox = ev.origin[0] + (rand() - 0.5) * 2 * jitterR;
      const oy = Math.max(half[1] + 0.02, ev.origin[1] + (rand() - 0.5) * 2 * jitterR);
      const oz = ev.origin[2] + (rand() - 0.5) * 2 * jitterR;

      // Radial burst direction
      const theta = rand() * Math.PI * 2;
      const phi = (rand() - 0.25) * Math.PI * 0.65;
      const spd = ev.spread * (0.45 + rand() * 0.75);
      const vx = ev.velocity[0] + Math.cos(theta) * Math.cos(phi) * spd;
      const vy = ev.velocity[1] + Math.abs(Math.sin(phi)) * spd * 0.85 + (count > 1 ? rand() * spd * 0.35 : 0);
      const vz = ev.velocity[2] + Math.sin(theta) * Math.cos(phi) * spd;

      const spin = ev.spin;
      const avx = (rand() - 0.5) * 2 * spin;
      const avy = (rand() - 0.5) * 2 * spin;
      const avz = (rand() - 0.5) * 2 * spin;

      const q = new CANNON.Quaternion();
      if (count > 1) {
        q.setFromEuler(rand() * Math.PI * 2, rand() * Math.PI * 2, rand() * Math.PI * 2);
      }

      simBodies.push({
        spec: {
          id: `${ev.id}#${i}`,
          eventId: ev.id,
          startTime: ev.startTime,
          endTime,
          shape: ev.shape,
          material: ev.material,
          propId: ev.propId,
          halfExtents: half,
          color: ev.color,
          scale: ev.scale,
        },
        event: ev,
        body,
        spawned: false,
        removed: false,
        customGravity: ev.gravity,
        initPos: new CANNON.Vec3(ox, oy, oz),
        initVel: new CANNON.Vec3(vx, vy, vz),
        initAngVel: new CANNON.Vec3(avx, avy, avz),
        initQuat: q,
      });
    }
  }

  if (simBodies.length === 0) {
    return { signature: sig, fps: sampleFps, duration: clampedDur, bodies: [], frames: [] };
  }

  const totalFrames = Math.ceil(clampedDur * sampleFps) + 1;
  const subSteps = 2; // 60 Hz internal step for 30 fps sample rate
  const dt = 1 / (sampleFps * subSteps);
  const frames: BakedBodySample[][] = new Array(totalFrames);

  // Determine earliest event time so we don't waste steps before anything spawns
  const minStart = Math.min(...events.map((e) => Math.max(0, e.startTime)));

  for (let f = 0; f < totalFrames; f++) {
    const t = f / sampleFps;

    if (t >= minStart - 0.05) {
      for (let s = 0; s < subSteps; s++) {
        const subT = t - (subSteps - 1 - s) * dt;

        // Spawn newly active bodies
        for (const sb of simBodies) {
          if (!sb.spawned && subT >= sb.spec.startTime) {
            sb.spawned = true;
            sb.body.position.copy(sb.initPos);
            sb.body.velocity.copy(sb.initVel);
            sb.body.angularVelocity.copy(sb.initAngVel);
            sb.body.quaternion.copy(sb.initQuat);
            world.addBody(sb.body);
          } else if (sb.spawned && !sb.removed && subT > sb.spec.endTime) {
            sb.removed = true;
            world.removeBody(sb.body);
          }
        }

        // Fire shockwaves
        for (const sw of shockwaves) {
          if (!sw.fired && subT >= sw.event.startTime) {
            sw.fired = true;
            const origin = new CANNON.Vec3(sw.event.origin[0], sw.event.origin[1], sw.event.origin[2]);
            const radius = Math.max(0.5, sw.event.spread || 5);
            const strength = Math.max(0.5, sw.event.scale || 8);
            for (const sb of simBodies) {
              if (!sb.spawned || sb.removed) continue;
              const diff = sb.body.position.vsub(origin);
              const dist = diff.length();
              if (dist < radius) {
                if (dist > 1e-4) diff.scale(1 / dist, diff);
                else diff.set(0, 1, 0);
                const falloff = 1 - dist / radius;
                const imp = strength * falloff * sb.body.mass;
                sb.body.applyImpulse(
                  new CANNON.Vec3(
                    diff.x * imp + sw.event.velocity[0] * sb.body.mass,
                    (Math.abs(diff.y) + 0.45) * imp + sw.event.velocity[1] * sb.body.mass,
                    diff.z * imp + sw.event.velocity[2] * sb.body.mass
                  )
                );
              }
            }
          }
        }

        // Apply custom gravity delta for light/floating materials (petals, sparks, low-g anime hang-time)
        for (const sb of simBodies) {
          if (!sb.spawned || sb.removed) continue;
          const deltaG = sb.customGravity - -9.81;
          if (Math.abs(deltaG) > 0.01) {
            sb.body.force.y += sb.body.mass * deltaG;
          }
        }

        world.step(dt);
      }
    }

    const row: BakedBodySample[] = new Array(simBodies.length);
    for (let i = 0; i < simBodies.length; i++) {
      const sb = simBodies[i];
      if (!sb.spawned || sb.removed) {
        row[i] = { visible: false, pos: [0, -100, 0], quat: [0, 0, 0, 1] };
      } else {
        const p = sb.body.position;
        const q = sb.body.quaternion;
        row[i] = {
          visible: true,
          pos: [Number(p.x.toFixed(4)), Number(p.y.toFixed(4)), Number(p.z.toFixed(4))],
          quat: [Number(q.x.toFixed(4)), Number(q.y.toFixed(4)), Number(q.z.toFixed(4)), Number(q.w.toFixed(4))],
        };
      }
    }
    frames[f] = row;
  }

  return {
    signature: sig,
    fps: sampleFps,
    duration: clampedDur,
    bodies: simBodies.map((s) => s.spec),
    frames,
  };
}

const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();

/** Samples a baked physics track at any fractional `timeSec` with smooth linear/slerp interpolation. */
export function samplePhysicsTrack(track: BakedPhysicsTrack, timeSec: number): BakedBodySample[] {
  if (track.frames.length === 0 || track.bodies.length === 0) return [];
  const fExact = Math.max(0, Math.min(track.frames.length - 1, timeSec * track.fps));
  const f0 = Math.floor(fExact);
  const f1 = Math.min(track.frames.length - 1, f0 + 1);
  const alpha = fExact - f0;

  const r0 = track.frames[f0];
  const r1 = track.frames[f1];
  if (alpha < 1e-4 || f0 === f1) return r0;

  const out: BakedBodySample[] = new Array(track.bodies.length);
  for (let i = 0; i < track.bodies.length; i++) {
    const a = r0[i];
    const b = r1[i];
    if (!a.visible || !b.visible) {
      out[i] = a.visible ? a : b;
      continue;
    }
    _qA.set(a.quat[0], a.quat[1], a.quat[2], a.quat[3]);
    _qB.set(b.quat[0], b.quat[1], b.quat[2], b.quat[3]);
    _qA.slerp(_qB, alpha);
    out[i] = {
      visible: true,
      pos: [
        a.pos[0] + (b.pos[0] - a.pos[0]) * alpha,
        a.pos[1] + (b.pos[1] - a.pos[1]) * alpha,
        a.pos[2] + (b.pos[2] - a.pos[2]) * alpha,
      ],
      quat: [_qA.x, _qA.y, _qA.z, _qA.w],
    };
  }
  return out;
}

/** Computes an exact ballistic launch velocity [vx, vy, vz] to arc from `from` to `to` in `flightSec`. */
export function computeBallisticVelocity(from: Vec3, to: Vec3, flightSec: number, gravity = -9.81): Vec3 {
  const t = Math.max(0.08, flightSec);
  const vx = (to[0] - from[0]) / t;
  const vz = (to[2] - from[2]) / t;
  const vy = (to[1] - from[1] - 0.5 * gravity * t * t) / t;
  return [Number(vx.toFixed(3)), Number(vy.toFixed(3)), Number(vz.toFixed(3))];
}
