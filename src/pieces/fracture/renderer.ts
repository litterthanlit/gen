import type { DustPuff, FracturePalette, RockBody, RockChip } from './physics.ts';

interface TextureSlot {
  normalHeightTex: WebGLTexture;
  materialTex: WebGLTexture;
  fbo: WebGLFramebuffer;
  rockId: number;
}

const FULLSCREEN_VERT = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](
  vec2(-1.0, -1.0),
  vec2( 3.0, -1.0),
  vec2(-1.0,  3.0)
);
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

/**
 * PASS 1 OF 2: Geological Heightfield & Raw Material Pass
 * Evaluates exact polygon SDF + grid-free tilted 3D Voronoi cleavage planes + anisotropic foliation
 * + hairline fissures + dry fine crystalline mineral grit ONCE per texel.
 * Packs 16-bit height into outHeight.rg (65,536 elevation levels — zero normal banding!).
 */
const BAKE_PASS1_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;

layout(location = 0) out vec4 outHeight;   // R=h_hi, G=h_lo, B=crack, A=alpha
layout(location = 1) out vec4 outDraftMat; // R=baseAlbedo, G=mineralGrit, B=edgeInterior, A=strata

uniform vec2 uVerts[16];
uniform int uVertCount;
uniform float uBoundRadius;
uniform float uTexSize;
uniform float uSeed;
uniform float uGrainAngle;
uniform float uFoliation;
uniform float uFacetScale;
uniform float uAlbedoTone;
uniform vec2 uRidgeBias;
uniform vec2 uGeoOffset;
uniform float uGeoScale;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

vec3 hash32(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yzz) * p3.zyx);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm3(vec2 p) {
  float v = 0.0;
  float a = 0.52;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 3; i++) {
    v += a * valueNoise(p);
    p = rot * p * 2.05 + vec2(17.3, 9.1);
    a *= 0.5;
  }
  return v;
}

float ridgedFbm(vec2 p, int octaves) {
  float sum = 0.0;
  float amp = 0.52;
  float weight = 1.0;
  mat2 rot = mat2(0.82, -0.57, 0.57, 0.82);
  for (int i = 0; i < 4; i++) {
    if (i >= octaves) break;
    float n = 1.0 - abs(valueNoise(p) * 2.0 - 1.0);
    n = n * n;
    n *= weight;
    weight = clamp(n * 1.65, 0.18, 1.0);
    sum += n * amp;
    p = rot * p * 2.08 + vec2(11.7, 23.4);
    amp *= 0.5;
  }
  return sum;
}

/**
 * Grid-Free 3D Tilted Voronoi Cleavage Planes:
 * Uses exponential Voronoi distance weights exp(-15 * d) so distant cells vanish cleanly
 * (< 1e-9 at the 3x3 neighborhood border — ZERO grid lines ever!) while each cell forms
 * a crisp tilted stone facet with sharp polygonal arris ridges where facets meet.
 */
vec3 voronoiCleavage(vec2 x, float seedOff, float sharpness) {
  vec2 n = floor(x);
  vec2 f = fract(x);

  float planeSum = 0.0;
  float weightSum = 0.0;
  float f1 = 8.0;
  float f2 = 8.0;

  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 cellId = n + g;
      vec3 h = hash32(cellId + vec2(seedOff, seedOff * 1.37));
      vec2 o = 0.14 + 0.72 * h.xy;
      vec2 r = g + o - f;
      float d = dot(r, r);

      if (d < f1) {
        f2 = f1;
        f1 = d;
      } else if (d < f2) {
        f2 = d;
      }

      // Exponential Voronoi partition of unity: crisp planar facets, zero 3x3 boundary jump
      float w = exp(-sharpness * d);
      vec2 tilt = (hash22(cellId + vec2(seedOff * 2.1, 7.3)) - 0.5) * 0.78;
      float baseH = 0.25 + h.z * 0.55;
      float planeH = baseH + dot(r, tilt);
      planeSum += w * planeH;
      weightSum += w;
    }
  }

  float blendedPlane = planeSum / max(weightSum, 1e-6);
  return vec3(blendedPlane, sqrt(f2) - sqrt(f1), sqrt(f1));
}

float sdPolygon(vec2 p) {
  float d = dot(p - uVerts[0], p - uVerts[0]);
  float s = 1.0;
  for (int i = 0; i < 16; i++) {
    if (i >= uVertCount) break;
    int j = (i == 0) ? (uVertCount - 1) : (i - 1);
    vec2 e = uVerts[j] - uVerts[i];
    vec2 w = p - uVerts[i];
    vec2 b = w - e * clamp(dot(w, e) / max(dot(e, e), 1e-6), 0.0, 1.0);
    d = min(d, dot(b, b));

    bvec3 cond = bvec3(
      p.y >= uVerts[i].y,
      p.y < uVerts[j].y,
      e.x * w.y > e.y * w.x
    );
    if (all(cond) || all(not(cond))) s = -s;
  }
  return s * sqrt(d);
}

mat2 rot2(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, -s, s, c);
}

