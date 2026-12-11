import * as THREE from 'three';
import { parseCssColor, readCssToken, type RgbColor } from '../art-utils.ts';

export const MAX_MOLD_NODES = 8;

export interface PhaseThreadUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
  uTime: THREE.IUniform<number>;
  uMorph: THREE.IUniform<number>;
  uIsLight: THREE.IUniform<number>;
  uHarmA: THREE.IUniform<number>;
  uHarmB: THREE.IUniform<number>;
  uTwist: THREE.IUniform<number>;
  uResolution: THREE.IUniform<THREE.Vector2>;
  uFocusZ: THREE.IUniform<number>;
  uReflect: THREE.IUniform<number>;
  uFloorY: THREE.IUniform<number>;
  uCrest: THREE.IUniform<THREE.Color>;
  uPrimary: THREE.IUniform<THREE.Color>;
  uSecondary: THREE.IUniform<THREE.Color>;
  uTrough: THREE.IUniform<THREE.Color>;
  uHoverPos: THREE.IUniform<THREE.Vector3>;
  uHoverStrength: THREE.IUniform<number>;
  uPinchPos: THREE.IUniform<THREE.Vector3>;
  uPinchStrength: THREE.IUniform<number>;
  uPulsePos: THREE.IUniform<THREE.Vector3>;
  uPulseAge: THREE.IUniform<number>;
  uPulseAmp: THREE.IUniform<number>;
  uMoldPos: THREE.IUniform<THREE.Vector4[]>;
  uMoldDir: THREE.IUniform<THREE.Vector4[]>;
  uInteractGlow: THREE.IUniform<number>;
  uIntro: THREE.IUniform<number>;
}

function rgbToThreeColor(rgb: RgbColor): THREE.Color {
  return new THREE.Color().setRGB(rgb.r / 255, rgb.g / 255, rgb.b / 255, THREE.SRGBColorSpace);
}

export function readPhasePaletteColors() {
  const groundCss = readCssToken('--phase-ground');
  return {
    groundCss,
    ground: rgbToThreeColor(parseCssColor(groundCss)),
    paper: rgbToThreeColor(parseCssColor(readCssToken('--phase-paper'))),
    crest: rgbToThreeColor(parseCssColor(readCssToken('--phase-ink-crest'))),
    primary: rgbToThreeColor(parseCssColor(readCssToken('--phase-ink-primary'))),
    secondary: rgbToThreeColor(parseCssColor(readCssToken('--phase-ink-secondary'))),
    trough: rgbToThreeColor(parseCssColor(readCssToken('--phase-ink-trough'))),
  };
}

/**
 * Builds camera-facing screen-space variable-width optical silk ribbon strips:
 *  - threadCount primary latitude silk ribbons (segsU segments each)
 *  - crossCount delicate cross-weave meridian ribbons (segsV segments each)
 * Every vertex stores aParam = (u, v, side [-1|+1], layerFlag [0|1]).
 */
