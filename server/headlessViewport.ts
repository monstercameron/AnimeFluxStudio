import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { evaluateAnimeCamera, getCameraPreset } from '../src/core/cameras';
import { resolveEnvironment } from '../src/core/environments';
import { evaluateFxMacrosAtTime } from '../src/core/fxMacros';
import { evaluateActorPose, isStepped, shotFrameTime, shotPoseTime } from '../src/core/playback';
import { getActiveCameraCut } from '../src/core/samuraiDuel';
import { evaluatePoseAtTime } from '../src/core/timing';
import {
  ActorTrack,
  BONE_LIST,
  BoneName,
  CameraCut,
  CameraPresetId,
  EnvironmentSettings,
  RenderPassMode,
  SHOT_LAYER_NAMES,
  ShotLayerName,
  ShotState,
  StageProp,
} from '../src/core/types';
import { AnimeDummyRig } from '../src/renderer/AnimeDummyRig';
import {
  applyTrackOffset,
  bakeCollisionTrack,
  buildPropColliders,
  CollisionContact,
  CollisionTrack,
  detectContacts,
  PropCollider,
  sampleCollisionTrack,
} from '../src/renderer/collision';
import { applyFooting, bakeFootingTrack, FootingTrack, sampleFootingTrack } from '../src/renderer/footing';
import { buildStagePropObject, disposeStageGeometry } from '../src/renderer/StageBuilder';
import type { AnimeFluxDB } from './db';
import { createLogger } from './logger';
import { getExportsDir } from './videoExporter';

const log = createLogger('headless-viewport');
const DEG2RAD = Math.PI / 180;
const DEPTH_NEAR_M = 1;
const DEPTH_FAR_M = 80;

export interface ShotLayerFilter {
  hideLayers?: ShotLayerName[];
  onlyLayers?: ShotLayerName[];
  hideActors?: string[]; // matches actor character.id OR actor character.name (case-insensitive)
  onlyActors?: string[]; // isolates only matching actors
  hideProps?: string[]; // matches stage prop id OR label (case-insensitive)
  onlyProps?: string[]; // isolates only matching stage props
}

export interface ActiveShotLayers {
  visibleLayers: ShotLayerName[];
  hiddenLayers: ShotLayerName[];
  visibleActorIds: string[];
  hiddenActorIds: string[];
  visiblePropIds: string[];
  hiddenPropIds: string[];
}

export interface ResolvedShotLayers extends ActiveShotLayers {
  layers: Record<ShotLayerName, boolean>;
  hiddenLayerSet: Set<ShotLayerName>;
  hiddenActorIdSet: Set<string>;
  hiddenPropIdSet: Set<string>;
  perActorHiddenSet: Set<string>;
  perPropHiddenSet: Set<string>;
  hasOnlyLayersOverride: boolean;
}

export interface ScreenPoint2D {
  x: number;
  y: number;
  inFrame: boolean;
  depth: number;
}

export interface ActorScreenPosition {
  actorId: string;
  name: string;
  visible: boolean;
  layerHidden?: boolean;
  clipped: boolean;
  clippedEdges: string[];
  head: ScreenPoint2D;
  hips: ScreenPoint2D;
  leftHand: ScreenPoint2D;
  rightHand: ScreenPoint2D;
  bounds: { minX: number; minY: number; maxX: number; maxY: number } | null;
}

export interface RenderedPreviewFrameMeta {
  time: number;
  cutId: string | null;
  actLabel: string | null;
  cameraPreset: CameraPresetId;
  cameraPresetName: string;
  cameraLensMm: number;
  cameraRollDeg: number;
  contactCount: number;
  actorScreenPositions: ActorScreenPosition[];
}

export interface RenderShotPreviewOptions {
  shotId?: string;
  times?: number[];
  count?: number;
  passMode?: RenderPassMode;
  width?: number;
  height?: number;
  showContacts?: boolean;
  layers?: ShotLayerFilter;
}

export interface RenderShotPreviewResult {
  imageBase64: string;
  mimeType: 'image/jpeg' | 'image/png';
  width: number;
  height: number;
  cellWidth: number;
  cellHeight: number;
  columns: number;
  rows: number;
  passMode: RenderPassMode;
  activeLayers: ActiveShotLayers;
  frames: RenderedPreviewFrameMeta[];
}

export interface ExportShotGuideOptions {
  startSec?: number;
  endSec?: number;
  fps?: number;
  passMode?: RenderPassMode;
  width?: number;
  height?: number;
  showContacts?: boolean;
  layers?: ShotLayerFilter;
}

export interface ExportShotGuideResult {
  shotId: string;
  passMode: RenderPassMode;
  guidePath: string;
  guideUrl: string;
  relativePath: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  frameCount: number;
  activeLayers: ActiveShotLayers;
}

interface RGB {
  r: number;
  g: number;
  b: number;
}

const VALID_SHOT_LAYERS = new Set<string>(SHOT_LAYER_NAMES);

function round4(n: number): number {
  const r = Number(n.toFixed(4));
  return Object.is(r, -0) ? 0 : r;
}

function round2(n: number): number {
  const r = Number(n.toFixed(2));
  return Object.is(r, -0) ? 0 : r;
}

export function matchesActorToken(actor: ActorTrack, token: string): boolean {
  const t = token.trim().toLowerCase();
  if (!t) return false;
  return actor.character.id.trim().toLowerCase() === t || actor.character.name.trim().toLowerCase() === t;
}

export function matchesPropToken(prop: StageProp, token: string): boolean {
  const t = token.trim().toLowerCase();
  if (!t) return false;
  return prop.id.trim().toLowerCase() === t || prop.label.trim().toLowerCase() === t;
}

/**
 * Merges persisted `shot.layerVisibility` with an optional per-render `ShotLayerFilter`.
 * Never mutates `shot`. `onlyLayers` / `onlyActors` / `onlyProps` take precedence over persisted hidden lists.
 */
export function resolveShotLayerVisibility(shot: ShotState, override?: ShotLayerFilter): ResolvedShotLayers {
  const stageProps = resolveEnvironment(shot).stageProps;
  const persisted = shot.layerVisibility;

  const hiddenLayerSet = new Set<ShotLayerName>();
  const hasOnlyLayersOverride = Array.isArray(override?.onlyLayers);

  if (hasOnlyLayersOverride) {
    const allowed = new Set<ShotLayerName>(
      (override!.onlyLayers ?? []).filter((l): l is ShotLayerName => VALID_SHOT_LAYERS.has(l))
    );
    for (const layer of SHOT_LAYER_NAMES) {
      if (!allowed.has(layer)) hiddenLayerSet.add(layer);
    }
  } else {
    for (const l of persisted?.hiddenLayers ?? []) {
      if (VALID_SHOT_LAYERS.has(l)) hiddenLayerSet.add(l);
    }
  }

  if (Array.isArray(override?.hideLayers)) {
    for (const l of override.hideLayers) {
      if (VALID_SHOT_LAYERS.has(l)) hiddenLayerSet.add(l);
    }
  }

  const layers = {} as Record<ShotLayerName, boolean>;
  const visibleLayers: ShotLayerName[] = [];
  const hiddenLayers: ShotLayerName[] = [];
  for (const layer of SHOT_LAYER_NAMES) {
    const isVisible = !hiddenLayerSet.has(layer);
    layers[layer] = isVisible;
    if (isVisible) visibleLayers.push(layer);
    else hiddenLayers.push(layer);
  }

  // Per-actor visibility
  const perActorHiddenSet = new Set<string>();
  if (Array.isArray(override?.onlyActors)) {
    const tokens = override.onlyActors;
    for (const actor of shot.actors) {
      if (!tokens.some((tok) => matchesActorToken(actor, tok))) {
        perActorHiddenSet.add(actor.character.id);
      }
    }
  } else {
    const persistedActors = persisted?.hiddenActorIds ?? [];
    for (const actor of shot.actors) {
      if (persistedActors.some((tok) => matchesActorToken(actor, tok))) {
        perActorHiddenSet.add(actor.character.id);
      }
    }
  }
  if (Array.isArray(override?.hideActors)) {
    const tokens = override.hideActors;
    for (const actor of shot.actors) {
      if (tokens.some((tok) => matchesActorToken(actor, tok))) {
        perActorHiddenSet.add(actor.character.id);
      }
    }
  }

  const visibleActorIds: string[] = [];
  const hiddenActorIds: string[] = [];
  const hiddenActorIdSet = new Set<string>();
  for (const actor of shot.actors) {
    const id = actor.character.id;
    const isHidden = !layers.actors || perActorHiddenSet.has(id);
    if (isHidden) {
      hiddenActorIds.push(id);
      hiddenActorIdSet.add(id);
    } else {
      visibleActorIds.push(id);
    }
  }

  // Per-prop visibility
  const perPropHiddenSet = new Set<string>();
  if (Array.isArray(override?.onlyProps)) {
    const tokens = override.onlyProps;
    for (const prop of stageProps) {
      if (!tokens.some((tok) => matchesPropToken(prop, tok))) {
        perPropHiddenSet.add(prop.id);
      }
    }
  } else {
    const persistedProps = persisted?.hiddenPropIds ?? [];
    for (const prop of stageProps) {
      if (persistedProps.some((tok) => matchesPropToken(prop, tok))) {
        perPropHiddenSet.add(prop.id);
      }
    }
  }
  if (Array.isArray(override?.hideProps)) {
    const tokens = override.hideProps;
    for (const prop of stageProps) {
      if (tokens.some((tok) => matchesPropToken(prop, tok))) {
        perPropHiddenSet.add(prop.id);
      }
    }
  }

  const visiblePropIds: string[] = [];
  const hiddenPropIds: string[] = [];
  const hiddenPropIdSet = new Set<string>();
  for (const prop of stageProps) {
    const isHidden = !layers.props || perPropHiddenSet.has(prop.id);
    if (isHidden) {
      hiddenPropIds.push(prop.id);
      hiddenPropIdSet.add(prop.id);
    } else {
      visiblePropIds.push(prop.id);
    }
  }

  return {
    visibleLayers,
    hiddenLayers,
    visibleActorIds,
    hiddenActorIds,
    visiblePropIds,
    hiddenPropIds,
    layers,
    hiddenLayerSet,
    hiddenActorIdSet,
    hiddenPropIdSet,
    perActorHiddenSet,
    perPropHiddenSet,
    hasOnlyLayersOverride,
  };
}