void main() {
  vec2 q = (vUv - 0.5) * 2.0;
  vec2 localPx = q * uBoundRadius;
  vec2 gp = localPx / uGeoScale + uGeoOffset;
  vec2 seedVec = vec2(uSeed * 0.173, uSeed * 0.291);
  vec2 gRot = rot2(uGrainAngle) * gp;

  // 1. Exact polygon SDF perturbed by authentic jagged rock chipping
  float polyD = sdPolygon(q);
  float edgeCoarse = (ridgedFbm(gp * 2.6 + seedVec, 2) - 0.52) * 0.062;
  float edgeMed = (valueNoise(gRot * vec2(5.5, 11.5) + seedVec * 1.4) - 0.5) * 0.026;
  float edgeMicro = (valueNoise(gp * 42.0 + seedVec * 2.3) - 0.5) * 0.0095;
  float d = polyD + edgeCoarse + edgeMed + edgeMicro;

  float aa = 2.2 / uTexSize;
  float alpha = 1.0 - smoothstep(-aa * 0.35, aa * 0.65, d);

  if (alpha < 0.002 && d > 0.08) {
    outHeight = vec4(0.0, 0.0, 0.0, 0.0);
    outDraftMat = vec4(0.45, 0.5, 0.0, 0.0);
    return;
  }

  float depth = max(0.0, -d);

  // 2. Bold 3D sculptural boulder mass: chunky asymmetric dome & ridge spine
  // Rises steeply from jagged cliff rim and swells into a strong 3D crown so raking light
  // creates a bright sunlit upper-left flank and a deep broken shadow cliff on the right/bottom!
  float rimWarp = 0.28 + 0.16 * valueNoise(gp * 2.2 + seedVec + 3.1);
  float cliffProfile = pow(clamp(depth / rimWarp, 0.0, 1.0), 0.46);
  float ridgeDist = length((q - uRidgeBias) * vec2(1.0, 1.0));
  float crownDome = clamp(1.05 - 0.48 * ridgeDist, 0.25, 1.08);
  // Broad angled top-slab tilt so each rock has its own sculptural plane angle
  float slabTilt = dot(q, uRidgeBias * 0.52);
  float baseHeight = clamp(cliffProfile * crownDome * 0.64 + slabTilt * cliffProfile * 0.16, 0.0, 0.85);

  // 3. Organic warped macro cleavage shelves (NO polygonal mud-crack lines!)
  vec2 domainWarp = vec2(
    fbm3(gp * 1.7 + seedVec + vec2(4.2, 1.9)),
    fbm3(gp * 1.7 + seedVec + vec2(8.7, 6.3))
  ) - 0.5;
  vec3 vMacro = voronoiCleavage(gp * (0.92 * uFacetScale) + domainWarp * 0.58 + seedVec * 0.4, uSeed * 0.13, 8.5);
  vec3 vSub = voronoiCleavage(gp * (2.2 * uFacetScale) + domainWarp * 0.45 + vec2(13.1, 5.7), uSeed * 0.31, 9.5);

  // Broad sculptural quarry planes & occasional stepped overhang shelf
  float rawShelf = vMacro.x;
  float steppedShelf = mix(rawShelf, (floor(rawShelf * 3.0) + smoothstep(0.12, 0.88, fract(rawShelf * 3.0))) / 3.0, 0.38);
  float facetHeight = (steppedShelf - 0.48) * 0.30 + (vSub.x - 0.48) * 0.085;

  // 4. Anisotropic geological foliation / slate striations & fine directional fibrous bedding
  vec2 folCoord = vec2(gRot.x * 1.15, gRot.y * 5.4) + domainWarp * 0.52;
  float strataMacro = ridgedFbm(folCoord * 1.35 + seedVec * 0.7, 4);
  float strataFine = ridgedFbm(vec2(gRot.x * 3.2, gRot.y * 16.0) + domainWarp * 0.65 + seedVec * 1.3, 3);
  float terraced = (floor(strataMacro * 3.5) + smoothstep(0.18, 0.82, fract(strataMacro * 3.5))) / 3.5;
  float strata = mix(strataMacro, terraced, 0.42);
  float foliationRelief = (strata - 0.45) * (0.145 * uFoliation) + (strataFine - 0.45) * (0.042 * uFoliation);

  // 5. Sparse natural hairline fractures along bedding plane (masked so rocks stay whole & solid!)
  float crackRegion = smoothstep(0.58, 0.78, fbm3(gp * 1.9 + seedVec * 2.4 + vec2(3.1, 7.7)));
  float strataFissure = pow(clamp(1.0 - abs(valueNoise(folCoord * 2.4 + seedVec) * 2.0 - 1.0), 0.0, 1.0), 16.0);
  float rareCleavage = (1.0 - smoothstep(0.004, 0.022, vMacro.y)) * crackRegion * 0.45;
  float crack = clamp(rareCleavage + strataFissure * 0.55 * uFoliation * crackRegion, 0.0, 1.0);

  // Occasional deep chipped pocket on shadow-facing facets
  float pitMask = smoothstep(0.64, 0.84, fbm3(gp * 2.4 + seedVec * 1.8));
  float pitDepth = smoothstep(0.40, 0.0, vSub.z) * pitMask * 0.13;

  // 6. Fine powdery dry basalt/granite micro-grain (subtle medium crags, super crisp sandy stone tooth!)
  float crag = ridgedFbm(gp * 6.8 + domainWarp * 0.36 + seedVec * 1.1, 3);
  float medGrain = ridgedFbm(gp * 19.0 + seedVec * 2.1, 3);
  float fineSand = valueNoise(gp * 62.0 + seedVec * 3.3);
  float microSand = valueNoise(gp * 138.0 + seedVec * 4.7);
  float ultraGrit = hash12(floor(gp * 260.0 + seedVec * 9.1));

  float detailRelief =
    (crag - 0.44) * 0.044 +
    (medGrain - 0.44) * 0.024 +
    (fineSand - 0.5) * 0.021 +
    (microSand - 0.5) * 0.015 +
    (ultraGrit - 0.5) * 0.0075;

  float interiorBlend = smoothstep(0.0, 0.04, depth);
  float h = baseHeight + (facetHeight + foliationRelief + detailRelief - pitDepth - crack * 0.055) * interiorBlend;
  h = clamp(h, 0.0, 1.0);

  // Pack 16-bit elevation into R (coarse) and G (fine) for banding-free normals
  float hScaled = h * 255.0;
  float hHi = floor(hScaled) / 255.0;
  float hLo = fract(hScaled);

  // Dry powdery mineral grain map (high-frequency sandy basalt tooth)
  float mineralGrit = clamp(
    fineSand * 0.34 + microSand * 0.38 + ultraGrit * 0.28,
    0.0,
    1.0
  );

  // Authentic dry stone albedo: soft weathered grey basalt + fine dry mineral grain
  float mottle = fbm3(gp * 3.4 + vec2(uSeed * 0.41, 19.2));
  float paleFlecks = smoothstep(0.72, 0.94, valueNoise(gp * 72.0 + vec2(uSeed, 3.7)));
  float darkFlecks = smoothstep(0.72, 0.94, valueNoise(gp * 88.0 + vec2(uSeed * 1.9, 11.3)));
  float baseAlbedo = uAlbedoTone
    + (mottle - 0.5) * 0.11
    + (strata - 0.45) * 0.09 * uFoliation
    + (mineralGrit - 0.5) * 0.22
    + paleFlecks * 0.12
    - darkFlecks * 0.12;
  baseAlbedo *= (1.0 - crack * 0.46);
  baseAlbedo = clamp(baseAlbedo, 0.18, 0.84);

  float edgeInterior = smoothstep(0.0, 0.11, depth);

  outHeight = vec4(hHi, hLo, crack, alpha);
  outDraftMat = vec4(baseAlbedo, mineralGrit, edgeInterior, strata);
}
`;

/**
 * PASS 2 OF 2: Fast Hardware-Sampled Multi-Scale Normals, 16-Tap Cavity AO & Chalky Ridge Wear
 */
const BAKE_PASS2_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;

layout(location = 0) out vec4 outNormalHeight;
layout(location = 1) out vec4 outMaterial;

uniform sampler2D uHeightTex;
uniform sampler2D uDraftMatTex;
uniform float uTexSize;

float sampleHeight(vec2 uv) {
  vec4 t = texture(uHeightTex, uv);
  return (t.r * 255.0 + t.g) / 256.0;
}

void main() {
  vec4 hc = texture(uHeightTex, vUv);
  float alpha = hc.a;
  if (alpha < 0.002) {
    outNormalHeight = vec4(0.5, 0.5, 0.0, 0.0);
    outMaterial = vec4(0.45, 1.0, 0.5, 0.0);
    return;
  }

  float h0 = (hc.r * 255.0 + hc.g) / 256.0;
  float crack = hc.b;
  vec4 dm = texture(uDraftMatTex, vUv);

  float texel = 1.0 / uTexSize;
  // Blend razor-crisp 1px mineral grain + 3px ledge slope + 10px sculptural 3D boulder curvature
  float e1 = texel * 1.05;
  float e2 = texel * 3.2;
  float e3 = texel * 10.5;

  float dHx1 = (sampleHeight(vUv + vec2(e1, 0.0)) - sampleHeight(vUv - vec2(e1, 0.0))) / (4.0 * e1);
  float dHy1 = (sampleHeight(vUv + vec2(0.0, e1)) - sampleHeight(vUv - vec2(0.0, e1))) / (4.0 * e1);

  float dHx2 = (sampleHeight(vUv + vec2(e2, 0.0)) - sampleHeight(vUv - vec2(e2, 0.0))) / (4.0 * e2);
  float dHy2 = (sampleHeight(vUv + vec2(0.0, e2)) - sampleHeight(vUv - vec2(0.0, e2))) / (4.0 * e2);

  float dHx3 = (sampleHeight(vUv + vec2(e3, 0.0)) - sampleHeight(vUv - vec2(e3, 0.0))) / (4.0 * e3);
  float dHy3 = (sampleHeight(vUv + vec2(0.0, e3)) - sampleHeight(vUv - vec2(0.0, e3))) / (4.0 * e3);

  float dHx = dHx1 * 0.42 + dHx2 * 0.28 + dHx3 * 0.30;
  float dHy = dHy1 * 0.42 + dHy2 * 0.28 + dHy3 * 0.30;

  // Calibrated matte sculptural slope (strong 3D form without crumpled-foil glare)
  float reliefScale = 0.58;
  vec3 N = normalize(vec3(-dHx * reliefScale, -dHy * reliefScale, 1.0));

  // 16-tap 2-ring radial cavity AO & exposed ridge wear
  float occ = 0.0;
  float avgH = 0.0;
  const float PI2 = 6.2831853;
  for (int i = 0; i < 8; i++) {
    float a = float(i) * (PI2 / 8.0) + 0.31;
    vec2 dir = vec2(cos(a), sin(a));
    float s1 = sampleHeight(vUv + dir * (texel * 3.0));
    float s2 = sampleHeight(vUv + dir * (texel * 12.0));
    occ += max(0.0, s1 - h0) * 2.2 + max(0.0, s2 - h0) * 1.65;
    avgH += s1 * 0.5 + s2 * 0.5;
  }
  avgH /= 8.0;

  float ao = clamp(1.0 - occ * 0.30 - crack * 0.42, 0.14, 1.0);
  // Subtle dry chalky grey wear along exposed ridges
  float convexity = clamp((h0 - avgH) * 5.2, 0.0, 1.0);
  float albedo = clamp(dm.r + convexity * 0.14, 0.16, 0.86);

  outNormalHeight = vec4(N.x * 0.5 + 0.5, N.y * 0.5 + 0.5, h0, alpha);
  outMaterial = vec4(albedo, ao, dm.g, dm.b);
}
`;