export function buildOpticalRibbonGeometry(
  threadCount = 168,
  segsU = 180,
  crossCount = 44,
  segsV = 80,
): THREE.BufferGeometry {
  const vertsPerPrimary = (segsU + 1) * 2;
  const vertsPerCross = (segsV + 1) * 2;
  const totalVerts = threadCount * vertsPerPrimary + crossCount * vertsPerCross;
  const totalIndices = (threadCount * segsU + crossCount * segsV) * 6;

  const positions = new Float32Array(totalVerts * 3);
  const params = new Float32Array(totalVerts * 4);
  const indices = new Uint32Array(totalIndices);

  let vPtr = 0;
  let iPtr = 0;

  // Primary latitude optical silk ribbons
  for (let r = 0; r < threadCount; r++) {
    const v = (r + 0.5) / threadCount;
    const baseVertex = vPtr;
    for (let s = 0; s <= segsU; s++) {
      const u = s / segsU;

      params[vPtr * 4] = u;
      params[vPtr * 4 + 1] = v;
      params[vPtr * 4 + 2] = -1.0;
      params[vPtr * 4 + 3] = 0.0;
      vPtr++;

      params[vPtr * 4] = u;
      params[vPtr * 4 + 1] = v;
      params[vPtr * 4 + 2] = 1.0;
      params[vPtr * 4 + 3] = 0.0;
      vPtr++;

      if (s < segsU) {
        const a = baseVertex + s * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices[iPtr++] = a;
        indices[iPtr++] = b;
        indices[iPtr++] = c;
        indices[iPtr++] = b;
        indices[iPtr++] = d;
        indices[iPtr++] = c;
      }
    }
  }

  // Secondary whisper cross-weave silk filaments
  for (let k = 0; k < crossCount; k++) {
    const u = k / crossCount;
    const baseVertex = vPtr;
    for (let s = 0; s <= segsV; s++) {
      const v = s / segsV;

      params[vPtr * 4] = u;
      params[vPtr * 4 + 1] = v;
      params[vPtr * 4 + 2] = -1.0;
      params[vPtr * 4 + 3] = 1.0;
      vPtr++;

      params[vPtr * 4] = u;
      params[vPtr * 4 + 1] = v;
      params[vPtr * 4 + 2] = 1.0;
      params[vPtr * 4 + 3] = 1.0;
      vPtr++;

      if (s < segsV) {
        const a = baseVertex + s * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices[iPtr++] = a;
        indices[iPtr++] = b;
        indices[iPtr++] = c;
        indices[iPtr++] = b;
        indices[iPtr++] = d;
        indices[iPtr++] = c;
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aParam', new THREE.BufferAttribute(params, 4));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  // Large static bounding sphere so GPU-morphed ribbons are never frustum-culled
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 8.0);
  return geometry;
}

const VERTEX_SHADER = /* glsl */ `
  #define PI 3.14159265359
  #define PI2 6.28318530718
  #define MAX_MOLDS 8

  attribute vec4 aParam;

  uniform float uTime;
  uniform float uMorph;
  uniform float uHarmA;
  uniform float uHarmB;
  uniform float uTwist;
  uniform vec2 uResolution;
  uniform float uFocusZ;
  uniform float uReflect;
  uniform float uFloorY;
  uniform vec3 uHoverPos;
  uniform float uHoverStrength;
  uniform vec3 uPinchPos;
  uniform float uPinchStrength;
  uniform vec3 uPulsePos;
  uniform float uPulseAge;
  uniform float uPulseAmp;
  uniform vec4 uMoldPos[MAX_MOLDS];
  uniform vec4 uMoldDir[MAX_MOLDS];

  varying float vCaustic;
  varying float vLayer;
  varying float vAcross;
  varying float vBlur;
  varying float vDepthFade;
  varying float vEdgeFade;
  varying float vReflectFade;

  // Form 0: Monumental Multi-Crest Draped Silk Veil
  vec3 evalVeil(vec2 uv, float t) {
    float u = uv.x;
    float v = uv.y;
    float uC = u - 0.5;
    float vC = v - 0.5;

    float x = uC * 5.25;
    float y = vC * 2.05;

    // Three graceful billowing architectural S-crests with counter-phase translucent folds
    float envX = sin(u * PI);
    float primaryWave = sin(u * PI * 3.15 + vC * 2.1 - t * 0.44) * 0.44;
    float counterWave = cos(u * PI * (uHarmA * 0.65 + 2.2) - vC * 3.4 + t * 0.34) * 0.24;
    float rippleWave = sin(u * PI * 5.2 + v * PI * 2.4 - t * 0.52) * 0.11 * envX;

    // Subtle drape lift across horizontal wings + gentle ribbon twist so seams cross cleanly
    float wingLift = sin(u * PI * 2.0 - 0.4) * 0.26 * (0.45 + 0.55 * v);
    float twistZ = sin(u * PI * 2.6 + vC * 2.8 + t * 0.26) * 0.72;
    float backFold = cos(u * PI * 4.2 - vC * 2.2 - t * 0.30) * 0.34;

    x += sin(v * PI * 2.0 + u * 3.2 + t * 0.22) * 0.14;
    y += primaryWave + counterWave * 0.65 + wingLift + rippleWave;
    float z = twistZ + backFold + counterWave * 0.85;
    return vec3(x, y, z);
  }

  // Form 1: Caustic Silk Breathing Orb
  vec3 evalOrb(vec2 uv, float t) {
    float theta = uv.x * PI2;
    float phi = mix(0.055 * PI, 0.945 * PI, uv.y);

    float sPhi = sin(phi);
    vec3 dir = vec3(sPhi * cos(theta), cos(phi), sPhi * sin(theta));

    float m1 = sin(theta * uHarmA + phi * 3.5 - t * 0.58) * 0.19;
    float m2 = cos(theta * (uHarmA + 2.0) - phi * 4.5 + t * 0.44) * 0.125;
    float m3 = sin(phi * 6.5 + theta * 2.0 - t * 0.36) * 0.085;
    float r = 1.44 + (m1 + m2 + m3) * sPhi;
    return dir * r;
  }

  // Form 2: Twisted Mobius Torus Loop
  vec3 evalLoop(vec2 uv, float t) {
    float theta = uv.x * PI2;
    float phi = uv.y * PI2;

    float twist = theta * uTwist + t * 0.18;
    float lx = cos(phi) * 0.62;
    float ly = sin(phi) * 0.26;
    float ct = cos(twist);
    float st = sin(twist);
    float rx = lx * ct - ly * st;
    float ry = lx * st + ly * ct;

    float majorR = 1.24 + 0.08 * sin(theta * 3.0 - phi * 2.0 + t * 0.45);
    float px = (majorR + rx) * cos(theta);
    float py = ry * 1.18 + 0.12 * sin(theta * 2.0 + t * 0.3);
    float pz = (majorR + rx) * sin(theta);

    float tilt = 0.62;
    float cTilt = cos(tilt);
    float sTilt = sin(tilt);
    return vec3(px, py * cTilt - pz * sTilt, py * sTilt + pz * cTilt);
  }

  // Form 3: Spiraling Acoustic Vortex Vessel
  vec3 evalVessel(vec2 uv, float t) {
    float theta = uv.x * PI2;
    float yn = (uv.y - 0.5) * 2.0;

    float rBase = 0.28 + 1.15 * pow(abs(yn), 1.38);
    float spiral =
      0.27 * sin(theta * 3.0 + yn * 8.2 - t * 0.62) +
      0.13 * cos(theta * 5.0 - yn * 5.0 + t * 0.38);
    float r = rBase * (1.0 + spiral);
    float y = yn * 1.42 + 0.09 * sin(theta * 2.0 + yn * 5.0 - t * 0.45);
    return vec3(r * cos(theta), y, r * sin(theta));
  }

  vec3 sampleForm(int idx, vec2 uv, float t) {
    if (idx == 0) return evalVeil(uv, t);
    if (idx == 1) return evalOrb(uv, t);
    if (idx == 2) return evalLoop(uv, t);
    return evalVessel(uv, t);
  }

  vec3 evalSculpture(vec2 uv, float t, out float localStress) {
    float m = clamp(uMorph, 0.0, 2.9999);
    int i0 = int(floor(m));
    int i1 = min(3, i0 + 1);
    float frac = m - float(i0);

    vec3 p0 = sampleForm(i0, uv, t);
    vec3 p1 = sampleForm(i1, uv, t);

    float waveDelay = (sin(uv.x * PI) * 0.34 + uv.y * 0.66) * 0.34;
    float localT = smoothstep(0.0, 1.0, clamp(frac * 1.34 - waveDelay, 0.0, 1.0));
    vec3 p = mix(p0, p1, localT);

    float mid = sin(localT * PI);
    vec3 radial = normalize(p + vec3(0.0001));
    p += radial * (mid * 0.14) + vec3(-p.z, 0.0, p.x) * (mid * 0.16);
    localStress = mid * 0.38;

    for (int i = 0; i < MAX_MOLDS; i++) {
      float strength = uMoldPos[i].w;
      if (abs(strength) > 0.002) {
        vec3 delta = p - uMoldPos[i].xyz;
        float distSq = dot(delta, delta);
        float w = exp(-distSq / 0.42) * strength;
        p += uMoldDir[i].xyz * w;
        localStress += abs(w) * 1.15;
      }
    }

    if (uHoverStrength > 0.005) {
      vec3 hd = p - uHoverPos;
      float hDistSq = dot(hd, hd);
      float hw = exp(-hDistSq / 0.38) * uHoverStrength;
      p += normalize(hd + vec3(0.0001)) * hw * 0.18;
      localStress += hw * 0.42;
    }

    if (uPinchStrength > 0.005) {
      vec3 pd = uPinchPos - p;
      float pDistSq = dot(pd, pd);
      float pw = exp(-pDistSq / 0.52) * uPinchStrength;
      p += pd * (pw * 0.56);
      localStress += pw * 1.35;
    }

    if (uPulseAmp > 0.005) {
      vec3 rVec = p - uPulsePos;
      float rDist = length(rVec);
      float front = uPulseAge * 2.85;
      float band = exp(-pow((rDist - front) / 0.34, 2.0));
      float wave = sin((rDist - front) * 16.0) * band * uPulseAmp;
      p += normalize(rVec + vec3(0.0001)) * (wave * 0.16);
      localStress += abs(wave) * 0.95;
    }

    return p;
  }

  void main() {
    vec2 uv = aParam.xy;
    float side = aParam.z;
    vLayer = aParam.w;
    vAcross = side;

    float stress = 0.0;
    vec3 pos = evalSculpture(uv, uTime, stress);

    float eps = 0.0045;
    float dummy = 0.0;
    vec3 pU = evalSculpture(vec2(uv.x + eps, uv.y), uTime, dummy);
    vec3 pV = evalSculpture(vec2(uv.x, min(0.999, uv.y + eps)), uTime, dummy);
    vec3 localNormal = normalize(cross(pU - pos, pV - pos) + vec3(0.00001));
    vec3 localTangent = vLayer > 0.5 ? (pV - pos) : (pU - pos);

    vec4 worldPos = modelMatrix * vec4(pos, 1.0);
    vec3 worldNormal = normalize(mat3(modelMatrix) * localNormal);
    vec3 viewDir = normalize(cameraPosition - worldPos.xyz);

    // Grazing caustic + directional ridge highlight + fold compression
    float ndotv = abs(dot(worldNormal, viewDir));
    float graze = pow(1.0 - ndotv, 1.65);

    vec3 keyLight = normalize(vec3(-0.42, 0.64, 0.64));
    vec3 halfVec = normalize(keyLight + viewDir);
    float ridgeSpec = pow(abs(dot(worldNormal, halfVec)), 5.5) * 0.58;

    float stretchV = length(pV - pos) / eps;
    float foldCompress = clamp(1.18 - stretchV * 0.24, 0.0, 1.0);

    vCaustic = clamp(0.14 + graze * 0.80 + ridgeSpec + foldCompress * 0.30 + stress * 0.55, 0.0, 1.0);

    vec4 mvPos = viewMatrix * worldPos;
    vDepthFade = smoothstep(-8.2, -2.5, mvPos.z);

    // Camera depth-of-field bokeh blur: sharp in focal plane, soft mist on distant back threads
    float distFromFocus = abs((-mvPos.z) - uFocusZ);
    float dofBlur = clamp((distFromFocus - 0.55) * 0.42, 0.0, 1.0);
    vBlur = uReflect > 0.5 ? 1.0 : dofBlur;

    // Reflection pass attenuation: smoothly dissolves downward into darkroom floor
    if (uReflect > 0.5) {
      float belowFloor = max(0.0, uFloorY - worldPos.y);
      vReflectFade = exp(-belowFloor * 1.15) * 0.28;
    } else {
      vReflectFade = 1.0;
    }

    // Feather open Veil borders gracefully
    float veilAmount = 1.0 - smoothstep(0.0, 0.65, uMorph);
    float edgeU = smoothstep(0.0, 0.055, uv.x) * smoothstep(1.0, 0.945, uv.x);
    float edgeV = smoothstep(0.0, 0.055, uv.y) * smoothstep(1.0, 0.945, uv.y);
    vEdgeFade = mix(1.0, edgeU * edgeV, veilAmount);

    // Screen-space variable-width ribbon extrusion
    vec4 clip0 = projectionMatrix * mvPos;
    vec4 worldNext = modelMatrix * vec4(pos + localTangent, 1.0);
    vec4 clip1 = projectionMatrix * (viewMatrix * worldNext);

    vec2 ndc0 = clip0.xy / max(abs(clip0.w), 0.0001);
    vec2 ndc1 = clip1.xy / max(abs(clip1.w), 0.0001);
    vec2 screenDelta = (ndc1 - ndc0) * uResolution;
    float deltaLen = length(screenDelta);
    vec2 screenDir = deltaLen > 0.0001 ? screenDelta / deltaLen : vec2(1.0, 0.0);
    vec2 screenPerp = vec2(-screenDir.y, screenDir.x);

    float layerW = vLayer > 0.5 ? 0.66 : 1.0;
    float baseHalfPx = mix(0.64, 1.32, pow(vCaustic, 1.3)) * layerW;
    float halfPx = baseHalfPx * (1.0 + vBlur * 1.15) * (uReflect > 0.5 ? 1.85 : 1.0);

    vec2 ndcOffset = (screenPerp * side * halfPx * 2.0) / max(uResolution, vec2(1.0));
    clip0.xy += ndcOffset * clip0.w;

    gl_Position = clip0;
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  uniform float uIsLight;
  uniform vec3 uCrest;
  uniform vec3 uPrimary;
  uniform vec3 uSecondary;
  uniform vec3 uTrough;
  uniform float uInteractGlow;
  uniform float uIntro;

  varying float vCaustic;
  varying float vLayer;
  varying float vAcross;
  varying float vBlur;
  varying float vDepthFade;
  varying float vEdgeFade;
  varying float vReflectFade;

  void main() {
    float c = clamp(vCaustic, 0.0, 1.0);
    float layerScale = vLayer > 0.5 ? 0.28 : 1.0;

    // Razor-sharp Gaussian optical fiber profile with gentle DoF softening on back-side threads
    float sharpness = mix(4.2, 1.45, vBlur);
    float fiber = exp(-vAcross * vAcross * sharpness);
    float dofEnergy = 1.0 / (1.0 + vBlur * 1.1);

    vec3 ink;
    float baseAlpha;
    if (uIsLight < 0.5) {
      // Crisp monochrome optical threads at rest; HDR radiance awakens smoothly when interacting
      ink = c < 0.54
        ? mix(uSecondary, uPrimary, c / 0.54)
        : mix(uPrimary, uCrest, (c - 0.54) / 0.46);
      float hdrBoost = 1.0 + uInteractGlow * pow(c, 2.0) * 1.15;
      ink *= hdrBoost;
      baseAlpha = mix(0.20, 0.68, pow(c, 1.25));
    } else {
      // Archival cotton-rag ink stacking
      ink = c < 0.45
        ? mix(uSecondary, uPrimary, c / 0.45)
        : mix(uPrimary, uCrest, (c - 0.45) / 0.55);
      baseAlpha = mix(0.20, 0.86, pow(c, 1.15));
    }

    float alpha =
      fiber *
      dofEnergy *
      baseAlpha *
      layerScale *
      (0.45 + 0.55 * vDepthFade) *
      vEdgeFade *
      vReflectFade *
      clamp(uIntro, 0.0, 1.0);

    if (alpha < 0.003) discard;

    gl_FragColor = vec4(ink, clamp(alpha, 0.0, 1.0));
  }
`;

export function createPhaseRibbonMaterial(isReflection = false): {
  material: THREE.ShaderMaterial;
  uniforms: PhaseThreadUniforms;
  syncTheme: (isLight: boolean) => { groundCss: string; ground: THREE.Color };
} {
  const initial = readPhasePaletteColors();
  const isLightInit = document.documentElement.dataset.theme !== 'dark';

  const moldPos: THREE.Vector4[] = [];
  const moldDir: THREE.Vector4[] = [];
  for (let i = 0; i < MAX_MOLD_NODES; i++) {
    moldPos.push(new THREE.Vector4(0, 0, 0, 0));
    moldDir.push(new THREE.Vector4(0, 0, 0, 0));
  }

  const uniforms: PhaseThreadUniforms = {
    uTime: { value: 0 },
    uMorph: { value: 0.0 },
    uIsLight: { value: isLightInit ? 1 : 0 },
    uHarmA: { value: 3.0 },
    uHarmB: { value: 2.0 },
    uTwist: { value: 1.5 },
    uResolution: { value: new THREE.Vector2(1440, 900) },
    uFocusZ: { value: 6.2 },
    uReflect: { value: isReflection ? 1.0 : 0.0 },
    uFloorY: { value: -1.96 },
    uCrest: { value: initial.crest },
    uPrimary: { value: initial.primary },
    uSecondary: { value: initial.secondary },
    uTrough: { value: initial.trough },
    uHoverPos: { value: new THREE.Vector3(0, 0, 0) },
    uHoverStrength: { value: 0 },
    uPinchPos: { value: new THREE.Vector3(0, 0, 0) },
    uPinchStrength: { value: 0 },
    uPulsePos: { value: new THREE.Vector3(0, 0, 0) },
    uPulseAge: { value: 10 },
    uPulseAmp: { value: 0 },
    uMoldPos: { value: moldPos },
    uMoldDir: { value: moldDir },
    uInteractGlow: { value: 0 },
    uIntro: { value: 1 },
  };

  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: isLightInit ? THREE.NormalBlending : THREE.AdditiveBlending,
  });

  const syncTheme = (isLight: boolean) => {
    const c = readPhasePaletteColors();
    uniforms.uIsLight.value = isLight ? 1 : 0;
    uniforms.uCrest.value.copy(c.crest);
    uniforms.uPrimary.value.copy(c.primary);
    uniforms.uSecondary.value.copy(c.secondary);
    uniforms.uTrough.value.copy(c.trough);
    material.blending = isLight ? THREE.NormalBlending : THREE.AdditiveBlending;
    material.needsUpdate = true;
    return { groundCss: c.groundCss, ground: c.ground };
  };

  return { material, uniforms, syncTheme };
}

