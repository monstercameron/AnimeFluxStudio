import * as THREE from 'three';
import { StageProp } from '../core/types';
import { createClientLogger } from '../core/clientLog';

const log = createClientLogger('viewport');
const DEG2RAD = Math.PI / 180;
// Replaced by the viewport's per-pass materials right after building.
const PLACEHOLDER_MATERIAL = new THREE.MeshBasicMaterial();

/**
 * Builds simple blocking geometry for a stage prop. Every mesh carries
 * `userData.baseColor` so the viewport can recolor it per render pass.
 * Geometry is authored with its base at y = 0 and unit scale.
 */
export function buildStagePropObject(prop: StageProp): THREE.Group {
  const group = new THREE.Group();
  group.name = `stage:${prop.id}`;
  group.userData.stagePropId = prop.id;

  const add = (geometry: THREE.BufferGeometry, pos: [number, number, number], color = prop.color, rotY = 0) => {
    const mesh = new THREE.Mesh(geometry, PLACEHOLDER_MATERIAL);
    mesh.position.set(pos[0], pos[1], pos[2]);
    mesh.rotation.y = rotY;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.baseColor = color;
    group.add(mesh);
    return mesh;
  };

  switch (prop.kind) {
    case 'pillar':
      add(new THREE.CylinderGeometry(0.24, 0.28, 1, 10), [0, 0.5, 0]);
      break;
    case 'wall':
      add(new THREE.BoxGeometry(2, 1, 0.2), [0, 0.5, 0]);
      break;
    case 'crate':
      add(new THREE.BoxGeometry(0.6, 0.6, 0.6), [0, 0.3, 0]);
      break;
    case 'rock': {
      const rock = add(new THREE.DodecahedronGeometry(0.45, 0), [0, 0.22, 0]);
      rock.scale.set(1, 0.62, 0.85);
      break;
    }
    case 'tree':
      add(new THREE.CylinderGeometry(0.1, 0.14, 1.4, 8), [0, 0.7, 0], '#4a3728');
      add(new THREE.ConeGeometry(0.85, 1.9, 9), [0, 2.2, 0]);
      break;
    case 'bamboo': {
      const stalks: [number, number, number][] = [
        [0, 4.2, 0],
        [0.28, 3.8, 0.12],
        [-0.22, 4.4, 0.2],
        [0.12, 3.5, -0.26],
        [-0.3, 3.9, -0.18],
      ];
      for (const [x, h, z] of stalks) {
        add(new THREE.CylinderGeometry(0.035, 0.045, h, 6), [x, h / 2, z]);
      }
      break;
    }
    case 'lantern':
      add(new THREE.CylinderGeometry(0.06, 0.08, 0.8, 8), [0, 0.4, 0]);
      add(new THREE.BoxGeometry(0.3, 0.26, 0.3), [0, 0.93, 0], '#fde68a');
      add(new THREE.ConeGeometry(0.28, 0.2, 4), [0, 1.16, 0], prop.color, Math.PI / 4);
      break;
    case 'torii':
      add(new THREE.CylinderGeometry(0.1, 0.12, 2.6, 10), [-1.1, 1.3, 0]);
      add(new THREE.CylinderGeometry(0.1, 0.12, 2.6, 10), [1.1, 1.3, 0]);
      add(new THREE.BoxGeometry(3.0, 0.16, 0.22), [0, 2.68, 0], '#1f2937');
      add(new THREE.BoxGeometry(2.5, 0.11, 0.14), [0, 2.3, 0]);
      break;
    case 'weapon_rack':
      // Base feet + vertical uprights + crossbar + two resting horizontal katanas
      add(new THREE.BoxGeometry(0.1, 0.06, 0.36), [-0.36, 0.03, 0]);
      add(new THREE.BoxGeometry(0.1, 0.06, 0.36), [0.36, 0.03, 0]);
      add(new THREE.BoxGeometry(0.06, 0.78, 0.08), [-0.36, 0.42, 0]);
      add(new THREE.BoxGeometry(0.06, 0.78, 0.08), [0.36, 0.42, 0]);
      add(new THREE.BoxGeometry(0.84, 0.06, 0.05), [0, 0.24, 0]);
      add(new THREE.BoxGeometry(1.12, 0.035, 0.045), [0, 0.56, 0], '#1e293b');
      add(new THREE.BoxGeometry(1.02, 0.035, 0.045), [0, 0.76, 0], '#991b1b');
      break;
    case 'wooden_fence':
      // Posts + horizontal rails + 7 vertical bamboo slats
      add(new THREE.CylinderGeometry(0.055, 0.06, 1.35, 8), [-1.15, 0.675, 0], '#4a3728');
      add(new THREE.CylinderGeometry(0.055, 0.06, 1.35, 8), [1.15, 0.675, 0], '#4a3728');
      add(new THREE.BoxGeometry(2.4, 0.08, 0.07), [0, 0.32, 0], '#4a3728');
      add(new THREE.BoxGeometry(2.4, 0.08, 0.07), [0, 1.12, 0], '#4a3728');
      for (let i = -3; i <= 3; i++) {
        add(new THREE.CylinderGeometry(0.032, 0.035, 1.24, 6), [i * 0.32, 0.62, 0]);
      }
      break;
    case 'shrine_bell':
      // Timber belfry posts + gabled roof + hanging bronze temple bell (bonsho)
      add(new THREE.CylinderGeometry(0.08, 0.09, 2.2, 8), [-0.75, 1.1, 0]);
      add(new THREE.CylinderGeometry(0.08, 0.09, 2.2, 8), [0.75, 1.1, 0]);
      add(new THREE.BoxGeometry(1.9, 0.14, 0.18), [0, 2.15, 0]);
      add(new THREE.ConeGeometry(1.45, 0.55, 4), [0, 2.52, 0], '#1f2937', Math.PI / 4);
      add(new THREE.CylinderGeometry(0.03, 0.03, 0.45, 8), [0, 1.88, 0], '#374151');
      add(new THREE.CylinderGeometry(0.26, 0.36, 0.78, 14), [0, 1.28, 0], '#4d5d53');
      break;
    case 'water_basin':
      // Stone pedestal + carved round basin + water surface + bamboo spout
      add(new THREE.CylinderGeometry(0.28, 0.34, 0.25, 10), [0, 0.125, 0]);
      add(new THREE.CylinderGeometry(0.38, 0.32, 0.38, 12), [0, 0.44, 0]);
      add(new THREE.CylinderGeometry(0.31, 0.31, 0.02, 12), [0, 0.635, 0], '#38bdf8');
      add(new THREE.CylinderGeometry(0.032, 0.036, 0.85, 8), [0, 0.425, -0.44], '#3f6212');
      const spout = add(new THREE.CylinderGeometry(0.026, 0.026, 0.42, 8), [0, 0.76, -0.26], '#4d7c0f');
      spout.rotation.x = Math.PI / 2 + 0.18;
      break;
    case 'platform':
      add(new THREE.BoxGeometry(2, 0.3, 2), [0, 0.15, 0]);
      break;
    case 'stairs':
      for (let i = 0; i < 4; i++) {
        add(new THREE.BoxGeometry(1.6, 0.15 * (i + 1), 0.3), [0, 0.075 * (i + 1), 0.45 - i * 0.3]);
      }
      break;
    default:
      log.warn('stage.propUnknownKind', { propId: prop.id, kind: prop.kind });
      break;
  }

  group.position.set(prop.position[0], prop.position[1], prop.position[2]);
  group.rotation.y = prop.rotationYDeg * DEG2RAD;
  group.scale.set(prop.scale[0], prop.scale[1], prop.scale[2]);
  return group;
}

/** Frees geometry only: stage materials are shared per pass and owned by the viewport. */
export function disposeStageGeometry(obj: THREE.Object3D) {
  obj.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.isMesh) mesh.geometry.dispose();
  });
}