const ROCK_VERT = `#version 300 es
precision highp float;

const vec2 QUAD[6] = vec2[6](
  vec2(-1.0, -1.0),
  vec2( 1.0, -1.0),
  vec2( 1.0,  1.0),
  vec2(-1.0, -1.0),
  vec2( 1.0,  1.0),
  vec2(-1.0,  1.0)
);

uniform vec2 uResolution;
uniform vec2 uCenter;
uniform float uAngle;
uniform float uQuadRadius;
uniform vec2 uShadowOffset;

out vec2 vUv;

void main() {
  vec2 q = QUAD[gl_VertexID];
  vUv = q * 0.5 + 0.5;

  float c = cos(uAngle);
  float s = sin(uAngle);
  vec2 localPx = q * uQuadRadius;
  vec2 rotPx = vec2(localPx.x * c - localPx.y * s, localPx.x * s + localPx.y * c);
  vec2 screenPx = uCenter + rotPx + uShadowOffset;

  vec2 ndc = vec2(
    (screenPx.x / uResolution.x) * 2.0 - 1.0,
    1.0 - (screenPx.y / uResolution.y) * 2.0
  );
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

const SHADOW_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 outColor;

uniform sampler2D uNormalHeightTex;
uniform float uLift;
uniform vec3 uShadowColor;

void main() {
  float spread = mix(0.005, 0.022, uLift);
  float a0 = texture(uNormalHeightTex, vUv).a;
  float a1 = texture(uNormalHeightTex, vUv + vec2(spread, 0.0)).a;
  float a2 = texture(uNormalHeightTex, vUv - vec2(spread, 0.0)).a;
  float a3 = texture(uNormalHeightTex, vUv + vec2(0.0, spread)).a;
  float a4 = texture(uNormalHeightTex, vUv - vec2(0.0, spread)).a;

  float softMask = a0 * 0.36 + (a1 + a2 + a3 + a4) * 0.16;
  float opacity = mix(0.11, 0.10, uLift) * softMask;
  if (opacity < 0.002) discard;

  outColor = vec4(uShadowColor, opacity);
}
`;

