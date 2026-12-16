import * as THREE from 'three';
import { depthPassMaterial } from './depthPass';
import { clampPoseToHumanLimits } from '../core/anatomy';
import { getPropDef } from '../core/props';
import {
  BONE_LIST,
  BoneName,
  CharacterConfig,
  PoseData,
  PropId,
  ProportionPreset,
  RenderPassMode,
} from '../core/types';
import { buildPropPrimitives } from './PropBuilder';

type PaletteRole = 'skin' | 'hair' | 'outfitPrimary' | 'outfitSecondary' | 'accent' | 'prop';

interface PartEntry {
  mesh: THREE.Mesh;
  outline: THREE.Mesh;
  boneName: BoneName;
  paletteRole: PaletteRole;
  semanticColor: string;
  colorOverride?: string;
}

/** How far the wrist cocks a katana from square to the forearm, toward the line of the arm. */
const KATANA_GRIP_TILT = (28 * Math.PI) / 180;

const PROPORTION_SCALES: Record<
  ProportionPreset,
  { heightScale: number; headScale: number; limbSlim: number; shoulderWidth: number }
> = {
  shonen: { heightScale: 1.0, headScale: 1.0, limbSlim: 1.0, shoulderWidth: 1.0 },
  seinen: { heightScale: 1.08, headScale: 0.92, limbSlim: 1.06, shoulderWidth: 1.1 },
  shojo: { heightScale: 0.96, headScale: 1.05, limbSlim: 0.86, shoulderWidth: 0.88 },
  chibi: { heightScale: 0.68, headScale: 1.55, limbSlim: 1.05, shoulderWidth: 0.85 },
  // A real ten-year-old, about 5.5 heads tall: for grounded flashbacks where chibi reads as a gag
  child: { heightScale: 0.76, headScale: 1.14, limbSlim: 0.9, shoulderWidth: 0.84 },
};

// Strict flat semantic ID colors for mask.mp4 (distinct per character slot)
const SEMANTIC_PALETTES: Record<PaletteRole, string>[] = [
  {
    skin: '#ff4d6d',
    hair: '#ffb703',
    outfitPrimary: '#00f5d4',
    outfitSecondary: '#00bbf9',
    accent: '#9b5de5',
    prop: '#fee440',
  },
  {
    skin: '#fb5607',
    hair: '#ff006e',
    outfitPrimary: '#80ed99',
    outfitSecondary: '#38b000',
    accent: '#ffbe0b',
    prop: '#f15bb5',
  },
];

const DEG2RAD = Math.PI / 180;

export class AnimeDummyRig {
  public readonly root = new THREE.Group();
  public readonly bones: Record<BoneName, THREE.Group>;
  public readonly selectableMeshes: THREE.Mesh[] = [];

  private parts: PartEntry[] = [];
  private hairGroup = new THREE.Group();
  private cloakMesh: THREE.Mesh | null = null;
  private cloakOutline: THREE.Mesh | null = null;
  private rightPropGroup = new THREE.Group();
  private leftPropGroup = new THREE.Group();
  private rightPropMeshes: THREE.Mesh[] = [];
  private leftPropMeshes: THREE.Mesh[] = [];
  private currentRightProp: PropId = 'none';
  private currentLeftProp: PropId = 'none';
  private katanaSmearMesh: THREE.Mesh | null = null;
  private headGroup: THREE.Group;
  private currentPass: RenderPassMode = 'guide';
  private config: CharacterConfig;

  private lastHipPos = new THREE.Vector3();
  private hasLastHip = false;
  private lastHipTime: number | null = null;
  private lastSpeed = 0;