function toActiveShotLayers(resolved: ResolvedShotLayers): ActiveShotLayers {
  return {
    visibleLayers: [...resolved.visibleLayers],
    hiddenLayers: [...resolved.hiddenLayers],
    visibleActorIds: [...resolved.visibleActorIds],
    hiddenActorIds: [...resolved.hiddenActorIds],
    visiblePropIds: [...resolved.visiblePropIds],
    hiddenPropIds: [...resolved.hiddenPropIds],
  };
}

function resolveShowContacts(
  shot: ShotState,
  resolvedLayers: ResolvedShotLayers,
  opts: { showContacts?: boolean; layers?: ShotLayerFilter },
  defaultFromShot: boolean
): boolean {
  if (!resolvedLayers.layers.contacts) return false;
  if (opts.showContacts === false) return false;
  if (opts.showContacts === true) return true;
  if (opts.layers?.onlyLayers?.includes('contacts')) return true;
  return defaultFromShot ? Boolean(shot.showCollisionContacts) : false;
}

function roundEven(n: number): number {
  return Math.max(2, Math.round(n / 2) * 2);
}

function colorToRgb(c: THREE.Color): RGB {
  const srgb = { r: 0, g: 0, b: 0 };
  c.getRGB(srgb, THREE.SRGBColorSpace);
  return {
    r: Math.round(Math.max(0, Math.min(1, srgb.r)) * 255),
    g: Math.round(Math.max(0, Math.min(1, srgb.g)) * 255),
    b: Math.round(Math.max(0, Math.min(1, srgb.b)) * 255),
  };
}

function parseHexColor(hex: string, fallback: RGB = { r: 180, g: 190, b: 205 }): RGB {
  const c = new THREE.Color();
  try {
    c.set(hex);
    return colorToRgb(c);
  } catch {
    return fallback;
  }
}

/** Matches ViewportEngine.captureSize(): 720 lines for the shot's aspect ratio (1280x720 for 16:9). */
export function resolveShotFrameSize(
  aspectRatio: ShotState['aspectRatio'] | undefined,
  reqWidth?: number,
  reqHeight?: number,
  baseLines = 720
): { width: number; height: number } {
  const [aw, ah] = String(aspectRatio || '16:9').split(':').map(Number);
  const ratio = aw > 0 && ah > 0 ? aw / ah : 16 / 9;

  if (reqWidth && reqHeight) {
    return {
      width: Math.min(1920, Math.max(64, roundEven(reqWidth))),
      height: Math.min(1920, Math.max(64, roundEven(reqHeight))),
    };
  }
  if (reqWidth) {
    const w = Math.min(1920, Math.max(64, roundEven(reqWidth)));
    return { width: w, height: Math.min(1920, Math.max(64, roundEven(w / ratio))) };
  }
  if (reqHeight) {
    const h = Math.min(1920, Math.max(64, roundEven(reqHeight)));
    return { width: Math.min(1920, Math.max(64, roundEven(h * ratio))), height: h };
  }
  return ratio >= 1
    ? { width: roundEven(baseLines * ratio), height: roundEven(baseLines) }
    : { width: roundEven(baseLines), height: roundEven(baseLines / ratio) };
}

/** Disparity depth curve matching src/renderer/depthPass.ts (near = white, far = black). */
function depthByte(viewZ: number): number {
  const z = Math.max(viewZ, DEPTH_NEAR_M);
  const d = Math.max(0, Math.min(1, (1 / z - 1 / DEPTH_FAR_M) / (1 / DEPTH_NEAR_M - 1 / DEPTH_FAR_M)));
  return Math.round(Math.sqrt(d) * 255);
}

interface RenderableMesh {
  mesh: THREE.Mesh;
  idTag: number;
  isActor: boolean;
  doubleSide: boolean;
  baseColor: RGB;
}

interface StageMeshEntry {
  propId: string;
  mesh: THREE.Mesh;
}

class HeadlessShotScene {
  private readonly shot: ShotState;
  private readonly passMode: RenderPassMode;
  private readonly resolvedLayers: ResolvedShotLayers;
  private readonly rigs = new Map<string, AnimeDummyRig>();
  private readonly actorOrder: ActorTrack[];
  private readonly stageGroup = new THREE.Group();
  private readonly stageMeshes: StageMeshEntry[] = [];
  private readonly env: EnvironmentSettings;
  private readonly propColliders: PropCollider[];
  private readonly collisionTrack: CollisionTrack | null;
  private readonly footingTrack: FootingTrack | null;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly keyDir: THREE.Vector3;
  private readonly rimDir: THREE.Vector3;
  private readonly skyRgb: RGB;
  private readonly groundRgb: RGB;
  private readonly fogRgb: RGB;
  private readonly ambientRgb: RGB;
  private readonly keyRgb: RGB;
  private readonly rimRgb: RGB;

  constructor(shot: ShotState, passMode: RenderPassMode, aspect: number, resolvedLayers?: ResolvedShotLayers) {
    this.shot = shot;
    this.passMode = passMode;
    this.resolvedLayers = resolvedLayers ?? resolveShotLayerVisibility(shot);
    this.actorOrder = shot.actors;

    const resolved = resolveEnvironment(shot);
    this.env = resolved.environment;
    this.propColliders = buildPropColliders(resolved.stageProps);

    for (const actor of shot.actors) {
      const rig = new AnimeDummyRig(actor.character);
      rig.setPassMode(passMode);
      this.rigs.set(actor.character.id, rig);
    }

    for (const prop of resolved.stageProps) {
      const obj = buildStagePropObject(prop);
      obj.updateMatrixWorld(true);
      obj.traverse((c) => {
        const m = c as THREE.Mesh;
        if (m.isMesh) {
          m.userData.propId = prop.id;
          this.stageMeshes.push({ propId: prop.id, mesh: m });
        }
      });
      this.stageGroup.add(obj);
    }
    this.stageGroup.updateMatrixWorld(true);

    const resolveCol = (shot.collisionMode ?? 'resolve') === 'resolve';
    if (resolveCol && shot.actors.length > 0) {
      const bakeRigs = new Map(shot.actors.map((a) => [a.character.id, new AnimeDummyRig(a.character)]));
      this.collisionTrack = bakeCollisionTrack(shot, bakeRigs);
    } else {
      this.collisionTrack = null;
    }

    if (shot.actors.length > 0) {
      this.footingTrack = bakeFootingTrack(shot, resolveCol ? this.collisionTrack : null);
    } else {
      this.footingTrack = null;
    }

    this.camera = new THREE.PerspectiveCamera(45, aspect, 0.15, 65);

    const az = this.env.keyLightAzimuthDeg * DEG2RAD;
    const el = Math.max(2, Math.min(89, this.env.keyLightElevationDeg)) * DEG2RAD;
    this.keyDir = new THREE.Vector3(
      Math.sin(az) * Math.cos(el),
      Math.sin(el),
      Math.cos(az) * Math.cos(el)
    ).normalize();
    this.rimDir = new THREE.Vector3(-Math.sin(az) * 0.9, 0.38, -Math.cos(az) * 0.9).normalize();

    this.skyRgb = parseHexColor(this.env.skyColor, { r: 16, g: 21, b: 33 });
    this.groundRgb = parseHexColor(this.env.groundColor, { r: 30, g: 37, b: 54 });
    this.fogRgb = parseHexColor(this.env.fogColor, this.skyRgb);
    this.ambientRgb = parseHexColor(this.env.ambientColor, { r: 199, g: 216, b: 255 });
    this.keyRgb = parseHexColor(this.env.keyLightColor, { r: 224, g: 242, b: 254 });
    this.rimRgb = parseHexColor(this.env.rimLightColor, { r: 244, g: 63, b: 94 });
  }

