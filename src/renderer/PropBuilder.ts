import * as THREE from 'three';
import { PropId } from '../core/types';

export interface PropPrimitive {
  geometry: THREE.BufferGeometry;
  role: 'prop' | 'accent';
  offset: [number, number, number];
  rotation?: [number, number, number];
  colorOverride?: string;
}

/**
 * Extrudes a 2D blade silhouette defined in the (Y = length, Z = width/curve) plane
 * into a centered 3D mesh with thickness `thickness` along X.
 * Input points are `[y, z]` pairs.
 */
function extrudeYZProfile(points: Array<[number, number]>, thickness: number): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) {
    shape.lineTo(points[i][0], points[i][1]);
  }
  shape.closePath();

  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: false,
    curveSegments: 8,
  });
  // ExtrudeGeometry puts shape in XY with depth along +Z.
  // Center depth on Z, then map: shape.x -> +Y, shape.y -> +Z, depth -> X.
  geom.translate(0, 0, -thickness / 2);
  // Rotate so (sx, sy, sz) -> (sz, sx, sy):
  const pos = geom.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const sx = pos.getX(i);
    const sy = pos.getY(i);
    const sz = pos.getZ(i);
    pos.setXYZ(i, sz, sx, sy);
  }
  pos.needsUpdate = true;
  geom.computeVertexNormals();
  return geom;
}

/**
 * Helper to place a screen/panel flush on the +Z face of a box rotated by `rx` around X.
 * For rotation `(rx, 0, 0)`, local +Z points along `(0, -sin(rx), cos(rx))`.
 */
function faceOffsetX(
  center: [number, number, number],
  rx: number,
  normalDist: number
): [number, number, number] {
  return [
    center[0],
    center[1] - Math.sin(rx) * normalDist,
    center[2] + Math.cos(rx) * normalDist,
  ];
}

