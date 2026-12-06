import * as THREE from 'three';

/**
 * The depth pass as video models expect one (the look of Depth Anything or MiDaS): near is white,
 * far is black, falling off with distance like disparity. Three's own depth material writes the raw
 * depth buffer, which is so nonlinear that anything past a metre or two came out nearly black.
 * The range is fixed rather than fitted to each frame, so the depth video does not flicker.
 */
const NEAR_M = 1;
const FAR_M = 80;

let shared: THREE.ShaderMaterial | null = null;

export function depthPassMaterial(): THREE.ShaderMaterial {
  if (shared) return shared;
  shared = new THREE.ShaderMaterial({
    uniforms: { uNear: { value: NEAR_M }, uFar: { value: FAR_M } },
    vertexShader: /* glsl */ `
      varying float vViewZ;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vViewZ = -mv.z;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uNear;
      uniform float uFar;
      varying float vViewZ;
      void main() {
        float z = max(vViewZ, uNear);
        float d = clamp((1.0 / z - 1.0 / uFar) / (1.0 / uNear - 1.0 / uFar), 0.0, 1.0);
        // Spread the mid-distance greys, where the characters usually stand
        gl_FragColor = vec4(vec3(sqrt(d)), 1.0);
      }
    `,
    side: THREE.DoubleSide,
  });
  return shared;
}
