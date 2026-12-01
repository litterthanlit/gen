export const FULLSCREEN_VERT = `#version 300 es
precision highp float;

out vec2 v_uv;

void main() {
  vec2 pos = vec2(
    (gl_VertexID == 1) ? 3.0 : -1.0,
    (gl_VertexID == 2) ? 3.0 : -1.0
  );
  v_uv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

export const DECAY_FRAG = `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_prev;
uniform float u_decay;
uniform float u_dither;
uniform float u_frame;

out vec4 outColor;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec3 prev = texture(u_prev, v_uv).rgb;
  vec3 next = prev * u_decay;

  if (u_dither > 0.0) {
    float n1 = hash12(gl_FragCoord.xy + u_frame * 17.13);
    float n2 = hash12(gl_FragCoord.yx + u_frame * 31.71 + 9.2);
    next = max(vec3(0.0), next + (n1 - n2) * u_dither - 0.0008);
  }

  outColor = vec4(next, 1.0);
}
`;

export const FILAMENT_VERT = `#version 300 es
precision highp float;

// Per-instance: a_seg = (x0, y0, x1, y1), a_ink = (r, g, b, halfWidth)
layout(location = 0) in vec4 a_seg;
layout(location = 1) in vec4 a_ink;

uniform vec2 u_resolution;
uniform float u_radianceScale;

out vec2 v_local;
out float v_halfLen;
out float v_halfWidth;
out vec3 v_color;

void main() {
  vec2 p0 = a_seg.xy;
  vec2 p1 = a_seg.zw;
  vec2 delta = p1 - p0;
  float len = length(delta);
  vec2 dir = (len > 0.001) ? (delta / len) : vec2(1.0, 0.0);
  vec2 normal = vec2(-dir.y, dir.x);

  float halfLen = len * 0.5;
  float halfWidth = max(0.35, a_ink.w);
  float pad = 1.25;
  float extAlong = halfLen + halfWidth + pad;
  float extAcross = halfWidth + pad;

  // Triangle strip corners: (-1,-1), (1,-1), (-1,1), (1,1)
  float cornerX = (gl_VertexID == 1 || gl_VertexID == 3) ? 1.0 : -1.0;
  float cornerY = (gl_VertexID >= 2) ? 1.0 : -1.0;

  vec2 center = (p0 + p1) * 0.5;
  vec2 local = vec2(cornerX * extAlong, cornerY * extAcross);
  vec2 pixelPos = center + dir * local.x + normal * local.y;

  vec2 ndc = vec2(
    (pixelPos.x / u_resolution.x) * 2.0 - 1.0,
    1.0 - (pixelPos.y / u_resolution.y) * 2.0
  );

  v_local = local;
  v_halfLen = halfLen;
  v_halfWidth = halfWidth;
  v_color = a_ink.rgb * u_radianceScale;
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

export const FILAMENT_FRAG = `#version 300 es
precision highp float;

in vec2 v_local;
in float v_halfLen;
in float v_halfWidth;
in vec3 v_color;

out vec4 outColor;

void main() {
  vec2 q = vec2(max(abs(v_local.x) - v_halfLen, 0.0), abs(v_local.y));
  float dist = length(q);
  float alpha = 1.0 - smoothstep(max(0.0, v_halfWidth - 0.55), v_halfWidth + 1.15, dist);
  if (alpha <= 0.001) {
    discard;
  }
  outColor = vec4(v_color * alpha, alpha);
}
`;

export const COMPOSITE_FRAG = `#version 300 es
precision highp float;

in vec2 v_uv;

uniform sampler2D u_accum;
uniform vec2 u_resolution;
uniform float u_dpr;
uniform float u_invRadianceScale;
uniform vec3 u_ground;
uniform vec3 u_warmCore;
uniform vec3 u_warmLight;
uniform vec3 u_coolCore;
uniform vec3 u_coolLight;
uniform int u_eddyCount;
// xy = pixel pos (top-left origin), z = spin (+1/-1), w = presence (1 + hover/grab)
uniform vec4 u_eddies[8];
// x = pulse strength, y = pulse radius in pixels
uniform vec2 u_pulses[8];

out vec4 outColor;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 linearToSrgb(vec3 lin) {
  vec3 c = clamp(lin, 0.0, 1.0);
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

void main() {
  vec3 radiance = texture(u_accum, v_uv).rgb * u_invRadianceScale;

  // Live razor-sharp optical focal cores & transient pulse rings at exact eddy coordinates
  vec2 fragPos = vec2(gl_FragCoord.x, u_resolution.y - gl_FragCoord.y);

  for (int i = 0; i < 8; i++) {
    if (i >= u_eddyCount) {
      break;
    }
    vec4 eddy = u_eddies[i];
    vec2 diff = fragPos - eddy.xy;
    float d = length(diff) / u_dpr;

    bool isWarm = eddy.z > 0.0;
    vec3 coreTint = isWarm ? u_warmCore : u_coolCore;
    vec3 peakTint = isWarm ? u_warmLight : u_coolLight;

    float presence = eddy.w;
    float pinRadius = 2.1 + (presence - 1.0) * 0.9;
    float pin = 1.0 - smoothstep(pinRadius * 0.45, pinRadius + 1.1, d);
    float airy = exp(-d * 0.17) * (0.28 + (presence - 1.0) * 0.34);

    radiance += peakTint * (pin * 2.2) + coreTint * airy;

    vec2 pulse = u_pulses[i];
    if (pulse.x > 0.01) {
      float ringDist = abs(d - pulse.y / u_dpr);
      float ring = exp(-ringDist * ringDist * 0.09) * pulse.x * 0.55;
      radiance += mix(coreTint, peakTint, 0.45) * ring;
    }
  }

  // Chroma-preserving filmic compression: midtones hold full Beni/Yamabuki/Gunjo/Hisui saturation,
  // while high-exposure caustic crossings roll onto tinted shell/celadon light (never stark white)
  float peak = max(radiance.r, max(radiance.g, radiance.b));
  vec3 chromatic = radiance / (1.0 + peak * 0.92);

  float warmBias = clamp(0.5 + (radiance.r - radiance.b) * 1.6, 0.0, 1.0);
  vec3 highlightTint = mix(u_coolLight, u_warmLight, warmBias);
  float shoulder = clamp((peak - 1.35) / (peak + 4.2), 0.0, 0.48);
  vec3 mapped = mix(chromatic, highlightTint * (peak / (peak + 1.35)), shoulder);

  vec3 paperSpan = max(vec3(0.0), vec3(0.95, 0.925, 0.89) - u_ground);
  vec3 linearFinal = u_ground + clamp(mapped, 0.0, 1.0) * paperSpan;

  vec3 srgb = linearToSrgb(linearFinal);

  // Static fine silver-halide grain to prevent 8-bit shadow banding
  float grain = (hash12(gl_FragCoord.xy) - 0.5) * 0.011;
  srgb = clamp(srgb + grain, 0.0, 1.0);

  outColor = vec4(srgb, 1.0);
}
`;