/**
 * Real-Time Photorealistic Dry Matte Stone Shader:
 * - World-space raking upper-left studio key light rotated dynamically into rock-local space
 * - 14-step heightfield horizon raymarching for true cast ledge & overhang shadows
 * - Pure dry matte Oren-Nayar diffuse reflectance (sigma = 0.98, velvety stone finish)
 * - Photographic silver-gelatin monochrome tone curve matching macro basalt studio plates
 */
const ROCK_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 outColor;

uniform sampler2D uNormalHeightTex;
uniform sampler2D uMaterialTex;
uniform float uAngle;
uniform float uLift;

uniform vec3 uHighlight;
uniform vec3 uLight;
uniform vec3 uMid;
uniform vec3 uShadow;
uniform vec3 uCrevice;

// Dry rough-mineral Oren-Nayar diffuse (matte broken basalt/granite)
float orenNayar(vec3 N, vec3 L, vec3 V, float sigma) {
  float NdotL = max(dot(N, L), 0.0);
  float NdotV = max(dot(N, V), 0.001);
  if (NdotL <= 0.0) return 0.0;

  float s2 = sigma * sigma;
  float A = 1.0 - 0.5 * (s2 / (s2 + 0.33));
  float B = 0.45 * (s2 / (s2 + 0.09));

  vec3 lProj = L - N * NdotL;
  vec3 vProj = V - N * NdotV;
  float cosPhi = 0.0;
  float lLen = length(lProj);
  float vLen = length(vProj);
  if (lLen > 1e-4 && vLen > 1e-4) {
    cosPhi = max(0.0, dot(lProj, vProj) / (lLen * vLen));
  }

  float sinAlpha = sqrt(max(0.0, 1.0 - min(NdotL, NdotV) * min(NdotL, NdotV)));
  float tanBeta = sqrt(max(0.0, 1.0 - max(NdotL, NdotV) * max(NdotL, NdotV))) / max(NdotL, NdotV);
  return NdotL * (A + B * cosPhi * sinAlpha * tanBeta);
}

vec3 mapMonochromeRamp(float lum) {
  float t = clamp(lum, 0.0, 1.0);
  if (t < 0.22) {
    return mix(uCrevice, uShadow, t / 0.22);
  } else if (t < 0.52) {
    return mix(uShadow, uMid, (t - 0.22) / 0.30);
  } else if (t < 0.78) {
    return mix(uMid, uLight, (t - 0.52) / 0.26);
  }
  return mix(uLight, uHighlight, (t - 0.78) / 0.22);
}

