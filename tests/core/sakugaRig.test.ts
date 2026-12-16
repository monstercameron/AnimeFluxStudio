import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as THREE from 'three';

import { clampBoneRotation, clampPoseToHumanLimits, HUMAN_BONE_LIMITS } from '../../src/core/anatomy.ts';
import { evaluateAnimeCamera } from '../../src/core/cameras.ts';
import { getPresetPose, normalizePoseBones } from '../../src/core/poses.ts';
import { createSamuraiDuelShot } from '../../src/core/samuraiDuel.ts';
import { clonePose, evaluatePoseAtTime } from '../../src/core/timing.ts';
import {
  BONE_LIST,
  type BoneName,
  type CameraCut,
  type CharacterConfig,
  type PoseData,
  type ShotState,
  type Vec3,
} from '../../src/core/types.ts';
import { AnimeDummyRig } from '../../src/renderer/AnimeDummyRig.ts';
import { buildActorCapsules } from '../../src/renderer/collision.ts';
import { applyFooting, bakeFootingTrack, sampleFootingTrack } from '../../src/renderer/footing.ts';
import { HeadlessRig, LIMB_DEFS } from '../../src/renderer/ikSolver.ts';
import { evaluateAnimatedCameraCut } from '../../src/renderer/ViewportEngine.ts';
import { AnimeFluxDB } from '../../server/db.ts';
import { scaleShotKeyframes } from '../../mcp/tools/poses.ts';
import { keyframesModule } from '../../mcp/tools/keyframes.ts';
import { ikModule } from '../../mcp/tools/ik.ts';
import { camerasModule } from '../../mcp/tools/cameras.ts';
import { posesModule } from '../../mcp/tools/poses.ts';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

const TEST_CHAR: CharacterConfig = {
  id: 'ronin',
  name: 'Test Ronin',
  proportion: 'shonen',
  hairStyle: 'spiky',
  showCloak: false,
  showKatana: true,
  rightHandProp: 'katana',
  leftHandProp: 'none',
  palette: {
    skin: '#f6d5be',
    hair: '#1e293b',
    outfitPrimary: '#334155',
    outfitSecondary: '#0f172a',
    accent: '#e11d48',
  },
};

function makeLegacy13BonePose(): PoseData {
  const full = getPresetPose('ready_stance');
  const legacyBones = { ...full.bones } as Partial<Record<BoneName, Vec3>>;
  delete legacyBones.leftHand;
  delete legacyBones.rightHand;
  delete legacyBones.leftFoot;
  delete legacyBones.rightFoot;
  return { rootPos: [...full.rootPos], bones: legacyBones as Record<BoneName, Vec3> };
}

function createTempDbPath(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `animeflux-${prefix}-`));
  return path.join(dir, 'test.sqlite');
}

function cleanupTempDb(dbPath: string) {
  fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
}