  public dispose(): void {
    for (const child of [...this.stageGroup.children]) {
      disposeStageGeometry(child);
      this.stageGroup.remove(child);
    }
  }

  private poseTimeFor(actor: ActorTrack, timeSec: number) {
    return evaluatePoseAtTime(actor.keyframes, timeSec, this.shot.fps, this.shot.cadence, isStepped(this.shot));
  }

  private actorFacingDeg(actorId: string, timeSec: number): number {
    const actor = this.shot.actors.find((a) => a.character.id === actorId);
    if (!actor) return 0;
    const yaw = this.poseTimeFor(actor, timeSec).bones.hips[1];
    return Math.round(yaw / 90) * 90;
  }

  private lineOfActionFacingDeg(timeSec: number): number {
    const actors = this.shot.actors;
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

  private cameraFacingDeg(cut: CameraCut | null, qTime: number): number {
    const sampleTime = cut ? cut.startTime : qTime;
    const target = cut ? cut.targetActorId : 'midpoint';
    if (target !== 'midpoint' && this.rigs.has(target)) return this.actorFacingDeg(target, sampleTime);
    return this.lineOfActionFacingDeg(sampleTime);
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

  private collectRenderables(): RenderableMesh[] {
    const out: RenderableMesh[] = [];
    const { layers, hiddenPropIdSet, perActorHiddenSet, hasOnlyLayersOverride } = this.resolvedLayers;

    // Stage props
    if (layers.props) {
      for (let i = 0; i < this.stageMeshes.length; i++) {
        const { propId, mesh } = this.stageMeshes[i];
        if (hiddenPropIdSet.has(propId) || !mesh.visible) continue;
        let color: RGB;
        if (this.passMode === 'mask') {
          color = { r: 27, g: 67, b: 50 }; // #1b4332 matching ViewportEngine
        } else if (this.passMode === 'edges') {
          color = { r: 248, g: 250, b: 252 };
        } else {
          color = parseHexColor(String(mesh.userData.baseColor ?? '#2b354b'), { r: 43, g: 53, b: 75 });
        }
        out.push({
          mesh,
          idTag: 1000 + i,
          isActor: false,
          doubleSide: false,
          baseColor: color,
        });
      }
    }

    // Actors
    for (let aIdx = 0; aIdx < this.actorOrder.length; aIdx++) {
      const actor = this.actorOrder[aIdx];
      const actorId = actor.character.id;
      const individuallyHidden = perActorHiddenSet.has(actorId);
      const actorBodyVisible = layers.actors && !individuallyHidden;
      const weaponsVisible =
        layers.actorWeapons && !individuallyHidden && (layers.actors || hasOnlyLayersOverride);
      if (!actorBodyVisible && !weaponsVisible) continue;

      const rig = this.rigs.get(actorId);
      if (!rig) continue;
      rig.root.updateMatrixWorld(true);

      const propSocketGroups = new Set<THREE.Object3D>(rig.getPropSockets().map((s) => s.group));
      const isActorWeaponMesh = (mesh: THREE.Mesh): boolean => {
        if (mesh.userData?.paletteRole === 'prop') return true;
        let p: THREE.Object3D | null = mesh.parent;
        while (p) {
          if (propSocketGroups.has(p)) return true;
          p = p.parent;
        }
        return false;
      };

      let partIdx = 0;
      rig.root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || !mesh.visible) return;
        // Skip parents that are hidden (e.g. cloak when showCloak=false)
        let cur: THREE.Object3D | null = mesh.parent;
        while (cur) {
          if (!cur.visible) return;
          cur = cur.parent;
        }
        const isWeapon = isActorWeaponMesh(mesh);
        if (isWeapon && !weaponsVisible) return;
        if (!isWeapon && !actorBodyVisible) return;

        const mat = mesh.material as THREE.MeshBasicMaterial | THREE.MeshToonMaterial;
        if (!mat) return;
        // Skip BackSide ink outline shells (handled cleanly in screen-space outline pass)
        if (mat.side === THREE.BackSide) return;
        // Skip transparent smear meshes with zero opacity
        if (mat.transparent && mat.opacity <= 0.02) return;

        let color: RGB = { r: 210, g: 220, b: 235 };
        if (this.passMode === 'edges') {
          color = { r: 248, g: 250, b: 252 };
        } else if ('color' in mat && mat.color instanceof THREE.Color) {
          color = colorToRgb(mat.color);
        }

        // Group parts by boneName so outlines trace crisp silhouette & limb crossings
        const boneName = (mesh.userData?.boneName as BoneName | undefined) ?? 'hips';
        const boneIdx = Math.max(0, BONE_LIST.findIndex((b) => b.name === boneName));
        const roleTag = isWeapon ? 50 : boneIdx;
        partIdx++;
        out.push({
          mesh,
          idTag: 10000 + aIdx * 100 + roleTag + (partIdx > 0 ? 0 : 0),
          isActor: true,
          doubleSide: mat.side === THREE.DoubleSide,
          baseColor: color,
        });
      });
    }

