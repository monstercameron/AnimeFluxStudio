import * as THREE from 'three';
import { depthPassMaterial } from './depthPass';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { evaluateAnimeCamera, type EvaluatedCameraTransform, lensMmToFovDeg } from '../core/cameras';
import { evaluateFxMacrosAtTime } from '../core/fxMacros';
import { plateCutsInRange, plateFrameTime } from '../core/backgroundPlates';
import { getActiveCameraCut } from '../core/samuraiDuel';
import { applyEasing, evaluatePoseAtTime } from '../core/timing';
import { evaluateActorPose, isStepped, shotFrameTime, shotPoseTime } from '../core/playback';
import {
  applyTrackOffset,
  bakeCollisionTrack,
  buildPropColliders,
  CollisionContact,
  CollisionTrack,
  collisionTrackJob,
  collisionTrackSignature,
  detectContacts,
  PropCollider,
  resolveCollisions,
  sampleCollisionTrack,
} from './collision';
import { applyFooting, bakeFootingTrack, footingTrackJob, sampleFootingTrack, type FootingTrack } from './footing';
import {
  ActorTrack,
  BONE_LIST,
  BoneName,
  CameraCut,
  CameraPresetId,
  PoseData,
  RenderPassMode,
  ShotState,
} from '../core/types';
import { AnimeDummyRig } from './AnimeDummyRig';
import { HeadlessRig, LIMB_DEFS, type LimbId } from './ikSolver';
import { buildPropPrimitives } from './PropBuilder';
import {
  bakePhysicsTrack,
  type BakedPhysicsTrack,
  physicsSignature,
  samplePhysicsTrack,
} from './physicsEngine';
import { buildStagePropObject, disposeStageGeometry } from './StageBuilder';
import { resolveEnvironment } from '../core/environments';
import { createClientLogger } from '../core/clientLog';

const log = createClientLogger('viewport');
const DEG2RAD = Math.PI / 180;

export interface CameraHudMetrics {
  lensMm: number;
  rollDeg: number;
  activePresetId: CameraPresetId;
  activeCutLabel: string | null;
  activeFxLabels: string[];
}

/**
 * Evaluates a CameraCut across normT in [0, 1].
 * If any animated or custom camera override is present on the cut (endPresetId, customPos/Target,
 * endPos/Target, fovMm/endFovMm, dutchDeg/endDutchDeg), interpolates smoothly using `cameraEasing`
 * (default 'easeInOut'); otherwise falls back identically to static/preset `evaluateAnimeCamera`.
 */
export function evaluateAnimatedCameraCut(
  cut: CameraCut,
  targetBones: Record<BoneName, THREE.Vector3>,
  normT: number,
  facingDeg: number
): EvaluatedCameraTransform {
  const hasOverride =
    cut.endPresetId !== undefined ||
    cut.customPos !== undefined ||
    cut.customTarget !== undefined ||
    cut.endPos !== undefined ||
    cut.endTarget !== undefined ||
    cut.fovMm !== undefined ||
    cut.endFovMm !== undefined ||
    cut.dutchDeg !== undefined ||
    cut.endDutchDeg !== undefined;

  if (!hasOverride) {
    return evaluateAnimeCamera(cut.presetId, targetBones, normT, facingDeg);
  }

  const easeT = applyEasing(normT, cut.cameraEasing ?? 'easeInOut');
  const startBase = evaluateAnimeCamera(cut.presetId, targetBones, cut.endPresetId ? 0 : normT, facingDeg);
  const endBase = cut.endPresetId
    ? evaluateAnimeCamera(cut.endPresetId, targetBones, 1, facingDeg)
    : startBase;

  const p0 = cut.customPos ? new THREE.Vector3(...cut.customPos) : startBase.position.clone();
  const p1 = cut.endPos
    ? new THREE.Vector3(...cut.endPos)
    : cut.endPresetId
      ? endBase.position.clone()
      : p0.clone();

  const t0 = cut.customTarget ? new THREE.Vector3(...cut.customTarget) : startBase.target.clone();
  const t1 = cut.endTarget
    ? new THREE.Vector3(...cut.endTarget)
    : cut.endPresetId
      ? endBase.target.clone()
      : t0.clone();

  const l0 = cut.fovMm ?? startBase.effectiveLensMm;
  const l1 = cut.endFovMm ?? (cut.endPresetId ? endBase.effectiveLensMm : l0);

  const r0 = cut.dutchDeg ?? startBase.rollDeg;
  const r1 = cut.endDutchDeg ?? (cut.endPresetId ? endBase.rollDeg : r0);

  const position = p0.lerp(p1, easeT);
  const target = t0.lerp(t1, easeT);
  const lensMm = Math.max(8, Math.min(300, l0 + (l1 - l0) * easeT));
  const rollDeg = r0 + (r1 - r0) * easeT;

  return {
    position,
    target,
    fovDeg: lensMmToFovDeg(lensMm),
    rollDeg,
    effectiveLensMm: Math.round(lensMm),
  };
}

export class ViewportEngine {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private orbitCamera: THREE.PerspectiveCamera;
  private shotCamera: THREE.PerspectiveCamera;
  private shotCameraHelper: THREE.CameraHelper;
  private controls: OrbitControls;
  private rigs = new Map<string, AnimeDummyRig>();

  private groundMesh: THREE.Mesh;
  private gridHelper: THREE.GridHelper;
  private stageGroup = new THREE.Group();
  private stageMeshes: THREE.Mesh[] = [];
  private stageSignature = '';
  private environmentSignature = '';
  private physicsGroup = new THREE.Group();
  private physicsMeshes: Array<{ obj: THREE.Object3D; meshes: THREE.Mesh[] }> = [];
  private physicsTrack: BakedPhysicsTrack | null = null;
  private physicsSig = '';
  // Shared materials, keyed by pass + color, disposed with the engine
  private materialCache = new Map<string, THREE.Material>();
  private keyLight: THREE.DirectionalLight;
  private ambientLight: THREE.AmbientLight;
  private rimLight: THREE.DirectionalLight;

  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private rafId = 0;
  private resizeObserver: ResizeObserver;

