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
 * Builds an indexed LineSegments BufferGeometry of:
 *  - Primary latitude silk threads (threadCount x segsU)
 *  - Subtle harmonic cross-weave threads (crossCount x segsV)
 * Every vertex stores aParam = (u, v, layerFlag).
 */
export function buildOpticalThreadGeometry(
  threadCount = 132,
  segsU = 220,
  crossCount = 44,
  segsV = 96,
): THREE.BufferGeometry {
  const primarySegs = threadCount * segsU;
  const crossSegs = crossCount * segsV;
  const totalVerts = (primarySegs + crossSegs) * 2;

  const positions = new Float32Array(totalVerts * 3);
  const params = new Float32Array(totalVerts * 3);

  let vPtr = 0;

  // Primary latitude silk ribbons
  for (let r = 0; r < threadCount; r++) {
    const v = (r + 0.5) / threadCount;
    for (let s = 0; s < segsU; s++) {
      const u0 = s / segsU;
      const u1 = (s + 1) / segsU;

      params[vPtr * 3] = u0;
      params[vPtr * 3 + 1] = v;
      params[vPtr * 3 + 2] = 0.0;
      vPtr++;

      params[vPtr * 3] = u1;
      params[vPtr * 3 + 1] = v;
      params[vPtr * 3 + 2] = 0.0;
      vPtr++;
    }
  }

  // Secondary whisper cross-weave threads
  for (let c = 0; c < crossCount; c++) {
    const u = c / crossCount;
    for (let s = 0; s < segsV; s++) {
      const v0 = s / segsV;
      const v1 = (s + 1) / segsV;

      params[vPtr * 3] = u;
      params[vPtr * 3 + 1] = v0;
      params[vPtr * 3 + 2] = 1.0;
      vPtr++;

      params[vPtr * 3] = u;
      params[vPtr * 3 + 1] = v1;
      params[vPtr * 3 + 2] = 1.0;
      vPtr++;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aParam', new THREE.BufferAttribute(params, 3));
  // Large static bounding sphere so Three.js never frustum-culls GPU-morphed threads
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 6.0);
  return geometry;
}

const VERTEX_SHADER = /* glsl */ `
  #define PI 3.14159265359
  #define PI2 6.28318530718
  #define MAX_MOLDS 8

  attribute vec3 aParam;

  uniform float uTime;
  uniform float uMorph;
  uniform float uHarmA;
  uniform float uHarmB;
  uniform float uTwist;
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
  varying float vDepthFade;
  varying float vEdgeFade;

  // Form 0: Draped Billowing Silk Veil
  vec3 evalVeil(vec2 uv, float t) {
    float u = uv.x;
    float v = uv.y;
    float x = (u - 0.5) * 4.55;
    float y = (v - 0.5) * 2.15;

    float w1 = sin(u * PI2 * (uHarmA * 0.52) + v * PI * 2.1 - t * 0.55);
    float w2 = cos(u * PI2 * (uHarmB * 0.45) - v * PI * 3.0 + t * 0.42);
    float ribbonArc = sin(u * PI * 2.2 - t * 0.25) * 0.36;
    float wingCurl = pow(abs(u - 0.5) * 2.0, 2.2) * sin(v * PI) * 0.34;

    x += sin(v * PI2 + u * 2.4 + t * 0.24) * 0.14;
    y += ribbonArc + w1 * 0.28 + w2 * 0.15;
    float z = cos(u * PI * 2.4 + v * 2.5 + t * 0.32) * 0.68 + w1 * 0.32 - w2 * 0.22 + wingCurl;
    return vec3(x, y, z);
  }

  // Form 1: Caustic Silk Breathing Orb
  vec3 evalOrb(vec2 uv, float t) {
    float theta = uv.x * PI2;
    float phi = mix(0.055 * PI, 0.945 * PI, uv.y);

    float sPhi = sin(phi);
    vec3 dir = vec3(sPhi * cos(theta), cos(phi), sPhi * sin(theta));

    float m1 = sin(theta * uHarmA + phi * 3.5 - t * 0.58) * 0.185;
    float m2 = cos(theta * (uHarmA + 2.0) - phi * 4.5 + t * 0.44) * 0.125;
    float m3 = sin(phi * 6.5 + theta * 2.0 - t * 0.36) * 0.082;
    float r = 1.46 + (m1 + m2 + m3) * sPhi;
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

    // Tilt slightly forward so the luminous hollow ring faces the viewer cleanly
    float tilt = 0.62;
    float cTilt = cos(tilt);
    float sTilt = sin(tilt);
    return vec3(px, py * cTilt - pz * sTilt, py * sTilt + pz * cTilt);
  }

  // Form 3: Spiraling Acoustic Vortex Vessel
  vec3 evalVessel(vec2 uv, float t) {
    float theta = uv.x * PI2;
    float yn = (uv.y - 0.5) * 2.0;

    float rBase = 0.28 + 1.16 * pow(abs(yn), 1.38);
    float spiral =
      0.27 * sin(theta * 3.0 + yn * 8.2 - t * 0.62) +
      0.13 * cos(theta * 5.0 - yn * 5.0 + t * 0.38);
    float r = rBase * (1.0 + spiral);
    float y = yn * 1.44 + 0.09 * sin(theta * 2.0 + yn * 5.0 - t * 0.45);
    return vec3(r * cos(theta), y, r * sin(theta));
  }

  vec3 sampleForm(int idx, vec2 uv, float t) {
    if (idx == 0) return evalVeil(uv, t);
    if (idx == 1) return evalOrb(uv, t);
    if (idx == 2) return evalLoop(uv, t);
    return evalVessel(uv, t);
  }

  // Wave-front staggered metamorphosis + live 3D molding, magnetic pinch & shockwaves
  vec3 evalSculpture(vec2 uv, float t, out float localStress) {
    float m = clamp(uMorph, 0.0, 2.9999);
    int i0 = int(floor(m));
    int i1 = min(3, i0 + 1);
    float frac = m - float(i0);

    vec3 p0 = sampleForm(i0, uv, t);
    vec3 p1 = sampleForm(i1, uv, t);

    // Spatial wave-front staggered morph (corners lift & curl first instead of rigid tween)
    float waveDelay = (sin(uv.x * PI) * 0.34 + uv.y * 0.66) * 0.34;
    float localT = smoothstep(0.0, 1.0, clamp(frac * 1.34 - waveDelay, 0.0, 1.0));
    vec3 p = mix(p0, p1, localT);

    // Graceful mid-morph helical curl & caustic flash
    float mid = sin(localT * PI);
    vec3 radial = normalize(p + vec3(0.0001));
    p += radial * (mid * 0.14) + vec3(-p.z, 0.0, p.x) * (mid * 0.16);
    localStress = mid * 0.38;

    // Persistent 3D user-molded pulls / ridges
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

    // Hover touchless magnetic deflection
    if (uHoverStrength > 0.005) {
      vec3 hd = p - uHoverPos;
      float hDistSq = dot(hd, hd);
      float hw = exp(-hDistSq / 0.38) * uHoverStrength;
      p += normalize(hd + vec3(0.0001)) * hw * 0.18;
      localStress += hw * 0.42;
    }

    // Press-and-hold magnetic pinch gravity knot
    if (uPinchStrength > 0.005) {
      vec3 pd = uPinchPos - p;
      float pDistSq = dot(pd, pd);
      float pw = exp(-pDistSq / 0.52) * uPinchStrength;
      p += pd * (pw * 0.56);
      localStress += pw * 1.35;
    }

    // Traveling radial shockwave ring on tap / pinch release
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
    vLayer = aParam.z;

    float stress = 0.0;
    vec3 pos = evalSculpture(uv, uTime, stress);

    // Compute exact analytic surface normal via finite differences for true grazing caustics
    float eps = 0.0045;
    float dummy = 0.0;
    vec3 pU = evalSculpture(vec2(uv.x + eps, uv.y), uTime, dummy);
    vec3 pV = evalSculpture(vec2(uv.x, min(0.999, uv.y + eps)), uTime, dummy);
    vec3 localNormal = normalize(cross(pU - pos, pV - pos) + vec3(0.00001));

    vec4 worldPos = modelMatrix * vec4(pos, 1.0);
    vec3 worldNormal = normalize(mat3(modelMatrix) * localNormal);
    vec3 viewDir = normalize(cameraPosition - worldPos.xyz);

    // Grazing silhouette factor: wherever surface curves tangent to the eye, caustics ignite
    float ndotv = abs(dot(worldNormal, viewDir));
    float graze = pow(1.0 - ndotv, 1.65);

    // Studio key specular catches interior wave ridges across the face of Orb & Vessel
    vec3 keyLight = normalize(vec3(-0.45, 0.62, 0.64));
    vec3 halfVec = normalize(keyLight + viewDir);
    float ridgeSpec = pow(abs(dot(worldNormal, halfVec)), 5.0) * 0.55;

    // Curvature / fold compression from thread spacing derivatives
    float stretchV = length(pV - pos) / eps;
    float foldCompress = clamp(1.18 - stretchV * 0.24, 0.0, 1.0);

    vCaustic = clamp(0.14 + graze * 0.78 + ridgeSpec + foldCompress * 0.32 + stress * 0.55, 0.0, 1.0);

    // Depth cueing: near threads glow crispest, far back-face threads softly recede for translucent depth
    vec4 mvPos = viewMatrix * worldPos;
    vDepthFade = smoothstep(-7.6, -2.4, mvPos.z);

    // Feather open Veil borders gracefully so outer edges dissolve naturally into the darkroom
    float veilAmount = 1.0 - smoothstep(0.0, 0.65, uMorph);
    float edgeU = smoothstep(0.0, 0.06, uv.x) * smoothstep(1.0, 0.94, uv.x);
    float edgeV = smoothstep(0.0, 0.06, uv.y) * smoothstep(1.0, 0.94, uv.y);
    vEdgeFade = mix(1.0, edgeU * edgeV, veilAmount);

    gl_Position = projectionMatrix * mvPos;
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  uniform float uIsLight;
  uniform vec3 uCrest;
  uniform vec3 uPrimary;
  uniform vec3 uSecondary;
  uniform vec3 uTrough;
  uniform float uIntro;

  varying float vCaustic;
  varying float vLayer;
  varying float vDepthFade;
  varying float vEdgeFade;

  void main() {
    float c = clamp(vCaustic, 0.0, 1.0);
    float layerScale = vLayer > 0.5 ? 0.32 : 1.0;

    vec3 ink;
    float baseAlpha;
    if (uIsLight < 0.5) {
      // Darkroom additive photon stacking: crisp brushed silver threads -> blazing bone-white caustics
      ink = c < 0.55
        ? mix(uSecondary, uPrimary, c / 0.55)
        : mix(uPrimary, uCrest, (c - 0.55) / 0.45);
      baseAlpha = mix(0.24, 0.82, pow(c, 1.18));
    } else {
      // Archival cotton-rag normal blending: graphite silk threads -> dense sumi carbon crests
      ink = c < 0.45
        ? mix(uSecondary, uPrimary, c / 0.45)
        : mix(uPrimary, uCrest, (c - 0.45) / 0.55);
      baseAlpha = mix(0.22, 0.88, pow(c, 1.12));
    }

    float alpha = baseAlpha * layerScale * (0.48 + 0.52 * vDepthFade) * vEdgeFade * clamp(uIntro, 0.0, 1.0);
    if (alpha < 0.004) discard;

    gl_FragColor = vec4(ink, clamp(alpha, 0.0, 1.0));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function createPhaseThreadMaterial(): {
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
    uMorph: { value: 1.0 },
    uIsLight: { value: isLightInit ? 1 : 0 },
    uHarmA: { value: 3.0 },
    uHarmB: { value: 2.0 },
    uTwist: { value: 1.5 },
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
    uIntro: { value: 1 },
  };

  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms,
    transparent: true,
    depthWrite: false,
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
