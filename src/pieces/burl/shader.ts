import { ANGLES } from './growth.ts';

export const BURL_VERTEX = /* glsl */ `
  void main() {
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/**
 * Prints the trunk like an inked block: raised late wood takes ink, soft early wood stays paper.
 * Each pixel searches the ring table for the second it belongs to.
 */
export const BURL_FRAGMENT = /* glsl */ `
  precision highp float;
  precision highp sampler2D;

  uniform sampler2D uRings;
  uniform sampler2D uPlainWidth;
  uniform vec2 uCenter;
  uniform float uUnit;
  uniform int uLive;
  uniform float uLiveAge;
  uniform float uBark;
  uniform float uSeed;
  uniform vec2 uHand;
  uniform vec2 uRead;
  uniform vec3 uInk;
  uniform vec3 uPaper;

  out vec4 outColor;

  const float TAU = 6.28318530718;

  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21) + uSeed);
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float grain(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
      f.y);
  }

  float edgeOf(int ring, float turn) {
    float x = turn * float(${ANGLES});
    int i = int(floor(x));
    float a = texelFetch(uRings, ivec2(i & ${ANGLES - 1}, ring), 0).r;
    float b = texelFetch(uRings, ivec2((i + 1) & ${ANGLES - 1}, ring), 0).r;
    return mix(a, b, x - floor(x));
  }

  /** Area under one ring's ink ramp, so thin rings average cleanly instead of shimmering */
  float inkArea(float x, float from, float to) {
    float whole = floor(x);
    float f = x - whole;
    float ramp = to - from;
    float rise = clamp(f - from, 0.0, ramp);
    float full = 0.5 * ramp + 1.0 - to;
    return whole * full + 0.5 * rise * rise / ramp + max(0.0, f - to);
  }

  /** Cracks that open from the heart as the finished trunk dries */
  float checks(vec2 p, float r, float rim, float px) {
    float open = 0.0;
    for (int n = 0; n < 5; n++) {
      float id = float(n);
      float reach = rim * (0.24 + 0.6 * hash(vec2(id, 9.0))) * uBark;
      float bend = (grain(vec2(r * 9.0, id * 7.0)) - 0.5) * 0.22 + (grain(vec2(r * 60.0, id * 3.0)) - 0.5) * 0.016 / max(r, 0.05);
      float a = TAU * (id + 0.75 * hash(vec2(id, 2.0))) / 5.0 + bend;
      vec2 dir = vec2(cos(a), sin(a));
      float side = abs(p.x * dir.y - p.y * dir.x);
      float gape = 0.0085 * uBark * (1.0 - r / max(reach, 1e-3));
      open = max(open, step(0.0, dot(p, dir)) * step(r, reach) * smoothstep(0.7, -0.7, (side - gape) * px));
    }
    return open;
  }

  void main() {
    vec2 p = (gl_FragCoord.xy - uCenter) / uUnit;
    float r = length(p);
    float turn = fract(atan(p.y, p.x) / TAU);

    // The block is cut by hand and by saw, so no line is perfectly true
    r += (grain(p * 46.0) - 0.5) * 0.0032 * smoothstep(0.02, 0.2, r);

    float rim = edgeOf(uLive, turn);
    float px = uUnit;
    float tooth = grain(p * uUnit * 0.9) * 0.6 + grain(p * 130.0) * 0.4;
    float ink = 0.0;

    if (r < rim) {
      int lo = 0;
      int hi = uLive;
      for (int n = 0; n < 6; n++) {
        if (lo >= hi) break;
        int mid = (lo + hi) / 2;
        if (edgeOf(mid, turn) > r) hi = mid; else lo = mid + 1;
      }
      float outer = edgeOf(lo, turn);
      float inner = lo == 0 ? 0.0 : edgeOf(lo - 1, turn);
      float width = max(outer - inner, 1e-5);
      float along = (r - inner) / width;
      if (lo == uLive) along *= uLiveAge;

      float tilt = (edgeOf(lo, turn + 0.002) - edgeOf(lo, turn - 0.002)) / (0.004 * TAU * max(r, 0.01));
      float half_ = 0.5 * sqrt(1.0 + tilt * tilt) / (width * px);

      // Wood that was held back is dense and takes more ink; wood that was drawn out stays pale
      float crowd = texelFetch(uPlainWidth, ivec2(lo, 0), 0).r / width;
      float late = clamp(0.46 * pow(crowd, 0.55), 0.12, 0.94);
      float from = 1.0 - late;
      float to = from + min(late * 0.7, 0.06 + 2.5 / (width * px));
      half_ = min(half_, 2.0);
      ink = (inkArea(along + half_ + 1.0, from, to) - inkArea(along - half_ + 1.0, from, to)) / (2.0 * half_);

      // Rays: fine cuts from the heart outward, spaced evenly however far out they are
      float octave = floor(log2(max(r, 0.03) * 24.0));
      float rays = 40.0 * exp2(octave);
      float ray = grain(vec2(turn * rays * 4.0, r * 9.0 + octave * 17.0));
      ink *= 1.0 - 0.8 * smoothstep(0.7, 0.88, ray);

      float pores = smoothstep(0.7, 0.92, grain(p * 210.0));
      ink = mix(ink, max(ink, 0.5), pores * 0.3 * (1.0 - ink));

      if (uBark > 0.0) ink *= 1.0 - checks(p, r, rim, px);

      float isRead = step(abs(float(lo) - uRead.x), 0.5);
      ink = mix(ink, mix(ink * 0.42, 1.0, isRead), uRead.y);

      ink *= 1.0 - 0.34 * smoothstep(0.52, 0.86, tooth);
      ink *= 0.9 + 0.1 * grain(p * 5.0);
    }

    // The living edge, thicker where a hand is on it; at the end it hardens into bark
    float away = abs(turn - uHand.x);
    away = min(away, 1.0 - away) * TAU * max(rim, 0.12);
    float near = exp(-0.5 * away * away / 0.012) * uHand.y;
    float around = turn * TAU;
    vec2 onRim = vec2(cos(around), sin(around));
    float bark = uBark * (0.014 + 0.026 * grain(onRim * 9.0) + 0.012 * grain(onRim * 34.0));
    float line = 0.9 + 2.6 * near;
    float outside = (r - rim) * px;
    float skin = smoothstep(line + 0.7, line - 0.7, abs(outside));
    float crust = smoothstep(-0.7, 0.7, outside) * smoothstep(0.8, -0.8, outside - bark * px);
    float fissure = abs(grain(onRim * 26.0 + (r - rim) * 14.0) - 0.5);
    crust *= 1.0 - smoothstep(0.035, 0.012, fissure) * smoothstep(1.5, 4.0, outside);
    ink = max(ink, max(skin, crust * step(0.001, uBark)));

    float fibre = (hash(gl_FragCoord.xy) - 0.5) * 0.018;
    outColor = vec4(mix(uPaper, uInk, clamp(ink, 0.0, 1.0) * 0.96) + fibre, 1.0);
  }
`;