  // PolygonOffset on BackSide outline completely eliminates Z-fighting at all distances/lenses
  private outlineMat = new THREE.MeshBasicMaterial({
    color: 0x0b0d12,
    side: THREE.BackSide,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2,
  });
  private edgeMat = new THREE.MeshBasicMaterial({
    color: 0x111827,
    wireframe: true,
  });
  private depthMat = depthPassMaterial();
  private highlightMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    wireframe: true,
    transparent: true,
    opacity: 0.5,
  });
  private highlightMesh: THREE.Mesh | null = null;

  constructor(config: CharacterConfig) {
    this.config = config;
    this.bones = {} as Record<BoneName, THREE.Group>;
    for (const b of BONE_LIST) {
      const g = new THREE.Group();
      g.name = b.name;
      this.bones[b.name] = g;
    }
    this.headGroup = this.bones.head;
    this.buildHierarchy();
    this.applyConfig(config);
  }

  private addPart(
    parent: THREE.Group,
    geometry: THREE.BufferGeometry,
    boneName: BoneName,
    paletteRole: PaletteRole,
    offset: [number, number, number] = [0, 0, 0],
    rotation: [number, number, number] = [0, 0, 0],
    outlineScale = 1.045,
    colorOverride?: string
  ): { mesh: THREE.Mesh; outline: THREE.Mesh } {
    const mat = new THREE.MeshToonMaterial({
      color: colorOverride ?? this.getRoleColor(paletteRole),
    });
    const mesh = new THREE.Mesh(geometry, mat);
    mesh.position.set(offset[0], offset[1], offset[2]);
    mesh.rotation.set(rotation[0], rotation[1], rotation[2]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData = { actorId: this.config.id, boneName, paletteRole };

    const outline = new THREE.Mesh(geometry, this.outlineMat);
    outline.scale.setScalar(outlineScale);
    mesh.add(outline);

    const semPal = SEMANTIC_PALETTES[(this.config.semanticOffset ?? 0) % SEMANTIC_PALETTES.length];
    parent.add(mesh);
    this.selectableMeshes.push(mesh);
    this.parts.push({
      mesh,
      outline,
      boneName,
      paletteRole,
      semanticColor: semPal[paletteRole],
      colorOverride,
    });
    return { mesh, outline };
  }

  private buildHierarchy() {
    const {
      hips,
      spine,
      chest,
      neck,
      head,
      leftUpperArm,
      leftLowerArm,
      leftHand,
      rightUpperArm,
      rightLowerArm,
      rightHand,
      leftUpperLeg,
      leftLowerLeg,
      leftFoot,
      rightUpperLeg,
      rightLowerLeg,
      rightFoot,
    } = this.bones;

    // Clean anatomical spacing so adjacent body segments never overlap or Z-fight
    hips.position.set(0, 0.96, 0);
    // Yaw first (facing), then pitch/roll in the character's own frame, so a forward lean
    // stays a forward lean whichever way the character faces.
    hips.rotation.order = 'YXZ';
    this.root.add(hips);

    // Pelvis (clean tapered waist base)
    this.addPart(hips, new THREE.CylinderGeometry(0.125, 0.138, 0.13, 12), 'hips', 'outfitSecondary', [0, 0, 0]);

    // Spine (clean clearance above pelvis)
    spine.position.set(0, 0.08, 0);
    hips.add(spine);
    this.addPart(spine, new THREE.CylinderGeometry(0.112, 0.12, 0.18, 12), 'spine', 'outfitPrimary', [0, 0.095, 0]);

    // Chest (heroic tapered torso, 0.29 wide so shoulders at ±0.215 clear cleanly)
    chest.position.set(0, 0.195, 0);
    spine.add(chest);
    this.addPart(chest, new THREE.CylinderGeometry(0.148, 0.115, 0.25, 12), 'chest', 'outfitPrimary', [0, 0.13, 0]);

    // Scarf / collar sits cleanly above chest rim
    this.addPart(chest, new THREE.TorusGeometry(0.098, 0.026, 8, 16), 'chest', 'accent', [0, 0.268, 0], [Math.PI / 2, 0, 0]);

    // Cloak proxy mounted strictly behind chest (z = -0.135) so it never intersects torso/arms
    const cloakGeo = new THREE.CylinderGeometry(0.15, 0.34, 0.72, 12, 1, true, Math.PI * 0.62, Math.PI * 0.76);
    const cloak = this.addPart(chest, cloakGeo, 'chest', 'accent', [0, -0.1, -0.135], [0.22, 0, 0], 1.025);
    (cloak.mesh.material as THREE.MeshToonMaterial).side = THREE.DoubleSide;
    this.cloakMesh = cloak.mesh;
    this.cloakOutline = cloak.outline;

    // Neck (clear of collar & chin)
    neck.position.set(0, 0.275, 0);
    chest.add(neck);
    this.addPart(neck, new THREE.CylinderGeometry(0.044, 0.05, 0.085, 10), 'neck', 'skin', [0, 0.048, 0]);

    // Head (cranium + chin + forward-offset visor with zero coplanar overlap)
    head.position.set(0, 0.098, 0);
    neck.add(head);
    this.addPart(head, new THREE.SphereGeometry(0.118, 16, 14), 'head', 'skin', [0, 0.115, 0]);
    this.addPart(head, new THREE.ConeGeometry(0.082, 0.095, 10), 'head', 'skin', [0, 0.024, 0.024], [Math.PI, 0, 0]);
    this.addPart(head, new THREE.BoxGeometry(0.145, 0.028, 0.024), 'head', 'accent', [0, 0.112, 0.122]);

    head.add(this.hairGroup);

    // Arms — shoulders placed at ±0.215 with spherical joint sockets & clean forearm gap
    leftUpperArm.position.set(0.215, 0.225, 0);
    chest.add(leftUpperArm);
    this.addPart(leftUpperArm, new THREE.SphereGeometry(0.052, 10, 10), 'leftUpperArm', 'outfitPrimary', [0, 0, 0]);
    this.addPart(leftUpperArm, new THREE.CapsuleGeometry(0.042, 0.19, 6, 10), 'leftUpperArm', 'outfitPrimary', [0, -0.145, 0]);

    leftLowerArm.position.set(0, -0.285, 0);
    leftUpperArm.add(leftLowerArm);
    this.addPart(leftLowerArm, new THREE.SphereGeometry(0.04, 8, 8), 'leftLowerArm', 'skin', [0, 0, 0]);
    this.addPart(leftLowerArm, new THREE.CapsuleGeometry(0.036, 0.18, 6, 10), 'leftLowerArm', 'skin', [0, -0.135, 0]);

    // Left wrist / hand joint (preserves exact world position when leftHand = [0, 0, 0])
    leftHand.position.set(0, -0.25, 0);
    leftLowerArm.add(leftHand);
    this.addPart(leftHand, new THREE.BoxGeometry(0.058, 0.072, 0.04), 'leftHand', 'skin', [0, -0.025, 0.01]);

    // Left hand prop socket
    this.leftPropGroup.position.set(0, -0.03, 0.055);
    this.leftPropGroup.rotation.set(Math.PI / 2, 0, 0);
    leftHand.add(this.leftPropGroup);

    rightUpperArm.position.set(-0.215, 0.225, 0);
    chest.add(rightUpperArm);
    this.addPart(rightUpperArm, new THREE.SphereGeometry(0.052, 10, 10), 'rightUpperArm', 'outfitPrimary', [0, 0, 0]);
    this.addPart(rightUpperArm, new THREE.CapsuleGeometry(0.042, 0.19, 6, 10), 'rightUpperArm', 'outfitPrimary', [0, -0.145, 0]);

    rightLowerArm.position.set(0, -0.285, 0);
    rightUpperArm.add(rightLowerArm);
    this.addPart(rightLowerArm, new THREE.SphereGeometry(0.04, 8, 8), 'rightLowerArm', 'skin', [0, 0, 0]);
    this.addPart(rightLowerArm, new THREE.CapsuleGeometry(0.036, 0.18, 6, 10), 'rightLowerArm', 'skin', [0, -0.135, 0]);

    // Right wrist / hand joint (preserves exact world position when rightHand = [0, 0, 0])
    rightHand.position.set(0, -0.25, 0);
    rightLowerArm.add(rightHand);
    this.addPart(rightHand, new THREE.BoxGeometry(0.058, 0.072, 0.04), 'rightHand', 'skin', [0, -0.025, 0.01]);

    // Right hand prop socket + Anime Hype-Warp Smear Arc
    this.rightPropGroup.position.set(0, -0.03, 0.055);
    this.rightPropGroup.rotation.set(Math.PI / 2, 0, 0);
    rightHand.add(this.rightPropGroup);

    const smearGeo = new THREE.RingGeometry(0.32, 0.98, 16, 1, -Math.PI * 0.35, Math.PI * 0.72);
    const smearMat = new THREE.MeshBasicMaterial({
      color: this.config.palette.accent,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
    });
    const smear = new THREE.Mesh(smearGeo, smearMat);
    smear.position.set(0, 0.15, 0);
    smear.rotation.set(0, Math.PI / 2, 0);
    this.rightPropGroup.add(smear);
    this.katanaSmearMesh = smear;

    // Legs — hip sockets at ±0.105 with clean knee spheres & non-overlapping boots
    leftUpperLeg.position.set(0.105, -0.075, 0);
    hips.add(leftUpperLeg);
    this.addPart(leftUpperLeg, new THREE.SphereGeometry(0.062, 10, 10), 'leftUpperLeg', 'outfitSecondary', [0, 0, 0]);
    this.addPart(leftUpperLeg, new THREE.CapsuleGeometry(0.058, 0.31, 6, 10), 'leftUpperLeg', 'outfitSecondary', [0, -0.21, 0]);

    leftLowerLeg.position.set(0, -0.43, 0);
    leftUpperLeg.add(leftLowerLeg);
    this.addPart(leftLowerLeg, new THREE.SphereGeometry(0.048, 8, 8), 'leftLowerLeg', 'outfitSecondary', [0, 0, 0]);
    this.addPart(leftLowerLeg, new THREE.CapsuleGeometry(0.046, 0.31, 6, 10), 'leftLowerLeg', 'outfitSecondary', [0, -0.21, 0]);

    // Left ankle / foot joint (preserves exact world position when leftFoot = [0, 0, 0])
    leftFoot.position.set(0, -0.41, 0);
    leftLowerLeg.add(leftFoot);
    this.addPart(leftFoot, new THREE.BoxGeometry(0.082, 0.068, 0.185), 'leftFoot', 'accent', [0, -0.015, 0.045]);

    rightUpperLeg.position.set(-0.105, -0.075, 0);
    hips.add(rightUpperLeg);
    this.addPart(rightUpperLeg, new THREE.SphereGeometry(0.062, 10, 10), 'rightUpperLeg', 'outfitSecondary', [0, 0, 0]);
    this.addPart(rightUpperLeg, new THREE.CapsuleGeometry(0.058, 0.31, 6, 10), 'rightUpperLeg', 'outfitSecondary', [0, -0.21, 0]);

    rightLowerLeg.position.set(0, -0.43, 0);
    rightUpperLeg.add(rightLowerLeg);
    this.addPart(rightLowerLeg, new THREE.SphereGeometry(0.048, 8, 8), 'rightLowerLeg', 'outfitSecondary', [0, 0, 0]);
    this.addPart(rightLowerLeg, new THREE.CapsuleGeometry(0.046, 0.31, 6, 10), 'rightLowerLeg', 'outfitSecondary', [0, -0.21, 0]);

    // Right ankle / foot joint (preserves exact world position when rightFoot = [0, 0, 0])
    rightFoot.position.set(0, -0.41, 0);
    rightLowerLeg.add(rightFoot);
    this.addPart(rightFoot, new THREE.BoxGeometry(0.082, 0.068, 0.185), 'rightFoot', 'accent', [0, -0.015, 0.045]);
  }

  private rebuildHairProxy() {
    while (this.hairGroup.children.length > 0) {
      this.hairGroup.remove(this.hairGroup.children[0]);
    }
    this.parts = this.parts.filter((p) => p.paletteRole !== 'hair');

    const style = this.config.hairStyle;
    if (style === 'none') return;

    // 16mm radial clearance above 0.118 head sphere => zero Z-fighting
    this.addPart(
      this.hairGroup,
      new THREE.SphereGeometry(0.134, 14, 12, 0, Math.PI * 2, 0, Math.PI * 0.6),
      'head',
      'hair',
      [0, 0.128, -0.012]
    );

    if (style === 'spiky') {
      const spikes: Array<{ pos: [number, number, number]; rot: [number, number, number]; r: number; h: number }> = [
        { pos: [0, 0.255, -0.045], rot: [-0.45, 0, 0], r: 0.052, h: 0.17 },
        { pos: [0.095, 0.225, -0.035], rot: [-0.3, 0, -0.58], r: 0.046, h: 0.155 },
        { pos: [-0.095, 0.225, -0.035], rot: [-0.3, 0, 0.58], r: 0.046, h: 0.155 },
        { pos: [0, 0.195, -0.14], rot: [-1.18, 0, 0], r: 0.052, h: 0.165 },
        { pos: [0.075, 0.145, 0.095], rot: [0.55, 0, -0.32], r: 0.03, h: 0.105 },
        { pos: [-0.075, 0.145, 0.095], rot: [0.55, 0, 0.32], r: 0.03, h: 0.105 },
      ];
      for (const s of spikes) {
        this.addPart(this.hairGroup, new THREE.ConeGeometry(s.r, s.h, 6), 'head', 'hair', s.pos, s.rot);
      }
    } else if (style === 'long') {
      this.addPart(this.hairGroup, new THREE.BoxGeometry(0.24, 0.42, 0.085), 'head', 'hair', [0, -0.05, -0.115], [0.14, 0, 0]);
      this.addPart(this.hairGroup, new THREE.BoxGeometry(0.045, 0.26, 0.05), 'head', 'hair', [0.12, 0.02, 0.045]);
      this.addPart(this.hairGroup, new THREE.BoxGeometry(0.045, 0.26, 0.05), 'head', 'hair', [-0.12, 0.02, 0.045]);
    } else if (style === 'ponytail') {
      this.addPart(this.hairGroup, new THREE.ConeGeometry(0.062, 0.36, 8), 'head', 'hair', [0, 0.07, -0.22], [-2.55, 0, 0]);
    }
  }

  private getRoleColor(role: PaletteRole): string {
    switch (role) {
      case 'skin':
        return this.config.palette.skin;
      case 'hair':
        return this.config.palette.hair;
      case 'outfitPrimary':
        return this.config.palette.outfitPrimary;
      case 'outfitSecondary':
        return this.config.palette.outfitSecondary;
      case 'accent':
        return this.config.palette.accent;
      case 'prop':
        return '#d8e2ec';
    }
  }

  private rebuildHandProp(hand: 'right' | 'left', propId: PropId) {
    const group = hand === 'right' ? this.rightPropGroup : this.leftPropGroup;
    const oldMeshes = hand === 'right' ? this.rightPropMeshes : this.leftPropMeshes;
    const boneName: BoneName = hand === 'right' ? 'rightHand' : 'leftHand';

    // Remove previous prop meshes (keep katanaSmearMesh on rightPropGroup)
    for (const m of oldMeshes) {
      group.remove(m);
    }
    const oldSet = new Set(oldMeshes);
    this.parts = this.parts.filter((p) => !oldSet.has(p.mesh));
    for (let i = this.selectableMeshes.length - 1; i >= 0; i--) {
      if (oldSet.has(this.selectableMeshes[i])) this.selectableMeshes.splice(i, 1);
    }

    // A sword is not held at a right angle to the forearm: the wrist cocks it toward the line of
    // the arm. Without that, a hanging arm could only point the blade straight ahead, and no
    // guard could put both hands on the hilt with the tip at the opponent.
    const swordTiltProps: PropId[] = ['katana', 'bokken', 'wakizashi', 'odachi', 'saya', 'longsword', 'scimitar', 'rapier', 'energy_saber'];
    const sword = swordTiltProps.includes(propId);
    group.rotation.x = Math.PI / 2 + (sword ? KATANA_GRIP_TILT : 0);
    // Turn the blade over along its length: the prop's +Z (the spine, which a curved blade bows
    // toward) lands on the hand side of the grip, so without this the edge faced up and back at the
    // wielder and the tip curved down. The blade's line (+Y) does not change.
    group.rotation.y = sword ? Math.PI : 0;

    const created: THREE.Mesh[] = [];
    const primitives = buildPropPrimitives(propId);
    for (const prim of primitives) {
      const { mesh } = this.addPart(
        group,
        prim.geometry,
        boneName,
        prim.role,
        prim.offset,
        prim.rotation ?? [0, 0, 0],
        1.045,
        prim.colorOverride
      );
      if (propId === 'umbrella' || propId === 'visor' || propId === 'kasa_hat') {
        (mesh.material as THREE.MeshToonMaterial).side = THREE.DoubleSide;
      }
      created.push(mesh);
    }

    if (hand === 'right') {
      this.rightPropMeshes = created;
      this.currentRightProp = propId;
    } else {
      this.leftPropMeshes = created;
      this.currentLeftProp = propId;
    }
  }

  public applyConfig(config: CharacterConfig) {
    const hairChanged = this.config.hairStyle !== config.hairStyle || this.hairGroup.children.length === 0;
    const rightProp: PropId = config.rightHandProp ?? (config.showKatana ? 'katana' : 'none');
    const leftProp: PropId = config.leftHandProp ?? 'none';
    const rightChanged = this.currentRightProp !== rightProp || (rightProp !== 'none' && this.rightPropMeshes.length === 0);
    const leftChanged = this.currentLeftProp !== leftProp || (leftProp !== 'none' && this.leftPropMeshes.length === 0);

    this.config = config;

    const p = PROPORTION_SCALES[config.proportion];
    this.root.scale.set(p.limbSlim, p.heightScale, p.limbSlim);
    this.headGroup.scale.setScalar(p.headScale);

    if (this.cloakMesh) this.cloakMesh.visible = config.showCloak;
    if (this.cloakOutline) this.cloakOutline.visible = config.showCloak;
    if (this.katanaSmearMesh) {
      (this.katanaSmearMesh.material as THREE.MeshBasicMaterial).color.set(config.palette.accent);
    }

    if (hairChanged) this.rebuildHairProxy();
    if (rightChanged) this.rebuildHandProp('right', rightProp);
    if (leftChanged) this.rebuildHandProp('left', leftProp);

    this.setPassMode(this.currentPass);
  }

  public setPassMode(mode: RenderPassMode) {
    this.currentPass = mode;
    for (const part of this.parts) {
      if (mode === 'guide') {
        const mat = new THREE.MeshToonMaterial({
          color: part.colorOverride ?? this.getRoleColor(part.paletteRole),
          side: part.mesh === this.cloakMesh ? THREE.DoubleSide : THREE.FrontSide,
        });
        part.mesh.material = mat;
        part.outline.visible = true;
      } else if (mode === 'flat') {
        const mat = new THREE.MeshBasicMaterial({
          color: part.colorOverride ?? this.getRoleColor(part.paletteRole),
          side: part.mesh === this.cloakMesh ? THREE.DoubleSide : THREE.FrontSide,
        });
        part.mesh.material = mat;
        // V2V guides read motion from silhouettes: unlit fills alone merge an arm into the torso
        // behind it, so the flat pass keeps the ink outline (still no 3D shading)
        part.outline.visible = true;
      } else if (mode === 'mask') {
        const mat = new THREE.MeshBasicMaterial({
          color: part.semanticColor,
          side: part.mesh === this.cloakMesh ? THREE.DoubleSide : THREE.FrontSide,
        });
        part.mesh.material = mat;
        part.outline.visible = false;
      } else if (mode === 'depth') {
        part.mesh.material = this.depthMat;
        part.outline.visible = false;
      } else if (mode === 'edges') {
        part.mesh.material = this.edgeMat;
        part.outline.visible = false;
      }
    }
    if (this.katanaSmearMesh) {
      const def = getPropDef(this.currentRightProp);
      this.katanaSmearMesh.visible = mode === 'guide' && Boolean(def.hasSmear);
    }
  }

  public setSelectedBone(boneName: BoneName | null) {
    if (this.highlightMesh && this.highlightMesh.parent) {
      this.highlightMesh.parent.remove(this.highlightMesh);
      this.highlightMesh = null;
    }
    if (!boneName) return;
    const boneGroup = this.bones[boneName];
    if (!boneGroup) return;
    const sphere = new THREE.Mesh(new THREE.SphereGeometry(0.088, 12, 10), this.highlightMat);
    boneGroup.add(sphere);
    this.highlightMesh = sphere;
  }

  public applyPose(pose: PoseData, respectAnatomy = true) {
    const finalPose = respectAnatomy ? clampPoseToHumanLimits(pose) : pose;
    this.bones.hips.position.set(finalPose.rootPos[0], 0.96 + finalPose.rootPos[1], finalPose.rootPos[2]);
    for (const b of BONE_LIST) {
      const rot = finalPose.bones[b.name] ?? [0, 0, 0];
      this.bones[b.name].rotation.set(rot[0] * DEG2RAD, rot[1] * DEG2RAD, rot[2] * DEG2RAD);
    }
    this.root.updateMatrixWorld(true);
  }

  // Anime-style Hype Warping: Gainax foreshortening, velocity stretch, cloak flare & katana smear
  public applyHypeWarp(cameraWorldPos: THREE.Vector3, hypeAmount: number, timeSec?: number) {
    const h = Math.max(0, Math.min(1.5, hypeAmount));
    const hipWorld = new THREE.Vector3();
    this.bones.hips.getWorldPosition(hipWorld);

    // Speed from hip velocity in m/s (scaled so 1 unit ~ 3.3 m/s), measured over animation time so
    // it is the same at any display rate and doesn't flicker between drawings in stepped mode.
    let speed = this.lastSpeed;
    let commit = true;
    if (this.hasLastHip) {
      const dt =
        timeSec !== undefined && this.lastHipTime !== null ? Math.abs(timeSec - this.lastHipTime) : 1 / 15;
      const dist = hipWorld.distanceTo(this.lastHipPos);
      if (dt > 0.3) {
        speed = 0; // scrub / loop jump, or a long hold
      } else if (dist < 1e-6) {
        // Same drawing (paused, or between drawings in stepped mode): keep the measured speed
        commit = false;
      } else {
        speed = Math.min(1.5, (dist / Math.max(dt, 1 / 60)) * 0.3);
      }
    } else {
      speed = 0;
    }
    this.lastSpeed = speed;
    if (commit) {
      this.lastHipTime = timeSec ?? null;
      this.lastHipPos.copy(hipWorld);
      this.hasLastHip = true;
    }

    // Reset warpable scales cleanly when hype is 0
    if (h <= 0.01) {
      this.rightPropGroup.scale.set(1, 1, 1);
      this.leftPropGroup.scale.set(1, 1, 1);
      this.bones.rightLowerArm.scale.set(1, 1, 1);
      this.bones.leftLowerArm.scale.set(1, 1, 1);
      this.bones.chest.scale.set(1, 1, 1);
      if (this.cloakMesh) this.cloakMesh.rotation.x = 0.22;
      if (this.katanaSmearMesh) {
        (this.katanaSmearMesh.material as THREE.MeshBasicMaterial).opacity = 0;
      }
      return;
    }

    // 1. Gainax perspective foreshortening: boost weapon arm & prop when thrust toward camera
    const chestPos = new THREE.Vector3();
    const rHandPos = new THREE.Vector3();
    const lHandPos = new THREE.Vector3();
    this.bones.chest.getWorldPosition(chestPos);
    this.bones.rightLowerArm.getWorldPosition(rHandPos);
    this.bones.leftLowerArm.getWorldPosition(lHandPos);

    const chestDist = chestPos.distanceTo(cameraWorldPos);
    const rDelta = Math.max(0, chestDist - rHandPos.distanceTo(cameraWorldPos));
    const lDelta = Math.max(0, chestDist - lHandPos.distanceTo(cameraWorldPos));

    const rBoost = 1 + Math.min(0.42, rDelta * 0.55) * h;
    const lBoost = 1 + Math.min(0.38, lDelta * 0.5) * h;
    const bladeStretch = 1 + (Math.min(0.65, rDelta * 0.75) + speed * 0.35) * h;

    this.bones.rightLowerArm.scale.set(rBoost, 1 + (rBoost - 1) * 0.65, rBoost);
    this.bones.leftLowerArm.scale.set(lBoost, 1 + (lBoost - 1) * 0.65, lBoost);
    this.rightPropGroup.scale.set(1 + 0.12 * h, bladeStretch, 1 + 0.18 * h);
    this.leftPropGroup.scale.set(1 + 0.1 * h, 1 + Math.min(0.4, lDelta * 0.5) * h, 1 + 0.12 * h);

    // 2. Velocity squash-and-stretch on torso + heroic shoulder flare
    const stretchY = 1 + speed * 0.1 * h;
    const slimXZ = 1 / Math.sqrt(stretchY);
    this.bones.chest.scale.set(slimXZ * (1 + 0.06 * h), stretchY, slimXZ);

    // 3. Dynamic cloak billow during dashes/leaps
    if (this.cloakMesh) {
      this.cloakMesh.rotation.x = 0.22 + Math.min(0.85, speed * 0.55 * h + 0.12 * h);
    }

    // 4. Stylized translucent katana smear arc during fast swings
    if (this.katanaSmearMesh) {
      const mat = this.katanaSmearMesh.material as THREE.MeshBasicMaterial;
      mat.opacity = this.currentPass === 'guide' ? Math.min(0.65, Math.max(0, (speed - 0.12) * 0.7 * h)) : 0;
    }

    this.root.updateMatrixWorld(true);
  }

  /** Hand prop sockets (for collision capsules along blades and staffs). */
  public getPropSockets(): Array<{ side: 'right' | 'left'; group: THREE.Object3D; propId: PropId }> {
    return [
      { side: 'right', group: this.rightPropGroup, propId: this.currentRightProp },
      { side: 'left', group: this.leftPropGroup, propId: this.currentLeftProp },
    ];
  }

  public getBoneWorldPositions(): Record<BoneName, THREE.Vector3> {
    this.root.updateMatrixWorld(true);
    const out = {} as Record<BoneName, THREE.Vector3>;
    for (const b of BONE_LIST) {
      const v = new THREE.Vector3();
      this.bones[b.name].getWorldPosition(v);
      out[b.name] = v;
    }
    return out;
  }
}