test('17-bone rig hierarchy mounts wrists under forearms and ankles under shins with exact default world positions', () => {
  assert.equal(BONE_LIST.length, 17);
  const names = new Set(BONE_LIST.map((b) => b.name));
  for (const b of ['leftHand', 'rightHand', 'leftFoot', 'rightFoot'] as const) {
    assert.ok(names.has(b), `missing bone ${b}`);
  }

  const rig = new AnimeDummyRig(TEST_CHAR);
  assert.equal(rig.bones.leftHand.parent, rig.bones.leftLowerArm);
  assert.equal(rig.bones.rightHand.parent, rig.bones.rightLowerArm);
  assert.equal(rig.bones.leftFoot.parent, rig.bones.leftLowerLeg);
  assert.equal(rig.bones.rightFoot.parent, rig.bones.rightLowerLeg);

  const pose = getPresetPose('ready_stance');
  rig.applyPose(pose, true);

  // When wrist/ankle rotations are [0,0,0], endEffector in child space matches legacy effector in lower space
  for (const limb of ['leftArm', 'rightArm', 'leftLeg', 'rightLeg'] as const) {
    const def = LIMB_DEFS[limb];
    const legacyPos = def.effector.clone().applyMatrix4(rig.bones[def.lower].matrixWorld);
    const childPos = def.endEffector.clone().applyMatrix4(rig.bones[def.end].matrixWorld);
    assert.ok(legacyPos.distanceTo(childPos) < 1e-6, `${limb} effector mismatch: ${legacyPos.distanceTo(childPos)}`);
  }

  // Rotating rightHand moves the attached katana blade tip in world space
  const capsBefore = buildActorCapsules(rig, 'ronin');
  const bladeBefore = capsBefore.find((c) => c.part === 'rightBlade')!;
  const rotated = clonePose(pose);
  rotated.bones.rightHand = [60, 20, -25];
  rig.applyPose(rotated, true);
  const capsAfter = buildActorCapsules(rig, 'ronin');
  const bladeAfter = capsAfter.find((c) => c.part === 'rightBlade')!;
  assert.ok(bladeBefore.b.distanceTo(bladeAfter.b) > 0.25, 'rotating rightHand must rotate blade tip');

  // Rotating leftFoot tilts the foot collision capsule
  const footBefore = capsBefore.find((c) => c.part === 'leftFoot')!;
  const anklePose = clonePose(pose);
  anklePose.bones.leftFoot = [-40, 0, 0];
  rig.applyPose(anklePose, true);
  const footAfter = buildActorCapsules(rig, 'ronin').find((c) => c.part === 'leftFoot')!;
  assert.ok(footAfter.b.y > footBefore.b.y + 0.05, 'dorsiflexing leftFoot should lift toe capsule endpoint');
});

test('13-bone legacy poses gracefully default missing wrists and ankles to [0,0,0]', () => {
  const legacy = makeLegacy13BonePose();
  assert.equal(legacy.bones.leftHand, undefined);

  const cloned = clonePose(legacy);
  assert.deepEqual(cloned.bones.leftHand, [0, 0, 0]);
  assert.deepEqual(cloned.bones.rightHand, [0, 0, 0]);
  assert.deepEqual(cloned.bones.leftFoot, [0, 0, 0]);
  assert.deepEqual(cloned.bones.rightFoot, [0, 0, 0]);

  const clamped = clampPoseToHumanLimits(legacy);
  assert.deepEqual(clamped.bones.leftHand, [0, 0, 0]);
  assert.deepEqual(clamped.bones.rightFoot, [0, 0, 0]);

  const normalized = normalizePoseBones(legacy);
  assert.equal(Object.keys(normalized.bones).length, 17);
  assert.deepEqual(normalized.bones.rightHand, [0, 0, 0]);

  const evaluated = evaluatePoseAtTime(
    [
      { id: 'k1', time: 0, label: 'a', easing: 'linear', pose: legacy },
      { id: 'k2', time: 1, label: 'b', easing: 'linear', pose: legacy },
    ],
    0.5,
    15,
    1,
    false
  );
  assert.deepEqual(evaluated.bones.leftFoot, [0, 0, 0]);

  const rig = new AnimeDummyRig(TEST_CHAR);
  assert.doesNotThrow(() => rig.applyPose(legacy, false));

  // Existing createSamuraiDuelShot() stays intact with all 17 bones on every keyframe
  const duel = createSamuraiDuelShot();
  assert.ok(duel.actors.length === 2);
  for (const actor of duel.actors) {
    assert.ok(actor.keyframes.length > 10);
    for (const kf of actor.keyframes) {
      assert.equal(Object.keys(kf.pose.bones).length, 17);
    }
  }
});

test('wrist and ankle ROM limits clamp out-of-range rotations accurately', () => {
  assert.deepEqual(HUMAN_BONE_LIMITS.leftHand, { min: [-75, -45, -35], max: [75, 45, 35] });
  assert.deepEqual(HUMAN_BONE_LIMITS.rightHand, { min: [-75, -45, -35], max: [75, 45, 35] });
  assert.deepEqual(HUMAN_BONE_LIMITS.leftFoot, { min: [-45, -25, -30], max: [65, 25, 30] });
  assert.deepEqual(HUMAN_BONE_LIMITS.rightFoot, { min: [-45, -25, -30], max: [65, 25, 30] });

  assert.deepEqual(clampBoneRotation('rightHand', [120, -90, 80]), [75, -45, 35]);
  assert.deepEqual(clampBoneRotation('leftHand', [-120, 90, -80]), [-75, 45, -35]);
  assert.deepEqual(clampBoneRotation('leftFoot', [-90, 50, -60]), [-45, 25, -30]);
  assert.deepEqual(clampBoneRotation('rightFoot', [95, -50, 60]), [65, -25, 30]);
});

