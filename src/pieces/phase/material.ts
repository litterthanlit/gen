import * as THREE from 'three';
import { parseCssColor, readCssToken, type RgbColor } from '../art-utils.ts';

export interface PhaseMaterialUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
  uTime: THREE.IUniform<number>;
  uIsLight: THREE.IUniform<number>;
  uLineDensity: THREE.IUniform<number>;
  uWarpStrength: THREE.IUniform<number>;
  uEchoPhase: THREE.IUniform<number>;
  uPaper: THREE.IUniform<THREE.Color>;
  uFrame: THREE.IUniform<THREE.Color>;
  uCrest: THREE.IUniform<THREE.Color>;
  uPrimary: THREE.IUniform<THREE.Color>;
  uSecondary: THREE.IUniform<THREE.Color>;
  uTrough: THREE.IUniform<THREE.Color>;
  uPointerUv: THREE.IUniform<THREE.Vector2>;
  uPointerActive: THREE.IUniform<number>;
  uIntro: THREE.IUniform<number>;
}

function rgbToThreeColor(rgb: RgbColor): THREE.Color {
  return new THREE.Color().setRGB(rgb.r / 255, rgb.g / 255, rgb.b / 255, THREE.SRGBColorSpace);
}

export function readPhaseThreeColors() {
  const groundCss = readCssToken('--phase-ground');
  return {
    groundCss,
    ground: rgbToThreeColor(parseCssColor(groundCss)),
    paper: rgbToThreeColor(parseCssColor(readCssToken('--phase-paper'))),
    frame: rgbToThreeColor(parseCssColor(readCssToken('--phase-frame'))),
    crest: rgbToThreeColor(parseCssColor(readCssToken('--phase-ink-crest'))),
    primary: rgbToThreeColor(parseCssColor(readCssToken('--phase-ink-primary'))),
    secondary: rgbToThreeColor(parseCssColor(readCssToken('--phase-ink-secondary'))),
    trough: rgbToThreeColor(parseCssColor(readCssToken('--phase-ink-trough'))),
  };
}