    return out;
  }

  private projectPoint(worldPt: THREE.Vector3): ScreenPoint2D {
    const viewPt = worldPt.clone().applyMatrix4(this.camera.matrixWorldInverse);
    const depth = -viewPt.z;
    const ndc = worldPt.clone().project(this.camera);
    const x = (ndc.x + 1) * 0.5;
    const y = (1 - ndc.y) * 0.5;
    const inFrame = depth > this.camera.near && x >= 0 && x <= 1 && y >= 0 && y <= 1;
    return {
      x: round4(x),
      y: round4(y),
      inFrame,
      depth: round4(depth),
    };
  }

  private computeActorTelemetry(): ActorScreenPosition[] {
    const out: ActorScreenPosition[] = [];
    for (const actor of this.actorOrder) {
      const rig = this.rigs.get(actor.character.id);
      if (!rig) continue;
      rig.root.updateMatrixWorld(true);

      const headWorld = new THREE.Vector3(0, 0.12, 0).applyMatrix4(rig.bones.head.matrixWorld);
      const headTopWorld = new THREE.Vector3(0, 0.25, 0).applyMatrix4(rig.bones.head.matrixWorld);
      const hipsWorld = new THREE.Vector3();
      rig.bones.hips.getWorldPosition(hipsWorld);
      const leftHandWorld = new THREE.Vector3(0, -0.275, 0.01).applyMatrix4(rig.bones.leftLowerArm.matrixWorld);
      const rightHandWorld = new THREE.Vector3(0, -0.275, 0.01).applyMatrix4(rig.bones.rightLowerArm.matrixWorld);
      const leftFootWorld = new THREE.Vector3(0, -0.45, 0.05).applyMatrix4(rig.bones.leftLowerLeg.matrixWorld);
      const rightFootWorld = new THREE.Vector3(0, -0.45, 0.05).applyMatrix4(rig.bones.rightLowerLeg.matrixWorld);

      const head = this.projectPoint(headWorld);
      const hips = this.projectPoint(hipsWorld);
      const leftHand = this.projectPoint(leftHandWorld);
      const rightHand = this.projectPoint(rightHandWorld);

      const sampleWorlds: THREE.Vector3[] = [headWorld, headTopWorld, hipsWorld, leftHandWorld, rightHandWorld, leftFootWorld, rightFootWorld];
      const bonePositions = rig.getBoneWorldPositions();
      for (const b of BONE_LIST) sampleWorlds.push(bonePositions[b.name]);

      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let anyInFront = false;
      let anyBehind = false;

      for (const pt of sampleWorlds) {
        const sp = this.projectPoint(pt);
        if (sp.depth <= this.camera.near) {
          anyBehind = true;
          continue;
        }
        anyInFront = true;
        if (sp.x < minX) minX = sp.x;
        if (sp.y < minY) minY = sp.y;
        if (sp.x > maxX) maxX = sp.x;
        if (sp.y > maxY) maxY = sp.y;
      }

      const bounds = anyInFront
        ? {
            minX: round4(minX),
            minY: round4(minY),
            maxX: round4(maxX),
            maxY: round4(maxY),
          }
        : null;

      const clippedEdges: string[] = [];
      if (anyBehind) clippedEdges.push('behind');
      if (bounds) {
        if (bounds.minX < 0) clippedEdges.push('left');
        if (bounds.maxX > 1) clippedEdges.push('right');
        if (bounds.minY < 0) clippedEdges.push('top');
        if (bounds.maxY > 1) clippedEdges.push('bottom');
      }

      const inFrame = Boolean(bounds && bounds.maxX >= 0 && bounds.minX <= 1 && bounds.maxY >= 0 && bounds.minY <= 1);
      const layerHidden = !this.resolvedLayers.layers.actors || this.resolvedLayers.hiddenActorIdSet.has(actor.character.id);
      const visible = !layerHidden && inFrame;
      out.push({
        actorId: actor.character.id,
        name: actor.character.name,
        visible,
        layerHidden,
        clipped: !inFrame || clippedEdges.length > 0,
        clippedEdges,
        head,
        hips,
        leftHand,
        rightHand,
        bounds,
      });
    }
    return out;
  }

  /** Evaluates pose, collision, footing, camera, and rasterizes one RGBA frame into `rgba`. */
  public renderFrame(
    timeSec: number,
    width: number,
    height: number,
    rgba: Uint8Array,
    zBuf: Float32Array,
    idBuf: Int32Array,
    showContacts: boolean
  ): RenderedPreviewFrameMeta {
    const shot = this.shot;
    const qTime = shotFrameTime(shot, timeSec);
    const fx = evaluateFxMacrosAtTime(shot.fxMacros, qTime);
    const poseTime = shotPoseTime(shot, timeSec);
    const collisionMode = shot.collisionMode ?? 'resolve';

    const posed = this.actorOrder
      .filter((a) => this.rigs.has(a.character.id))
      .map((a) => ({ id: a.character.id, rig: this.rigs.get(a.character.id)!, pose: evaluateActorPose(shot, a, poseTime) }));

    if (collisionMode === 'resolve' && this.collisionTrack) {
      for (const p of posed) {
        p.pose = applyTrackOffset(p.pose, sampleCollisionTrack(this.collisionTrack, p.id, poseTime));
      }
    }
    if (this.footingTrack) {
      for (const p of posed) {
        p.pose = applyFooting(p.pose, sampleFootingTrack(this.footingTrack, p.id, poseTime));
      }
    }
    for (const p of posed) {
      p.rig.applyPose(p.pose, shot.respectAnatomy);
    }

    const contacts: CollisionContact[] = showContacts && collisionMode !== 'off' ? detectContacts(posed, this.propColliders) : [];

    // Camera evaluation — mirrors ViewportEngine.updateFrame()
    let presetId: CameraPresetId = shot.cameraPresetId;
    let activeCutLabel: string | null = null;
    let activeCutId: string | null = null;
    let normT = shot.duration > 0 ? qTime / shot.duration : 0;
    let targetBones = this.computeMidpointBones();
    let activeCut: CameraCut | null = null;

    if (shot.useAutoCameraCuts && shot.cameraCuts.length > 0) {
      const cut = getActiveCameraCut(shot.cameraCuts, qTime);
      activeCut = cut;
      if (cut) {
        presetId = cut.presetId;
        activeCutLabel = cut.actLabel;
        activeCutId = cut.id;
        const cutSpan = Math.max(0.01, cut.endTime - cut.startTime);
        normT = Math.max(0, Math.min(1, (qTime - cut.startTime) / cutSpan));
        if (cut.targetActorId !== 'midpoint') {
          const targetRig = this.rigs.get(cut.targetActorId);
          if (targetRig) targetBones = targetRig.getBoneWorldPositions();
        }
      }
    }

    const camEval = evaluateAnimeCamera(presetId, targetBones, normT, this.cameraFacingDeg(activeCut, qTime));
    this.camera.aspect = width / height;
    this.camera.position.copy(camEval.position);
    this.camera.fov = Math.max(12, Math.min(110, camEval.fovDeg + fx.zoomPunchFovDelta));
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(camEval.target);

    if (fx.shakeOffset[0] !== 0 || fx.shakeOffset[1] !== 0) {
      this.camera.translateX(fx.shakeOffset[0]);
      this.camera.translateY(fx.shakeOffset[1]);
    }

    const totalRoll = camEval.rollDeg + fx.shakeRollDeg;
    if (Math.abs(totalRoll) > 0.01) {
      this.camera.rotateZ(totalRoll * DEG2RAD);
    }
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld(true);

    for (const rig of this.rigs.values()) {
      rig.applyHypeWarp(this.camera.position, shot.hypeWarp, poseTime);
    }

    // 1. Render sky + analytical ground plane + perspective grid into rgba/zBuf/idBuf
    this.renderSkyAndGround(width, height, rgba, zBuf, idBuf);

    // 2. Rasterize all 3D meshes (stage props + actors) with Z-buffer & cel shading
    const renderables = this.collectRenderables();
    this.rasterizeMeshes(renderables, width, height, rgba, zBuf, idBuf);

    // 3. Screen-space anime ink outlines
    if (this.passMode === 'guide' || this.passMode === 'flat' || this.passMode === 'edges') {
      this.applyInkOutlines(width, height, rgba, zBuf, idBuf);
    }

    // 4. Optional collision contact markers
    const canDrawContacts =
      showContacts &&
      this.resolvedLayers.layers.contacts &&
      contacts.length > 0 &&
      (this.passMode === 'guide' || (this.resolvedLayers.hasOnlyLayersOverride && this.resolvedLayers.layers.contacts));
    if (canDrawContacts) {
      this.drawContactMarkers(contacts, width, height, rgba);
    }

    const actorScreenPositions = this.computeActorTelemetry();
    const presetDef = getCameraPreset(presetId);

    return {
      time: round4(timeSec),
      cutId: activeCutId,
      actLabel: activeCutLabel,
      cameraPreset: presetId,
      cameraPresetName: presetDef.name,
      cameraLensMm: round2(camEval.effectiveLensMm),
      cameraRollDeg: round2(totalRoll),
      contactCount: contacts.length,
      actorScreenPositions,
    };
  }

  private renderSkyAndGround(width: number, height: number, rgba: Uint8Array, zBuf: Float32Array, idBuf: Int32Array): void {
    const mode = this.passMode;
    const { layers, hasOnlyLayersOverride } = this.resolvedLayers;
    const showSky = layers.sky;
    const showGround = layers.ground;
    const showGrid = mode === 'guide' && layers.grid && (this.env.gridVisible || hasOnlyLayersOverride);

    const camPos = this.camera.position;
    const camForward = new THREE.Vector3();
    this.camera.getWorldDirection(camForward);
    const fx = camForward.x;
    const fy = camForward.y;
    const fz = camForward.z;

    const tl = new THREE.Vector3(-1, 1, 1).unproject(this.camera).sub(camPos);
    const tr = new THREE.Vector3(1, 1, 1).unproject(this.camera).sub(camPos);
    const bl = new THREE.Vector3(-1, -1, 1).unproject(this.camera).sub(camPos);
    const br = new THREE.Vector3(1, -1, 1).unproject(this.camera).sub(camPos);

    // When sky layer is hidden: neutral flat studio backdrop (#12141a in guide/flat, 0 in mask/depth, 248 in edges)
    const skyR = mode === 'mask' || mode === 'depth' ? 0 : mode === 'edges' ? 248 : showSky ? this.skyRgb.r : 18;
    const skyG = mode === 'mask' || mode === 'depth' ? 0 : mode === 'edges' ? (showSky ? 250 : 248) : showSky ? this.skyRgb.g : 20;
    const skyB = mode === 'mask' || mode === 'depth' ? 0 : mode === 'edges' ? (showSky ? 252 : 248) : showSky ? this.skyRgb.b : 26;

    const gndR = mode === 'mask' ? 59 : mode === 'edges' ? 248 : this.groundRgb.r;
    const gndG = mode === 'mask' ? 59 : mode === 'edges' ? 250 : this.groundRgb.g;
    const gndB = mode === 'mask' ? 59 : mode === 'edges' ? 252 : this.groundRgb.b;

    const fogD2 = mode === 'guide' && this.env.fogDensity > 0 ? this.env.fogDensity * this.env.fogDensity : 0;
    const fogR = this.fogRgb.r;
    const fogG = this.fogRgb.g;
    const fogB = this.fogRgb.b;

    const near = this.camera.near;
    const far = this.camera.far;
    const camY = camPos.y;
    const camX = camPos.x;
    const camZ = camPos.z;
    const invW = 1 / width;
    const invH = 1 / height;

    // Subtle ground brightness modulation for guide mode
    const gndScale = mode === 'guide' ? 0.96 : 1.0;
    const baseGndR = Math.min(255, gndR * gndScale);
    const baseGndG = Math.min(255, gndG * gndScale);
    const baseGndB = Math.min(255, gndB * gndScale);

    const traceFloorPlane = showGround || showGrid;

    for (let y = 0; y < height; y++) {
      const v = (y + 0.5) * invH;
      const lx = tl.x + (bl.x - tl.x) * v;
      const ly = tl.y + (bl.y - tl.y) * v;
      const lz = tl.z + (bl.z - tl.z) * v;
      const rx = tr.x + (br.x - tr.x) * v;
      const ry = tr.y + (br.y - tr.y) * v;
      const rz = tr.z + (br.z - tr.z) * v;

      const dRx = (rx - lx) * invW;
      const dRy = (ry - ly) * invW;
      const dRz = (rz - lz) * invW;

      let rdx = lx + dRx * 0.5;
      let rdy = ly + dRy * 0.5;
      let rdz = lz + dRz * 0.5;

      // Subtle vertical sky gradient in guide mode only when sky layer is visible
      const skyGrad = showSky && mode === 'guide' ? 0.88 + 0.22 * v : 1.0;
      const rowSkyR = Math.min(255, (skyR * skyGrad) | 0);
      const rowSkyG = Math.min(255, (skyG * skyGrad) | 0);
      const rowSkyB = Math.min(255, (skyB * skyGrad) | 0);

      let pix = y * width;
      let o = pix * 4;
      for (let x = 0; x < width; x++) {
        zBuf[pix] = far;
        idBuf[pix] = 0;

        let hitGround = false;
        if (traceFloorPlane && camY > 0 && rdy < -1e-5) {
          const tHit = -camY / rdy;
          const hx = camX + rdx * tHit;
          const hz = camZ + rdz * tHit;
          if (showGround && hx >= -21 && hx <= 21 && hz >= -21 && hz <= 21) {
            const viewZ = (hx - camX) * fx + -camY * fy + (hz - camZ) * fz;
            if (viewZ >= near && viewZ < far) {
              hitGround = true;
              zBuf[pix] = viewZ;
              if (mode === 'depth') {
                const db = depthByte(viewZ);
                rgba[o] = db;
                rgba[o + 1] = db;
                rgba[o + 2] = db;
                rgba[o + 3] = 255;
              } else {
                let r = baseGndR;
                let g = baseGndG;
                let b = baseGndB;
                if (showGrid && hx >= -14 && hx <= 14 && hz >= -14 && hz <= 14) {
                  const tol = Math.min(0.08, 0.014 + viewZ * 0.0025);
                  const gx = Math.abs(hx - Math.round(hx));
                  const gz = Math.abs(hz - Math.round(hz));
                  if (gx < tol || gz < tol) {
                    const isAxis = Math.abs(hx) < tol * 1.4 || Math.abs(hz) < tol * 1.4;
                    r = isAxis ? 74 : 44;
                    g = isAxis ? 92 : 56;
                    b = isAxis ? 132 : 82;
                  }
                }
                if (fogD2 > 0) {
                  const ff = 1 - Math.exp(-fogD2 * viewZ * viewZ);
                  r = r + (fogR - r) * ff;
                  g = g + (fogG - g) * ff;
                  b = b + (fogB - b) * ff;
                }
                rgba[o] = r | 0;
                rgba[o + 1] = g | 0;
                rgba[o + 2] = b | 0;
                rgba[o + 3] = 255;
              }
            }
          } else if (!showGround && showGrid && hx >= -14 && hx <= 14 && hz >= -14 && hz <= 14) {
            const viewZ = (hx - camX) * fx + -camY * fy + (hz - camZ) * fz;
            if (viewZ >= near && viewZ < far) {
              const tol = Math.min(0.08, 0.014 + viewZ * 0.0025);
              const gx = Math.abs(hx - Math.round(hx));
              const gz = Math.abs(hz - Math.round(hz));
              if (gx < tol || gz < tol) {
                hitGround = true;
                zBuf[pix] = viewZ;
                const isAxis = Math.abs(hx) < tol * 1.4 || Math.abs(hz) < tol * 1.4;
                rgba[o] = isAxis ? 74 : 44;
                rgba[o + 1] = isAxis ? 92 : 56;
                rgba[o + 2] = isAxis ? 132 : 82;
                rgba[o + 3] = 255;
              }
            }
          }
        }

        if (!hitGround) {
          rgba[o] = rowSkyR;
          rgba[o + 1] = rowSkyG;
          rgba[o + 2] = rowSkyB;
          rgba[o + 3] = 255;
        }

        rdx += dRx;
        rdy += dRy;
        rdz += dRz;
        pix++;
        o += 4;
      }
    }
  }

  private rasterizeMeshes(
    renderables: RenderableMesh[],
    width: number,
    height: number,
    rgba: Uint8Array,
    zBuf: Float32Array,
    idBuf: Int32Array
  ): void {
    const mode = this.passMode;
    const viewProj = new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    const ve = this.camera.matrixWorldInverse.elements;
    const vp = viewProj.elements;
    const halfW = width * 0.5;
    const halfH = height * 0.5;
    const near = this.camera.near;
    const far = this.camera.far;

    const kdx = this.keyDir.x;
    const kdy = this.keyDir.y;
    const kdz = this.keyDir.z;
    const rdx = this.rimDir.x;
    const rdy = this.rimDir.y;
    const rdz = this.rimDir.z;

    const fogD2 = mode === 'guide' && this.env.fogDensity > 0 ? this.env.fogDensity * this.env.fogDensity : 0;
    const fogR = this.fogRgb.r;
    const fogG = this.fogRgb.g;
    const fogB = this.fogRgb.b;

    const ambTintR = (this.ambientRgb.r / 255) * Math.min(0.75, 0.35 + this.env.ambientIntensity * 0.35);
    const ambTintG = (this.ambientRgb.g / 255) * Math.min(0.75, 0.35 + this.env.ambientIntensity * 0.35);
    const ambTintB = (this.ambientRgb.b / 255) * Math.min(0.75, 0.35 + this.env.ambientIntensity * 0.35);
    const keyTintR = (this.keyRgb.r / 255) * Math.min(1.15, 0.55 + this.env.keyLightIntensity * 0.32);
    const keyTintG = (this.keyRgb.g / 255) * Math.min(1.15, 0.55 + this.env.keyLightIntensity * 0.32);
    const keyTintB = (this.keyRgb.b / 255) * Math.min(1.15, 0.55 + this.env.keyLightIntensity * 0.32);
    const rimAddR = this.rimRgb.r * Math.min(0.28, this.env.rimLightIntensity * 0.22);
    const rimAddG = this.rimRgb.g * Math.min(0.28, this.env.rimLightIntensity * 0.22);
    const rimAddB = this.rimRgb.b * Math.min(0.28, this.env.rimLightIntensity * 0.22);

    // Reusable per-mesh transformed vertex buffers
    let cap = 256;
    let wX = new Float32Array(cap);
    let wY = new Float32Array(cap);
    let wZ = new Float32Array(cap);
    let cX = new Float32Array(cap);
    let cY = new Float32Array(cap);
    let cZ = new Float32Array(cap);
    let cW = new Float32Array(cap);
    let vZ = new Float32Array(cap);

    // Clip workspace (max 4 verts after 1-plane clip)
    const polyCX = new Float32Array(4);
    const polyCY = new Float32Array(4);
    const polyCW = new Float32Array(4);
    const polyVZ = new Float32Array(4);

    const drawClippedTri = (
      ax: number,
      ay: number,
      az: number,
      bx: number,
      by: number,
      bz: number,
      cx: number,
      cy: number,
      cz: number,
      doubleSide: boolean,
      detPositive: boolean,
      litR: number,
      litG: number,
      litB: number,
      idTag: number
    ) => {
      let x0 = ax;
      let y0 = ay;
      let z0 = az;
      let x1 = bx;
      let y1 = by;
      let z1 = bz;
      let x2 = cx;
      let y2 = cy;
      let z2 = cz;

      // Signed 2x area in screen space (Y down): front-facing CCW in NDC => area < 0 when det > 0
      let area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
      if (Math.abs(area) < 0.05) return;

      const isFront = detPositive ? area < 0 : area > 0;
      if (!isFront) {
        if (!doubleSide) return;
        // Flip winding to match rasterizer sign
        const tx = x1;
        const ty = y1;
        const tz = z1;
        x1 = x2;
        y1 = y2;
        z1 = z2;
        x2 = tx;
        y2 = ty;
        z2 = tz;
        area = -area;
      } else if (area > 0) {
        // Flip so area is always negative (standardized edge orientation)
        const tx = x1;
        const ty = y1;
        const tz = z1;
        x1 = x2;
        y1 = y2;
        z1 = z2;
        x2 = tx;
        y2 = ty;
        z2 = tz;
        area = -area;
      }

      const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
      const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1, x2)));
      const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
      const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1, y2)));
      if (minX > maxX || minY > maxY) return;

      const invArea = 1 / area; // negative
      const invZ0 = 1 / Math.max(near, z0);
      const invZ1 = 1 / Math.max(near, z1);
      const invZ2 = 1 / Math.max(near, z2);

      // Edge deltas
      const dx01 = x1 - x0;
      const dy01 = y1 - y0;
      const dx12 = x2 - x1;
      const dy12 = y2 - y1;
      const dx20 = x0 - x2;
      const dy20 = y0 - y2;

      for (let py = minY; py <= maxY; py++) {
        const sy = py + 0.5;
        let pix = py * width + minX;
        let o = pix * 4;
        for (let px = minX; px <= maxX; px++) {
          const sx = px + 0.5;
          // Since area < 0, interior points have e0 <= 0, e1 <= 0, e2 <= 0
          const e0 = dx12 * (sy - y1) - dy12 * (sx - x1);
          if (e0 <= 0) {
            const e1 = dx20 * (sy - y2) - dy20 * (sx - x2);
            if (e1 <= 0) {
              const e2 = dx01 * (sy - y0) - dy01 * (sx - x0);
              if (e2 <= 0) {
                const w0 = e0 * invArea;
                const w1 = e1 * invArea;
                const w2 = 1 - w0 - w1;
                const invZ = w0 * invZ0 + w1 * invZ1 + w2 * invZ2;
                const depth = 1 / invZ;
                if (depth >= near && depth < zBuf[pix] && depth < far) {
                  zBuf[pix] = depth;
                  idBuf[pix] = idTag;
                  if (mode === 'depth') {
                    const db = depthByte(depth);
                    rgba[o] = db;
                    rgba[o + 1] = db;
                    rgba[o + 2] = db;
                    rgba[o + 3] = 255;
                  } else if (fogD2 > 0) {
                    const ff = 1 - Math.exp(-fogD2 * depth * depth);
                    rgba[o] = (litR + (fogR - litR) * ff) | 0;
                    rgba[o + 1] = (litG + (fogG - litG) * ff) | 0;
                    rgba[o + 2] = (litB + (fogB - litB) * ff) | 0;
                    rgba[o + 3] = 255;
                  } else {
                    rgba[o] = litR;
                    rgba[o + 1] = litG;
                    rgba[o + 2] = litB;
                    rgba[o + 3] = 255;
                  }
                }
              }
            }
          }
          pix++;
          o += 4;
        }
      }
    };

    for (const item of renderables) {
      const geo = item.mesh.geometry;
      const posAttr = geo.getAttribute('position');
      if (!posAttr || posAttr.count < 3) continue;

      const vCount = posAttr.count;
      if (vCount > cap) {
        cap = vCount * 2;
        wX = new Float32Array(cap);
        wY = new Float32Array(cap);
        wZ = new Float32Array(cap);
        cX = new Float32Array(cap);
        cY = new Float32Array(cap);
        cZ = new Float32Array(cap);
        cW = new Float32Array(cap);
        vZ = new Float32Array(cap);
      }

      const m = item.mesh.matrixWorld.elements;
      const m0 = m[0], m1 = m[1], m2 = m[2];
      const m4 = m[4], m5 = m[5], m6 = m[6];
      const m8 = m[8], m9 = m[9], m10 = m[10];
      const m12 = m[12], m13 = m[13], m14 = m[14];

      // 3x3 determinant to detect mirrored transforms
      const det =
        m0 * (m5 * m10 - m6 * m9) -
        m4 * (m1 * m10 - m2 * m9) +
        m8 * (m1 * m6 - m2 * m5);
      const detPositive = det >= 0;

      const posArr = posAttr.array;
      const stride = posAttr.itemSize;
      for (let i = 0; i < vCount; i++) {
        const p = i * stride;
        const lx = posArr[p];
        const ly = posArr[p + 1];
        const lz = posArr[p + 2];

        const wx = m0 * lx + m4 * ly + m8 * lz + m12;
        const wy = m1 * lx + m5 * ly + m9 * lz + m13;
        const wz = m2 * lx + m6 * ly + m10 * lz + m14;

        wX[i] = wx;
        wY[i] = wy;
        wZ[i] = wz;

        // View-space Z (positive in front of camera)
        vZ[i] = -(ve[2] * wx + ve[6] * wy + ve[10] * wz + ve[14]);

        // Clip space
        cX[i] = vp[0] * wx + vp[4] * wy + vp[8] * wz + vp[12];
        cY[i] = vp[1] * wx + vp[5] * wy + vp[9] * wz + vp[13];
        cZ[i] = vp[2] * wx + vp[6] * wy + vp[10] * wz + vp[14];
        cW[i] = vp[3] * wx + vp[7] * wy + vp[11] * wz + vp[15];
      }

      const indexAttr = geo.getIndex();
      const indexArr = indexAttr ? indexAttr.array : null;
      const triCount = indexArr ? Math.floor(indexArr.length / 3) : Math.floor(vCount / 3);

      const baseR = item.baseColor.r;
      const baseG = item.baseColor.g;
      const baseB = item.baseColor.b;

      for (let t = 0; t < triCount; t++) {
        const i0 = indexArr ? indexArr[t * 3] : t * 3;
        const i1 = indexArr ? indexArr[t * 3 + 1] : t * 3 + 1;
        const i2 = indexArr ? indexArr[t * 3 + 2] : t * 3 + 2;

        // Near-plane signed distance in clip space: d = cZ + cW >= 0 means in front of near plane
        const d0 = cZ[i0] + cW[i0];
        const d1 = cZ[i1] + cW[i1];
        const d2 = cZ[i2] + cW[i2];
        if (d0 < 0 && d1 < 0 && d2 < 0) continue;

        // Frustum trivial rejection
        if (cX[i0] < -cW[i0] && cX[i1] < -cW[i1] && cX[i2] < -cW[i2]) continue;
        if (cX[i0] > cW[i0] && cX[i1] > cW[i1] && cX[i2] > cW[i2]) continue;
        if (cY[i0] < -cW[i0] && cY[i1] < -cW[i1] && cY[i2] < -cW[i2]) continue;
        if (cY[i0] > cW[i0] && cY[i1] > cW[i1] && cY[i2] > cW[i2]) continue;
        if (cZ[i0] > cW[i0] && cZ[i1] > cW[i1] && cZ[i2] > cW[i2]) continue;

        // Compute cel-shaded lighting in guide mode
        let litR = baseR;
        let litG = baseG;
        let litB = baseB;
        if (mode === 'guide') {
          const e1x = wX[i1] - wX[i0];
          const e1y = wY[i1] - wY[i0];
          const e1z = wZ[i1] - wZ[i0];
          const e2x = wX[i2] - wX[i0];
          const e2y = wY[i2] - wY[i0];
          const e2z = wZ[i2] - wZ[i0];
          let nx = e1y * e2z - e1z * e2y;
          let ny = e1z * e2x - e1x * e2z;
          let nz = e1x * e2y - e1y * e2x;
          if (!detPositive) {
            nx = -nx;
            ny = -ny;
            nz = -nz;
          }
          const nLen = Math.hypot(nx, ny, nz);
          if (nLen > 1e-8) {
            const invL = 1 / nLen;
            nx *= invL;
            ny *= invL;
            nz *= invL;
            const ndotl = nx * kdx + ny * kdy + nz * kdz;
            const toon = ndotl > 0.14 ? 1.0 : ndotl > -0.25 ? 0.72 : 0.52;
            const rim = item.isActor && nx * rdx + ny * rdy + nz * rdz > 0.52 ? 1.0 : 0.0;
            litR = Math.min(255, Math.max(0, Math.round(baseR * (ambTintR + keyTintR * toon) + rimAddR * rim)));
            litG = Math.min(255, Math.max(0, Math.round(baseG * (ambTintG + keyTintG * toon) + rimAddG * rim)));
            litB = Math.min(255, Math.max(0, Math.round(baseB * (ambTintB + keyTintB * toon) + rimAddB * rim)));
          }
        }

        if (d0 >= 0 && d1 >= 0 && d2 >= 0 && cW[i0] > 1e-4 && cW[i1] > 1e-4 && cW[i2] > 1e-4) {
          // Fast path: fully in front of near plane
          const invW0 = 1 / cW[i0];
          const invW1 = 1 / cW[i1];
          const invW2 = 1 / cW[i2];
          drawClippedTri(
            (cX[i0] * invW0 + 1) * halfW,
            (1 - cY[i0] * invW0) * halfH,
            vZ[i0],
            (cX[i1] * invW1 + 1) * halfW,
            (1 - cY[i1] * invW1) * halfH,
            vZ[i1],
            (cX[i2] * invW2 + 1) * halfW,
            (1 - cY[i2] * invW2) * halfH,
            vZ[i2],
            item.doubleSide,
            detPositive,
            litR,
            litG,
            litB,
            item.idTag
          );
        } else {
          // Sutherland-Hodgman 1-plane near clip (z + w >= 0)
          const idx = [i0, i1, i2];
          const dists = [d0, d1, d2];
          let nOut = 0;
          for (let e = 0; e < 3; e++) {
            const a = idx[e];
            const b = idx[(e + 1) % 3];
            const da = dists[e];
            const db = dists[(e + 1) % 3];
            if (da >= 0) {
              polyCX[nOut] = cX[a];
              polyCY[nOut] = cY[a];
              polyCW[nOut] = cW[a];
              polyVZ[nOut] = vZ[a];
              nOut++;
            }
            if ((da >= 0 && db < 0) || (da < 0 && db >= 0)) {
              const frac = da / (da - db);
              polyCX[nOut] = cX[a] + (cX[b] - cX[a]) * frac;
              polyCY[nOut] = cY[a] + (cY[b] - cY[a]) * frac;
              polyCW[nOut] = Math.max(1e-4, cW[a] + (cW[b] - cW[a]) * frac);
              polyVZ[nOut] = Math.max(near, vZ[a] + (vZ[b] - vZ[a]) * frac);
              nOut++;
            }
          }
          if (nOut >= 3) {
            const sx0 = (polyCX[0] / polyCW[0] + 1) * halfW;
            const sy0 = (1 - polyCY[0] / polyCW[0]) * halfH;
            const sz0 = polyVZ[0];
            for (let k = 1; k < nOut - 1; k++) {
              drawClippedTri(
                sx0,
                sy0,
                sz0,
                (polyCX[k] / polyCW[k] + 1) * halfW,
                (1 - polyCY[k] / polyCW[k]) * halfH,
                polyVZ[k],
                (polyCX[k + 1] / polyCW[k + 1] + 1) * halfW,
                (1 - polyCY[k + 1] / polyCW[k + 1]) * halfH,
                polyVZ[k + 1],
                item.doubleSide,
                detPositive,
                litR,
                litG,
                litB,
                item.idTag
              );
            }
          }
        }
      }
    }
  }

  private applyInkOutlines(
    width: number,
    height: number,
    rgba: Uint8Array,
    zBuf: Float32Array,
    idBuf: Int32Array
  ): void {
    const isEdges = this.passMode === 'edges';
    const inkR = isEdges ? 17 : 11;
    const inkG = isEdges ? 24 : 13;
    const inkB = isEdges ? 39 : 18;
    const minId = isEdges ? 1 : 10000;

    for (let y = 1; y < height - 1; y++) {
      let pix = y * width + 1;
      for (let x = 1; x < width - 1; x++, pix++) {
        const id = idBuf[pix];
        if (id < minId) continue;
        const z = zBuf[pix];
        const zTol = Math.max(0.05, z * 0.03);
        const edge =
          (idBuf[pix - 1] !== id && zBuf[pix - 1] >= z - zTol) ||
          (idBuf[pix + 1] !== id && zBuf[pix + 1] >= z - zTol) ||
          (idBuf[pix - width] !== id && zBuf[pix - width] >= z - zTol) ||
          (idBuf[pix + width] !== id && zBuf[pix + width] >= z - zTol);
        if (edge) {
          const o = pix * 4;
          rgba[o] = inkR;
          rgba[o + 1] = inkG;
          rgba[o + 2] = inkB;
        }
      }
    }
  }

  private drawContactMarkers(contacts: CollisionContact[], width: number, height: number, rgba: Uint8Array): void {
    const radius = Math.max(4, Math.round(Math.min(width, height) * 0.009));
    for (const c of contacts.slice(0, 32)) {
      const sp = this.projectPoint(c.point);
      if (!sp.inFrame) continue;
      const cx = Math.round(sp.x * width);
      const cy = Math.round(sp.y * height);
      const col =
        c.kind === 'clash'
          ? { r: 250, g: 204, b: 21 }
          : c.kind === 'ground' || c.kind === 'prop'
            ? { r: 56, g: 189, b: 248 }
            : { r: 255, g: 45, b: 85 };

      const rOuter = radius + 2;
      const rOuter2 = rOuter * rOuter;
      const rInner2 = radius * radius;
      for (let dy = -rOuter; dy <= rOuter; dy++) {
        const py = cy + dy;
        if (py < 0 || py >= height) continue;
        for (let dx = -rOuter; dx <= rOuter; dx++) {
          const px = cx + dx;
          if (px < 0 || px >= width) continue;
          const d2 = dx * dx + dy * dy;
          if (d2 > rOuter2) continue;
          const o = (py * width + px) * 4;
          if (d2 <= rInner2) {
            rgba[o] = col.r;
            rgba[o + 1] = col.g;
            rgba[o + 2] = col.b;
          } else {
            rgba[o] = 255;
            rgba[o + 1] = 255;
            rgba[o + 2] = 255;
          }
          rgba[o + 3] = 255;
        }
      }
    }
  }
}