test('HeadlessRig.solvePoseIK applies wrist/ankle angles and two-hand grip follows angled wrist', () => {
  const hr = new HeadlessRig(TEST_CHAR);
  const base = getPresetPose('ready_stance');

  const solved = hr.solvePoseIK(
    base,
    {
      rightHand: [-0.1, 1.15, 0.35],
      rightWrist: [45, -20, 15],
      leftWrist: [-10, 15, 5],
      rightAnkle: [-20, 5, 0],
      leftAnkle: [-15, -5, 0],
      gripRightProp: true,
      plantFeet: true,
    },
    true
  );

  assert.deepEqual(solved.pose.bones.rightHand, [45, -20, 15]);
  assert.deepEqual(solved.pose.bones.leftHand, [-10, 15, 5]);
  assert.deepEqual(solved.pose.bones.rightFoot, [-20, 5, 0]);
  assert.deepEqual(solved.pose.bones.leftFoot, [-15, -5, 0]);
  assert.ok((solved.limbs.rightArm?.errorM ?? 1) < 0.03, `rightArm err ${solved.limbs.rightArm?.errorM}`);
  assert.ok((solved.limbs.leftArm?.errorM ?? 1) < 0.04, `leftArm err ${solved.limbs.leftArm?.errorM}`);
});

test('footing levels locked boots so planted soles sit flat in deep lunges', () => {
  const lunge = getPresetPose('sword_draw'); // deep crouch: leftUpperLeg=-54, leftLowerLeg=78 -> shin pitched +24+hips14 = +38deg
  const shot: ShotState = {
    ...createSamuraiDuelShot(),
    duration: 1.0,
    fps: 15,
    cadence: 1,
    actors: [
      {
        character: TEST_CHAR,
        keyframes: [
          { id: 'k0', time: 0, label: 'lunge0', easing: 'linear', pose: clonePose(lunge) },
          { id: 'k1', time: 1, label: 'lunge1', easing: 'linear', pose: clonePose(lunge) },
        ],
      },
    ],
  };

  const track = bakeFootingTrack(shot, null, true);
  const sample = sampleFootingTrack(track, 'ronin', 0.5);
  assert.ok(sample);
  const posed = applyFooting(clonePose(lunge), sample);

  // Ankle should counter-rotate (negative X dorsiflexion) to flatten the planted boot
  assert.ok(posed.bones.leftFoot[0] < -10, `expected leftFoot dorsiflexion, got ${posed.bones.leftFoot[0]}`);

  const rig = new AnimeDummyRig(TEST_CHAR);
  rig.applyPose(posed, true);
  const footQ = new THREE.Quaternion();
  rig.bones.leftFoot.getWorldQuaternion(footQ);
  const bootForward = new THREE.Vector3(0, 0, 1).applyQuaternion(footQ);
  assert.ok(Math.abs(bootForward.y) < 0.08, `expected level boot sole (|fwd.y| < 0.08), got ${bootForward.y}`);
});

