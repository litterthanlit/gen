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
  uPointerRay: THREE.IUniform<THREE.Vector3>;
  uHoverPos: THREE.IUniform<THREE.Vector3>;
  uHoverStrength: THREE.IUniform<number>;
  uPinchPos: THREE.IUniform<THREE.Vector3>;
  uPinchStrength: THREE.IUniform<number>;
  uPulsePos: THREE.IUniform<THREE.Vector3>;
  uPulseRay: THREE.IUniform<THREE.Vector3>;
  uPulseAge: THREE.IUniform<number>;
  uPulseAmp: THREE.IUniform<number>;
  uMoldPos: THREE.IUniform<THREE.Vector4[]>;
  uMoldDir: THREE.IUniform<THREE.Vector4[]>;
  uMoldRay: THREE.IUniform<THREE.Vector3[]>;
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
 * Builds a single ultra-dense family of camera-facing variable-width optical silk ribbons.
 * Zero perpendicular cross-hatch grid lines: every moire and caustic emerges organically
 * from 3D curvature and translucent front/back thread overlap.
 * Every vertex stores aParam = (u, v, side [-1|+1], 0).
 */
export function buildOpticalRibbonGeometry(
  threadCount = 224,
  segsU = 188,
): THREE.BufferGeometry {
  const vertsPerRibbon = (segsU + 1) * 2;
  const totalVerts = threadCount * vertsPerRibbon;
  const totalIndices = threadCount * segsU * 6;

  const positions = new Float32Array(totalVerts * 3);
  const params = new Float32Array(totalVerts * 4);
  const indices = new Uint32Array(totalIndices);

  let vPtr = 0;
  let iPtr = 0;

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
  uniform vec3 uPointerRay;
  uniform vec3 uHoverPos;
  uniform float uHoverStrength;
  uniform vec3 uPinchPos;
  uniform float uPinchStrength;
  uniform vec3 uPulsePos;
  uniform vec3 uPulseRay;
  uniform float uPulseAge;
  uniform float uPulseAmp;
  uniform vec4 uMoldPos[MAX_MOLDS];
  uniform vec4 uMoldDir[MAX_MOLDS];
  uniform vec3 uMoldRay[MAX_MOLDS];

  varying float vCaustic;
  varying float vAcross;
  varying float vBlur;
  varying float vDepthFade;
  varying float vEdgeFade;
  varying float vReflectFade;

  // Seamless 3D Simplex Noise (Ashima / Gustavson) for organic non-periodic flow folds
  vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
  vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
  vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
  vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

  float snoise(vec3 v) {
    const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
    const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
    vec3 i  = floor(v + dot(v, C.yyy));
    vec3 x0 = v - i + dot(i, C.xxx);
    vec3 g = step(x0.yzx, x0.xyz);
    vec3 l = 1.0 - g;
    vec3 i1 = min(g.xyz, l.zxy);
    vec3 i2 = max(g.xyz, l.zxy);
    vec3 x1 = x0 - i1 + C.xxx;
    vec3 x2 = x0 - i2 + C.yyy;
    vec3 x3 = x0 - D.yyy;
    i = mod289(i);
    vec4 p = permute(permute(permute(
              i.z + vec4(0.0, i1.z, i2.z, 1.0))
            + i.y + vec4(0.0, i1.y, i2.y, 1.0))
            + i.x + vec4(0.0, i1.x, i2.x, 1.0));
    float n_ = 0.142857142857;
    vec3 ns = n_ * D.wyz - D.xzx;
    vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
    vec4 x_ = floor(j * ns.z);
    vec4 y_ = floor(j - 7.0 * x_);
    vec4 x = x_ * ns.x + ns.yyyy;
    vec4 y = y_ * ns.x + ns.yyyy;
    vec4 h = 1.0 - abs(x) - abs(y);
    vec4 b0 = vec4(x.xy, y.xy);
    vec4 b1 = vec4(x.zw, y.zw);
    vec4 s0 = floor(b0) * 2.0 + 1.0;
    vec4 s1 = floor(b1) * 2.0 + 1.0;
    vec4 sh = -step(h, vec4(0.0));
    vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
    vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
    vec3 p0 = vec3(a0.xy, h.x);
    vec3 p1 = vec3(a0.zw, h.y);
    vec3 p2 = vec3(a1.xy, h.z);
    vec3 p3 = vec3(a1.zw, h.w);
    vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
    p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
    vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
    m = m * m;
    return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
  }

  // Form 0: Monumental Draped Silk Veil (organic wind-blown folds + vanishing edges)
  vec3 evalVeil(vec2 uv, float t) {
    float u = uv.x;
    float v = uv.y;
    float uC = u - 0.5;
    float vC = v - 0.5;

    float x = uC * 5.25;
    float y = vC * 2.05;

    float windA = snoise(vec3(u * 2.1 - t * 0.12, v * 1.4, uHarmA * 0.37));
    float windB = snoise(vec3(u * 3.4 + windA * 0.45, v * 2.2 + t * 0.09, uHarmB * 0.41));

    float primaryWave = sin(u * PI * 2.9 + vC * 1.9 - t * 0.36 + windA * 0.9) * 0.42;
    float wingLift = sin(u * PI * 2.0 - 0.35) * 0.24 * (0.45 + 0.55 * v);
    float twistZ = sin(u * PI * 2.4 + vC * 2.6 + t * 0.24) * 0.68;

    x += windA * 0.22;
    y += primaryWave + wingLift + windB * 0.24;
    float z = twistZ + windA * 0.56 + windB * 0.28;
    return vec3(x, y, z);
  }

  // Form 1: Closed Organic Breathing Orb (zero pole holes, diagonal silk sweep, 3D Simplex folds)
  vec3 evalOrb(vec2 uv, float t) {
    float theta = uv.x * PI2;
    // Closed cleanly from pole to pole (no hole cutouts)
    float phi = mix(0.008 * PI, 0.992 * PI, uv.y);

    float sPhi = sin(phi);
    vec3 dir = vec3(sPhi * cos(theta), cos(phi), sPhi * sin(theta));

    // Rotate base sphere so parallel silk threads sweep diagonally across the face
    float cR = cos(0.74);
    float sR = sin(0.74);
    vec3 tilted = vec3(dir.x * cR - dir.y * sR, dir.x * sR + dir.y * cR, dir.z);
    float cY = cos(0.42);
    float sY = sin(0.42);
    vec3 sDir = vec3(tilted.x * cY + tilted.z * sY, tilted.y, -tilted.x * sY + tilted.z * cY);

    // Seamless domain-warped 3D Simplex flow folds (zero repetitive sine patterns)
    vec3 seedOff = vec3(uHarmA * 1.37, uHarmB * 0.91, 0.0);
    float n1 = snoise(sDir * 1.48 + seedOff + vec3(t * 0.11, -t * 0.08, t * 0.06));
    float n2 = snoise(sDir * 2.65 + vec3(n1 * 0.85, -n1 * 0.55, 0.0) - seedOff * 0.5 + vec3(-t * 0.09, t * 0.07, 0.0));
    float diagRidge = sin(dot(sDir, normalize(vec3(0.72, 0.55, 0.42))) * 6.8 + n1 * 2.4 - t * 0.28) * 0.065;

    float r = 1.44 + n1 * 0.24 + n2 * 0.11 + diagRidge;
    return sDir * r;
  }

  // Form 2: Organic Wind-Blown Continuous Silk Ribbon Loop (seamless periodic twist, zero wireframe torus)
  vec3 evalLoop(vec2 uv, float t) {
    float theta = uv.x * PI2;
    float vC = uv.y - 0.5;

    // Seamless low-frequency closed path in 3D Simplex space for long, sweeping silk curves
    vec3 loopSample = vec3(cos(theta), sin(theta), 0.35);
    float nRad = snoise(loopSample * 0.72 + vec3(t * 0.08, uHarmA * 0.6, 0.0));
    float nLift = snoise(loopSample * 0.82 + vec3(-t * 0.07, 2.7, uHarmB * 0.5));
    float nTwist = snoise(loopSample * 0.68 + vec3(4.1, t * 0.06, 0.0));

    float majorX = (1.76 + nRad * 0.26) * cos(theta);
    float majorZ = (1.16 + nRad * 0.22) * sin(theta);
    float majorY = nLift * 0.36 + sin(theta - t * 0.18 + uHarmA * 0.4) * 0.20;

    // Strictly integer full twist (1.0 * theta) so every strand closes with zero seam at theta = 0 / 2PI
    float twist = theta + nTwist * 0.62 + uHarmB * 0.35 + t * 0.14;
    float ribbonW = 1.14 + 0.18 * sin(theta + nRad * 1.3);
    float off = vC * ribbonW;

    vec3 radialOut = normalize(vec3(cos(theta), 0.0, sin(theta)));
    vec3 upAxis = vec3(0.0, 1.0, 0.0);
    vec3 crossVec = radialOut * cos(twist) + upAxis * sin(twist);
    vec3 billowVec = -radialOut * sin(twist) + upAxis * cos(twist);
    float cup = cos(vC * PI) * 0.22;

    vec3 p = vec3(majorX, majorY, majorZ) + crossVec * off + billowVec * cup;
    // Graceful forward tilt so the open negative-space eye breathes toward the viewer
    float tilt = 0.68;
    float cT = cos(tilt);
    float sT = sin(tilt);
    return vec3(p.x, p.y * cT - p.z * sT, p.y * sT + p.z * cT);
  }

  // Form 3: Dissolving Vertical Smoke-Silk Vessel (vanishing top & bottom mouths + 3D wind eddies)
  vec3 evalVessel(vec2 uv, float t) {
    float theta = uv.x * PI2;
    float yn = (uv.y - 0.5) * 2.0;

    // Graceful pinched hourglass waist flaring softly outward as it dissolves into darkness
    float rBase = 0.40 + 0.84 * pow(abs(yn), 1.42);
    vec3 q = vec3(cos(theta), yn * 1.15, sin(theta));

    float eddy1 = snoise(q * 1.25 + vec3(t * 0.09, -t * 0.12, uHarmA * 0.5));
    float eddy2 = snoise(q * 2.35 + vec3(eddy1 * 0.65, t * 0.10, uHarmB * 0.4));

    // Broad sculptural diagonal pinch across the waist (clean, asymmetric, zero spiky spirals)
    float waistPinch = sin(theta * 2.0 + yn * 2.9 - t * 0.30 + eddy1 * 1.1) * exp(-yn * yn * 2.1) * 0.26;
    float r = max(0.18, rBase + eddy1 * 0.28 + eddy2 * 0.11 + waistPinch);

    float swayX = snoise(vec3(0.0, yn * 1.2, t * 0.08 + 1.7)) * 0.26;
    float swayZ = snoise(vec3(3.1, yn * 1.2, t * 0.08)) * 0.22;
    float y = yn * 1.72 + eddy1 * 0.14;
    return vec3(r * cos(theta) + swayX, y, r * sin(theta) + swayZ);
  }

  vec3 sampleForm(int idx, vec2 uv, float t) {
    if (idx == 0) return evalVeil(uv, t);
    if (idx == 1) return evalOrb(uv, t);
    if (idx == 2) return evalLoop(uv, t);
    return evalVessel(uv, t);
  }

  // Offset from a touch measured across its line of sight. The silk is translucent and folds
  // over itself, so no single depth is "the" touched surface: every layer under the pointer is.
  vec3 acrossRay(vec3 p, vec3 origin, vec3 ray) {
    vec3 d = p - origin;
    return d - ray * dot(d, ray);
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
    p += radial * (mid * 0.12) + vec3(-p.z, 0.0, p.x) * (mid * 0.14);
    localStress = mid * 0.35;

    for (int i = 0; i < MAX_MOLDS; i++) {
      float strength = uMoldPos[i].w;
      if (abs(strength) > 0.002) {
        vec3 delta = acrossRay(p, uMoldPos[i].xyz, uMoldRay[i]);
        float distSq = dot(delta, delta);
        float w = exp(-distSq / 0.42) * strength;
        p += uMoldDir[i].xyz * w;
        localStress += abs(w) * 1.15;
      }
    }

    if (uHoverStrength > 0.005) {
      vec3 hd = acrossRay(p, uHoverPos, uPointerRay);
      float hDistSq = dot(hd, hd);
      float hw = exp(-hDistSq / 0.38) * uHoverStrength;
      p += hd * hw * 0.45;
      localStress += hw * 0.38;
    }

    if (uPinchStrength > 0.005) {
      vec3 pd = -acrossRay(p, uPinchPos, uPointerRay);
      float pDistSq = dot(pd, pd);
      float pw = exp(-pDistSq / 0.52) * uPinchStrength;
      p += pd * (pw * 0.46);
      localStress += pw * 0.6;
    }

    if (uPulseAmp > 0.005) {
      vec3 rVec = acrossRay(p, uPulsePos, uPulseRay);
      float rDist = length(rVec);
      float front = uPulseAge * 2.85;
      float band = exp(-pow((rDist - front) / 0.34, 2.0));
      float wave = sin((rDist - front) * 16.0) * band * uPulseAmp;
      p += normalize(rVec + vec3(0.0001)) * (wave * 0.09);
      localStress += abs(wave) * 0.5;
    }

    return p;
  }

  void main() {
    vec2 uv = aParam.xy;
    float side = aParam.z;
    vAcross = side;

    float stress = 0.0;
    vec3 pos = evalSculpture(uv, uTime, stress);

    float eps = 0.0045;
    float dummy = 0.0;
    vec3 pU = evalSculpture(vec2(uv.x + eps, uv.y), uTime, dummy);
    vec3 pV = evalSculpture(vec2(uv.x, min(0.999, uv.y + eps)), uTime, dummy);
    vec3 localNormal = normalize(cross(pU - pos, pV - pos) + vec3(0.00001));
    vec3 localTangent = pU - pos;

    vec4 worldPos = modelMatrix * vec4(pos, 1.0);
    vec3 worldNormal = normalize(mat3(modelMatrix) * localNormal);
    vec3 viewDir = normalize(cameraPosition - worldPos.xyz);

    // Grazing optical caustic + directional silk ridge highlight
    float ndotv = abs(dot(worldNormal, viewDir));
    float graze = pow(1.0 - ndotv, 1.75);

    vec3 keyLight = normalize(vec3(-0.42, 0.62, 0.66));
    vec3 halfVec = normalize(keyLight + viewDir);
    float ridgeSpec = pow(abs(dot(worldNormal, halfVec)), 6.0) * 0.48;

    float stretchV = length(pV - pos) / eps;
    float foldCompress = clamp(1.16 - stretchV * 0.24, 0.0, 1.0);

    vCaustic = clamp(0.12 + graze * 0.80 + ridgeSpec + foldCompress * 0.28 + stress * 0.55, 0.0, 1.0);

    vec4 mvPos = viewMatrix * worldPos;
    vDepthFade = smoothstep(-8.4, -2.5, mvPos.z);

    // Camera depth-of-field bokeh softening for distant back-side silk threads
    float distFromFocus = abs((-mvPos.z) - uFocusZ);
    float dofBlur = clamp((distFromFocus - 0.55) * 0.42, 0.0, 1.0);
    vBlur = uReflect > 0.5 ? 1.0 : dofBlur;

    if (uReflect > 0.5) {
      float belowFloor = max(0.0, uFloorY - worldPos.y);
      vReflectFade = exp(-belowFloor * 1.15) * 0.26;
    } else {
      vReflectFade = 1.0;
    }

    // Per-form vanishing edge dissolution (nothing feels hard cut-off):
    // - Veil (0): soft fade on all four boundaries
    // - Orb (1): closed volume with whisper-soft pole taper
    // - Loop (2): soft vanishing ribbon fringes along v
    // - Vessel (3): generous smoke-like fade dissolving top & bottom mouths completely into darkness
    float wVeil = 1.0 - smoothstep(0.0, 0.85, uMorph);
    float wOrb = (1.0 - abs(clamp(uMorph, 0.0, 2.0) - 1.0));
    float wLoop = (1.0 - abs(clamp(uMorph, 1.0, 3.0) - 2.0));
    float wVessel = smoothstep(2.15, 3.0, uMorph);

    float fadeVeil =
      smoothstep(0.0, 0.11, uv.x) * smoothstep(1.0, 0.89, uv.x) *
      smoothstep(0.0, 0.09, uv.y) * smoothstep(1.0, 0.91, uv.y);
    float fadeOrb = smoothstep(0.0, 0.04, uv.y) * smoothstep(1.0, 0.96, uv.y);
    float fadeLoop = smoothstep(0.0, 0.18, uv.y) * smoothstep(1.0, 0.82, uv.y);
    float fadeVessel = smoothstep(0.0, 0.25, uv.y) * smoothstep(1.0, 0.75, uv.y);

    float totalW = max(0.001, wVeil + wOrb + wLoop + wVessel);
    vEdgeFade = (fadeVeil * wVeil + fadeOrb * wOrb + fadeLoop * wLoop + fadeVessel * wVessel) / totalW;

    // Screen-space variable-width optical ribbon extrusion
    vec4 clip0 = projectionMatrix * mvPos;
    vec4 worldNext = modelMatrix * vec4(pos + localTangent, 1.0);
    vec4 clip1 = projectionMatrix * (viewMatrix * worldNext);

    vec2 ndc0 = clip0.xy / max(abs(clip0.w), 0.0001);
    vec2 ndc1 = clip1.xy / max(abs(clip1.w), 0.0001);
    vec2 screenDelta = (ndc1 - ndc0) * uResolution;
    float deltaLen = length(screenDelta);
    vec2 screenDir = deltaLen > 0.0001 ? screenDelta / deltaLen : vec2(1.0, 0.0);
    vec2 screenPerp = vec2(-screenDir.y, screenDir.x);

    float baseHalfPx = mix(0.56, 1.24, pow(vCaustic, 1.32));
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
  varying float vAcross;
  varying float vBlur;
  varying float vDepthFade;
  varying float vEdgeFade;
  varying float vReflectFade;

  void main() {
    float c = clamp(vCaustic, 0.0, 1.0);

    // Razor-sharp Gaussian optical fiber profile with true DoF bokeh softening
    float sharpness = mix(4.4, 1.45, vBlur);
    float fiber = exp(-vAcross * vAcross * sharpness);
    float dofEnergy = 1.0 / (1.0 + vBlur * 1.12);

    vec3 ink;
    float baseAlpha;
    if (uIsLight < 0.5) {
      // Crisp monochrome optical threads at rest; HDR bloom radiance awakens only on interaction
      ink = c < 0.54
        ? mix(uSecondary, uPrimary, c / 0.54)
        : mix(uPrimary, uCrest, (c - 0.54) / 0.46);
      float hdrBoost = 1.0 + uInteractGlow * pow(c, 2.0) * 1.15;
      ink *= hdrBoost;
      baseAlpha = mix(0.16, 0.64, pow(c, 1.28));
    } else {
      // Archival cotton-rag ink stacking
      ink = c < 0.45
        ? mix(uSecondary, uPrimary, c / 0.45)
        : mix(uPrimary, uCrest, (c - 0.45) / 0.55);
      baseAlpha = mix(0.18, 0.84, pow(c, 1.18));
    }

    float alpha =
      fiber *
      dofEnergy *
      baseAlpha *
      (0.42 + 0.58 * vDepthFade) *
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
  const moldRay: THREE.Vector3[] = [];
  for (let i = 0; i < MAX_MOLD_NODES; i++) {
    moldPos.push(new THREE.Vector4(0, 0, 0, 0));
    moldDir.push(new THREE.Vector4(0, 0, 0, 0));
    moldRay.push(new THREE.Vector3(0, 0, -1));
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
    uPointerRay: { value: new THREE.Vector3(0, 0, -1) },
    uHoverPos: { value: new THREE.Vector3(0, 0, 0) },
    uHoverStrength: { value: 0 },
    uPinchPos: { value: new THREE.Vector3(0, 0, 0) },
    uPinchStrength: { value: 0 },
    uPulsePos: { value: new THREE.Vector3(0, 0, 0) },
    uPulseRay: { value: new THREE.Vector3(0, 0, -1) },
    uPulseAge: { value: 10 },
    uPulseAmp: { value: 0 },
    uMoldPos: { value: moldPos },
    uMoldDir: { value: moldDir },
    uMoldRay: { value: moldRay },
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
          vec3 col = mix(uGround, uAccent, pool * 0.08) + grain * pool;
          float alpha = smoothstep(1.0, 0.15, sqrt(r2)) * 0.85;
          gl_FragColor = vec4(max(col, 0.0), alpha);
        } else {
          float shadow = exp(-r2 * 3.8) * 0.10;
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
      float vig = 1.0 - dot(centered, centered) * (uIsLight < 0.5 ? 0.32 : 0.10);
      float grain = (hash12(gl_FragCoord.xy + fract(uTime * 0.13) * 100.0) - 0.5) * (uIsLight < 0.5 ? 0.016 : 0.012);
      vec3 col = tex.rgb * clamp(vig, 0.72, 1.0) + grain;
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), tex.a);
    }
  `,
};