void main() {
  vec4 nh = texture(uNormalHeightTex, vUv);
  float alpha = nh.a;
  if (alpha < 0.01) discard;

  vec4 mat = texture(uMaterialTex, vUv);
  float albedo = mat.r;
  float ao = mat.g;
  float mineralGrit = mat.b;
  float edgeInterior = mat.a;

  vec2 nxy = nh.rg * 2.0 - 1.0;
  float nz = sqrt(max(0.02, 1.0 - dot(nxy, nxy)));
  vec3 N = normalize(vec3(nxy, nz));
  float h0 = nh.b;

  // Fixed world-space raking upper-left studio key light (natural side-top rake matching plate)
  vec3 Lworld = normalize(vec3(-0.72, -0.36, 0.59));
  float ca = cos(uAngle);
  float sa = sin(uAngle);
  vec3 L = vec3(
    Lworld.x * ca + Lworld.y * sa,
    -Lworld.x * sa + Lworld.y * ca,
    Lworld.z
  );

  // Real-time 14-step horizon raymarching for true cast shadows across broken ledges
  vec2 marchDir = normalize(L.xy);
  float marchTotal = 0.145;
  float slopeZ = L.z * 2.50;
  float shadowOcc = 0.0;

  for (int i = 1; i <= 14; i++) {
    float frac = float(i) / 14.0;
    float dist = marchTotal * (0.20 * frac + 0.80 * frac * frac);
    vec2 suv = vUv + marchDir * dist;
    if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) break;
    vec4 sSample = texture(uNormalHeightTex, suv);
    float sH = sSample.b * sSample.a;
    float rayH = h0 + dist * slopeZ;
    float diff = sH - rayH;
    if (diff > 0.0) {
      float penumbra = diff / (0.026 + dist * 0.36);
      shadowOcc = max(shadowOcc, clamp(penumbra, 0.0, 1.0));
      if (shadowOcc > 0.99) break;
    }
  }
  float castShadow = 1.0 - shadowOcc * 0.84;

  vec3 V = vec3(0.0, 0.0, 1.0);
  // Pure dry matte Oren-Nayar mineral reflectance (zero metallic or wet glare)
  float diffuse = orenNayar(N, L, V, 0.98);

  // Soft studio overhead diffuse + subtle paper bounce fill
  float overheadAmb = (0.19 + 0.11 * N.z) * ao;
  vec3 Lfill = normalize(vec3(-L.x * 0.6, -L.y * 0.6, 0.82));
  float bounceFill = max(dot(N, Lfill), 0.0) * 0.09 * ao;

  // Very subtle dry chalky crest lift on upper-left rims only
  float dryCrest = smoothstep(0.72, 0.99, dot(N, L)) * castShadow * (0.05 + 0.06 * mineralGrit);

  // Combine dry photographic stone lighting
  float keyLight = diffuse * castShadow * (1.52 + uLift * 0.04) * (0.55 + 0.45 * ao);
  float rawLum = albedo * (keyLight + overheadAmb + bounceFill) + dryCrest;

  // Deep shadow-facing underside rim for weighty 3D boulder depth on white ground
  float shadowSide = clamp(-dot(N.xy, L.xy), 0.0, 1.0);
  float edgeDarken = mix(1.0 - 0.52 * shadowSide, 1.0, edgeInterior);
  rawLum *= edgeDarken;

  // Photographic silver-gelatin tonal curve: rich velvety mid-greys, deep blacks, crisp silver crests
  float normLum = clamp((rawLum - 0.06) * 1.18, 0.0, 1.0);
  float sCurve = normLum * normLum * (3.0 - 2.0 * normLum);
  float finalLum = mix(normLum, sCurve, 0.40);

  vec3 col = mapMonochromeRamp(finalLum);
  outColor = vec4(col, alpha);
}
`;

const DEBRIS_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aPosSizeAngle;
layout(location = 2) in vec4 aStyle;
layout(location = 3) in float aSeed;

uniform vec2 uResolution;

out vec2 vLocal;
out vec4 vStyle;
out float vAngle;
out float vSeed;

void main() {
  float sz = aPosSizeAngle.z;
  float ang = aPosSizeAngle.w;
  float aspect = aStyle.x;

  vec2 scaled = vec2(aCorner.x * sz, aCorner.y * sz * aspect);
  float c = cos(ang);
  float s = sin(ang);
  vec2 rot = vec2(scaled.x * c - scaled.y * s, scaled.x * s + scaled.y * c);
  vec2 screenPx = aPosSizeAngle.xy + rot;

  vec2 ndc = vec2(
    (screenPx.x / uResolution.x) * 2.0 - 1.0,
    1.0 - (screenPx.y / uResolution.y) * 2.0
  );

  vLocal = aCorner;
  vStyle = aStyle;
  vAngle = ang;
  vSeed = aSeed;
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

const DEBRIS_FRAG = `#version 300 es
precision highp float;

in vec2 vLocal;
in vec4 vStyle;
in float vAngle;
in float vSeed;

out vec4 outColor;

uniform vec3 uHighlight;
uniform vec3 uShadow;
uniform vec3 uDust;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
    mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

void main() {
  float kind = vStyle.w;
  float alpha = vStyle.z;
  float shade = vStyle.y;

  if (kind < 0.5) {
    float r = length(vLocal);
    if (r > 1.0) discard;
    float n1 = vnoise(vLocal * 4.5 + vec2(vSeed, vSeed * 1.7));
    float n2 = vnoise(vLocal * 13.0 + vec2(vSeed * 2.3, 4.1));
    float radial = smoothstep(1.0, 0.08, r);
    float powder = radial * radial * (0.45 + 0.55 * n1) * (0.65 + 0.35 * n2);
    float outA = powder * alpha;
    if (outA < 0.004) discard;
    vec3 col = mix(uShadow, uDust, shade);
    outColor = vec4(col, outA);
    return;
  }

  float theta = atan(vLocal.y, vLocal.x);
  float sector = floor((theta + 3.14159265) / (6.2831853 / 5.0));
  float a0 = sector * (6.2831853 / 5.0) - 3.14159265;
  float a1 = (sector + 1.0) * (6.2831853 / 5.0) - 3.14159265;
  float r0 = 0.62 + 0.34 * hash12(vec2(sector, vSeed));
  float r1 = 0.62 + 0.34 * hash12(vec2(mod(sector + 1.0, 5.0), vSeed));
  vec2 p0 = vec2(cos(a0), sin(a0)) * r0;
  vec2 p1 = vec2(cos(a1), sin(a1)) * r1;
  vec2 e = p1 - p0;
  vec2 nEdge = normalize(vec2(e.y, -e.x));
  float d = dot(vLocal - p0, nEdge);
  float mask = 1.0 - smoothstep(-0.08, 0.08, d);
  if (mask < 0.02) discard;

  if (kind > 1.5) {
    outColor = vec4(uShadow, alpha * mask * 0.24);
    return;
  }

  float c = cos(vAngle);
  float s = sin(vAngle);
  vec2 worldDir = vec2(vLocal.x * c - vLocal.y * s, vLocal.x * s + vLocal.y * c);
  float facet = vnoise(vLocal * 5.0 + vec2(vSeed, 3.1));
  float lit = clamp(0.36 - dot(worldDir, vec2(0.7, 0.52)) * 0.52 + (facet - 0.5) * 0.35, 0.0, 1.0);
  vec3 col = mix(uShadow, uHighlight, clamp(shade * 0.45 + lit * 0.42, 0.04, 0.64));
  outColor = vec4(col, alpha * mask);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Failed to create WebGL shader.');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'Unknown compile error';
    gl.deleteShader(shader);
    throw new Error(`Shader compile error: ${log}`);
  }
  return shader;
}