test('scaleShotKeyframes tightens and stretches keyframes, camera cuts, and FX around anchor', () => {
  const basePose = getPresetPose('ready_stance');
  const shot: ShotState = {
    ...createSamuraiDuelShot(),
    duration: 10,
    fps: 15,
    actors: [
      {
        character: TEST_CHAR,
        keyframes: [
          { id: 'k0', time: 0, label: 'start', easing: 'linear', pose: clonePose(basePose) },
          { id: 'k1', time: 2, label: 'mid1', easing: 'linear', pose: clonePose(basePose) },
          { id: 'k2', time: 4, label: 'mid2', easing: 'linear', pose: clonePose(basePose) },
          { id: 'k3', time: 6, label: 'end', easing: 'linear', pose: clonePose(basePose) },
        ],
      },
    ],
    cameraCuts: [
      { id: 'c1', startTime: 2, endTime: 6, presetId: 'wide_establishing', targetActorId: 'midpoint', actLabel: 'Exchange' },
    ],
    fxMacros: [{ id: 'fx1', macroId: 'slash_flash', startTime: 4, duration: 0.4, intensity: 1 }],
  };

  // Scale [2, 6] by 0.5x anchored at 'start' (pivot=2): 2->2, 4->3, 6->4
  const res = scaleShotKeyframes(shot, {
    fromTime: 2,
    toTime: 6,
    factor: 0.5,
    anchor: 'start',
    includeCameraCuts: true,
    includeFx: true,
  });
  assert.ok(typeof res !== 'string', `unexpected error: ${res}`);
  assert.equal(res.keyframesScaled, 3);
  assert.equal(res.cameraCutsScaled, 1);
  assert.equal(res.fxScaled, 1);
  assert.deepEqual(
    shot.actors[0].keyframes.map((k) => k.time),
    [0, 2, 3, 4]
  );
  assert.equal(shot.cameraCuts[0].startTime, 2);
  assert.equal(shot.cameraCuts[0].endTime, 4);
  assert.equal(shot.fxMacros[0].startTime, 3);
  assert.equal(shot.fxMacros[0].duration, 0.2);

  // Anchor at 'center' on [2, 4] by 2x (pivot=3): 2->1, 3->3, 4->5
  const res2 = scaleShotKeyframes(shot, { fromTime: 2, toTime: 4, factor: 2, anchor: 'center' });
  assert.ok(typeof res2 !== 'string');
  assert.deepEqual(
    shot.actors[0].keyframes.map((k) => k.time),
    [0, 1, 3, 5]
  );

  // Rejects scaling that pushes out of bounds without mutating
  const beforeTimes = shot.actors[0].keyframes.map((k) => k.time);
  const err = scaleShotKeyframes(shot, { fromTime: 1, toTime: 5, factor: 3, anchor: 'start' });
  assert.equal(typeof err, 'string');
  assert.deepEqual(
    shot.actors[0].keyframes.map((k) => k.time),
    beforeTimes
  );
});

test('evaluateAnimatedCameraCut interpolates preset-to-preset and custom dolly/zoom/dutch cuts', () => {
  const rig = new AnimeDummyRig(TEST_CHAR);
  rig.applyPose(getPresetPose('ready_stance'), true);
  const bones = rig.getBoneWorldPositions();

  // 1. Static cut falls back identically to evaluateAnimeCamera
  const staticCut: CameraCut = {
    id: 'c-static',
    startTime: 0,
    endTime: 2,
    presetId: 'low_angle_hero',
    targetActorId: 'ronin',
    actLabel: 'Static',
  };
  const direct = evaluateAnimeCamera('low_angle_hero', bones, 0.4, 0);
  const viaCut = evaluateAnimatedCameraCut(staticCut, bones, 0.4, 0);
  assert.ok(direct.position.distanceTo(viaCut.position) < 1e-9);
  assert.ok(direct.target.distanceTo(viaCut.target) < 1e-9);
  assert.equal(direct.fovDeg, viaCut.fovDeg);
  assert.equal(direct.rollDeg, viaCut.rollDeg);

  // 2. Preset-to-preset push-in: wide_establishing -> eye_strip_ecu
  const pushCut: CameraCut = {
    id: 'c-push',
    startTime: 0,
    endTime: 2,
    presetId: 'wide_establishing',
    endPresetId: 'eye_strip_ecu',
    targetActorId: 'ronin',
    actLabel: 'Push In',
    cameraEasing: 'linear',
  };
  const wide = evaluateAnimeCamera('wide_establishing', bones, 0, 0);
  const ecu = evaluateAnimeCamera('eye_strip_ecu', bones, 1, 0);
  const at0 = evaluateAnimatedCameraCut(pushCut, bones, 0, 0);
  const atMid = evaluateAnimatedCameraCut(pushCut, bones, 0.5, 0);
  const at1 = evaluateAnimatedCameraCut(pushCut, bones, 1, 0);
  assert.ok(at0.position.distanceTo(wide.position) < 1e-6);
  assert.ok(at1.position.distanceTo(ecu.position) < 1e-6);
  const expectedMidPos = wide.position.clone().lerp(ecu.position, 0.5);
  assert.ok(atMid.position.distanceTo(expectedMidPos) < 1e-6);
  assert.ok(atMid.effectiveLensMm > wide.effectiveLensMm && atMid.effectiveLensMm < ecu.effectiveLensMm);

  // 3. Custom dolly + vertigo zoom + Dutch cant
  const customCut: CameraCut = {
    id: 'c-custom',
    startTime: 0,
    endTime: 4,
    presetId: 'wide_establishing',
    targetActorId: 'midpoint',
    actLabel: 'Crane Dolly',
    customPos: [0, 1, 5],
    endPos: [4, 3, 1],
    customTarget: [0, 1, 0],
    endTarget: [0, 1.5, 0],
    fovMm: 24,
    endFovMm: 84,
    dutchDeg: -10,
    endDutchDeg: 20,
    cameraEasing: 'linear',
  };
  const midCustom = evaluateAnimatedCameraCut(customCut, bones, 0.5, 0);
  assert.ok(midCustom.position.distanceTo(new THREE.Vector3(2, 2, 3)) < 1e-6);
  assert.ok(midCustom.target.distanceTo(new THREE.Vector3(0, 1.25, 0)) < 1e-6);
  assert.equal(midCustom.effectiveLensMm, 54);
  assert.ok(Math.abs(midCustom.rollDeg - 5) < 1e-6);
});