// Builds clean, stylized, watertight 3D blocking primitives for each anime hand prop.
// Local coordinate convention (mounted at hand socket, rotated +90° around X so +Y points forward along grip):
//   +Y = forward/outward from fist (blade length / gun barrel direction)
//   +Z = upward from thumb side (top of gun / screen facing up)
//   -Z = downward through palm (gun grip direction)
//   +X = outward (thickness / width)
export function buildPropPrimitives(propId: PropId): PropPrimitive[] {
  switch (propId) {
    case 'none':
      return [];

    // ---------------------------------------------------------------- Blades & Swords

    case 'katana': {
      // Gently curved single-edged Japanese katana with kissaki tip
      const blade = extrudeYZProfile(
        [
          [0.06, -0.015],
          [0.36, -0.011],
          [0.68, 0.004],
          [0.90, 0.024],
          [0.98, 0.036], // tip
          [0.92, 0.010],
          [0.68, -0.018],
          [0.36, -0.033],
          [0.06, -0.044],
        ],
        0.012
      );
      return [
        // Tsuka hilt
        { geometry: new THREE.CylinderGeometry(0.014, 0.013, 0.24, 8), role: 'accent', offset: [0, -0.06, -0.025] },
        // Oval tsuba guard
        { geometry: new THREE.CylinderGeometry(0.038, 0.038, 0.012, 14), role: 'accent', offset: [0, 0.06, -0.025] },
        // Seamless curved blade
        { geometry: blade, role: 'prop', offset: [0, 0, 0] },
      ];
    }

    case 'bokken': {
      // Solid wooden sparring sword (bokuto): warm oak curved blade, rounded tip, wrapped hilt & simple guard
      const blade = extrudeYZProfile(
        [
          [0.055, -0.013],
          [0.34, -0.008],
          [0.64, 0.006],
          [0.88, 0.024],
          [0.95, 0.030], // rounded training tip
          [0.94, 0.012],
          [0.86, 0.001],
          [0.64, -0.018],
          [0.34, -0.034],
          [0.055, -0.044],
        ],
        0.018
      );
      return [
        // Wrapped wooden tsuka hilt
        { geometry: new THREE.CylinderGeometry(0.015, 0.014, 0.24, 10), role: 'accent', offset: [0, -0.06, -0.026], colorOverride: '#4a3525' },
        // Compact training tsuba collar
        { geometry: new THREE.CylinderGeometry(0.032, 0.032, 0.012, 14), role: 'accent', offset: [0, 0.055, -0.026], colorOverride: '#6b4c32' },
        // Warm oak wooden blade
        { geometry: blade, role: 'prop', offset: [0, 0, 0], colorOverride: '#b58453' },
      ];
    }

    case 'wakizashi': {
      const blade = extrudeYZProfile(
        [
          [0.05, -0.014],
          [0.32, -0.008],
          [0.54, 0.008],
          [0.61, 0.018],
          [0.56, -0.006],
          [0.32, -0.028],
          [0.05, -0.038],
        ],
        0.011
      );
      return [
        { geometry: new THREE.CylinderGeometry(0.013, 0.012, 0.18, 8), role: 'accent', offset: [0, -0.04, -0.022] },
        { geometry: new THREE.CylinderGeometry(0.034, 0.034, 0.01, 14), role: 'accent', offset: [0, 0.05, -0.022] },
        { geometry: blade, role: 'prop', offset: [0, 0, 0] },
      ];
    }

    case 'odachi': {
      // Extra-long sweeping two-handed nodachi/odachi
      const blade = extrudeYZProfile(
        [
          [0.08, -0.016],
          [0.52, -0.008],
          [1.02, 0.020],
          [1.44, 0.064],
          [1.54, 0.082], // tip
          [1.46, 0.046],
          [1.02, -0.006],
          [0.52, -0.036],
          [0.08, -0.050],
        ],
        0.014
      );
      return [
        // Long two-handed hilt
        { geometry: new THREE.CylinderGeometry(0.016, 0.014, 0.44, 8), role: 'accent', offset: [0, -0.14, -0.028] },
        // Wide tsuba guard
        { geometry: new THREE.CylinderGeometry(0.048, 0.048, 0.014, 14), role: 'accent', offset: [0, 0.08, -0.028] },
        // Seamless sweeping blade
        { geometry: blade, role: 'prop', offset: [0, 0, 0] },
      ];
    }

    case 'saya': {
      // Curved lacquered katana scabbard (saya) for left-hand iaijutsu quick-draw
      const sheath = extrudeYZProfile(
        [
          [-0.08, -0.012],
          [0.24, -0.008],
          [0.56, 0.008],
          [0.84, 0.032],
          [0.84, -0.008],
          [0.56, -0.032],
          [0.24, -0.046],
          [-0.08, -0.052],
        ],
        0.028
      );
      return [
        { geometry: sheath, role: 'prop', offset: [0, 0, 0] },
        // Mouth collar (koiguchi)
        { geometry: new THREE.BoxGeometry(0.032, 0.028, 0.044), role: 'accent', offset: [0, -0.08, -0.032] },
        // Sageo cord wrap band near grip
        { geometry: new THREE.BoxGeometry(0.034, 0.055, 0.048), role: 'accent', offset: [0, 0.08, -0.03] },
      ];
    }

    case 'naginata': {
      // Long wooden polearm shaft + curved broad samurai glaive blade
      const blade = extrudeYZProfile(
        [
          [0.98, -0.016],
          [1.24, -0.006],
          [1.48, 0.024],
          [1.62, 0.062], // sweeping tip
          [1.50, 0.004],
          [1.26, -0.044],
          [0.98, -0.042],
        ],
        0.014
      );
      return [
        // Long pole shaft
        { geometry: new THREE.CylinderGeometry(0.016, 0.015, 1.68, 10), role: 'prop', offset: [0, 0.14, -0.028] },
        // Tsuba collar & butt cap
        { geometry: new THREE.CylinderGeometry(0.038, 0.038, 0.016, 12), role: 'accent', offset: [0, 0.98, -0.028] },
        { geometry: new THREE.CylinderGeometry(0.02, 0.018, 0.06, 10), role: 'accent', offset: [0, -0.71, -0.028] },
        // Curved glaive blade
        { geometry: blade, role: 'accent', offset: [0, 0, 0] },
      ];
    }

    case 'yari': {
      // Traditional samurai straight spear with cross-collar & diamond blade
      const spearhead = extrudeYZProfile(
        [
          [1.14, 0.026],
          [1.42, 0.016],
          [1.62, 0.0],
          [1.42, -0.016],
          [1.14, -0.026],
        ],
        0.014
      );
      return [
        // Long shaft
        { geometry: new THREE.CylinderGeometry(0.015, 0.015, 1.86, 10), role: 'prop', offset: [0, 0.21, 0] },
        // Cross collar (hadome)
        { geometry: new THREE.BoxGeometry(0.028, 0.024, 0.12), role: 'accent', offset: [0, 1.14, 0] },
        // Straight spearhead
        { geometry: spearhead, role: 'prop', offset: [0, 0, 0] },
      ];
    }

    case 'bo_staff':
      return [
        // Traditional 6-shaku hardwood bo staff (gently tapered toward both tips)
        { geometry: new THREE.CylinderGeometry(0.016, 0.018, 0.9, 12), role: 'prop', offset: [0, 0.81, 0], colorOverride: '#9c6b3e' },
        { geometry: new THREE.CylinderGeometry(0.018, 0.016, 0.9, 12), role: 'prop', offset: [0, -0.09, 0], colorOverride: '#9c6b3e' },
        // Center cord grip bands bracketing the hand
        { geometry: new THREE.CylinderGeometry(0.02, 0.02, 0.04, 12), role: 'accent', offset: [0, 0.06, 0], colorOverride: '#4a3525' },
        { geometry: new THREE.CylinderGeometry(0.02, 0.02, 0.04, 12), role: 'accent', offset: [0, -0.06, 0], colorOverride: '#4a3525' },
      ];

    case 'kanabo': {
      // Heavy spiked iron samurai/oni war club
      const studs: PropPrimitive[] = [];
      const rings = [0.28, 0.46, 0.64, 0.82, 0.98];
      for (const y of rings) {
        const r = 0.032 + ((y - 0.15) / 0.9) * 0.028;
        for (let a = 0; a < 4; a++) {
          const ang = (a * Math.PI) / 2 + (y > 0.5 ? Math.PI / 4 : 0);
          studs.push({
            geometry: new THREE.SphereGeometry(0.012, 6, 6),
            role: 'accent',
            offset: [Math.cos(ang) * r, y, Math.sin(ang) * r],
          });
        }
      }
      return [
        // Grip + pommel
        { geometry: new THREE.SphereGeometry(0.024, 8, 8), role: 'accent', offset: [0, -0.22, 0] },
        { geometry: new THREE.CylinderGeometry(0.018, 0.016, 0.34, 8), role: 'accent', offset: [0, -0.05, 0] },
        // Tapered heavy octagonal club body
        { geometry: new THREE.CylinderGeometry(0.058, 0.028, 0.96, 8), role: 'prop', offset: [0, 0.58, 0] },
        ...studs,
      ];
    }

    case 'yumi': {
      // Tall asymmetric Japanese longbow (upper limb longer than lower limb) + taut bowstring
      const bow = extrudeYZProfile(
        [
          [-0.74, -0.18],
          [-0.50, -0.04],
          [-0.18, 0.02],
          [0.18, 0.02],
          [0.62, -0.05],
          [1.02, -0.22],
          [1.00, -0.24],
          [0.60, -0.075],
          [0.18, -0.008],
          [-0.18, -0.008],
          [-0.48, -0.065],
          [-0.72, -0.20],
        ],
        0.022
      );
      return [
        // Asymmetric curved bow limbs
        { geometry: bow, role: 'prop', offset: [0, 0, 0] },
        // Leather grip wrap
        { geometry: new THREE.CylinderGeometry(0.016, 0.016, 0.16, 8), role: 'accent', offset: [0, 0, 0.005] },
        // Bowstring connecting lower nock (-0.73, -0.19) to upper nock (+1.01, -0.23)
        { geometry: new THREE.CylinderGeometry(0.003, 0.003, 1.74, 6), role: 'accent', offset: [0, 0.14, -0.21], rotation: [-0.022, 0, 0] },
      ];
    }

    case 'shuriken': {
      // Four-point extruded throwing star with center ring
      const starPts: Array<[number, number]> = [];
      const outer = 0.075;
      const inner = 0.024;
      for (let i = 0; i < 8; i++) {
        const ang = (i * Math.PI) / 4;
        const r = i % 2 === 0 ? outer : inner;
        starPts.push([Math.cos(ang) * r + 0.06, Math.sin(ang) * r]);
      }
      return [
        { geometry: extrudeYZProfile(starPts, 0.008), role: 'prop', offset: [0, 0, 0] },
        { geometry: new THREE.TorusGeometry(0.014, 0.004, 6, 12), role: 'accent', offset: [0, 0.06, 0], rotation: [0, Math.PI / 2, 0] },
      ];
    }

    case 'tessen': {
      // Open samurai iron war fan (tessen)
      const fanPts: Array<[number, number]> = [[0.0, 0.0]];
      const steps = 10;
      const radius = 0.24;
      const spread = 1.05; // ~120° total fan arc
      for (let i = 0; i <= steps; i++) {
        const a = -spread + (i / steps) * (spread * 2);
        fanPts.push([Math.cos(a) * radius, Math.sin(a) * radius]);
      }
      return [
        // Pivot rivet at base
        { geometry: new THREE.CylinderGeometry(0.014, 0.014, 0.022, 10), role: 'accent', offset: [0, 0.0, 0], rotation: [0, 0, Math.PI / 2] },
        // Pleated open fan leaf
        { geometry: extrudeYZProfile(fanPts, 0.010), role: 'prop', offset: [0, 0, 0] },
        // Outer iron guard ribs along the two edges
        { geometry: new THREE.BoxGeometry(0.016, 0.24, 0.016), role: 'accent', offset: [0, Math.cos(spread) * 0.12, Math.sin(spread) * 0.12], rotation: [spread, 0, 0] },
        { geometry: new THREE.BoxGeometry(0.016, 0.24, 0.016), role: 'accent', offset: [0, Math.cos(spread) * 0.12, -Math.sin(spread) * 0.12], rotation: [-spread, 0, 0] },
      ];
    }

    case 'paper_lantern': {
      // Chochin Japanese paper lantern hanging from a wooden stick handle
      return [
        // Wooden handle pole extending forward (+Y)
        { geometry: new THREE.CylinderGeometry(0.010, 0.012, 0.42, 8), role: 'prop', offset: [0, 0.15, 0.04] },
        // Hanging hook string going down (-Z) from tip of pole
        { geometry: new THREE.CylinderGeometry(0.003, 0.003, 0.08, 6), role: 'prop', offset: [0, 0.34, 0.0], rotation: [Math.PI / 2, 0, 0] },
        // Top & bottom dark wooden rims
        { geometry: new THREE.CylinderGeometry(0.075, 0.075, 0.024, 14), role: 'prop', offset: [0, 0.34, -0.05], rotation: [Math.PI / 2, 0, 0] },
        { geometry: new THREE.CylinderGeometry(0.075, 0.075, 0.024, 14), role: 'prop', offset: [0, 0.34, -0.29], rotation: [Math.PI / 2, 0, 0] },
        // Glowing oval paper lantern body
        { geometry: new THREE.CylinderGeometry(0.095, 0.095, 0.22, 16), role: 'accent', offset: [0, 0.34, -0.17], rotation: [Math.PI / 2, 0, 0] },
      ];
    }

    case 'sake_gourd': {
      // Iconic double-bulb ronin calabash sake gourd (hyotan)
      return [
        // Lower big bulb
        { geometry: new THREE.SphereGeometry(0.082, 14, 12), role: 'prop', offset: [0, 0.02, -0.05] },
        // Upper smaller bulb
        { geometry: new THREE.SphereGeometry(0.056, 14, 12), role: 'prop', offset: [0, 0.02, 0.065] },
        // Crimson waist tie cord around the narrow neck
        { geometry: new THREE.TorusGeometry(0.044, 0.009, 8, 14), role: 'accent', offset: [0, 0.02, 0.015] },
        // Wooden cork stopper at top (+Z)
        { geometry: new THREE.CylinderGeometry(0.016, 0.012, 0.036, 10), role: 'accent', offset: [0, 0.02, 0.132], rotation: [Math.PI / 2, 0, 0] },
      ];
    }

    case 'scroll': {
      // Rolled ninja/samurai parchment scroll with protruding end rollers and ribbon seal
      return [
        // Rolled parchment cylinder
        { geometry: new THREE.CylinderGeometry(0.028, 0.028, 0.26, 14), role: 'prop', offset: [0, 0.02, 0.02], rotation: [0, 0, Math.PI / 2] },
        // Wooden end-rod caps sticking out left/right
        { geometry: new THREE.CylinderGeometry(0.012, 0.012, 0.34, 10), role: 'accent', offset: [0, 0.02, 0.02], rotation: [0, 0, Math.PI / 2] },
        // Center tie ribbon band
        { geometry: new THREE.CylinderGeometry(0.031, 0.031, 0.032, 14), role: 'accent', offset: [0, 0.02, 0.02], rotation: [0, 0, Math.PI / 2] },
      ];
    }

    case 'kasa_hat': {
      // Wide conical woven bamboo ronin hat (sandogasa)
      return [
        // Wide conical brim (open cone, DoubleSide enabled)
        { geometry: new THREE.ConeGeometry(0.30, 0.16, 18, 1, true), role: 'prop', offset: [0, 0.05, 0.06], rotation: [Math.PI / 2, 0, 0] },
        // Top woven crown cap
        { geometry: new THREE.CylinderGeometry(0.035, 0.065, 0.03, 14), role: 'accent', offset: [0, 0.05, 0.135], rotation: [Math.PI / 2, 0, 0] },
        // Inner head ring
        { geometry: new THREE.TorusGeometry(0.10, 0.012, 8, 16), role: 'accent', offset: [0, 0.05, 0.02] },
      ];
    }

    case 'greatsword': {
      // Massive anime buster greatsword with broad flat slab and angled tip
      const blade = extrudeYZProfile(
        [
          [0.08, 0.075],
          [1.36, 0.075],
          [1.60, 0.0], // point
          [1.36, -0.075],
          [0.08, -0.075],
        ],
        0.024
      );
      return [
        { geometry: new THREE.SphereGeometry(0.03, 8, 8), role: 'accent', offset: [0, -0.28, 0] },
        { geometry: new THREE.CylinderGeometry(0.018, 0.018, 0.34, 8), role: 'accent', offset: [0, -0.1, 0] },
        { geometry: new THREE.BoxGeometry(0.052, 0.038, 0.24), role: 'accent', offset: [0, 0.08, 0] },
        { geometry: blade, role: 'prop', offset: [0, 0, 0] },
      ];
    }

    case 'longsword': {
      // Classic European knight broadsword with wide crossguard and tapered double-edge blade
      const blade = extrudeYZProfile(
        [
          [0.06, 0.036],
          [0.94, 0.024],
          [1.10, 0.0],
          [0.94, -0.024],
          [0.06, -0.036],
        ],
        0.016
      );
      return [
        { geometry: new THREE.SphereGeometry(0.026, 10, 8), role: 'accent', offset: [0, -0.18, 0] },
        { geometry: new THREE.CylinderGeometry(0.015, 0.014, 0.23, 8), role: 'accent', offset: [0, -0.06, 0] },
        { geometry: new THREE.BoxGeometry(0.028, 0.024, 0.24), role: 'accent', offset: [0, 0.06, 0] },
        { geometry: blade, role: 'prop', offset: [0, 0, 0] },
      ];
    }

    case 'scimitar': {
      // Seamless dramatic crescent scimitar blade
      const blade = extrudeYZProfile(
        [
          [0.05, 0.018],
          [0.30, 0.034],
          [0.56, 0.086],
          [0.78, 0.175],
          [0.90, 0.265], // swept tip
          [0.82, 0.140],
          [0.62, 0.028],
          [0.34, -0.022],
          [0.05, -0.028],
        ],
        0.014
      );
      return [
        { geometry: new THREE.SphereGeometry(0.022, 8, 8), role: 'accent', offset: [0, -0.14, -0.005] },
        { geometry: new THREE.CylinderGeometry(0.014, 0.014, 0.18, 8), role: 'accent', offset: [0, -0.04, -0.005] },
        { geometry: new THREE.BoxGeometry(0.028, 0.022, 0.13), role: 'accent', offset: [0, 0.05, -0.005] },
        { geometry: blade, role: 'prop', offset: [0, 0, 0] },
      ];
    }

    case 'rapier': {
      // Cup-hilt dueling rapier with knuckle bow and slender needle blade
      return [
        { geometry: new THREE.SphereGeometry(0.022, 10, 8), role: 'accent', offset: [0, -0.14, 0] },
        { geometry: new THREE.CylinderGeometry(0.012, 0.012, 0.19, 8), role: 'accent', offset: [0, -0.04, 0] },
        // Cup bowl guard opening toward hand (-Y)
        { geometry: new THREE.SphereGeometry(0.062, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.55), role: 'accent', offset: [0, 0.072, 0], rotation: [Math.PI, 0, 0] },
        // Cross quillons
        { geometry: new THREE.CylinderGeometry(0.007, 0.007, 0.22, 6), role: 'accent', offset: [0, 0.065, 0], rotation: [Math.PI / 2, 0, 0] },
        // Knuckle bow connecting cup to pommel along +Z
        { geometry: new THREE.TorusGeometry(0.095, 0.006, 6, 14, Math.PI), role: 'accent', offset: [0, -0.04, 0.01], rotation: [0, Math.PI / 2, -Math.PI / 2] },
        // Slender needle blade
        { geometry: new THREE.CylinderGeometry(0.003, 0.011, 1.04, 8), role: 'prop', offset: [0, 0.59, 0] },
      ];
    }

    case 'energy_saber': {
      return [
        { geometry: new THREE.CylinderGeometry(0.02, 0.022, 0.25, 12), role: 'prop', offset: [0, -0.05, 0] },
        { geometry: new THREE.CylinderGeometry(0.028, 0.024, 0.045, 12), role: 'prop', offset: [0, 0.085, 0] },
        { geometry: new THREE.CylinderGeometry(0.014, 0.018, 0.96, 12), role: 'accent', offset: [0, 0.585, 0] },
        { geometry: new THREE.SphereGeometry(0.014, 10, 8), role: 'accent', offset: [0, 1.065, 0] },
      ];
    }

    case 'dagger': {
      const blade = extrudeYZProfile(
        [
          [0.045, 0.022],
          [0.26, 0.016],
          [0.37, 0.0],
          [0.26, -0.016],
          [0.045, -0.022],
        ],
        0.011
      );
      return [
        { geometry: new THREE.CylinderGeometry(0.012, 0.012, 0.13, 8), role: 'accent', offset: [0, -0.025, 0] },
        { geometry: new THREE.BoxGeometry(0.024, 0.014, 0.08), role: 'accent', offset: [0, 0.045, 0] },
        { geometry: blade, role: 'prop', offset: [0, 0, 0] },
      ];
    }

    case 'kunai': {
      const blade = extrudeYZProfile(
        [
          [0.04, 0.008],
          [0.10, 0.036],
          [0.29, 0.0],
          [0.10, -0.036],
          [0.04, -0.008],
        ],
        0.012
      );
      return [
        { geometry: new THREE.TorusGeometry(0.026, 0.006, 6, 14), role: 'accent', offset: [0, -0.11, 0], rotation: [0, Math.PI / 2, 0] },
        { geometry: new THREE.CylinderGeometry(0.009, 0.009, 0.13, 8), role: 'accent', offset: [0, -0.02, 0] },
        { geometry: blade, role: 'prop', offset: [0, 0, 0] },
      ];
    }

    // ---------------------------------------------------------------- Firearms
    // Convention: grip extends along -Z (into palm), slide/barrel extends along +Y (forward).

    case 'pistol':
      return [
        // Grip extending down into palm (-Z), tilted slightly back (-Y)
        { geometry: new THREE.BoxGeometry(0.028, 0.046, 0.115), role: 'accent', offset: [0, -0.01, -0.02], rotation: [-0.22, 0, 0] },
        // Trigger guard
        { geometry: new THREE.BoxGeometry(0.014, 0.045, 0.032), role: 'prop', offset: [0, 0.032, 0.012] },
        // Slide / upper receiver pointing forward (+Y)
        { geometry: new THREE.BoxGeometry(0.032, 0.21, 0.044), role: 'prop', offset: [0, 0.068, 0.05] },
        // Muzzle tip
        { geometry: new THREE.CylinderGeometry(0.009, 0.009, 0.035, 10), role: 'accent', offset: [0, 0.185, 0.052] },
      ];

    case 'revolver':
      return [
        // Swept revolver grip extending down into palm (-Z)
        { geometry: new THREE.BoxGeometry(0.028, 0.044, 0.115), role: 'accent', offset: [0, -0.018, -0.02], rotation: [-0.34, 0, 0] },
        // Revolver frame + top strap
        { geometry: new THREE.BoxGeometry(0.028, 0.125, 0.052), role: 'prop', offset: [0, 0.048, 0.046] },
        // Iconic chunky revolving cylinder (axis along +Y)
        { geometry: new THREE.CylinderGeometry(0.028, 0.028, 0.062, 12), role: 'accent', offset: [0, 0.065, 0.048] },
        // Long heavy octagonal-look barrel + underlug
        { geometry: new THREE.BoxGeometry(0.024, 0.20, 0.036), role: 'prop', offset: [0, 0.20, 0.056] },
        // Front sight blade
        { geometry: new THREE.BoxGeometry(0.008, 0.022, 0.016), role: 'accent', offset: [0, 0.285, 0.078] },
      ];

    case 'smg':
      return [
        // Pistol grip into palm (-Z)
        { geometry: new THREE.BoxGeometry(0.03, 0.044, 0.115), role: 'accent', offset: [0, -0.012, -0.02], rotation: [-0.2, 0, 0] },
        // Compact boxy SMG receiver
        { geometry: new THREE.BoxGeometry(0.046, 0.34, 0.068), role: 'prop', offset: [0, 0.08, 0.054] },
        // Long vertical stick magazine extending down (-Z)
        { geometry: new THREE.BoxGeometry(0.024, 0.038, 0.19), role: 'accent', offset: [0, 0.155, -0.055], rotation: [0.08, 0, 0] },
        // Stub barrel + suppressor
        { geometry: new THREE.CylinderGeometry(0.014, 0.014, 0.11, 10), role: 'prop', offset: [0, 0.30, 0.058] },
        // Top rail sight
        { geometry: new THREE.BoxGeometry(0.024, 0.07, 0.026), role: 'accent', offset: [0, 0.1, 0.098] },
      ];

    case 'rifle':
      return [
        // Pistol grip into palm (-Z)
        { geometry: new THREE.BoxGeometry(0.03, 0.044, 0.115), role: 'accent', offset: [0, -0.01, -0.02], rotation: [-0.2, 0, 0] },
        // Buttstock extending backward (-Y)
        { geometry: new THREE.BoxGeometry(0.038, 0.24, 0.085), role: 'accent', offset: [0, -0.18, 0.038] },
        // Receiver + handguard
        { geometry: new THREE.BoxGeometry(0.042, 0.46, 0.068), role: 'prop', offset: [0, 0.15, 0.056] },
        // Curved assault magazine (-Z)
        { geometry: new THREE.BoxGeometry(0.026, 0.058, 0.145), role: 'accent', offset: [0, 0.14, -0.04], rotation: [0.18, 0, 0] },
        // Long barrel
        { geometry: new THREE.CylinderGeometry(0.012, 0.012, 0.32, 10), role: 'prop', offset: [0, 0.52, 0.062] },
        // Optic scope on top rail
        { geometry: new THREE.CylinderGeometry(0.016, 0.016, 0.16, 10), role: 'accent', offset: [0, 0.12, 0.112] },
      ];

    case 'sniper_rifle':
      return [
        // Pistol grip (-Z)
        { geometry: new THREE.BoxGeometry(0.03, 0.044, 0.115), role: 'accent', offset: [0, -0.01, -0.02], rotation: [-0.2, 0, 0] },
        // Heavy sniper buttstock (-Y)
        { geometry: new THREE.BoxGeometry(0.04, 0.28, 0.095), role: 'accent', offset: [0, -0.20, 0.038] },
        // Long receiver + chassis
        { geometry: new THREE.BoxGeometry(0.046, 0.52, 0.072), role: 'prop', offset: [0, 0.18, 0.056] },
        // Box magazine
        { geometry: new THREE.BoxGeometry(0.028, 0.08, 0.09), role: 'accent', offset: [0, 0.18, -0.02] },
        // Extra-long heavy precision barrel + muzzle brake
        { geometry: new THREE.CylinderGeometry(0.013, 0.016, 0.58, 10), role: 'prop', offset: [0, 0.72, 0.066] },
        { geometry: new THREE.BoxGeometry(0.032, 0.075, 0.036), role: 'accent', offset: [0, 1.03, 0.066] },
        // Large telescopic optic scope + mount
        { geometry: new THREE.BoxGeometry(0.02, 0.12, 0.03), role: 'prop', offset: [0, 0.16, 0.102] },
        { geometry: new THREE.CylinderGeometry(0.023, 0.019, 0.28, 12), role: 'accent', offset: [0, 0.17, 0.13] },
      ];

    case 'shotgun':
      return [
        // Angled grip/stock extending back (-Y, -Z)
        { geometry: new THREE.BoxGeometry(0.036, 0.28, 0.082), role: 'accent', offset: [0, -0.17, 0.018], rotation: [-0.18, 0, 0] },
        // Receiver
        { geometry: new THREE.BoxGeometry(0.042, 0.24, 0.068), role: 'prop', offset: [0, 0.07, 0.052] },
        // Upper barrel + lower magazine tube
        { geometry: new THREE.CylinderGeometry(0.015, 0.015, 0.54, 10), role: 'prop', offset: [0, 0.45, 0.066] },
        { geometry: new THREE.CylinderGeometry(0.014, 0.014, 0.46, 10), role: 'prop', offset: [0, 0.41, 0.034] },
        // Chunky pump forend wrapping lower tube
        { geometry: new THREE.BoxGeometry(0.046, 0.19, 0.048), role: 'accent', offset: [0, 0.38, 0.034] },
      ];

    case 'raygun':
      return [
        // Swept sci-fi grip (-Z)
        { geometry: new THREE.BoxGeometry(0.03, 0.044, 0.115), role: 'accent', offset: [0, -0.012, -0.02], rotation: [-0.28, 0, 0] },
        // Tapered sci-fi emitter cone body (+Y)
        { geometry: new THREE.CylinderGeometry(0.022, 0.042, 0.25, 14), role: 'prop', offset: [0, 0.11, 0.056] },
        // Cooling fins (Torus in XZ plane so they wrap around the +Y barrel)
        { geometry: new THREE.TorusGeometry(0.038, 0.007, 8, 14), role: 'accent', offset: [0, 0.08, 0.056], rotation: [Math.PI / 2, 0, 0] },
        { geometry: new THREE.TorusGeometry(0.031, 0.007, 8, 14), role: 'accent', offset: [0, 0.145, 0.056], rotation: [Math.PI / 2, 0, 0] },
        // Glowing emitter orb tip
        { geometry: new THREE.SphereGeometry(0.022, 12, 10), role: 'accent', offset: [0, 0.245, 0.056] },
      ];

    // ---------------------------------------------------------------- Tech, Phones, Scanners & Scouters

    case 'phone': {
      const rx = 0.35;
      const bodyCenter: [number, number, number] = [0, 0.05, 0.02];
      return [
        { geometry: new THREE.BoxGeometry(0.074, 0.146, 0.012), role: 'prop', offset: bodyCenter, rotation: [rx, 0, 0] },
        {
          geometry: new THREE.BoxGeometry(0.064, 0.128, 0.004),
          role: 'accent',
          offset: faceOffsetX(bodyCenter, rx, 0.0075),
          rotation: [rx, 0, 0],
        },
      ];
    }

    case 'flip_phone': {
      // Watertight hinged clamshell flip phone:
      // Lower keypad body sits straight along +Y from y = -0.022 to y = +0.070 (hinge).
      // Hinge cylinder sits right at y = +0.070, z = +0.010.
      // Upper screen lid pivots forward from the hinge by rx = +0.42 rad (~24° open clamshell).
      const hingeY = 0.070;
      const hingeZ = 0.010;
      const lidLen = 0.094;
      const lidRx = 0.42;
      // Rotate (0, +lidLen/2, 0) around X by +lidRx: y' = y*cos, z' = y*sin
      const lidCenter: [number, number, number] = [
        0,
        hingeY + (lidLen / 2) * Math.cos(lidRx),
        hingeZ + (lidLen / 2) * Math.sin(lidRx),
      ];
      // Antenna at top-right of upper lid
      const antDist = lidLen + 0.016;
      const antCenter: [number, number, number] = [
        0.020,
        hingeY + antDist * Math.cos(lidRx),
        hingeZ + antDist * Math.sin(lidRx),
      ];
      return [
        // Lower keypad chassis
        { geometry: new THREE.BoxGeometry(0.054, 0.092, 0.016), role: 'prop', offset: [0, hingeY - 0.046, hingeZ] },
        // Keypad inset on inner +Z face
        { geometry: new THREE.BoxGeometry(0.042, 0.068, 0.004), role: 'accent', offset: [0, hingeY - 0.048, hingeZ + 0.009] },
        // Hinge barrel connecting both halves cleanly
        { geometry: new THREE.CylinderGeometry(0.010, 0.010, 0.056, 12), role: 'accent', offset: [0, hingeY, hingeZ], rotation: [0, 0, Math.PI / 2] },
        // Upper flip lid
        { geometry: new THREE.BoxGeometry(0.054, lidLen, 0.012), role: 'prop', offset: lidCenter, rotation: [lidRx, 0, 0] },
        // Glowing LCD screen flush on inner (+Z) face of lid
        {
          geometry: new THREE.BoxGeometry(0.044, 0.074, 0.004),
          role: 'accent',
          offset: faceOffsetX(lidCenter, lidRx, 0.0075),
          rotation: [lidRx, 0, 0],
        },
        // Classic keitai stub antenna attached to top-right corner of lid
        { geometry: new THREE.CylinderGeometry(0.004, 0.005, 0.038, 8), role: 'accent', offset: antCenter, rotation: [lidRx, 0, 0] },
      ];
    }

    case 'scanner': {
      // Handheld sci-fi bio/energy scanner:
      // Grip goes along -Z into fist; angled scanner chassis sits cleanly on top with screen + front emitter dish.
      const bodyRx = 0.25;
      const bodyCenter: [number, number, number] = [0, 0.065, 0.055];
      // Front emitter dish centered on the +Y end of the body
      const dishDist = 0.088;
      const dishCenter: [number, number, number] = [
        0,
        bodyCenter[1] + dishDist * Math.cos(bodyRx),
        bodyCenter[2] + dishDist * Math.sin(bodyRx),
      ];
      return [
        // Grip into palm (-Z)
        { geometry: new THREE.BoxGeometry(0.036, 0.046, 0.105), role: 'accent', offset: [0, 0.01, -0.01], rotation: [-0.2, 0, 0] },
        // Main scanner housing
        { geometry: new THREE.BoxGeometry(0.11, 0.155, 0.046), role: 'prop', offset: bodyCenter, rotation: [bodyRx, 0, 0] },
        // Glowing waveform screen flush on top (+Z) face
        {
          geometry: new THREE.BoxGeometry(0.088, 0.095, 0.005),
          role: 'accent',
          offset: faceOffsetX(bodyCenter, bodyRx, 0.025),
          rotation: [bodyRx, 0, 0],
        },
        // Circular sensor dish flush on front (+Y) nose
        { geometry: new THREE.CylinderGeometry(0.042, 0.022, 0.03, 14), role: 'accent', offset: dishCenter, rotation: [bodyRx, 0, 0] },
      ];
    }

    case 'datapad': {
      const rx = 0.32;
      const center: [number, number, number] = [0, 0.07, 0.025];
      return [
        // Rugged field tablet chassis
        { geometry: new THREE.BoxGeometry(0.22, 0.16, 0.018), role: 'prop', offset: center, rotation: [rx, 0, 0] },
        // Glowing HUD screen flush on +Z face
        {
          geometry: new THREE.BoxGeometry(0.184, 0.126, 0.004),
          role: 'accent',
          offset: faceOffsetX(center, rx, 0.0105),
          rotation: [rx, 0, 0],
        },
        // Top-right comm antenna
        {
          geometry: new THREE.CylinderGeometry(0.005, 0.007, 0.048, 8),
          role: 'accent',
          offset: [0.092, center[1] + 0.095 * Math.cos(rx), center[2] + 0.095 * Math.sin(rx)],
          rotation: [rx, 0, 0],
        },
      ];
    }

    case 'scouter': {
      // Classic anime single-eye power-level scouter:
      // Ear communicator pod on right (+X) -> wrap-around bridge -> slanted single-eye visor lens -> boom mic
      return [
        // Ear communicator pod
        { geometry: new THREE.BoxGeometry(0.036, 0.068, 0.056), role: 'prop', offset: [0.062, 0.02, 0.02] },
        // Indicator button on outer ear pod
        { geometry: new THREE.CylinderGeometry(0.012, 0.012, 0.01, 12), role: 'accent', offset: [0.082, 0.022, 0.02], rotation: [0, 0, Math.PI / 2] },
        // Wrap-around temple bridge connecting ear pod to eye lens
        { geometry: new THREE.BoxGeometry(0.024, 0.056, 0.022), role: 'prop', offset: [0.056, 0.068, 0.024] },
        // Translucent-style single-eye power-level lens plate (extends across -X from temple bridge)
        { geometry: new THREE.BoxGeometry(0.105, 0.012, 0.052), role: 'accent', offset: [0.006, 0.092, 0.024], rotation: [0, 0, 0.08] },
        // Thin boom mic curving forward/down from ear pod
        { geometry: new THREE.CylinderGeometry(0.004, 0.004, 0.062, 8), role: 'prop', offset: [0.054, 0.056, -0.008], rotation: [0.55, 0, 0.2] },
      ];
    }

    case 'visor': {
      // Wrap-around cybernetic HUD visor:
      // Half-cylinder curved lens + matching top brow frame + two side temple arms — all aligned to the SAME arc!
      // Using a curved arc centered at origin facing +Y (so rx=0, arc in XY plane, height along Z).
      // CylinderGeometry(r, r, h, segs, 1, true, thetaStart, thetaLen):
      // Before rotation, cylinder axis is Y and theta=0 is +Z, theta=PI/2 is +X, theta=PI is -Z.
      // After rotation [Math.PI/2, 0, 0]: axis is Z, +Z becomes -Y, +X stays +X, -Z becomes +Y.
      // So theta from (PI - 0.42*PI) to (PI + 0.42*PI) = thetaStart = 0.58*PI, thetaLen = 0.84*PI faces +Y!
      return [
        // Curved translucent-style visor lens facing +Y
        {
          geometry: new THREE.CylinderGeometry(0.095, 0.095, 0.048, 18, 1, true, Math.PI * 0.58, Math.PI * 0.84),
          role: 'accent',
          offset: [0, 0.02, 0.02],
          rotation: [Math.PI / 2, 0, 0],
        },
        // Matching top brow frame right along the top edge of the lens (z = 0.02 + 0.024 = 0.044)
        {
          geometry: new THREE.TorusGeometry(0.096, 0.008, 8, 18, Math.PI * 0.84),
          role: 'prop',
          offset: [0, 0.02, 0.044],
          rotation: [0, 0, Math.PI * 0.08],
        },
        // Left & right temple arms extending backward (-Y) from the visor edges
        { geometry: new THREE.BoxGeometry(0.012, 0.11, 0.016), role: 'prop', offset: [-0.092, -0.02, 0.032] },
        { geometry: new THREE.BoxGeometry(0.012, 0.11, 0.016), role: 'prop', offset: [0.092, -0.02, 0.032] },
      ];
    }

    case 'binoculars':
      return [
        // Twin tapered optical barrels along +Y
        { geometry: new THREE.CylinderGeometry(0.029, 0.020, 0.145, 12), role: 'prop', offset: [-0.036, 0.07, 0.02] },
        { geometry: new THREE.CylinderGeometry(0.029, 0.020, 0.145, 12), role: 'prop', offset: [0.036, 0.07, 0.02] },
        // Center bridge + focus wheel
        { geometry: new THREE.BoxGeometry(0.062, 0.058, 0.024), role: 'accent', offset: [0, 0.06, 0.02] },
        { geometry: new THREE.CylinderGeometry(0.012, 0.012, 0.038, 10), role: 'prop', offset: [0, 0.045, 0.036] },
        // Eyepiece cups (-Y) & objective lens rings (+Y)
        { geometry: new THREE.CylinderGeometry(0.018, 0.018, 0.018, 12), role: 'accent', offset: [-0.036, -0.008, 0.02] },
        { geometry: new THREE.CylinderGeometry(0.018, 0.018, 0.018, 12), role: 'accent', offset: [0.036, -0.008, 0.02] },
        { geometry: new THREE.CylinderGeometry(0.031, 0.031, 0.016, 12), role: 'accent', offset: [-0.036, 0.148, 0.02] },
        { geometry: new THREE.CylinderGeometry(0.031, 0.031, 0.016, 12), role: 'accent', offset: [0.036, 0.148, 0.02] },
      ];

    // ---------------------------------------------------------------- Everyday & Magic

    case 'book':
      return [
        { geometry: new THREE.BoxGeometry(0.026, 0.22, 0.018), role: 'accent', offset: [0, 0.08, 0.02] },
        { geometry: new THREE.BoxGeometry(0.155, 0.22, 0.012), role: 'accent', offset: [-0.082, 0.08, 0.044], rotation: [0, 0.30, 0] },
        { geometry: new THREE.BoxGeometry(0.155, 0.22, 0.012), role: 'accent', offset: [0.082, 0.08, 0.044], rotation: [0, -0.30, 0] },
        { geometry: new THREE.BoxGeometry(0.142, 0.20, 0.014), role: 'prop', offset: [-0.078, 0.08, 0.058], rotation: [0, 0.30, 0] },
        { geometry: new THREE.BoxGeometry(0.142, 0.20, 0.014), role: 'prop', offset: [0.078, 0.08, 0.058], rotation: [0, -0.30, 0] },
      ];

    case 'umbrella':
      return [
        { geometry: new THREE.CylinderGeometry(0.011, 0.011, 0.96, 8), role: 'prop', offset: [0, 0.38, 0] },
        { geometry: new THREE.TorusGeometry(0.042, 0.011, 6, 12, Math.PI), role: 'accent', offset: [0, -0.1, -0.042], rotation: [0, Math.PI / 2, Math.PI] },
        { geometry: new THREE.ConeGeometry(0.56, 0.24, 12, 1, true), role: 'accent', offset: [0, 0.78, 0] },
        { geometry: new THREE.ConeGeometry(0.018, 0.1, 6), role: 'prop', offset: [0, 0.94, 0] },
      ];

    case 'coffee_cup':
      return [
        { geometry: new THREE.CylinderGeometry(0.042, 0.03, 0.135, 14), role: 'prop', offset: [0, 0.02, 0.03], rotation: [-Math.PI / 2, 0, 0] },
        { geometry: new THREE.CylinderGeometry(0.045, 0.045, 0.016, 14), role: 'accent', offset: [0, 0.02, 0.105], rotation: [-Math.PI / 2, 0, 0] },
        { geometry: new THREE.CylinderGeometry(0.004, 0.004, 0.07, 6), role: 'accent', offset: [0, 0.02, 0.14], rotation: [-Math.PI / 2, 0, 0] },
      ];

    case 'briefcase':
      return [
        { geometry: new THREE.BoxGeometry(0.085, 0.03, 0.12), role: 'accent', offset: [0, 0.02, 0] },
        { geometry: new THREE.BoxGeometry(0.095, 0.44, 0.32), role: 'prop', offset: [0, 0.02, -0.22] },
        { geometry: new THREE.BoxGeometry(0.102, 0.05, 0.04), role: 'accent', offset: [0, 0.14, -0.08] },
        { geometry: new THREE.BoxGeometry(0.102, 0.05, 0.04), role: 'accent', offset: [0, -0.1, -0.08] },
      ];

    case 'staff':
      return [
        { geometry: new THREE.CylinderGeometry(0.018, 0.018, 1.75, 10), role: 'prop', offset: [0, 0.36, 0] },
        { geometry: new THREE.TorusGeometry(0.085, 0.016, 8, 14), role: 'accent', offset: [0, 1.31, 0], rotation: [0, Math.PI / 2, 0] },
        { geometry: new THREE.OctahedronGeometry(0.062, 0), role: 'accent', offset: [0, 1.31, 0] },
      ];
  }
}
