import { z } from 'zod';
import { resolveEnvironment } from '../../src/core/environments';
import { evaluatePoseAtTime } from '../../src/core/timing';
import type {
  PhysicsEvent,
  PhysicsMaterialKind,
  PhysicsShapeKind,
  PropId,
  ShotState,
  Vec3,
} from '../../src/core/types';
import { HeadlessRig } from '../../src/renderer/ikSolver';
import {
  bakePhysicsTrack,
  computeBallisticVelocity,
  samplePhysicsTrack,
} from '../../src/renderer/physicsEngine';
import { errorResult, hexColorSchema, jsonResult, McpToolModule, shotIdSchema, vec3Schema } from '../registry';

const DEBRIS_PRESETS: Record<
  string,
  {
    material: PhysicsMaterialKind;
    shape: PhysicsShapeKind;
    color: string;
    gravity: number;
    bounciness: number;
    spread: number;
    spin: number;
    count: number;
    scale: number;
    label: string;
  }
> = {
  wood_splinters: {
    material: 'wood',
    shape: 'splinter',
    color: '#8b5a2b',
    gravity: -9.81,
    bounciness: 0.35,
    spread: 4.5,
    spin: 12,
    count: 22,
    scale: 1.0,
    label: 'Wood splinters burst',
  },
  stone_rubble: {
    material: 'stone',
    shape: 'chunk',
    color: '#64748b',
    gravity: -11.5,
    bounciness: 0.25,
    spread: 3.8,
    spin: 9,
    count: 18,
    scale: 1.1,
    label: 'Stone rubble shatter',
  },
  bamboo_cuts: {
    material: 'bamboo',
    shape: 'splinter',
    color: '#4d7c0f',
    gravity: -9.81,
    bounciness: 0.4,
    spread: 4.2,
    spin: 14,
    count: 16,
    scale: 1.25,
    label: 'Sliced bamboo stalks',
  },
  steel_sparks: {
    material: 'sparks',
    shape: 'spark',
    color: '#fde047',
    gravity: -4.5,
    bounciness: 0.75,
    spread: 7.5,
    spin: 20,
    count: 30,
    scale: 0.85,
    label: 'Katana clash sparks',
  },
  glass_shards: {
    material: 'glass',
    shape: 'shard',
    color: '#bae6fd',
    gravity: -9.81,
    bounciness: 0.5,
    spread: 5.5,
    spin: 18,
    count: 24,
    scale: 1.0,
    label: 'Shattered glass shards',
  },
  sakura_petals: {
    material: 'petals',
    shape: 'petal',
    color: '#fbcfe8',
    gravity: -1.4,
    bounciness: 0.1,
    spread: 3.0,
    spin: 7,
    count: 36,
    scale: 1.0,
    label: 'Drifting sakura petals',
  },
};

function resolveActorAnchor(
  shot: ShotState,
  actorId: string,
  time: number,
  anchor: 'rightHand' | 'leftHand' | 'chest' | 'head' | 'feet'
): Vec3 | string {
  const actor = shot.actors.find((a) => a.character.id === actorId);
  if (!actor) return `Actor "${actorId}" not found.`;
  const pose = evaluatePoseAtTime(actor.keyframes, time, shot.fps, shot.cadence);
  const rig = new HeadlessRig(actor.character);
  const rep = rig.report(pose);
  switch (anchor) {
    case 'rightHand':
      return rep.effectors.rightArm;
    case 'leftHand':
      return rep.effectors.leftArm;
    case 'chest':
      return rep.bones.chest;
    case 'head':
      return rep.bones.head;
    case 'feet':
      return [
        Number(((rep.effectors.leftLeg[0] + rep.effectors.rightLeg[0]) / 2).toFixed(3)),
        0.08,
        Number(((rep.effectors.leftLeg[2] + rep.effectors.rightLeg[2]) / 2).toFixed(3)),
      ];
  }
}