test('SQLite DB persists 17 bones, per-beat cadence, and animated camera cuts across save/load round-trip', () => {
  const dbPath = createTempDbPath('roundtrip');
  let db: AnimeFluxDB | null = null;
  try {
    db = new AnimeFluxDB(dbPath);
    const shot = createSamuraiDuelShot();
    shot.cadence = 4;
    shot.actors[0].keyframes[0].cadence = 1;
    shot.actors[0].keyframes[1].cadence = 4;
    shot.actors[0].keyframes[0].pose.bones.rightHand = [42, -18, 12];
    shot.actors[0].keyframes[0].pose.bones.leftHand = [-15, 10, -8];
    shot.actors[0].keyframes[0].pose.bones.leftFoot = [-25, 5, 4];
    shot.actors[0].keyframes[0].pose.bones.rightFoot = [35, -10, -6];
    shot.cameraCuts[0] = {
      ...shot.cameraCuts[0],
      endPresetId: 'eye_strip_ecu',
      customPos: [1.5, 2.0, 4.5],
      customTarget: [0, 1.1, 0],
      endPos: [0.3, 1.5, 1.2],
      endTarget: [0, 1.45, 0],
      fovMm: 24,
      endFovMm: 85,
      dutchDeg: -5,
      endDutchDeg: 14,
      cameraEasing: 'snapOut',
    };

    db.saveShot('sakuga-test', shot);
    const loaded = db.loadShot('sakuga-test');
    assert.ok(loaded);
    assert.equal(loaded.cadence, 4);
    assert.equal(loaded.actors[0].keyframes[0].cadence, 1);
    assert.equal(loaded.actors[0].keyframes[1].cadence, 4);
    assert.equal(loaded.actors[0].keyframes[2].cadence, undefined);
    assert.deepEqual(loaded.actors[0].keyframes[0].pose.bones.rightHand, [42, -18, 12]);
    assert.deepEqual(loaded.actors[0].keyframes[0].pose.bones.leftHand, [-15, 10, -8]);
    assert.deepEqual(loaded.actors[0].keyframes[0].pose.bones.leftFoot, [-25, 5, 4]);
    assert.deepEqual(loaded.actors[0].keyframes[0].pose.bones.rightFoot, [35, -10, -6]);

    const c0 = loaded.cameraCuts[0];
    assert.equal(c0.endPresetId, 'eye_strip_ecu');
    assert.deepEqual(c0.customPos, [1.5, 2.0, 4.5]);
    assert.deepEqual(c0.customTarget, [0, 1.1, 0]);
    assert.deepEqual(c0.endPos, [0.3, 1.5, 1.2]);
    assert.deepEqual(c0.endTarget, [0, 1.45, 0]);
    assert.equal(c0.fovMm, 24);
    assert.equal(c0.endFovMm, 85);
    assert.equal(c0.dutchDeg, -5);
    assert.equal(c0.endDutchDeg, 14);
    assert.equal(c0.cameraEasing, 'snapOut');

    // Static camera cut remains clean without animated fields
    const c1 = loaded.cameraCuts[1];
    assert.equal(c1.endPresetId, undefined);
    assert.equal(c1.customPos, undefined);
    assert.equal(c1.fovMm, undefined);
  } finally {
    db?.close();
    cleanupTempDb(dbPath);
  }
});