  private shotState: ShotState;
  private currentTime = 0;
  // Collision: baked + smoothed root corrections (live per-frame resolution until the bake is ready)
  private collisionTrack: CollisionTrack | null = null;
  private collisionSig = '';
  private collisionBakeTimer = 0;
  // Footing: baked leg IK that keeps planted feet still (after the collision track, which moves roots)
  private footingTrack: FootingTrack | null = null;
  private footingSig = '';
  private footingBakeTimer = 0;
  private propColliders: PropCollider[] = [];
  private propCollidersSig = '';
  private contactMarkers = new THREE.Group();
  private contactMarkerGeo = new THREE.SphereGeometry(0.035, 10, 8);
  private contactMarkerMats: Record<'hit' | 'clash' | 'world', THREE.MeshBasicMaterial> = {
    hit: new THREE.MeshBasicMaterial({ color: '#ff2d55', depthTest: false, transparent: true, opacity: 0.9 }),
    clash: new THREE.MeshBasicMaterial({ color: '#facc15', depthTest: false, transparent: true, opacity: 0.9 }),
    world: new THREE.MeshBasicMaterial({ color: '#38bdf8', depthTest: false, transparent: true, opacity: 0.9 }),
  };
  private onBonePicked?: (actorId: string, bone: BoneName) => void;
  private onIkPoseCommit?: (actorId: string, limb: LimbId, pose: PoseData) => void;
  private onCameraMetrics?: (metrics: CameraHudMetrics) => void;
  private loadedShotSig = '';

  // Interactive 3D IK effector handles (hands = cyan, feet = amber)
  private selectedActorId: string | null = null;
  private ikHandlesEnabled = true;
  private ikHandlesGroup = new THREE.Group();
  private ikHandleMeshes: Record<LimbId, THREE.Mesh>;
  private ikHandleGeo = new THREE.SphereGeometry(0.052, 14, 12);
  private ikHandleMats = {
    hand: new THREE.MeshBasicMaterial({ color: '#22d3ee', depthTest: false, transparent: true, opacity: 0.92 }),
    foot: new THREE.MeshBasicMaterial({ color: '#f59e0b', depthTest: false, transparent: true, opacity: 0.92 }),
    active: new THREE.MeshBasicMaterial({ color: '#ffffff', depthTest: false, transparent: true, opacity: 1.0 }),
  };
  private activeIkDrag: {
    actorId: string;
    limb: LimbId;
    plane: THREE.Plane;
    basePose: PoseData;
    solver: HeadlessRig;
    lastPose: PoseData;
  } | null = null;

  constructor(
    container: HTMLElement,
    initialShot: ShotState,
    callbacks: {
      onBonePicked?: (actorId: string, bone: BoneName) => void;
      onIkPoseCommit?: (actorId: string, limb: LimbId, pose: PoseData) => void;
      onCameraMetrics?: (metrics: CameraHudMetrics) => void;
    }
  ) {
    this.container = container;
    this.shotState = initialShot;
    this.onBonePicked = callbacks.onBonePicked;
    this.onIkPoseCommit = callbacks.onIkPoseCommit;
    this.onCameraMetrics = callbacks.onCameraMetrics;

    const makeHandle = (limb: LimbId) => {
      const m = new THREE.Mesh(
        this.ikHandleGeo,
        LIMB_DEFS[limb].isLeg ? this.ikHandleMats.foot : this.ikHandleMats.hand
      );
      m.renderOrder = 999;
      m.userData.ikLimb = limb;
      this.ikHandlesGroup.add(m);
      return m;
    };
    this.ikHandleMeshes = {
      leftArm: makeHandle('leftArm'),
      rightArm: makeHandle('rightArm'),
      leftLeg: makeHandle('leftLeg'),
      rightLeg: makeHandle('rightLeg'),
    };
    this.ikHandlesGroup.visible = false;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#101521');

    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    } catch (err) {
      log.error('engine.failed', err, { stage: 'renderer', width: w, height: h });
      throw err;
    }
    this.renderer = renderer;
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.orbitCamera = new THREE.PerspectiveCamera(42, w / h, 0.15, 80);
    this.orbitCamera.position.set(4.5, 2.4, 3.8);

    this.shotCamera = new THREE.PerspectiveCamera(45, w / h, 0.15, 65);
    this.shotCameraHelper = new THREE.CameraHelper(this.shotCamera);
    this.scene.add(this.shotCameraHelper);