async function encodeRawRgbaBuffer(
  rgba: Uint8Array,
  width: number,
  height: number,
  format: 'jpeg' | 'png'
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const outArgs =
      format === 'png'
        ? ['-f', 'image2pipe', '-vcodec', 'png', 'pipe:1']
        : ['-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', '2', 'pipe:1'];
    const child = spawn(
      'ffmpeg',
      ['-v', 'error', '-nostdin', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-i', 'pipe:0', '-frames:v', '1', ...outArgs],
      { windowsHide: true }
    );

    const chunks: Buffer[] = [];
    let stderrText = '';
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => {
      stderrText += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`ffmpeg image encode failed (${code}): ${stderrText.slice(-400)}`));
      } else {
        resolve(Buffer.concat(chunks));
      }
    });
    child.stdin.on('error', () => {
      // Handled by process close
    });
    child.stdin.end(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength));
  });
}

function writeBufferToStream(stream: NodeJS.WritableStream, buf: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const cleanup = () => {
      stream.off('error', onError);
      stream.off('drain', onDrain);
    };
    stream.on('error', onError);
    if (stream.write(buf)) {
      cleanup();
      resolve();
    } else {
      stream.once('drain', onDrain);
    }
  });
}

function resolvePreviewTimes(shot: ShotState, opts: RenderShotPreviewOptions): number[] {
  const maxT = Math.max(0, shot.duration);
  if (opts.times && opts.times.length > 0) {
    if (opts.times.length > 12) throw new Error('renderShotPreviewFrames supports at most 12 timestamps.');
    return opts.times.map((t) => {
      if (typeof t !== 'number' || !Number.isFinite(t) || t < 0) {
        throw new Error('All preview timestamps must be non-negative numbers.');
      }
      return round4(Math.min(t, maxT));
    });
  }
  const count = opts.count ?? 6;
  if (!Number.isInteger(count) || count < 1 || count > 12) {
    throw new Error('count must be an integer between 1 and 12.');
  }
  if (count === 1) return [round4(maxT * 0.5)];
  const out: number[] = [];
  const lastT = Math.max(0, maxT - 1 / Math.max(1, shot.fps || 15));
  for (let i = 0; i < count; i++) {
    out.push(round4((lastT * i) / (count - 1)));
  }
  return out;
}