/**
 * Whisper-subtle darkroom exhibition floor plane / lightroom ambient shadow plane
 * that grounds the floating optical sculpture in real physical space.
 */
export function createGalleryFloorMaterial(): {
  material: THREE.ShaderMaterial;
  syncTheme: (isLight: boolean) => void;
} {
  const initial = readPhasePaletteColors();
  const isLightInit = document.documentElement.dataset.theme !== 'dark';

  const uniforms = {
    uIsLight: { value: isLightInit ? 1 : 0 },
    uGround: { value: initial.ground },
    uAccent: { value: initial.secondary },
    uInk: { value: initial.trough },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uIsLight;
      uniform vec3 uGround;
      uniform vec3 uAccent;
      uniform vec3 uInk;
      varying vec2 vUv;

      float hash12(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }

      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r2 = dot(p, p);
        float pool = exp(-r2 * 2.6);
        float grain = (hash12(gl_FragCoord.xy) - 0.5) * 0.015;

        if (uIsLight < 0.5) {
          // Subtle matte-polished darkroom concrete spotlight pool
          vec3 col = mix(uGround, uAccent, pool * 0.085) + grain * pool;
          float alpha = smoothstep(1.0, 0.15, sqrt(r2)) * 0.85;
          gl_FragColor = vec4(max(col, 0.0), alpha);
        } else {
          // Whisper-soft diffused floor shadow under the floating carbon sculpture
          float shadow = exp(-r2 * 3.8) * 0.11;
          gl_FragColor = vec4(uInk, shadow);
        }
      }
    `,
  });

  const syncTheme = (isLight: boolean) => {
    const c = readPhasePaletteColors();
    uniforms.uIsLight.value = isLight ? 1 : 0;
    uniforms.uGround.value.copy(c.ground);
    uniforms.uAccent.value.copy(c.secondary);
    uniforms.uInk.value.copy(c.trough);
  };

  return { material, syncTheme };
}

/** Subtle post-processing darkroom film grain & architectural vignette shader */
export const FILMIC_GRAIN_SHADER = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uIsLight: { value: 0 },
    uTime: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    precision highp float;
    uniform sampler2D tDiffuse;
    uniform float uIsLight;
    uniform float uTime;
    varying vec2 vUv;

    float hash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    void main() {
      vec4 tex = texture2D(tDiffuse, vUv);
      vec2 centered = vUv - 0.5;
      float vig = 1.0 - dot(centered, centered) * (uIsLight < 0.5 ? 0.34 : 0.12);
      float grain = (hash12(gl_FragCoord.xy + fract(uTime * 0.13) * 100.0) - 0.5) * (uIsLight < 0.5 ? 0.018 : 0.014);
      vec3 col = tex.rgb * clamp(vig, 0.72, 1.0) + grain;
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), tex.a);
    }
  `,
};