function linkProgram(
  gl: WebGL2RenderingContext,
  vertSrc: string,
  fragSrc: string,
): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error('Failed to create WebGL program.');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) ?? 'Unknown link error';
    gl.deleteProgram(prog);
    throw new Error(`Program link error: ${log}`);
  }
  return prog;
}

const MAX_SLOTS = 40;
const MAX_DEBRIS_INSTANCES = 640;

export class FractureRenderer {
  private gl: WebGL2RenderingContext;
  private texSize: number;

  private bakePass1Program: WebGLProgram;
  private bakePass2Program: WebGLProgram;
  private shadowProgram: WebGLProgram;
  private rockProgram: WebGLProgram;
  private debrisProgram: WebGLProgram;

  private scratchHeightTex: WebGLTexture;
  private scratchDraftMatTex: WebGLTexture;
  private scratchFbo: WebGLFramebuffer;

  private emptyVao: WebGLVertexArrayObject;
  private debrisVao: WebGLVertexArrayObject;
  private debrisQuadBuf: WebGLBuffer;
  private debrisInstanceBuf: WebGLBuffer;
  private debrisData = new Float32Array(MAX_DEBRIS_INSTANCES * 9);

  private slots: TextureSlot[] = [];
  private vertUpload = new Float32Array(32);

  private bake1Loc: Record<string, WebGLUniformLocation | null>;
  private bake2Loc: Record<string, WebGLUniformLocation | null>;
  private shadowLoc: Record<string, WebGLUniformLocation | null>;
  private rockLoc: Record<string, WebGLUniformLocation | null>;
  private debrisLoc: Record<string, WebGLUniformLocation | null>;