/**
 * Renders 1..12 headless 3D shot preview frames into a crisp contact sheet (or single frame)
 * with exact per-actor 2D normalized screen positions and framing telemetry.
 */
export async function renderShotPreviewFrames(
  shot: ShotState,
  opts: RenderShotPreviewOptions = {}
): Promise<RenderShotPreviewResult> {
  const passMode: RenderPassMode = opts.passMode ?? shot.passMode ?? 'guide';
  const times = resolvePreviewTimes(shot, opts);
  const singleFrame = times.length === 1;
  const defaultCellWidth = singleFrame ? 1280 : 640;
  const cellSize = resolveShotFrameSize(
    shot.aspectRatio,
    opts.width ?? (opts.height ? undefined : defaultCellWidth),
    opts.height
  );

  const cellW = cellSize.width;
  const cellH = cellSize.height;
  const columns = singleFrame ? 1 : cellW > 640 ? Math.min(2, times.length) : Math.min(3, times.length);
  const rows = Math.ceil(times.length / columns);
  const pad = singleFrame ? 0 : 4;
  const sheetW = columns * cellW + (columns - 1) * pad;
  const sheetH = rows * cellH + (rows - 1) * pad;

  const resolvedLayers = resolveShotLayerVisibility(shot, opts.layers);
  const activeLayers = toActiveShotLayers(resolvedLayers);
  const doneLog = log.time('viewport.preview', {
    shotId: opts.shotId ?? shot.title,
    passMode,
    width: sheetW,
    height: sheetH,
    fps: shot.fps,
    frameCount: times.length,
    durationSec: round4(shot.duration),
    visibleLayers: activeLayers.visibleLayers,
    hiddenLayers: activeLayers.hiddenLayers,
    hiddenActorCount: activeLayers.hiddenActorIds.length,
    hiddenPropCount: activeLayers.hiddenPropIds.length,
  });

  const scene = new HeadlessShotScene(shot, passMode, cellW / cellH, resolvedLayers);
  const frameRgba = new Uint8Array(cellW * cellH * 4);
  const zBuf = new Float32Array(cellW * cellH);
  const idBuf = new Int32Array(cellW * cellH);
  const sheetRgba = singleFrame ? frameRgba : new Uint8Array(sheetW * sheetH * 4);

  if (!singleFrame) {
    // Dark separator padding
    for (let i = 0; i < sheetRgba.length; i += 4) {
      sheetRgba[i] = 17;
      sheetRgba[i + 1] = 17;
      sheetRgba[i + 2] = 17;
      sheetRgba[i + 3] = 255;
    }
  }

  const frames: RenderedPreviewFrameMeta[] = [];
  try {
    const showContacts = resolveShowContacts(shot, resolvedLayers, opts, true);
    for (let i = 0; i < times.length; i++) {
      const meta = scene.renderFrame(times[i], cellW, cellH, frameRgba, zBuf, idBuf, showContacts);
      frames.push(meta);

      if (!singleFrame) {
        const col = i % columns;
        const row = Math.floor(i / columns);
        const dstX = col * (cellW + pad);
        const dstY = row * (cellH + pad);
        const rowBytes = cellW * 4;
        for (let y = 0; y < cellH; y++) {
          const srcOff = y * rowBytes;
          const dstOff = ((dstY + y) * sheetW + dstX) * 4;
          sheetRgba.set(frameRgba.subarray(srcOff, srcOff + rowBytes), dstOff);
        }
      }
    }
  } finally {
    scene.dispose();
  }

  const format = singleFrame ? 'png' : 'jpeg';
  const encoded = await encodeRawRgbaBuffer(sheetRgba, sheetW, sheetH, format);

  doneLog();

  return {
    imageBase64: encoded.toString('base64'),
    mimeType: format === 'png' ? 'image/png' : 'image/jpeg',
    width: sheetW,
    height: sheetH,
    cellWidth: cellW,
    cellHeight: cellH,
    columns,
    rows,
    passMode,
    activeLayers,
    frames,
  };
}