    this.controls = new OrbitControls(this.orbitCamera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.target.set(0, 1.05, 0);
    this.controls.update();

    // Lights and stage are configured from shot.environment in applyEnvironment()
    this.ambientLight = new THREE.AmbientLight(0xffffff, 0.6);
    this.scene.add(this.ambientLight);

    this.keyLight = new THREE.DirectionalLight(0xffffff, 1.5);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(1024, 1024);
    this.scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight(0xffffff, 0.75);
    this.scene.add(this.rimLight);

    // Stage floor with polygonOffset to guarantee zero Z-fighting with grid or boots
    this.groundMesh = new THREE.Mesh(new THREE.PlaneGeometry(42, 42));
    this.groundMesh.rotation.x = -Math.PI / 2;
    this.groundMesh.receiveShadow = true;
    this.scene.add(this.groundMesh);

    this.gridHelper = new THREE.GridHelper(28, 28, 0x3b4866, 0x1b2233);
    this.gridHelper.position.y = 0.008;
    this.scene.add(this.gridHelper);

    this.scene.add(this.stageGroup);
    this.scene.add(this.physicsGroup);
    this.contactMarkers.visible = false;
    this.scene.add(this.contactMarkers);
    this.scene.add(this.ikHandlesGroup);
    this.applyEnvironment(initialShot);
    this.syncPhysics(initialShot);

    this.syncRigs(initialShot, initialShot.actors[0]?.character.id ?? null, 'chest');
    this.applyPassVisuals(initialShot.passMode);
    this.updateFrame(0);

    this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDown);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('pointercancel', this.handlePointerUp);
    window.addEventListener('blur', this.handlePointerUp);
    this.renderer.domElement.addEventListener('webglcontextlost', this.handleContextLost);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.handleContextRestored);
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    this.animate();
    log.info('engine.created', {
      width: w,
      height: h,
      pixelRatio: this.renderer.getPixelRatio(),
      actors: initialShot.actors.length,
    });
    this.noteShotLoaded(initialShot);
  }

  private handleContextLost = () => {
    log.warn('webgl.contextLost', { actors: this.rigs.size });
  };

  private handleContextRestored = () => {
    log.info('webgl.contextRestored', { actors: this.rigs.size });
  };

  /** Logs the shot's size once per change in its counts, not on every edit tick. */
  private noteShotLoaded(shot: ShotState) {
    const env = resolveEnvironment(shot);
    const props = env.stageProps.length;
    const sig = `${shot.duration}|${shot.actors.length}|${shot.cameraCuts.length}|${props}`;
    if (sig === this.loadedShotSig) return;
    this.loadedShotSig = sig;
    log.debug('shot.loaded', {
      duration: shot.duration,
      actors: shot.actors.length,
      props,
      cuts: shot.cameraCuts.length,
      preset: env.environment.presetId,
    });
  }

  private syncRigs(shot: ShotState, selectedActorId: string | null, selectedBone: BoneName | null) {
    const activeIds = new Set(shot.actors.map((a) => a.character.id));
    for (const [id, rig] of this.rigs.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(rig.root);
        this.rigs.delete(id);
      }
    }
    for (const actor of shot.actors) {
      let rig = this.rigs.get(actor.character.id);
      if (!rig) {
        rig = new AnimeDummyRig(actor.character);
        this.scene.add(rig.root);
        this.rigs.set(actor.character.id, rig);
      } else {
        rig.applyConfig(actor.character);
      }
      rig.setPassMode(shot.passMode);
      rig.setSelectedBone(actor.character.id === selectedActorId ? selectedBone : null);
    }
  }

  private syncIkHandles() {
    const show =
      !this.capturing &&
      this.ikHandlesEnabled &&
      this.selectedActorId !== null &&
      this.shotState.passMode === 'guide';
    if (!show) {
      this.ikHandlesGroup.visible = false;
      return;
    }
    const rig = this.rigs.get(this.selectedActorId!);
    if (!rig) {
      this.ikHandlesGroup.visible = false;
      return;
    }
    rig.root.updateMatrixWorld(true);
    this.ikHandlesGroup.visible = true;
    for (const limb of Object.keys(LIMB_DEFS) as LimbId[]) {
      const def = LIMB_DEFS[limb];
      const worldPos = def.endEffector.clone().applyMatrix4(rig.bones[def.end].matrixWorld);
      const mesh = this.ikHandleMeshes[limb];
      mesh.position.copy(worldPos);
      mesh.material =
        this.activeIkDrag?.limb === limb
          ? this.ikHandleMats.active
          : def.isLeg
            ? this.ikHandleMats.foot
            : this.ikHandleMats.hand;
    }
  }

  private handlePointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

    const activeCam = this.shotState.lockToShotCamera ? this.shotCamera : this.orbitCamera;
    this.raycaster.setFromCamera(this.pointer, activeCam);

    // 1. Check interactive IK effector handles first
    if (this.ikHandlesGroup.visible && this.selectedActorId) {
      const handleHits = this.raycaster.intersectObjects(Object.values(this.ikHandleMeshes), false);
      if (handleHits.length > 0) {
        const limb = handleHits[0].object.userData?.ikLimb as LimbId | undefined;
        const actor = this.shotState.actors.find((a) => a.character.id === this.selectedActorId);
        if (limb && actor) {
          const basePose = this.poseTimeFor(actor, shotPoseTime(this.shotState, this.currentTime));
          const camDir = new THREE.Vector3();
          activeCam.getWorldDirection(camDir);
          const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(camDir, handleHits[0].object.position);
          const solver = new HeadlessRig(actor.character);
          this.activeIkDrag = {
            actorId: actor.character.id,
            limb,
            plane,
            basePose,
            solver,
            lastPose: basePose,
          };
          this.controls.enabled = false;
          this.onBonePicked?.(actor.character.id, LIMB_DEFS[limb].lower);
          this.syncIkHandles();
          e.preventDefault();
          return;
        }
      }
    }

    // 2. Otherwise pick bone mesh
    const allMeshes: THREE.Mesh[] = [];
    for (const rig of this.rigs.values()) {
      allMeshes.push(...rig.selectableMeshes);
    }
    const hits = this.raycaster.intersectObjects(allMeshes, false);
    if (hits.length > 0) {
      const actorId = hits[0].object.userData?.actorId as string | undefined;
      const boneName = hits[0].object.userData?.boneName as BoneName | undefined;
      if (actorId && boneName) {
        this.onBonePicked?.(actorId, boneName);
      }
    }
  };

  private handlePointerMove = (e: PointerEvent) => {
    const drag = this.activeIkDrag;
    if (!drag) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    const activeCam = this.shotState.lockToShotCamera ? this.shotCamera : this.orbitCamera;
    this.raycaster.setFromCamera(this.pointer, activeCam);
    const hitPt = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(drag.plane, hitPt)) return;

    const targetY = LIMB_DEFS[drag.limb].isLeg ? Math.max(0, hitPt.y) : hitPt.y;
    const solved = drag.solver.solveLimb(
      drag.basePose,
      drag.limb,
      [hitPt.x, targetY, hitPt.z],
      this.shotState.respectAnatomy,
      undefined,
      true
    );
    drag.lastPose = solved.pose;
    const rig = this.rigs.get(drag.actorId);
    if (rig) {
      rig.applyPose(solved.pose, this.shotState.respectAnatomy);
      this.syncIkHandles();
    }
  };

  private handlePointerUp = () => {
    const drag = this.activeIkDrag;
    if (!drag) return;
    this.activeIkDrag = null;
    this.controls.enabled = true;
    this.syncIkHandles();
    this.onIkPoseCommit?.(drag.actorId, drag.limb, drag.lastPose);
  };

  private handleResize() {
    // A capture renders at its own fixed size; the window catches up when it ends
    if (this.capturing) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.orbitCamera.aspect = w / h;
    this.orbitCamera.updateProjectionMatrix();
    this.shotCamera.aspect = w / h;
    this.shotCamera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  private cachedMaterial(key: string, make: () => THREE.Material): THREE.Material {
    let m = this.materialCache.get(key);
    if (!m) {
      m = make();
      this.materialCache.set(key, m);
    }
    return m;
  }

  private stageMaterial(mode: RenderPassMode, color: string): THREE.Material {
    switch (mode) {
      case 'guide':
        return this.cachedMaterial(`guide:${color}`, () => new THREE.MeshToonMaterial({ color }));
      case 'flat':
        return this.cachedMaterial(`flat:${color}`, () => new THREE.MeshBasicMaterial({ color }));
      case 'mask':
        return this.cachedMaterial('mask:stage', () => new THREE.MeshBasicMaterial({ color: '#1b4332' }));
      case 'depth':
        return depthPassMaterial();
      case 'edges':
        return this.cachedMaterial(
          'edges',
          () => new THREE.MeshBasicMaterial({ color: '#94a3b8', wireframe: true })
        );
    }
  }

  /** Lights, fog and set pieces from shot.environment / shot.stageProps (rebuilt only when changed). */
  private applyEnvironment(shot: ShotState) {
    const { environment: env, stageProps } = resolveEnvironment(shot);
    const envSig = JSON.stringify(env);
    if (envSig !== this.environmentSignature) {
      this.environmentSignature = envSig;
      this.ambientLight.color.set(env.ambientColor);
      this.ambientLight.intensity = env.ambientIntensity;

      const az = env.keyLightAzimuthDeg * DEG2RAD;
      const el = Math.max(2, Math.min(89, env.keyLightElevationDeg)) * DEG2RAD;
      const dist = 10;
      this.keyLight.position.set(
        Math.sin(az) * Math.cos(el) * dist,
        Math.sin(el) * dist,
        Math.cos(az) * Math.cos(el) * dist
      );
      this.keyLight.color.set(env.keyLightColor);
      this.keyLight.intensity = env.keyLightIntensity;

      // Rim light sits opposite the key, low, to separate silhouettes
      this.rimLight.position.set(-Math.sin(az) * 7, 3, -Math.cos(az) * 7);
      this.rimLight.color.set(env.rimLightColor);
      this.rimLight.intensity = env.rimLightIntensity;
    }

    const propSig = JSON.stringify(stageProps);
    if (propSig !== this.stageSignature) {
      this.stageSignature = propSig;
      for (const child of [...this.stageGroup.children]) {
        this.stageGroup.remove(child);
        disposeStageGeometry(child);
      }
      this.stageMeshes = [];
      for (const prop of stageProps) {
        const obj = buildStagePropObject(prop);
        obj.traverse((c) => {
          const mesh = c as THREE.Mesh;
          if (mesh.isMesh) this.stageMeshes.push(mesh);
        });
        this.stageGroup.add(obj);
      }
      log.debug('stage.built', { preset: env.presetId, props: stageProps.length });
    }
  }

  private applyPassVisuals(mode: RenderPassMode) {
    const env = resolveEnvironment(this.shotState).environment;
    const shadowsOn = (this.shotState.shadows ?? true) && mode === 'guide';
    this.renderer.shadowMap.enabled = shadowsOn;
    this.keyLight.castShadow = shadowsOn;
    this.groundMesh.receiveShadow = shadowsOn;
    this.renderer.shadowMap.needsUpdate = true;
    for (const rig of this.rigs.values()) {
      rig.setPassMode(mode);
    }

    // Fog only belongs in the guide pass: mask/depth/edges must stay clean
    this.scene.fog =
      mode === 'guide' && env.fogDensity > 0 ? new THREE.FogExp2(env.fogColor, env.fogDensity) : null;

    if (mode === 'guide') {
      this.scene.background = new THREE.Color(env.skyColor);
      this.groundMesh.material = this.cachedMaterial(
        `guide-ground:${env.groundColor}`,
        () =>
          new THREE.MeshToonMaterial({
            color: env.groundColor,
            polygonOffset: true,
            polygonOffsetFactor: 2,
            polygonOffsetUnits: 2,
          })
      );
      this.gridHelper.visible = env.gridVisible;
    } else if (mode === 'flat') {
      this.scene.background = new THREE.Color(env.skyColor);
      this.groundMesh.material = this.cachedMaterial(
        `flat-ground:${env.groundColor}`,
        () => new THREE.MeshBasicMaterial({ color: env.groundColor })
      );
      this.gridHelper.visible = false;
    } else if (mode === 'mask') {
      this.scene.background = new THREE.Color('#000000');
      this.groundMesh.material = this.cachedMaterial('mask:ground', () => new THREE.MeshBasicMaterial({ color: '#3b3b3b' }));
      this.gridHelper.visible = false;
    } else if (mode === 'depth') {
      this.scene.background = new THREE.Color('#000000');
      this.groundMesh.material = this.stageMaterial('depth', '');
      this.gridHelper.visible = false;
    } else if (mode === 'edges') {
      this.scene.background = new THREE.Color('#f8fafc');
      this.groundMesh.material = this.stageMaterial('edges', '');
      this.gridHelper.visible = false;
    }

    for (const mesh of this.stageMeshes) {
      mesh.material = this.stageMaterial(mode, String(mesh.userData.baseColor ?? '#2b354b'));
    }
    for (const entry of this.physicsMeshes) {
      for (const mesh of entry.meshes) {
        mesh.material = this.stageMaterial(mode, String(mesh.userData.baseColor ?? '#cbd5e1'));
      }
    }
  }

  private syncPhysics(shot: ShotState) {
    const events = shot.physicsEvents ?? [];
    const { stageProps } = resolveEnvironment(shot);
    const sig = physicsSignature(events, stageProps);
    if (sig === this.physicsSig) return;
    this.physicsSig = sig;

    for (const child of [...this.physicsGroup.children]) {
      disposeStageGeometry(child);
      this.physicsGroup.remove(child);
    }
    this.physicsMeshes = [];

    if (events.length === 0) {
      this.physicsTrack = null;
      return;
    }

    const track = bakePhysicsTrack(events, stageProps, shot.duration, 30);
    this.physicsTrack = track;

    for (const spec of track.bodies) {
      const container = new THREE.Group();
      container.visible = false;
      const bodyMeshes: THREE.Mesh[] = [];

      if (spec.shape === 'prop' && spec.propId && spec.propId !== 'none') {
        const prims = buildPropPrimitives(spec.propId);
        for (const prim of prims) {
          const baseColor = prim.colorOverride ?? (prim.role === 'accent' ? '#e11d48' : spec.color);
          const mesh = new THREE.Mesh(prim.geometry, this.stageMaterial(shot.passMode, baseColor));
          mesh.position.set(prim.offset[0], prim.offset[1], prim.offset[2]);
          if (prim.rotation) mesh.rotation.set(prim.rotation[0], prim.rotation[1], prim.rotation[2]);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          mesh.userData.baseColor = baseColor;
          container.add(mesh);
          bodyMeshes.push(mesh);
        }
        if (spec.scale !== 1) container.scale.setScalar(spec.scale);
      } else {
        const [hx, hy, hz] = spec.halfExtents;
        const geo =
          spec.shape === 'chunk'
            ? new THREE.DodecahedronGeometry(Math.max(hx, hy, hz) * 1.15, 0)
            : new THREE.BoxGeometry(hx * 2, hy * 2, hz * 2);
        const mesh = new THREE.Mesh(geo, this.stageMaterial(shot.passMode, spec.color));
        mesh.castShadow = spec.shape !== 'spark' && spec.shape !== 'petal';
        mesh.receiveShadow = true;
        mesh.userData.baseColor = spec.color;
        container.add(mesh);
        bodyMeshes.push(mesh);
      }

      this.physicsGroup.add(container);
      this.physicsMeshes.push({ obj: container, meshes: bodyMeshes });
    }
    log.info('physics.baked', { events: events.length, bodies: track.bodies.length, frames: track.frames.length });
  }

  public setShotState(next: ShotState, selectedActorId: string | null, selectedBone: BoneName | null, ikHandlesEnabled = true) {
    const passChanged = this.shotState.passMode !== next.passMode;
    const shadowsChanged = (this.shotState.shadows ?? true) !== (next.shadows ?? true);
    const prevEnvSig = this.environmentSignature;
    const prevStageSig = this.stageSignature;
    const prevPhysSig = this.physicsSig;
    this.shotState = next;
    this.selectedActorId = selectedActorId;
    this.ikHandlesEnabled = ikHandlesEnabled;
    this.noteShotLoaded(next);
    this.syncRigs(next, selectedActorId, selectedBone);
    this.scheduleCollisionBake();
    this.applyEnvironment(next);
    this.syncPhysics(next);
    if (
      passChanged ||
      shadowsChanged ||
      prevEnvSig !== this.environmentSignature ||
      prevStageSig !== this.stageSignature ||
      prevPhysSig !== this.physicsSig
    ) {
      this.applyPassVisuals(next.passMode);
    }
    this.updateFrame(this.currentTime);
  }

  private computeMidpointBones(): Record<BoneName, THREE.Vector3> {
    const rigs = Array.from(this.rigs.values());
    const out = {} as Record<BoneName, THREE.Vector3>;
    if (rigs.length === 0) {
      for (const b of BONE_LIST) out[b.name] = new THREE.Vector3(0, 1, 0);
      return out;
    }
    const allPos = rigs.map((r) => r.getBoneWorldPositions());
    for (const b of BONE_LIST) {
      const sum = new THREE.Vector3();
      for (const p of allPos) sum.add(p[b.name]);
      sum.divideScalar(allPos.length);
      out[b.name] = sum;
    }
    return out;
  }

  private poseTimeFor(actor: ActorTrack, timeSec: number) {
    return evaluatePoseAtTime(actor.keyframes, timeSec, this.shotState.fps, this.shotState.cadence, isStepped(this.shotState));
  }

  /** Rebakes the smoothed collision track (in ~8ms slices) when actors, keys or props change. */
  private scheduleCollisionBake() {
    const shot = this.shotState;
    const propSig = JSON.stringify(resolveEnvironment(shot).stageProps);
    if (propSig !== this.propCollidersSig) {
      this.propCollidersSig = propSig;
      this.propColliders = buildPropColliders(resolveEnvironment(shot).stageProps);
    }
    if ((shot.collisionMode ?? 'resolve') !== 'resolve') {
      window.clearTimeout(this.collisionBakeTimer);
      this.collisionTrack = null;
      this.collisionSig = '';
      this.scheduleFootingBake();
      return;
    }
    const sig = collisionTrackSignature(shot);
    if (sig === this.collisionSig) return;
    this.collisionSig = sig;
    this.collisionTrack = null;
    window.clearTimeout(this.collisionBakeTimer);
    this.collisionBakeTimer = window.setTimeout(() => {
      const rigs = new Map(shot.actors.map((a) => [a.character.id, new AnimeDummyRig(a.character)]));
      const job = collisionTrackJob(shot, rigs, 12);
      const bakeStart = performance.now();
      const step = () => {
        if (this.collisionSig !== sig) return;
        const start = performance.now();
        try {
          let r = job.next();
          while (!r.done && performance.now() - start < 8) r = job.next();
          if (r.done) {
            this.collisionTrack = r.value;
            this.collisionBakeTimer = 0;
            log.debug('collision.baked', { actors: shot.actors.length, ms: Math.round(performance.now() - bakeStart) });
            this.updateFrame(this.currentTime);
            this.scheduleFootingBake();
          } else {
            this.collisionBakeTimer = window.setTimeout(step, 0);
          }
        } catch (err) {
          this.collisionBakeTimer = 0;
          log.error('collision.bakeFailed', err, { actors: shot.actors.length });
          throw err;
        }
      };
      step();
    }, 250);
  }

  /** Rebakes the footing (planted feet) in ~8ms slices once the collision track it builds on is ready. */
  private scheduleFootingBake() {
    const shot = this.shotState;
    const sig = collisionTrackSignature(shot);
    if (sig === this.footingSig && (this.footingTrack || this.footingBakeTimer)) return;
    this.footingSig = sig;
    this.footingTrack = null;
    window.clearTimeout(this.footingBakeTimer);
    const collision = (shot.collisionMode ?? 'resolve') === 'resolve' ? this.collisionTrack : null;
    const job = footingTrackJob(shot, collision, 6);
    const bakeStart = performance.now();
    const step = () => {
      if (this.footingSig !== sig) return;
      const start = performance.now();
      try {
        let r = job.next();
        while (!r.done && performance.now() - start < 8) r = job.next();
        if (r.done) {
          this.footingTrack = r.value;
          this.footingBakeTimer = 0;
          log.debug('footing.baked', { actors: shot.actors.length, ms: Math.round(performance.now() - bakeStart) });
          this.updateFrame(this.currentTime);
        } else {
          this.footingBakeTimer = window.setTimeout(step, 0);
        }
      } catch (err) {
        this.footingBakeTimer = 0;
        log.error('footing.bakeFailed', err, { actors: shot.actors.length });
      }
    };
    this.footingBakeTimer = window.setTimeout(step, 0);
  }

  /** Finishes any pending collision and footing bakes now, so a capture never shows unplanted feet. */
  private finishBakesNow() {
    const shot = this.shotState;
    const sig = collisionTrackSignature(shot);
    const resolve = (shot.collisionMode ?? 'resolve') === 'resolve';
    if (resolve && (!this.collisionTrack || this.collisionSig !== sig)) {
      window.clearTimeout(this.collisionBakeTimer);
      this.collisionBakeTimer = 0;
      this.collisionSig = sig;
      this.collisionTrack = bakeCollisionTrack(shot, new Map(shot.actors.map((a) => [a.character.id, new AnimeDummyRig(a.character)])));
    }
    if (!this.footingTrack || this.footingSig !== sig) {
      window.clearTimeout(this.footingBakeTimer);
      this.footingBakeTimer = 0;
      this.footingSig = sig;
      const t0 = performance.now();
      this.footingTrack = bakeFootingTrack(shot, resolve ? this.collisionTrack : null);
      log.debug('footing.baked', { actors: shot.actors.length, ms: Math.round(performance.now() - t0), forCapture: true });
    }
  }

  private updateContactMarkers(contacts: CollisionContact[]) {
    const shown = contacts.slice(0, 32);
    while (this.contactMarkers.children.length < shown.length) {
      const m = new THREE.Mesh(this.contactMarkerGeo, this.contactMarkerMats.hit);
      m.renderOrder = 999;
      this.contactMarkers.add(m);
    }
    this.contactMarkers.children.forEach((child, i) => {
      const mesh = child as THREE.Mesh;
      const c = shown[i];
      mesh.visible = Boolean(c);
      if (!c) return;
      mesh.position.copy(c.point);
      mesh.material =
        c.kind === 'clash' ? this.contactMarkerMats.clash : c.kind === 'ground' || c.kind === 'prop' ? this.contactMarkerMats.world : this.contactMarkerMats.hit;
      mesh.scale.setScalar(0.7 + Math.min(1.5, c.depth * 20));
    });
  }

  /** Actor facing (hips yaw) snapped to 90 deg so stance twists don't swing the camera. */
  private actorFacingDeg(actorId: string, timeSec: number): number {
    const actor = this.shotState.actors.find((a) => a.character.id === actorId);
    if (!actor) return 0;
    const yaw = this.poseTimeFor(actor, timeSec).bones.hips[1];
    return Math.round(yaw / 90) * 90;
  }

  /**
   * Two-shot facing: perpendicular to the line between the first two actors, always on
   * the same side of that line (180-degree rule), so the camera never jumps the line
   * even when fighters swap places.
   */
  private lineOfActionFacingDeg(timeSec: number): number {
    const actors = this.shotState.actors;
    if (actors.length === 0) return 0;
    if (actors.length === 1) return this.actorFacingDeg(actors[0].character.id, timeSec);
    const a = this.poseTimeFor(actors[0], timeSec).rootPos;
    const b = this.poseTimeFor(actors[1], timeSec).rootPos;
    const dx = b[0] - a[0];
    const dz = b[2] - a[2];
    if (Math.hypot(dx, dz) < 0.05) return 90;
    let px = dz;
    let pz = -dx;
    if (px < -1e-6 || (Math.abs(px) <= 1e-6 && pz < 0)) {
      px = -px;
      pz = -pz;
    }
    return (Math.atan2(px, pz) * 180) / Math.PI;
  }

  /** Facing is sampled once at the start of a cut so the framing stays locked for the whole cut. */
  private cameraFacingDeg(cut: CameraCut | null, qTime: number): number {
    const sampleTime = cut ? cut.startTime : qTime;
    const target = cut ? cut.targetActorId : 'midpoint';
    if (target !== 'midpoint' && this.rigs.has(target)) return this.actorFacingDeg(target, sampleTime);
    return this.lineOfActionFacingDeg(sampleTime);
  }

  public updateFrame(timeSec: number) {
    this.currentTime = timeSec;
    const shot = this.shotState;
    const qTime = shotFrameTime(shot, timeSec);
    const fx = evaluateFxMacrosAtTime(shot.fxMacros, qTime);
    const poseTime = shotPoseTime(shot, timeSec);
    const collisionMode = shot.collisionMode ?? 'resolve';

    const posed = shot.actors
      .filter((a) => this.rigs.has(a.character.id))
      .map((a) => ({ id: a.character.id, rig: this.rigs.get(a.character.id)!, pose: evaluateActorPose(shot, a, poseTime) }));
    if (collisionMode === 'resolve' && this.collisionTrack) {
      for (const p of posed) p.pose = applyTrackOffset(p.pose, sampleCollisionTrack(this.collisionTrack, p.id, poseTime));
    } else if (collisionMode === 'resolve') {
      const res = resolveCollisions(posed, this.propColliders, { respectAnatomy: shot.respectAnatomy });
      for (const p of posed) p.pose = res.poses[p.id];
    }
    if (this.footingTrack && this.footingSig === collisionTrackSignature(shot)) {
      for (const p of posed) p.pose = applyFooting(p.pose, sampleFootingTrack(this.footingTrack, p.id, poseTime));
    }
    for (const p of posed) {
      // Keep the live dragged IK pose intact while the user is actively dragging a handle
      if (this.activeIkDrag && this.activeIkDrag.actorId === p.id) {
        p.rig.applyPose(this.activeIkDrag.lastPose, shot.respectAnatomy);
      } else {
        p.rig.applyPose(p.pose, shot.respectAnatomy);
      }
    }

    const showContacts =
      collisionMode !== 'off' && shot.passMode === 'guide' && (collisionMode === 'detect' || Boolean(shot.showCollisionContacts));
    this.contactMarkers.visible = showContacts;
    if (showContacts) this.updateContactMarkers(detectContacts(posed, this.propColliders));

    // Resolve camera preset (Auto Camera Cuts vs Manual Stockpile)
    let presetId = this.shotState.cameraPresetId;
    let activeCutLabel: string | null = null;
    let normT = this.shotState.duration > 0 ? qTime / this.shotState.duration : 0;
    let targetBones = this.computeMidpointBones();
    let activeCut: CameraCut | null = null;

    if (this.shotState.useAutoCameraCuts && this.shotState.cameraCuts.length > 0) {
      const cut = getActiveCameraCut(this.shotState.cameraCuts, qTime);
      activeCut = cut;
      if (cut) {
        presetId = cut.presetId;
        activeCutLabel = cut.actLabel;
        const cutSpan = Math.max(0.01, cut.endTime - cut.startTime);
        normT = Math.max(0, Math.min(1, (qTime - cut.startTime) / cutSpan));
        if (cut.targetActorId !== 'midpoint') {
          const targetRig = this.rigs.get(cut.targetActorId);
          if (targetRig) targetBones = targetRig.getBoneWorldPositions();
        }
      }
    }

    const facingDeg = this.cameraFacingDeg(activeCut, qTime);
    const camEval = activeCut
      ? evaluateAnimatedCameraCut(activeCut, targetBones, normT, facingDeg)
      : evaluateAnimeCamera(presetId, targetBones, normT, facingDeg);

    // Apply 3D camera FX macros (screenshake, zoom punch, roll trauma)
    this.shotCamera.position.copy(camEval.position);
    this.shotCamera.fov = Math.max(12, Math.min(110, camEval.fovDeg + fx.zoomPunchFovDelta));
    this.shotCamera.up.set(0, 1, 0);
    this.shotCamera.lookAt(camEval.target);

    if (fx.shakeOffset[0] !== 0 || fx.shakeOffset[1] !== 0) {
      this.shotCamera.translateX(fx.shakeOffset[0]);
      this.shotCamera.translateY(fx.shakeOffset[1]);
    }

    const totalRoll = camEval.rollDeg + fx.shakeRollDeg;
    if (Math.abs(totalRoll) > 0.01) {
      this.shotCamera.rotateZ((totalRoll * Math.PI) / 180);
    }
    this.shotCamera.updateProjectionMatrix();
    this.shotCameraHelper.update();
    this.shotCameraHelper.visible =
      !this.shotState.lockToShotCamera && this.shotState.passMode === 'guide';

    // Apply anime-style Hype Warping relative to active camera
    const activeCamPos = this.shotState.lockToShotCamera
      ? this.shotCamera.position
      : this.orbitCamera.position;
    for (const rig of this.rigs.values()) {
      rig.applyHypeWarp(activeCamPos, this.shotState.hypeWarp, poseTime);
    }
    if (this.physicsTrack && this.physicsMeshes.length > 0) {
      const samples = samplePhysicsTrack(this.physicsTrack, qTime);
      for (let i = 0; i < this.physicsMeshes.length; i++) {
        const s = samples[i];
        const obj = this.physicsMeshes[i].obj;
        if (!s || !s.visible) {
          obj.visible = false;
        } else {
          obj.visible = true;
          obj.position.set(s.pos[0], s.pos[1], s.pos[2]);
          obj.quaternion.set(s.quat[0], s.quat[1], s.quat[2], s.quat[3]);
        }
      }
    }
    this.syncIkHandles();

    this.onCameraMetrics?.({
      lensMm: camEval.effectiveLensMm,
      rollDeg: Math.round(totalRoll),
      activePresetId: presetId,
      activeCutLabel,
      activeFxLabels: fx.activeLabels,
    });
  }

  public captureSnapshotDataUrl(): string {
    const activeCam = this.shotState.lockToShotCamera ? this.shotCamera : this.orbitCamera;
    this.renderer.render(this.scene, activeCam);
    return this.renderer.domElement.toDataURL('image/png');
  }

  /**
   * Deterministically steps the Screening shot camera across [startSec, endSec]
   * at `fps` and returns JPEG data URLs ready for FFmpeg H.264 MP4 export.
   */
  /** True while captureScreeningFrames owns the canvas size. */
  private capturing = false;

  /**
   * The frame size a capture renders at: 720 lines for the shot's aspect ratio (1280x720 for 16:9),
   * so a pass never takes the shape of whatever the browser window happens to be. Video models
   * and the editor both need every part of a shot at one size.
   */
  private captureSize(): { width: number; height: number } {
    const [aw, ah] = String(this.shotState.aspectRatio || '16:9').split(':').map(Number);
    const ratio = aw > 0 && ah > 0 ? aw / ah : 16 / 9;
    const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
    return ratio >= 1 ? { width: even(720 * ratio), height: 720 } : { width: 720, height: even(720 / ratio) };
  }

  public async captureScreeningFrames(opts: {
    startSec: number;
    endSec: number;
    fps: number;
    passMode?: RenderPassMode;
    quality?: number;
    onProgress?: (done: number, total: number) => void;
  }): Promise<string[]> {
    const prevTime = this.currentTime;
    const prevPass = this.shotState.passMode;
    const prevHelperVis = this.shotCameraHelper.visible;
    const targetPass = opts.passMode ?? prevPass;
    const fps = Math.max(6, Math.min(30, Math.round(opts.fps)));
    const span = Math.max(1 / fps, opts.endSec - opts.startSec);
    const totalFrames = Math.max(1, Math.min(450, Math.round(span * fps)));
    const quality = opts.quality ?? 0.88;

    const frames: string[] = [];
    const prevPixelRatio = this.renderer.getPixelRatio();
    const size = this.captureSize();
    try {
      this.capturing = true;
      this.finishBakesNow();
      this.renderer.setPixelRatio(1);
      // false: leave the canvas's on-screen size alone, only its pixels change
      this.renderer.setSize(size.width, size.height, false);
      this.shotCamera.aspect = size.width / size.height;
      this.shotCamera.updateProjectionMatrix();
      if (targetPass !== prevPass) {
        this.applyPassVisuals(targetPass);
      }
      this.shotCameraHelper.visible = false;

      for (let i = 0; i < totalFrames; i++) {
        const t = opts.startSec + i / fps;
        this.updateFrame(t);
        this.shotCameraHelper.visible = false;
        this.renderer.render(this.scene, this.shotCamera);
        frames.push(this.renderer.domElement.toDataURL('image/jpeg', quality));
        opts.onProgress?.(i + 1, totalFrames);
        // Yield every 3 frames so the browser UI progress bar stays responsive
        if (i % 3 === 2) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        }
      }
    } finally {
      if (targetPass !== prevPass) {
        this.applyPassVisuals(prevPass);
      }
      this.shotCameraHelper.visible = prevHelperVis;
      this.capturing = false;
      this.renderer.setPixelRatio(prevPixelRatio);
      this.handleResize();
      this.updateFrame(prevTime);
    }
    return frames;
  }

  /**
   * One background plate per camera angle: the set from each cut's camera at the middle of the cut,
   * with every character hidden, at the capture size. Returns PNG data URLs in cut order.
   */
  public async captureBackgroundPlates(opts: {
    startSec: number;
    endSec: number;
    passMode?: RenderPassMode;
  }): Promise<Array<{ cut: CameraCut; frameTime: number; dataUrl: string }>> {
    const prevTime = this.currentTime;
    const prevPass = this.shotState.passMode;
    const prevHelperVis = this.shotCameraHelper.visible;
    const targetPass = opts.passMode ?? prevPass;
    const prevPixelRatio = this.renderer.getPixelRatio();
    const size = this.captureSize();
    const rigVisibility = [...this.rigs.values()].map((rig) => [rig, rig.root.visible] as const);
    const plates: Array<{ cut: CameraCut; frameTime: number; dataUrl: string }> = [];
    const prevMarkers = this.contactMarkers.visible;
    try {
      this.capturing = true;
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(size.width, size.height, false);
      this.shotCamera.aspect = size.width / size.height;
      this.shotCamera.updateProjectionMatrix();
      if (targetPass !== prevPass) this.applyPassVisuals(targetPass);
      for (const cut of plateCutsInRange(this.shotState, opts.startSec, opts.endSec)) {
        const frameTime = plateFrameTime(cut, this.shotState.duration);
        // Pose first: the camera follows the characters, so it needs them where they are at that moment
        this.updateFrame(frameTime);
        for (const [rig] of rigVisibility) rig.root.visible = false;
        this.physicsGroup.visible = false;
        this.contactMarkers.visible = false;
        this.shotCameraHelper.visible = false;
        this.renderer.render(this.scene, this.shotCamera);
        plates.push({ cut, frameTime, dataUrl: this.renderer.domElement.toDataURL('image/png') });
        this.physicsGroup.visible = true;
        for (const [rig, was] of rigVisibility) rig.root.visible = was;
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
    } finally {
      for (const [rig, was] of rigVisibility) rig.root.visible = was;
      this.physicsGroup.visible = true;
      this.contactMarkers.visible = prevMarkers;
      if (targetPass !== prevPass) this.applyPassVisuals(prevPass);
      this.shotCameraHelper.visible = prevHelperVis;
      this.capturing = false;
      this.renderer.setPixelRatio(prevPixelRatio);
      this.handleResize();
      this.updateFrame(prevTime);
    }
    return plates;
  }

  private animate = () => {
    this.rafId = requestAnimationFrame(this.animate);
    if (!this.shotState.lockToShotCamera) {
      this.controls.update();
    }
    const activeCam = this.shotState.lockToShotCamera ? this.shotCamera : this.orbitCamera;
    this.renderer.render(this.scene, activeCam);
  };

  public setRendering(visible: boolean) {
    if (!visible) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    } else if (!this.rafId) {
      this.handleResize();
      this.animate();
    }
  }

  public dispose() {
    cancelAnimationFrame(this.rafId);
    window.clearTimeout(this.collisionBakeTimer);
    this.collisionSig = '';
    window.clearTimeout(this.footingBakeTimer);
    this.footingSig = '';
    this.contactMarkerGeo.dispose();
    for (const m of Object.values(this.contactMarkerMats)) m.dispose();
    this.ikHandleGeo.dispose();
    for (const m of Object.values(this.ikHandleMats)) m.dispose();
    this.resizeObserver.disconnect();
    this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('pointercancel', this.handlePointerUp);
    window.removeEventListener('blur', this.handlePointerUp);
    this.renderer.domElement.removeEventListener('webglcontextlost', this.handleContextLost);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.handleContextRestored);
    log.debug('engine.disposed', {
      width: this.container.clientWidth,
      height: this.container.clientHeight,
      pixelRatio: this.renderer.getPixelRatio(),
    });
    this.controls.dispose();
    for (const child of [...this.stageGroup.children]) disposeStageGeometry(child);
    for (const child of [...this.physicsGroup.children]) disposeStageGeometry(child);
    this.groundMesh.geometry.dispose();
    for (const m of this.materialCache.values()) m.dispose();
    this.materialCache.clear();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