export const physicsModule: McpToolModule = {
  name: 'physics',
  description:
    'Deterministic, timeline-scrubbable 3D rigid-body physics (cannon-es) for debris bursts, shattering props, thrown weapons/projectiles, dropped gear, and clash shockwaves',
  register(server, ctx) {
    server.registerTool(
      'spawn_debris_burst',
      {
        title: 'Spawn 3D Debris Burst (Physics)',
        description:
          'Trigger a deterministic 3D rigid-body debris burst (wood splinters, stone rubble, sliced bamboo, katana sparks, glass shards, or drifting sakura petals) at `time`. Pieces tumble and collide with the ground and stage props automatically. Anchor `origin` to world `[x,y,z]`, an actor (`actorId` + `anchor`), or a stage prop (`stagePropId`, optionally removing that stage prop on shatter).',
        inputSchema: {
          shotId: shotIdSchema,
          time: z.number().min(0).describe('Timestamp in seconds when the burst triggers'),
          preset: z
            .enum(['wood_splinters', 'stone_rubble', 'bamboo_cuts', 'steel_sparks', 'glass_shards', 'sakura_petals'])
            .default('wood_splinters'),
          origin: vec3Schema.optional().describe('World [x, y, z] burst origin (optional if actorId or stagePropId is set)'),
          actorId: z.string().min(1).optional().describe('Anchor burst to this actor at `time`'),
          anchor: z.enum(['rightHand', 'leftHand', 'chest', 'head', 'feet']).default('rightHand'),
          stagePropId: z.string().min(1).optional().describe('Anchor burst to this stage prop (e.g., shatter a crate or lantern)'),
          removeStageProp: z.boolean().default(false).describe('If stagePropId is set, remove that static prop from the scene as it shatters'),
          velocity: vec3Schema.optional().describe('Directional blast velocity [vx, vy, vz] added to the radial burst'),
          spread: z.number().min(0).max(25).optional().describe('Radial burst speed in m/s'),
          spin: z.number().min(0).max(40).optional().describe('Angular tumble speed in rad/s'),
          count: z.number().int().min(1).max(60).optional().describe('Number of rigid-body pieces (1-60)'),
          scale: z.number().min(0.2).max(4).optional(),
          duration: z.number().min(0.5).max(30).default(6.0),
          gravity: z.number().min(-30).max(5).optional(),
          bounciness: z.number().min(0).max(0.95).optional(),
          color: hexColorSchema.optional(),
          seed: z.number().int().optional(),
          label: z.string().min(1).optional(),
        },
      },
      async (args) => {
        const shot = ctx.db.loadShot(args.shotId);
        if (!shot) return errorResult(`Shot "${args.shotId}" not found.`);

        let origin: Vec3 | undefined = args.origin;
        if (!origin && args.stagePropId) {
          const props = resolveEnvironment(shot).stageProps;
          const sp = props.find((p) => p.id === args.stagePropId);
          if (!sp) return errorResult(`Stage prop "${args.stagePropId}" not found.`);
          origin = [sp.position[0], sp.position[1] + 0.55 * (sp.scale[1] || 1), sp.position[2]];
          if (args.removeStageProp) {
            shot.stageProps = props.filter((p) => p.id !== args.stagePropId);
          }
        } else if (!origin && args.actorId) {
          const resolved = resolveActorAnchor(shot, args.actorId, args.time, args.anchor);
          if (typeof resolved === 'string') return errorResult(resolved);
          origin = resolved;
        }
        if (!origin) origin = [0, 1.1, 0];

        const p = DEBRIS_PRESETS[args.preset];
        const ev: PhysicsEvent = {
          id: `phys-${args.preset}-${Date.now()}`,
          kind: 'debris_burst',
          label: args.label ?? p.label,
          startTime: args.time,
          duration: args.duration,
          material: p.material,
          shape: p.shape,
          origin,
          velocity: args.velocity ?? [0, 1.5, 0],
          spread: args.spread ?? p.spread,
          spin: args.spin ?? p.spin,
          count: args.count ?? p.count,
          scale: args.scale ?? p.scale,
          gravity: args.gravity ?? p.gravity,
          bounciness: args.bounciness ?? p.bounciness,
          seed: args.seed ?? Math.floor(args.time * 1000) + 101,
          color: args.color ?? p.color,
        };

        shot.physicsEvents = [...(shot.physicsEvents ?? []), ev];
        ctx.db.saveShot(args.shotId, shot);
        return jsonResult({ ok: true, event: ev, totalPhysicsEvents: shot.physicsEvents.length });
      }
    );

    server.registerTool(
      'throw_prop',
      {
        title: 'Throw 3D Prop (Ballistic Physics)',
        description:
          'Launch any 3D prop (shuriken, kunai, katana, saya, sake_gourd, kasa_hat, paper_lantern, etc.) with real cannon-es ballistic flight, spin, and ground/pillar bounce. Pass `fromActorId` + `toActorId` (or world `origin` + `target`) and it automatically computes the exact gravity-compensated launch velocity to hit on target!',
        inputSchema: {
          shotId: shotIdSchema,
          time: z.number().min(0).describe('Release timestamp in seconds'),
          propId: z.string().min(1).default('shuriken').describe('3D PropId from list_prop_presets (e.g., shuriken, kunai, katana, saya, sake_gourd)'),
          fromActorId: z.string().min(1).optional(),
          hand: z.enum(['rightHand', 'leftHand']).default('rightHand'),
          origin: vec3Schema.optional().describe('World [x, y, z] launch point (overrides fromActorId)'),
          toActorId: z.string().min(1).optional().describe('Aim automatically at this actor at arrival time'),
          targetPart: z.enum(['chest', 'head', 'feet']).default('chest'),
          target: vec3Schema.optional().describe('World [x, y, z] target point (overrides toActorId)'),
          flightSec: z.number().min(0.1).max(5).default(0.45).describe('Desired time-of-flight to target in seconds'),
          velocity: vec3Schema.optional().describe('Explicit launch velocity [vx, vy, vz] (skips ballistic auto-aim)'),
          spin: z.number().min(0).max(50).default(18),
          scale: z.number().min(0.3).max(3).default(1.0),
          duration: z.number().min(0.5).max(30).default(5.0),
          gravity: z.number().min(-25).max(0).default(-9.81),
          bounciness: z.number().min(0).max(0.95).default(0.4),
          color: hexColorSchema.default('#e2e8f0'),
          label: z.string().min(1).optional(),
        },
      },
      async (args) => {
        const shot = ctx.db.loadShot(args.shotId);
        if (!shot) return errorResult(`Shot "${args.shotId}" not found.`);

        let origin: Vec3 | undefined = args.origin;
        if (!origin && args.fromActorId) {
          const r = resolveActorAnchor(shot, args.fromActorId, args.time, args.hand);
          if (typeof r === 'string') return errorResult(r);
          origin = r;
        }
        if (!origin) origin = [0, 1.3, 0];

        let vel: Vec3 | undefined = args.velocity;
        let targetPt: Vec3 | undefined = args.target;
        if (!vel) {
          if (!targetPt && args.toActorId) {
            const r = resolveActorAnchor(shot, args.toActorId, args.time + args.flightSec, args.targetPart);
            if (typeof r === 'string') return errorResult(r);
            targetPt = r;
          }
          if (targetPt) {
            vel = computeBallisticVelocity(origin, targetPt, args.flightSec, args.gravity);
          } else {
            vel = [0, 2.0, 8.0];
          }
        }

        const ev: PhysicsEvent = {
          id: `phys-throw-${args.propId}-${Date.now()}`,
          kind: 'projectile',
          label: args.label ?? `Thrown ${args.propId}`,
          startTime: args.time,
          duration: args.duration,
          material: 'metal',
          shape: 'prop',
          propId: args.propId as PropId,
          origin,
          velocity: vel,
          spread: 0,
          spin: args.spin,
          count: 1,
          scale: args.scale,
          gravity: args.gravity,
          bounciness: args.bounciness,
          seed: Math.floor(args.time * 1000) + 7,
          color: args.color,
        };

        shot.physicsEvents = [...(shot.physicsEvents ?? []), ev];
        ctx.db.saveShot(args.shotId, shot);
        return jsonResult({ ok: true, event: ev, aimedTarget: targetPt ?? null });
      }
    );

    server.registerTool(
      'drop_prop',
      {
        title: 'Drop 3D Prop (Physics)',
        description:
          'Drop a 3D prop (katana, saya, kasa_hat, paper_lantern, pistol, etc.) from an actor\'s hand or world point so it falls, tumbles, and bounces naturally onto the ground.',
        inputSchema: {
          shotId: shotIdSchema,
          time: z.number().min(0),
          propId: z.string().min(1).default('katana'),
          fromActorId: z.string().min(1).optional(),
          hand: z.enum(['rightHand', 'leftHand', 'head']).default('rightHand'),
          origin: vec3Schema.optional(),
          velocity: vec3Schema.default([0.3, 0.2, 0.2]),
          spin: z.number().min(0).max(30).default(5),
          scale: z.number().min(0.3).max(3).default(1.0),
          duration: z.number().min(0.5).max(30).default(8.0),
          bounciness: z.number().min(0).max(0.95).default(0.35),
          color: hexColorSchema.default('#cbd5e1'),
          label: z.string().min(1).optional(),
        },
      },
      async (args) => {
        const shot = ctx.db.loadShot(args.shotId);
        if (!shot) return errorResult(`Shot "${args.shotId}" not found.`);

        let origin: Vec3 | undefined = args.origin;
        if (!origin && args.fromActorId) {
          const r = resolveActorAnchor(shot, args.fromActorId, args.time, args.hand);
          if (typeof r === 'string') return errorResult(r);
          origin = r;
        }
        if (!origin) origin = [0, 1.2, 0];

        const ev: PhysicsEvent = {
          id: `phys-drop-${args.propId}-${Date.now()}`,
          kind: 'drop_prop',
          label: args.label ?? `Dropped ${args.propId}`,
          startTime: args.time,
          duration: args.duration,
          material: 'metal',
          shape: 'prop',
          propId: args.propId as PropId,
          origin,
          velocity: args.velocity,
          spread: 0,
          spin: args.spin,
          count: 1,
          scale: args.scale,
          gravity: -9.81,
          bounciness: args.bounciness,
          seed: Math.floor(args.time * 1000) + 19,
          color: args.color,
        };

        shot.physicsEvents = [...(shot.physicsEvents ?? []), ev];
        ctx.db.saveShot(args.shotId, shot);
        return jsonResult({ ok: true, event: ev });
      }
    );

    server.registerTool(
      'trigger_shockwave',
      {
        title: 'Trigger Physics Shockwave',
        description:
          'Fire a radial anime impact/clash shockwave at `time` that blasts all nearby resting or airborne debris/props outward. Can be centered on world `origin` or automatically at the midpoint between two actors (`betweenActors`).',
        inputSchema: {
          shotId: shotIdSchema,
          time: z.number().min(0),
          origin: vec3Schema.optional(),
          betweenActors: z.tuple([z.string().min(1), z.string().min(1)]).optional().describe('Center shockwave at the midpoint between two actors at `time`'),
          radius: z.number().min(0.5).max(20).default(5.0),
          strength: z.number().min(0.5).max(30).default(9.0),
          upwardBoost: z.number().min(0).max(15).default(2.5),
          label: z.string().min(1).optional(),
        },
      },
      async (args) => {
        const shot = ctx.db.loadShot(args.shotId);
        if (!shot) return errorResult(`Shot "${args.shotId}" not found.`);

        let origin: Vec3 | undefined = args.origin;
        if (!origin && args.betweenActors) {
          const a = resolveActorAnchor(shot, args.betweenActors[0], args.time, 'chest');
          const b = resolveActorAnchor(shot, args.betweenActors[1], args.time, 'chest');
          if (typeof a === 'string') return errorResult(a);
          if (typeof b === 'string') return errorResult(b);
          origin = [
            Number(((a[0] + b[0]) / 2).toFixed(3)),
            Number(((a[1] + b[1]) / 2).toFixed(3)),
            Number(((a[2] + b[2]) / 2).toFixed(3)),
          ];
        }
        if (!origin) origin = [0, 1.1, 0];

        const ev: PhysicsEvent = {
          id: `phys-shock-${Date.now()}`,
          kind: 'shockwave',
          label: args.label ?? 'Impact shockwave',
          startTime: args.time,
          duration: 0.2,
          material: 'sparks',
          shape: 'spark',
          origin,
          velocity: [0, args.upwardBoost, 0],
          spread: args.radius,
          spin: 0,
          count: 0,
          scale: args.strength,
          gravity: -9.81,
          bounciness: 0,
          seed: Math.floor(args.time * 1000) + 33,
          color: '#fde047',
        };

        shot.physicsEvents = [...(shot.physicsEvents ?? []), ev];
        ctx.db.saveShot(args.shotId, shot);
        return jsonResult({ ok: true, event: ev });
      }
    );

    server.registerTool(
      'list_physics_events',
      {
        title: 'List & Inspect Physics Events',
        description:
          'List all physics events in a shot. Pass `sampleAtTime` to run the headless cannon-es baker and inspect the exact world positions of active debris/projectiles at that timestamp.',
        inputSchema: {
          shotId: shotIdSchema,
          sampleAtTime: z.number().min(0).optional(),
        },
      },
      async ({ shotId, sampleAtTime }) => {
        const shot = ctx.db.loadShot(shotId);
        if (!shot) return errorResult(`Shot "${shotId}" not found.`);
        const events = shot.physicsEvents ?? [];
        let activeBodies: Array<{ id: string; eventId: string; pos: Vec3 }> | undefined;
        if (sampleAtTime !== undefined && events.length > 0) {
          const track = bakePhysicsTrack(events, resolveEnvironment(shot).stageProps, shot.duration, 30);
          const samples = samplePhysicsTrack(track, sampleAtTime);
          activeBodies = track.bodies
            .map((b, i) => ({ id: b.id, eventId: b.eventId, sample: samples[i] }))
            .filter((x) => x.sample?.visible)
            .slice(0, 30)
            .map((x) => ({ id: x.id, eventId: x.eventId, pos: x.sample.pos }));
        }
        return jsonResult({ shotId, count: events.length, events, sampleAtTime, activeBodies });
      }
    );

    server.registerTool(
      'delete_physics_event',
      {
        title: 'Delete Physics Event',
        description: 'Remove one physics event by eventId, or pass clearAll: true to remove all physics events from the shot.',
        inputSchema: {
          shotId: shotIdSchema,
          eventId: z.string().min(1).optional(),
          clearAll: z.boolean().default(false),
        },
      },
      async ({ shotId, eventId, clearAll }) => {
        const shot = ctx.db.loadShot(shotId);
        if (!shot) return errorResult(`Shot "${shotId}" not found.`);
        const before = (shot.physicsEvents ?? []).length;
        shot.physicsEvents = clearAll
          ? []
          : (shot.physicsEvents ?? []).filter((e) => e.id !== eventId);
        ctx.db.saveShot(shotId, shot);
        return jsonResult({ ok: true, removed: before - shot.physicsEvents.length, remaining: shot.physicsEvents.length });
      }
    );
  },
};
