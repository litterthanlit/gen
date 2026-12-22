import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { ACROSS_RAY_GLSL, type PhaseThreadUniforms, REST_SHAPE_GLSL } from './shader.ts';

/** Silk samples along each thread (u) and across the threads (v). */
const FLOW_WIDTH = 128;
const FLOW_HEIGHT = 64;
const MAX_STEP = 1 / 60;
const MAX_STEPS = 4;
/** Longest hand travel per step, in sculpture units, so fast strokes stay continuous. */
const MAX_STROKE = 0.2;

/** One frame of hand movement, in sculpture-local space. */
export interface HandStroke {
  from: THREE.Vector3;
  to: THREE.Vector3;
  ray: THREE.Vector3;
  /** 0 = not touching, 1 = pressed. Hovering sits in between. */
  grip: number;
}

export interface SilkFlow {
  step(dt: number, hand: HandStroke, spin: THREE.Matrix3, reducedMotion: boolean): void;
  clear(): void;
  dispose(): void;
}

const FLOW_VERTEX = /* glsl */ `
  out vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const FLOW_FRAGMENT = /* glsl */ `
  precision highp float;

  uniform sampler2D uOffset;
  uniform sampler2D uVelocity;
  uniform vec2 uTexel;
  uniform float uStep;
  uniform float uStill;
  uniform float uTime;
  uniform float uMorph;
  uniform float uPrevMorph;
  uniform mat3 uSpin;
  uniform float uHarmA;
  uniform float uHarmB;
  uniform vec3 uHandPos;
  uniform vec3 uHandRay;
  uniform vec3 uHandMove;
  uniform float uGrip;

  in vec2 vUv;
  layout(location = 0) out vec4 outOffset;
  layout(location = 1) out vec4 outVelocity;

  ${REST_SHAPE_GLSL}
  ${ACROSS_RAY_GLSL}

  const float REACH_SQ = 0.21;
  const float MAX_GLOW = 0.4;

  // An even 3x3 blur from four filtered reads, so ripples spread in circles rather than along the grid
  vec3 nearby(sampler2D sheet) {
    vec2 h = 0.5 * uTexel;
    return 0.25 * (
      texture(sheet, vUv + h).xyz + texture(sheet, vUv - h).xyz +
      texture(sheet, vUv + vec2(h.x, -h.y)).xyz + texture(sheet, vUv + vec2(-h.x, h.y)).xyz);
  }

  vec3 aroundRing(sampler2D sheet) {
    vec3 sum = vec3(0.0);
    for (int i = 0; i < 8; i++) sum += texture(sheet, vUv + vec2(float(i) / 8.0, 0.0)).xyz;
    return sum / 8.0;
  }

  void main() {
    vec4 state = texture(uOffset, vUv);
    vec3 offset = state.xyz;
    vec3 velocity = texture(uVelocity, vUv).xyz;

    float restStress;
    vec3 rest = restShape(vUv, uMorph, uTime, restStress);

    // Flow around a moving finger: silk is carried forward under it and slips back past its sides
    vec3 away = acrossRay(rest + offset, uHandPos, uHandRay);
    float r = dot(away, away) / REACH_SQ;
    vec3 carried = exp(-0.5 * r) *
      (uHandMove * (1.0 - 0.5 * r) + away * (0.5 * dot(uHandMove, away) / REACH_SQ));

    if (uStill > 0.5) {
      offset += carried * uGrip;
      outOffset = vec4(offset, min(MAX_GLOW, length(offset) * 0.16));
      outVelocity = vec4(0.0);
      return;
    }

    vec3 pull = nearby(uOffset) - offset;
    vec3 drift = nearby(uVelocity);

    // Short ripples die quickly against their neighbours; the long swell rolls on.
    // This runs before any force is added, or the smoothing would swallow a frame-rate-dependent share of it.
    velocity = mix(velocity, drift, 38.0 * uStep) * exp(-1.5 * uStep);

    // Neighbouring silk pulls on neighbouring silk, so a touch travels outward as a swell.
    // The return stiffens with distance, so a long drag slips out of the hand instead of tearing.
    float slack = 1.0 + 0.9 * dot(offset, offset);
    velocity += uStep * (1250.0 * pull - 1.25 * slack * offset);

    // Orb gathers a whole ring of silk into one point at each pole; a spring keeps that point closed
    float pole = (1.0 - smoothstep(0.0, 0.09, min(vUv.y, 1.0 - vUv.y))) * max(0.0, 1.0 - abs(uMorph - 1.0));
    if (pole > 0.0) {
      velocity += uStep * 3400.0 * pole * (aroundRing(uOffset) - offset);
    }

    float hold = 1.0 - exp(-28.0 * uGrip * uStep);
    velocity += (carried / uStep - velocity * exp(-r / 3.0)) * hold;

    // Veil has loose ends; the other forms close into a loop along u
    float looseEnd = 1.0 - smoothstep(0.0, 0.07, min(vUv.x, 1.0 - vUv.x));
    velocity *= exp(-24.0 * looseEnd * (1.0 - min(uMorph, 1.0)) * uStep);

    offset += velocity * uStep;

    // Silk trails behind when the sculpture turns or changes form, then catches up
    float prevStress;
    vec3 prevRest = uSpin * restShape(vUv, uPrevMorph, uTime, prevStress);
    offset += (prevRest - rest) * 0.3;

    float glow = min(MAX_GLOW, length(velocity) * 0.1 + length(offset) * 0.16);
    outOffset = vec4(offset, mix(state.a, glow, 1.0 - exp(-9.0 * uStep)));
    outVelocity = vec4(velocity, 0.0);
  }