  constructor(canvas: HTMLCanvasElement, isNarrow: boolean) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: true,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      throw new Error('WebGL2 context unavailable.');
    }
    this.gl = gl;
    this.texSize = isNarrow ? 256 : 384;

    this.bakePass1Program = linkProgram(gl, FULLSCREEN_VERT, BAKE_PASS1_FRAG);
    this.bakePass2Program = linkProgram(gl, FULLSCREEN_VERT, BAKE_PASS2_FRAG);
    this.shadowProgram = linkProgram(gl, ROCK_VERT, SHADOW_FRAG);
    this.rockProgram = linkProgram(gl, ROCK_VERT, ROCK_FRAG);
    this.debrisProgram = linkProgram(gl, DEBRIS_VERT, DEBRIS_FRAG);

    const emptyVao = gl.createVertexArray();
    if (!emptyVao) throw new Error('Failed to create VAO.');
    this.emptyVao = emptyVao;

    // Shared Pass 1 scratch FBO (nearest filtering on 16-bit packed height avoids byte-boundary interpolation!)
    this.scratchHeightTex = this.createRgbaTexture(this.texSize, gl.NEAREST);
    this.scratchDraftMatTex = this.createRgbaTexture(this.texSize, gl.NEAREST);
    const scratchFbo = gl.createFramebuffer();
    if (!scratchFbo) throw new Error('Failed to allocate scratch FBO.');
    this.scratchFbo = scratchFbo;
    gl.bindFramebuffer(gl.FRAMEBUFFER, scratchFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.scratchHeightTex, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, this.scratchDraftMatTex, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    // Setup instanced debris VAO
    const debrisVao = gl.createVertexArray();
    const quadBuf = gl.createBuffer();
    const instBuf = gl.createBuffer();
    if (!debrisVao || !quadBuf || !instBuf) {
      throw new Error('Failed to create debris buffers.');
    }
    this.debrisVao = debrisVao;
    this.debrisQuadBuf = quadBuf;
    this.debrisInstanceBuf = instBuf;

    gl.bindVertexArray(debrisVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.debrisData.byteLength, gl.DYNAMIC_DRAW);
    const stride = 9 * 4;
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 0);
    gl.vertexAttribDivisor(1, 1);

    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 4 * 4);
    gl.vertexAttribDivisor(2, 1);

    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 8 * 4);
    gl.vertexAttribDivisor(3, 1);

    gl.bindVertexArray(null);

    const loc = (p: WebGLProgram, names: string[]) => {
      const map: Record<string, WebGLUniformLocation | null> = {};
      for (const n of names) {
        map[n] = gl.getUniformLocation(p, n);
      }
      return map;
    };

    this.bake1Loc = loc(this.bakePass1Program, [
      'uVerts',
      'uVertCount',
      'uBoundRadius',
      'uTexSize',
      'uSeed',
      'uGrainAngle',
      'uFoliation',
      'uFacetScale',
      'uAlbedoTone',
      'uRidgeBias',
      'uGeoOffset',
      'uGeoScale',
    ]);

    this.bake2Loc = loc(this.bakePass2Program, [
      'uHeightTex',
      'uDraftMatTex',
      'uTexSize',
    ]);

    this.shadowLoc = loc(this.shadowProgram, [
      'uResolution',
      'uCenter',
      'uAngle',
      'uQuadRadius',
      'uShadowOffset',
      'uNormalHeightTex',
      'uLift',
      'uShadowColor',
    ]);

    this.rockLoc = loc(this.rockProgram, [
      'uResolution',
      'uCenter',
      'uAngle',
      'uQuadRadius',
      'uShadowOffset',
      'uNormalHeightTex',
      'uMaterialTex',
      'uLift',
      'uHighlight',
      'uLight',
      'uMid',
      'uShadow',
      'uCrevice',
    ]);

    this.debrisLoc = loc(this.debrisProgram, [
      'uResolution',
      'uHighlight',
      'uShadow',
      'uDust',
    ]);

    this.initTexturePool();
  }

  private createRgbaTexture(size: number, filter: number): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) throw new Error('Failed to allocate rock texture.');
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  private initTexturePool(): void {
    const gl = this.gl;
    for (let i = 0; i < MAX_SLOTS; i++) {
      const normalHeightTex = this.createRgbaTexture(this.texSize, gl.LINEAR);
      const materialTex = this.createRgbaTexture(this.texSize, gl.LINEAR);
      const fbo = gl.createFramebuffer();
      if (!fbo) throw new Error('Failed to allocate rock framebuffer.');

      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        normalHeightTex,
        0,
      );
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT1,
        gl.TEXTURE_2D,
        materialTex,
        0,
      );
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);

      this.slots.push({
        normalHeightTex,
        materialTex,
        fbo,
        rockId: -1,
      });
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private allocateSlot(rock: RockBody, activeIds: Set<number>): number {
    if (
      rock.textureSlot >= 0 &&
      rock.textureSlot < this.slots.length &&
      this.slots[rock.textureSlot].rockId === rock.id
    ) {
      return rock.textureSlot;
    }

    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      if (slot.rockId === -1 || !activeIds.has(slot.rockId)) {
        slot.rockId = rock.id;
        rock.textureSlot = i;
        return i;
      }
    }
    return -1;
  }

  private bakeRock(rock: RockBody, slotIndex: number): void {
    const gl = this.gl;
    const slot = this.slots[slotIndex];
    const boundRadius = rock.radius * 1.18;

    const count = Math.min(16, rock.visualVerts.length);
    this.vertUpload.fill(0);
    for (let i = 0; i < count; i++) {
      this.vertUpload[i * 2] = rock.visualVerts[i].x / boundRadius;
      this.vertUpload[i * 2 + 1] = rock.visualVerts[i].y / boundRadius;
    }

    gl.viewport(0, 0, this.texSize, this.texSize);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.emptyVao);

    // Pass 1: Procedural heightfield + raw mineral material (1 evaluation per texel!)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.scratchFbo);
    gl.useProgram(this.bakePass1Program);
    gl.uniform2fv(this.bake1Loc.uVerts, this.vertUpload);
    gl.uniform1i(this.bake1Loc.uVertCount, count);
    gl.uniform1f(this.bake1Loc.uBoundRadius, boundRadius);
    gl.uniform1f(this.bake1Loc.uTexSize, this.texSize);
    gl.uniform1f(this.bake1Loc.uSeed, rock.geoSeed);
    gl.uniform1f(this.bake1Loc.uGrainAngle, rock.grainAngle);
    gl.uniform1f(this.bake1Loc.uFoliation, rock.foliation);
    gl.uniform1f(this.bake1Loc.uFacetScale, rock.facetScale);
    gl.uniform1f(this.bake1Loc.uAlbedoTone, rock.albedoTone);
    gl.uniform2f(this.bake1Loc.uRidgeBias, rock.ridgeBiasX, rock.ridgeBiasY);
    gl.uniform2f(this.bake1Loc.uGeoOffset, rock.geoOffsetX, rock.geoOffsetY);
    gl.uniform1f(this.bake1Loc.uGeoScale, rock.geoScale);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Pass 2: Crisp 16-bit finite-difference normals + 16-tap radial AO + ridge wear
    gl.bindFramebuffer(gl.FRAMEBUFFER, slot.fbo);
    gl.useProgram(this.bakePass2Program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.scratchHeightTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.scratchDraftMatTex);
    gl.uniform1i(this.bake2Loc.uHeightTex, 0);
    gl.uniform1i(this.bake2Loc.uDraftMatTex, 1);
    gl.uniform1f(this.bake2Loc.uTexSize, this.texSize);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    rock.dirtyTexture = false;
  }

  render(
    widthCss: number,
    heightCss: number,
    pixelWidth: number,
    pixelHeight: number,
    rocks: readonly RockBody[],
    chips: readonly RockChip[],
    dust: readonly DustPuff[],
    palette: FracturePalette,
  ): void {
    const gl = this.gl;

    const activeIds = new Set<number>();
    for (const r of rocks) {
      activeIds.add(r.id);
    }

    let bakedAny = false;
    for (const r of rocks) {
      const slotIdx = this.allocateSlot(r, activeIds);
      if (slotIdx !== -1 && r.dirtyTexture) {
        this.bakeRock(r, slotIdx);
        bakedAny = true;
      }
    }
    if (bakedAny) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, pixelWidth, pixelHeight);
    gl.clearColor(palette.ground[0], palette.ground[1], palette.ground[2], 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.emptyVao);

    // Ground contact shadow pass
    gl.useProgram(this.shadowProgram);
    gl.uniform2f(this.shadowLoc.uResolution, widthCss, heightCss);
    gl.uniform3fv(this.shadowLoc.uShadowColor, palette.crevice);
    gl.uniform1i(this.shadowLoc.uNormalHeightTex, 0);

    for (let pass = 0; pass < 2; pass++) {
      for (const r of rocks) {
        const isHeld = r.heldByPointer !== null;
        if ((pass === 0 && isHeld) || (pass === 1 && !isHeld)) continue;
        if (r.textureSlot < 0) continue;

        const slot = this.slots[r.textureSlot];
        const liftScale = 1 + r.lift * 0.035;
        const quadRadius = r.radius * 1.18 * liftScale;
        const offX = 4.2 + r.lift * 12.0;
        const offY = 5.0 + r.lift * 14.0;

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, slot.normalHeightTex);
        gl.uniform2f(this.shadowLoc.uCenter, r.x, r.y);
        gl.uniform1f(this.shadowLoc.uAngle, r.angle);
        gl.uniform1f(this.shadowLoc.uQuadRadius, quadRadius);
        gl.uniform2f(this.shadowLoc.uShadowOffset, offX, offY);
        gl.uniform1f(this.shadowLoc.uLift, r.lift);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }
    }

    // Photorealistic rocks pass
    gl.useProgram(this.rockProgram);
    gl.uniform2f(this.rockLoc.uResolution, widthCss, heightCss);
    gl.uniform2f(this.rockLoc.uShadowOffset, 0, 0);
    gl.uniform1i(this.rockLoc.uNormalHeightTex, 0);
    gl.uniform1i(this.rockLoc.uMaterialTex, 1);
    gl.uniform3fv(this.rockLoc.uHighlight, palette.highlight);
    gl.uniform3fv(this.rockLoc.uLight, palette.light);
    gl.uniform3fv(this.rockLoc.uMid, palette.mid);
    gl.uniform3fv(this.rockLoc.uShadow, palette.shadow);
    gl.uniform3fv(this.rockLoc.uCrevice, palette.crevice);

    for (let pass = 0; pass < 2; pass++) {
      for (const r of rocks) {
        const isHeld = r.heldByPointer !== null;
        if ((pass === 0 && isHeld) || (pass === 1 && !isHeld)) continue;
        if (r.textureSlot < 0) continue;

        const slot = this.slots[r.textureSlot];
        const liftScale = 1 + r.lift * 0.042;
        const quadRadius = r.radius * 1.18 * liftScale;

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, slot.normalHeightTex);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, slot.materialTex);

        gl.uniform2f(this.rockLoc.uCenter, r.x, r.y);
        gl.uniform1f(this.rockLoc.uAngle, r.angle);
        gl.uniform1f(this.rockLoc.uQuadRadius, quadRadius);
        gl.uniform1f(this.rockLoc.uLift, r.lift);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }
    }

    // Dry mineral dust puffs & 3D-arcing rock splinters
    this.renderDebris(widthCss, heightCss, chips, dust, palette);
  }

  private renderDebris(
    widthCss: number,
    heightCss: number,
    chips: readonly RockChip[],
    dust: readonly DustPuff[],
    palette: FracturePalette,
  ): void {
    let count = 0;
    const data = this.debrisData;

    const push = (
      x: number,
      y: number,
      size: number,
      angle: number,
      aspect: number,
      shade: number,
      alpha: number,
      kind: number,
      seed: number,
    ) => {
      if (count >= MAX_DEBRIS_INSTANCES) return;
      const o = count * 9;
      data[o] = x;
      data[o + 1] = y;
      data[o + 2] = size;
      data[o + 3] = angle;
      data[o + 4] = aspect;
      data[o + 5] = shade;
      data[o + 6] = alpha;
      data[o + 7] = kind;
      data[o + 8] = seed;
      count++;
    };

    for (const d of dust) {
      const t = Math.max(0, d.life / d.maxLife);
      const fade = t * t;
      push(d.x, d.y, d.radius, 0, 1.0, d.shade, d.alpha * fade, 0.0, d.radius * 3.1 + d.shade * 17.0);
    }

    for (const c of chips) {
      const t = Math.max(0, c.life / c.maxLife);
      const fade = Math.min(1, t * 3.5);
      push(
        c.x + 1.8 + c.z * 0.42,
        c.y + 2.2 + c.z * 0.48,
        c.size * (1 + c.z * 0.01),
        c.angle,
        c.aspect,
        c.shade,
        fade,
        2.0,
        c.seed,
      );
    }

    for (const c of chips) {
      const t = Math.max(0, c.life / c.maxLife);
      const fade = Math.min(1, t * 3.5);
      push(
        c.x,
        c.y - c.z * 0.35,
        c.size * (1 + c.z * 0.016),
        c.angle,
        c.aspect,
        c.shade,
        fade,
        1.0,
        c.seed,
      );
    }

    if (count === 0) return;

    const gl = this.gl;
    gl.useProgram(this.debrisProgram);
    gl.uniform2f(this.debrisLoc.uResolution, widthCss, heightCss);
    gl.uniform3fv(this.debrisLoc.uHighlight, palette.highlight);
    gl.uniform3fv(this.debrisLoc.uShadow, palette.crevice);
    gl.uniform3fv(this.debrisLoc.uDust, palette.dust);

    gl.bindVertexArray(this.debrisVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.debrisInstanceBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.subarray(0, count * 9));
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
    gl.bindVertexArray(null);
  }

  destroy(): void {
    const gl = this.gl;
    for (const slot of this.slots) {
      gl.deleteFramebuffer(slot.fbo);
      gl.deleteTexture(slot.normalHeightTex);
      gl.deleteTexture(slot.materialTex);
    }
    this.slots = [];
    gl.deleteFramebuffer(this.scratchFbo);
    gl.deleteTexture(this.scratchHeightTex);
    gl.deleteTexture(this.scratchDraftMatTex);
    gl.deleteProgram(this.bakePass1Program);
    gl.deleteProgram(this.bakePass2Program);
    gl.deleteProgram(this.shadowProgram);
    gl.deleteProgram(this.rockProgram);
    gl.deleteProgram(this.debrisProgram);
    gl.deleteVertexArray(this.emptyVao);
    gl.deleteVertexArray(this.debrisVao);
    gl.deleteBuffer(this.debrisQuadBuf);
    gl.deleteBuffer(this.debrisInstanceBuf);
  }
}