test('SQLite DB safely migrates legacy 13-bone schema without cadence or animated camera columns', () => {
  const dbPath = createTempDbPath('legacy-migration');
  let db: AnimeFluxDB | null = null;
  try {
    // Build a minimal legacy DB matching pre-P2 schema (no keyframes.cadence, no camera_cuts animated cols, 13 bones)
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      CREATE TABLE shots (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, duration REAL NOT NULL, fps INTEGER NOT NULL,
        cadence INTEGER NOT NULL, aspect_ratio TEXT NOT NULL, pass_mode TEXT NOT NULL,
        seedance_tier TEXT NOT NULL, include_depth INTEGER NOT NULL, include_mask INTEGER NOT NULL,
        camera_preset_id TEXT NOT NULL, use_auto_camera_cuts INTEGER NOT NULL,
        lock_to_shot_camera INTEGER NOT NULL, show_guides INTEGER NOT NULL,
        environment_name TEXT NOT NULL, style_prompt TEXT NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE actors (
        shot_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, proportion TEXT NOT NULL,
        hair_style TEXT NOT NULL, show_cloak INTEGER NOT NULL, show_katana INTEGER NOT NULL,
        semantic_offset INTEGER NOT NULL, skin_hex TEXT NOT NULL, hair_hex TEXT NOT NULL,
        outfit_primary_hex TEXT NOT NULL, outfit_secondary_hex TEXT NOT NULL,
        accent_hex TEXT NOT NULL, sort_order INTEGER NOT NULL, PRIMARY KEY (shot_id, id)
      );
      CREATE TABLE keyframes (
        id TEXT PRIMARY KEY, shot_id TEXT NOT NULL, actor_id TEXT NOT NULL, time_sec REAL NOT NULL,
        label TEXT NOT NULL, easing TEXT NOT NULL, root_x REAL NOT NULL, root_y REAL NOT NULL, root_z REAL NOT NULL
      );
      CREATE TABLE keyframe_bones (
        keyframe_id TEXT NOT NULL, bone_name TEXT NOT NULL, rx REAL NOT NULL, ry REAL NOT NULL, rz REAL NOT NULL,
        PRIMARY KEY (keyframe_id, bone_name)
      );
      CREATE TABLE camera_cuts (
        id TEXT PRIMARY KEY, shot_id TEXT NOT NULL, start_time REAL NOT NULL, end_time REAL NOT NULL,
        preset_id TEXT NOT NULL, target_actor_id TEXT NOT NULL, act_label TEXT NOT NULL
      );
      INSERT INTO shots VALUES (
        'legacy-shot', 'Legacy 13-Bone Shot', 5.0, 15, 2, '16:9', 'guide',
        'seedance-2.5-us', 1, 1, 'wide_establishing', 1, 1, 1, 'Dojo', 'Anime', 1000
      );
      INSERT INTO actors VALUES (
        'legacy-shot', 'kuro', 'Kuro', 'shonen', 'spiky', 1, 1, 0,
        '#f6d5be', '#1e293b', '#334155', '#0f172a', '#e11d48', 0
      );
      INSERT INTO keyframes VALUES ('leg-kf-1', 'legacy-shot', 'kuro', 0.0, 'Start', 'hold', 0, 0, 0);
      INSERT INTO camera_cuts VALUES ('leg-c1', 'legacy-shot', 0.0, 5.0, 'wide_establishing', 'midpoint', 'Act 1');
    `);
    const legacy13 = [
      'hips', 'spine', 'chest', 'neck', 'head',
      'leftUpperArm', 'leftLowerArm', 'rightUpperArm', 'rightLowerArm',
      'leftUpperLeg', 'leftLowerLeg', 'rightUpperLeg', 'rightLowerLeg',
    ];
    const ins = raw.prepare('INSERT INTO keyframe_bones VALUES (?, ?, ?, ?, ?)');
    for (const b of legacy13) ins.run('leg-kf-1', b, 1, 2, 3);
    raw.close();

    // Open with AnimeFluxDB — migrations must run cleanly and load 17 bones
    db = new AnimeFluxDB(dbPath);
    const loaded = db.loadShot('legacy-shot');
    assert.ok(loaded);
    assert.equal(loaded.actors[0].keyframes.length, 1);
    const kf = loaded.actors[0].keyframes[0];
    assert.equal(kf.cadence, undefined);
    assert.deepEqual(kf.pose.bones.hips, [1, 2, 3]);
    assert.deepEqual(kf.pose.bones.leftHand, [0, 0, 0]);
    assert.deepEqual(kf.pose.bones.rightHand, [0, 0, 0]);
    assert.deepEqual(kf.pose.bones.leftFoot, [0, 0, 0]);
    assert.deepEqual(kf.pose.bones.rightFoot, [0, 0, 0]);
    assert.equal(loaded.cameraCuts.length, 1);
    assert.equal(loaded.cameraCuts[0].endPresetId, undefined);

    // Re-saving after adding a wrist angle & cadence works cleanly
    kf.cadence = 3;
    kf.pose.bones.rightHand = [30, 0, 0];
    db.saveShot('legacy-shot', loaded);
    const reloaded = db.loadShot('legacy-shot')!;
    assert.equal(reloaded.actors[0].keyframes[0].cadence, 3);
    assert.deepEqual(reloaded.actors[0].keyframes[0].pose.bones.rightHand, [30, 0, 0]);
  } finally {
    db?.close();
    cleanupTempDb(dbPath);
  }
});

test('MCP Sakuga tools: batch_set_keyframes, batch_pose_ik, scale_keyframes, and animated cameras work atomically', async () => {
  const dbPath = createTempDbPath('mcp-tools');
  let db: AnimeFluxDB | null = null;
  try {
    db = new AnimeFluxDB(dbPath);
    const tools = new Map<string, (args: Record<string, unknown>) => Promise<CallToolResult>>();
    const mockServer = {
      registerTool(name: string, _config: unknown, cb: (args: Record<string, unknown>) => Promise<CallToolResult>) {
        tools.set(name, async (args) => {
          const prev = db!.history.context;
          db!.history.context = { label: name, source: 'mcp' };
          try {
            return await cb(args);
          } finally {
            db!.history.context = prev;
          }
        });
      },
    } as unknown as McpServer;

    const ctx = { db };
    keyframesModule.register(mockServer, ctx);
    ikModule.register(mockServer, ctx);
    posesModule.register(mockServer, ctx);
    camerasModule.register(mockServer, ctx);

    for (const name of ['batch_set_keyframes', 'batch_pose_ik', 'scale_keyframes', 'add_camera_cut', 'update_camera_cut', 'replace_camera_cuts']) {
      assert.ok(tools.has(name), `missing registered tool ${name}`);
    }

    const shotId = 'mcp-sakuga';
    const base = createSamuraiDuelShot();
    base.duration = 10;
    base.actors[0].keyframes = [base.actors[0].keyframes[0]];
    base.actors[1].keyframes = [base.actors[1].keyframes[0]];
    base.cameraCuts = [
      { id: 'c1', startTime: 0, endTime: 10, presetId: 'wide_establishing', targetActorId: 'midpoint', actLabel: 'Init' },
    ];
    db.saveShot(shotId, base);

    // 1. batch_set_keyframes sets 3 keyframes across 2 actors in ONE revision
    const revBefore = db.history.list(shotId).revisions.length;
    const batchRes = await tools.get('batch_set_keyframes')!({
      shotId,
      keyframes: [
        {
          actorId: 'kuro',
          time: 1.0,
          label: 'Guard Coil',
          easing: 'easeIn',
          cadence: 4,
          posePresetId: 'sword_draw',
          bones: { rightHand: [35, -15, 10] },
        },
        {
          actorId: 'kuro',
          time: 2.0,
          label: 'Sakuga Slash',
          easing: 'snapOut',
          cadence: 1,
          posePresetId: 'midair_slash',
          bones: { rightHand: [-40, 20, -15] },
        },
        {
          actorId: 'shiro',
          time: 2.0,
          label: 'Parry Block',
          easing: 'snapOut',
          cadence: 1,
          posePresetId: 'guard_parry',
        },
      ],
    });
    assert.ok(!batchRes.isError);
    assert.equal(db.history.list(shotId).revisions.length, revBefore + 1, 'batch_set_keyframes must create exactly 1 undo revision');

    // 2. batch_pose_ik authors 2 IK beats with wrists/ankles in ONE revision
    const revBeforeIk = db.history.list(shotId).revisions.length;
    const ikRes = await tools.get('batch_pose_ik')!({
      shotId,
      beats: [
        {
          actorId: 'kuro',
          time: 3.0,
          space: 'world',
          rightHand: [-0.2, 1.2, 0.3],
          rightWrist: [30, -10, 5],
          leftAnkle: [-18, 0, 0],
          gripRightProp: true,
          plantFeet: true,
          groundY: 0,
          chestLookWeight: 0.35,
          gripOffsetM: -0.1,
          easing: 'snapOut',
          cadence: 2,
          label: 'IK Two-Hand Bind',
        },
        {
          actorId: 'shiro',
          time: 3.0,
          space: 'world',
          rightWrist: [-25, 15, -5],
          plantFeet: true,
          groundY: 0,
          chestLookWeight: 0.35,
          gripOffsetM: -0.1,
          gripRightProp: false,
          easing: 'easeInOut',
          cadence: 3,
          label: 'IK Counter Brace',
        },
      ],
    });
    assert.ok(!ikRes.isError);
    assert.equal(db.history.list(shotId).revisions.length, revBeforeIk + 1, 'batch_pose_ik must create exactly 1 undo revision');

    // 3. scale_keyframes tightens [1, 3] by 0.5x -> [1, 2]
    const scaleRes = await tools.get('scale_keyframes')!({
      shotId,
      fromTime: 1.0,
      toTime: 3.0,
      factor: 0.5,
      anchor: 'start',
      includeCameraCuts: false,
      includeFx: false,
    });
    assert.ok(!scaleRes.isError);

    // 4. add_camera_cut with full animated camera fields
    const camRes = await tools.get('add_camera_cut')!({
      shotId,
      id: 'anim-cut-1',
      startTime: 0,
      endTime: 3,
      presetId: 'wide_establishing',
      endPresetId: 'eye_strip_ecu',
      fovMm: 22,
      endFovMm: 85,
      dutchDeg: 0,
      endDutchDeg: -12,
      cameraEasing: 'easeIn',
      targetActorId: 'kuro',
      actLabel: 'Sakuga Push-In',
      enableAutoCameraCuts: true,
    });
    assert.ok(!camRes.isError);

    const finalShot = db.loadShot(shotId)!;
    const kuroTimes = finalShot.actors[0].keyframes.map((k) => k.time);
    // At 15fps, 1.5s snaps to frame 23/15 = 1.5333s
    assert.deepEqual(kuroTimes, [0, 1, 1.5333, 2]);
    const ikKf = finalShot.actors[0].keyframes.find((k) => k.label === 'IK Two-Hand Bind')!;
    assert.deepEqual(ikKf.pose.bones.rightHand, [30, -10, 5]);
    assert.deepEqual(ikKf.pose.bones.leftFoot, [-18, 0, 0]);
    assert.equal(ikKf.cadence, 2);

    const animCut = finalShot.cameraCuts.find((c) => c.id === 'anim-cut-1')!;
    assert.equal(animCut.endPresetId, 'eye_strip_ecu');
    assert.equal(animCut.fovMm, 22);
    assert.equal(animCut.endFovMm, 85);
    assert.equal(animCut.endDutchDeg, -12);
    assert.equal(animCut.cameraEasing, 'easeIn');
  } finally {
    db?.close();
    cleanupTempDb(dbPath);
  }
});