/**
 * Headlessly renders [startSec, endSec] of a shot directly into an H.264 yuv420p 24fps MP4
 * at `exports/<safeShot>/<passMode>-headless-<timestamp>.mp4` ready for Seedance / Kling V2V.
 */
export async function exportShotGuide(
  db: AnimeFluxDB,
  shotId: string,
  opts: ExportShotGuideOptions = {}
): Promise<ExportShotGuideResult> {
  const shot = db.loadShot(shotId);
  if (!shot) {
    throw new Error(`Shot not found: ${shotId}`);
  }

  const passMode: RenderPassMode = opts.passMode ?? shot.passMode ?? 'guide';
  const startSec = Math.max(0, opts.startSec ?? 0);
  const rawEnd = opts.endSec ?? shot.duration;
  const endSec = Math.min(shot.duration, Math.max(startSec + 0.05, rawEnd));
  if (endSec <= startSec) {
    throw new Error('endSec must be greater than startSec.');
  }

  const fps = Math.max(6, Math.min(30, Math.round(opts.fps ?? shot.fps ?? 15)));
  const spanSec = endSec - startSec;
  const frameCount = Math.max(1, Math.min(1800, Math.round(spanSec * fps)));
  const durationSec = round4(frameCount / fps);
  const { width, height } = resolveShotFrameSize(shot.aspectRatio, opts.width, opts.height, 720);

  const resolvedLayers = resolveShotLayerVisibility(shot, opts.layers);
  const activeLayers = toActiveShotLayers(resolvedLayers);
  const doneLog = log.time('viewport.export', {
    shotId,
    passMode,
    width,
    height,
    fps,
    frameCount,
    durationSec,
    visibleLayers: activeLayers.visibleLayers,
    hiddenLayers: activeLayers.hiddenLayers,
    hiddenActorCount: activeLayers.hiddenActorIds.length,
    hiddenPropCount: activeLayers.hiddenPropIds.length,
  });

  const safeShot = shotId.replace(/[^a-z0-9_-]+/gi, '_');
  const shotDir = getExportsDir(shotId);
  const fileName = `${passMode}-headless-${Date.now()}.mp4`;
  const outAbs = path.join(shotDir, fileName);

  const scene = new HeadlessShotScene(shot, passMode, width / height, resolvedLayers);
  const frameRgba = new Uint8Array(width * height * 4);
  const zBuf = new Float32Array(width * height);
  const idBuf = new Int32Array(width * height);

  const ffmpegArgs = [
    '-y',
    '-v',
    'error',
    '-nostdin',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgba',
    '-s',
    `${width}x${height}`,
    '-r',
    String(fps),
    '-i',
    'pipe:0',
    '-r',
    '24',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-crf',
    '20',
    '-preset',
    'veryfast',
    '-movflags',
    '+faststart',
    outAbs,
  ];

  const child = spawn('ffmpeg', ffmpegArgs, { windowsHide: true });
  let stderrText = '';
  child.stderr.on('data', (chunk: Buffer) => {
    stderrText += chunk.toString();
  });

  const done = new Promise<void>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`Headless guide encode failed (${code}): ${stderrText.slice(-500)}`));
      } else {
        resolve();
      }
    });
  });

  const showContacts = resolveShowContacts(shot, resolvedLayers, opts, false);
  try {
    for (let i = 0; i < frameCount; i++) {
      const t = startSec + i / fps;
      scene.renderFrame(t, width, height, frameRgba, zBuf, idBuf, showContacts);
      await writeBufferToStream(child.stdin, Buffer.from(frameRgba.buffer, frameRgba.byteOffset, frameRgba.byteLength));
    }
    child.stdin.end();
    await done;
  } catch (err) {
    try {
      child.kill();
    } catch {
      // ignore
    }
    if (fs.existsSync(outAbs)) {
      fs.rmSync(outAbs, { force: true });
    }
    throw err;
  } finally {
    scene.dispose();
  }

  const relativePath = path.relative(process.cwd(), outAbs).split(path.sep).join('/');
  doneLog({ fileName });

  return {
    shotId,
    passMode,
    guidePath: outAbs,
    guideUrl: `/exports/${safeShot}/${fileName}`,
    relativePath,
    width,
    height,
    fps,
    durationSec,
    frameCount,
    activeLayers,
  };
}