`;

/**
 * A sheet of offset and velocity that lives on the silk itself, stepped on the GPU.
 * It writes the latest offset into the shared `uFlow` uniform that every ribbon reads.
 */
export function createSilkFlow(
  renderer: THREE.WebGLRenderer,
  silk: readonly PhaseThreadUniforms[],
): SilkFlow {
  const makeTarget = () =>
    new THREE.WebGLRenderTarget(FLOW_WIDTH, FLOW_HEIGHT, {
      count: 2,
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: false,
    });
  let current = makeTarget();
  let next = makeTarget();

  const [{ uTime, uMorph, uHarmA, uHarmB }] = silk;
  const uniforms = {
    uTime,
    uMorph,
    uHarmA,
    uHarmB,
    uOffset: { value: current.textures[0] },
    uVelocity: { value: current.textures[1] },
    uTexel: { value: new THREE.Vector2(1 / FLOW_WIDTH, 1 / FLOW_HEIGHT) },
    uStep: { value: MAX_STEP },
    uStill: { value: 0 },
    uPrevMorph: { value: uMorph.value },
    uSpin: { value: new THREE.Matrix3() },
    uHandPos: { value: new THREE.Vector3() },
    uHandRay: { value: new THREE.Vector3(0, 0, -1) },
    uHandMove: { value: new THREE.Vector3() },
    uGrip: { value: 0 },
  };
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: FLOW_VERTEX,
    fragmentShader: FLOW_FRAGMENT,
    uniforms,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
  });
  const quad = new FullScreenQuad(material);

  const publish = (): void => {
    for (const u of silk) u.uFlow.value = current.textures[0];
  };
  publish();

  return {
    step(dt, hand, spin, reducedMotion) {
      if (reducedMotion) uniforms.uPrevMorph.value = uMorph.value;
      const travel = hand.from.distanceTo(hand.to);
      const steps = Math.min(
        MAX_STEPS,
        Math.max(Math.ceil(dt / MAX_STEP - 0.01), Math.ceil(travel / MAX_STROKE)),
      );
      if (steps === 0 || (dt <= 0 && !reducedMotion)) return;

      uniforms.uStep.value = dt / steps;
      uniforms.uStill.value = reducedMotion ? 1 : 0;
      uniforms.uSpin.value.copy(spin);
      uniforms.uHandRay.value.copy(hand.ray);
      uniforms.uHandMove.value.subVectors(hand.to, hand.from).divideScalar(steps);
      uniforms.uGrip.value = hand.grip;

      for (let i = 0; i < steps; i++) {
        uniforms.uHandPos.value.lerpVectors(hand.from, hand.to, i / steps);
        uniforms.uOffset.value = current.textures[0];
        uniforms.uVelocity.value = current.textures[1];
        renderer.setRenderTarget(next);
        quad.render(renderer);
        [current, next] = [next, current];
        uniforms.uPrevMorph.value = uMorph.value;
        uniforms.uSpin.value.identity();
      }
      renderer.setRenderTarget(null);
      publish();
    },
    clear() {
      const ground = renderer.getClearColor(new THREE.Color());
      const alpha = renderer.getClearAlpha();
      renderer.setClearColor(0x000000, 0);
      for (const target of [current, next]) {
        renderer.setRenderTarget(target);
        renderer.clear(true, false, false);
      }
      renderer.setRenderTarget(null);
      renderer.setClearColor(ground, alpha);
    },
    dispose() {
      current.dispose();
      next.dispose();
      material.dispose();
      quad.dispose();
    },
  };
}