const VERTEX_SHADER = /* glsl */ `
  attribute float aCurvature;

  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vHeight;
  varying float vCurvature;

  void main() {
    vUv = uv;
    vHeight = position.z;
    vCurvature = aCurvature;

    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPosition.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);

    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform float uIsLight;
  uniform float uLineDensity;
  uniform float uWarpStrength;
  uniform float uEchoPhase;
  uniform vec3 uPaper;
  uniform vec3 uFrame;
  uniform vec3 uCrest;
  uniform vec3 uPrimary;
  uniform vec3 uSecondary;
  uniform vec3 uTrough;
  uniform vec2 uPointerUv;
  uniform float uPointerActive;
  uniform float uIntro;

  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vHeight;
  varying float vCurvature;

  // Sub-pixel crisp derivative-antialiased periodic filament thread
  float filamentMask(float coord, float halfWidth) {
    float f = abs(fract(coord - 0.5) - 0.5);
    float fw = max(fwidth(coord), 0.0006);
    float edge = max(fw * 1.15, 0.01);
    return 1.0 - smoothstep(halfWidth - edge * 0.45, halfWidth + edge, f);
  }

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);

    // Architectural studio lighting: key top-left + grazing rim top-right
    vec3 Lkey = normalize(vec3(-0.38, 0.58, 0.72));
    vec3 Lrim = normalize(vec3(0.68, 0.44, 0.34));

    float diffKey = max(dot(N, Lkey), 0.0);
    float diffRim = max(dot(N, Lrim), 0.0);

    // Anisotropic brushed-silk specular stretched along horizontal filament tangent
    vec3 T = normalize(cross(vec3(0.0, 1.0, 0.0), N) + vec3(0.0001, 0.0, 0.0));
    vec3 Hkey = normalize(Lkey + V);
    vec3 Hrim = normalize(Lrim + V);

    float TdotH = dot(T, Hkey);
    float anisoKey = pow(max(0.0, sqrt(max(0.0, 1.0 - TdotH * TdotH))), 26.0) * max(dot(N, Hkey), 0.0);
    float specKey = pow(max(dot(N, Hkey), 0.0), 42.0) * 0.42 + anisoKey * 0.58;
    float specRim = pow(max(dot(N, Hrim), 0.0), 22.0);

    // Fresnel grazing sheen on steep sculpted ridges
    float ndotv = max(dot(N, V), 0.0);
    float fresnel = pow(1.0 - ndotv, 2.6);

    // Micro cross-weave textile gleam inside highlights
    float microWeave = 0.90 + 0.10 * sin(vUv.x * 320.0 + vHeight * 12.0);

    // Sculpted surface depth ambient occlusion (carved basins sink into velvet shadow)
    float valleyAo = smoothstep(-0.58, 0.36, vHeight);

    // Soft-clamped optical caustic energy (never blows out to solid white)
    float slope = 1.0 - abs(N.z);
    float rawCaustic = vCurvature * 0.44 + slope * 0.62 + fresnel * 0.42 + specKey * 0.46;
    float caustic = clamp(rawCaustic / (1.0 + rawCaustic * 0.48), 0.0, 1.0);

    // Fine silk-wave filaments + twin phase-offset micro-moiré weave
    float phasePrimary = vUv.y * uLineDensity + vHeight * uWarpStrength + (vUv.x - 0.5) * 0.35;
    float phaseEchoA =
      vUv.y * (uLineDensity * 1.012) +
      vHeight * (uWarpStrength * 1.26) +
      uEchoPhase +
      sin(vUv.x * 6.28318 + uTime * 0.22) * 0.14;
    float phaseEchoB =
      vUv.y * (uLineDensity * 0.988) +
      vHeight * (uWarpStrength * 0.74) -
      uEchoPhase * 0.82;

    // Razor-fine optical threads (never chunky scanlines)
    float wPrimary = mix(0.042, 0.118, pow(caustic, 1.2));
    float maskPrimary = filamentMask(phasePrimary, wPrimary);
    float maskEchoA = filamentMask(phaseEchoA, 0.036);
    float maskEchoB = filamentMask(phaseEchoB, 0.030);

    // Whisper-subtle specular presence beneath active hand
    vec2 ptrDelta = (vUv - uPointerUv) * vec2(1.5, 1.0);
    float ptrGlow = exp(-dot(ptrDelta, ptrDelta) / 0.020) * uPointerActive * 0.12;

    vec3 color;
    if (uIsLight < 0.5) {
      // DARKROOM WORLD: Deep obsidian velvet substrate + razor-fine brushed platinum silk
      vec3 substrate = uPaper * (0.45 + 0.55 * valleyAo);
      float reliefLight = (diffKey * 0.022 + diffRim * 0.016 + specKey * 0.095 * microWeave + specRim * 0.05);
      substrate += uPrimary * reliefLight;
      substrate += uSecondary * fresnel * 0.075;

      vec3 lineInk =
        caustic < 0.38
          ? mix(uTrough, uSecondary, caustic / 0.38)
          : caustic < 0.74
            ? mix(uSecondary, uPrimary, (caustic - 0.38) / 0.36)
            : mix(uPrimary, uCrest, (caustic - 0.74) / 0.26);

      float echoWeight = (maskEchoA * 0.38 + maskEchoB * 0.24) * (0.35 + 0.65 * caustic);
      vec3 echoCol = mix(uTrough, uSecondary, caustic);

      color = substrate;
      color = mix(color, echoCol, clamp(echoWeight, 0.0, 0.7));
      color = mix(color, lineInk * microWeave, maskPrimary * (0.42 + 0.58 * caustic));

      // Controlled backlit platinum caustic sheen along tight sculpted folds
      float foldBloom = pow(caustic, 2.4) * (0.14 + 0.36 * maskPrimary + specKey * 0.28);
      color += uCrest * (foldBloom + ptrGlow * (0.2 + 0.8 * maskPrimary));
    } else {
      // LIGHT WORLD: Carved warm alabaster / cotton rag relief + fine sumi carbon silk threads
      vec3 substrate = uPaper;
      float shade = (1.0 - diffKey) * 0.11 + (1.0 - valleyAo) * 0.065;
      substrate = mix(substrate, uTrough, clamp(shade, 0.0, 0.26));
      substrate += vec3(0.06) * (specKey * microWeave + fresnel * 0.45);

      vec3 lineInk =
        caustic < 0.35
          ? mix(uTrough, uSecondary, caustic / 0.35)
          : caustic < 0.72
            ? mix(uSecondary, uPrimary, (caustic - 0.35) / 0.37)
            : mix(uPrimary, uCrest, (caustic - 0.72) / 0.28);

      float echoWeight = (maskEchoA * 0.30 + maskEchoB * 0.18) * (0.35 + 0.65 * caustic);
      color = substrate;
      color = mix(color, uSecondary, clamp(echoWeight, 0.0, 0.52));
      color = mix(color, lineInk, maskPrimary * (0.42 + 0.58 * caustic));

      float inkBite = pow(caustic, 2.0) * (0.10 + 0.28 * maskPrimary) + ptrGlow * 0.15 * maskPrimary;
      color = mix(color, uCrest, clamp(inkBite, 0.0, 0.48));
    }

    // Crisp architectural hairline frame around the sculpted slab
    vec2 edgeD = min(vUv, 1.0 - vUv);
    float edgePx = min(edgeD.x / max(fwidth(vUv.x), 0.0001), edgeD.y / max(fwidth(vUv.y), 0.0001));
    float border = 1.0 - smoothstep(0.6, 1.8, edgePx);
    color = mix(color, uFrame, border * 0.9);

    // Subtle organic archival micro-grain
    float grain = (hash12(gl_FragCoord.xy) - 0.5) * (uIsLight < 0.5 ? 0.012 : 0.014);
    color += grain;

    // Gentle intro dissolve on New seed
    color = mix(uPaper, color, clamp(uIntro, 0.0, 1.0));

    gl_FragColor = vec4(max(color, 0.0), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function createPhaseMaterial(): {
  material: THREE.ShaderMaterial;
  uniforms: PhaseMaterialUniforms;
  syncTheme: (isLight: boolean) => { groundCss: string; ground: THREE.Color };
} {
  const initial = readPhaseThreeColors();
  const isLightInit = document.documentElement.dataset.theme !== 'dark';

  const uniforms: PhaseMaterialUniforms = {
    uTime: { value: 0 },
    uIsLight: { value: isLightInit ? 1 : 0 },
    uLineDensity: { value: 96 },
    uWarpStrength: { value: 2.2 },
    uEchoPhase: { value: 0.65 },
    uPaper: { value: initial.paper },
    uFrame: { value: initial.frame },
    uCrest: { value: initial.crest },
    uPrimary: { value: initial.primary },
    uSecondary: { value: initial.secondary },
    uTrough: { value: initial.trough },
    uPointerUv: { value: new THREE.Vector2(0.5, 0.5) },
    uPointerActive: { value: 0 },
    uIntro: { value: 1 },
  };

  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms,
    side: THREE.DoubleSide,
  });

  const syncTheme = (isLight: boolean) => {
    const c = readPhaseThreeColors();
    uniforms.uIsLight.value = isLight ? 1 : 0;
    uniforms.uPaper.value.copy(c.paper);
    uniforms.uFrame.value.copy(c.frame);
    uniforms.uCrest.value.copy(c.crest);
    uniforms.uPrimary.value.copy(c.primary);
    uniforms.uSecondary.value.copy(c.secondary);
    uniforms.uTrough.value.copy(c.trough);
    return { groundCss: c.groundCss, ground: c.ground };
  };

  return { material, uniforms, syncTheme };
}
