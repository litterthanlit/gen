/**
 * Shared algorithmic art utilities: deterministic PRNG, 2D gradient & curl noise,
 * token-driven RGB color math (zero hex literals), archival paper grain, and
 * gallery print framing.
 */

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface ArtFrame {
  /** Outer print sheet rectangle (including crisp hairline frame) */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Inner artwork composition rectangle inside the print margin */
  innerX: number;
  innerY: number;
  innerW: number;
  innerH: number;
}

export function randomSeed(): number {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] || 0x9e3779b9;
  }
  return ((Math.random() * 0xffffffff) >>> 0) || 0x9e3779b9;
}

export function formatSeed(seed: number): string {
  return (seed >>> 0).toString(16).padStart(8, '0').slice(0, 6);
}

/** Deterministic Mulberry32 PRNG returning floats in [0, 1) */
export function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randRange(rng: () => number, min: number, max: number): number {
  return min + rng() * (max - min);
}

export function randInt(rng: () => number, min: number, max: number): number {
  return Math.floor(min + rng() * (max - min + 1));
}

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0 || 1), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Seeded 2D quintic gradient noise with FBM and divergence-free curl */
export class Noise2D {
  private readonly perm = new Uint8Array(512);
  private readonly gradX = new Float32Array(256);
  private readonly gradY = new Float32Array(256);

  constructor(seed: number) {
    const rng = createPrng(seed);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) {
      p[i] = i;
      const angle = rng() * Math.PI * 2;
      this.gradX[i] = Math.cos(angle);
      this.gradY[i] = Math.sin(angle);
    }
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = p[i];
      p[i] = p[j];
      p[j] = tmp;
    }
    for (let i = 0; i < 512; i++) {
      this.perm[i] = p[i & 255];
    }
  }

  sample(x: number, y: number): number {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;

    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
    const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);

    const X = xi & 255;
    const Y = yi & 255;

    const aa = this.perm[this.perm[X] + Y];
    const ab = this.perm[this.perm[X] + Y + 1];
    const ba = this.perm[this.perm[X + 1] + Y];
    const bb = this.perm[this.perm[X + 1] + Y + 1];

    const d00 = this.gradX[aa] * xf + this.gradY[aa] * yf;
    const d10 = this.gradX[ba] * (xf - 1) + this.gradY[ba] * yf;
    const d01 = this.gradX[ab] * xf + this.gradY[ab] * (yf - 1);
    const d11 = this.gradX[bb] * (xf - 1) + this.gradY[bb] * (yf - 1);

    const nx0 = d00 + u * (d10 - d00);
    const nx1 = d01 + u * (d11 - d01);
    return nx0 + v * (nx1 - nx0);
  }

  fbm(x: number, y: number, octaves = 3, lacunarity = 2.05, gain = 0.5): number {
    let sum = 0;
    let amp = 0.5;
    let freq = 1;
    let norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += amp * this.sample(x * freq, y * freq);
      norm += amp;
      freq *= lacunarity;
      amp *= gain;
    }
    return norm > 0 ? sum / norm : 0;
  }

  /** Divergence-free 2D curl vector for laminar, non-clumping fluid ribbons */
  curl(x: number, y: number, eps = 0.015): { vx: number; vy: number } {
    const n1 = this.fbm(x, y + eps, 3);
    const n2 = this.fbm(x, y - eps, 3);
    const n3 = this.fbm(x + eps, y, 3);
    const n4 = this.fbm(x - eps, y, 3);
    const dndy = (n1 - n2) / (2 * eps);
    const dndx = (n3 - n4) / (2 * eps);
    const len = Math.hypot(dndy, -dndx) || 1;
    return { vx: dndy / len, vy: -dndx / len };
  }
}

export function readCssToken(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export function parseCssColor(value: string): RgbColor {
  const trimmed = value.trim();
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);
    if (hex.length === 3) {
      return {
        r: parseInt(hex[0] + hex[0], 16),
        g: parseInt(hex[1] + hex[1], 16),
        b: parseInt(hex[2] + hex[2], 16),
      };
    }
    if (hex.length >= 6) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
      };
    }
  }
  const match = trimmed.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  if (match) {
    return {
      r: Number(match[1]),
      g: Number(match[2]),
      b: Number(match[3]),
    };
  }
  return { r: 24, g: 22, b: 20 };
}

export function mixRgb(a: RgbColor, b: RgbColor, t: number): RgbColor {
  const k = clamp(t, 0, 1);
  return {
    r: a.r + (b.r - a.r) * k,
    g: a.g + (b.g - a.g) * k,
    b: a.b + (b.b - a.b) * k,
  };
}

export function rgbOf(c: RgbColor): string {
  return `rgb(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)})`;
}

export function rgbaOf(c: RgbColor, alpha: number): string {
  return `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${clamp(alpha, 0, 1).toFixed(3)})`;
}

/** Subtle archival cotton-rag / darkroom tooth grain (cached 112x112 tile, zero hex literals) */
export function buildArchivalGrain(
  ctx: CanvasRenderingContext2D,
  ink: RgbColor,
  paper: RgbColor,
  intensity = 14,
): CanvasPattern | null {
  const size = 112;
  const tile = document.createElement('canvas');
  tile.width = size;
  tile.height = size;
  const tctx = tile.getContext('2d');
  if (!tctx) return null;

  const img = tctx.createImageData(size, size);
  const data = img.data;
  const rng = createPrng(0x7f4a7c15);
  for (let i = 0; i < data.length; i += 4) {
    const v = rng();
    const c = v > 0.5 ? ink : paper;
    data[i] = Math.round(c.r);
    data[i + 1] = Math.round(c.g);
    data[i + 2] = Math.round(c.b);
    data[i + 3] = Math.round(Math.abs(v - 0.5) * intensity);
  }
  tctx.putImageData(img, 0, 0);
  return ctx.createPattern(tile, 'repeat');
}

/**
 * Computes a calm, museum-mounted print frame beneath the quiet gallery strip.
 * Adapts cleanly from wide desktop monitors down to 320px/390px phones.
 */
export function computeArtFrame(width: number, height: number, topInset: number): ArtFrame {
  const padX = clamp(Math.round(width * 0.045), 14, 48);
  const padTop = topInset + clamp(Math.round(height * 0.02), 8, 22);
  const padBottom = clamp(Math.round(height * 0.04), 16, 40);

  const availW = Math.max(200, width - padX * 2);
  const availH = Math.max(200, height - padTop - padBottom);

  // Maintain architectural gallery-sheet proportions without feeling cramped on mobile
  const maxAspect = 1.56;
  const minAspect = 0.66;
  let w = availW;
  let h = availH;
  if (w / h > maxAspect) {
    w = Math.round(h * maxAspect);
  } else if (w / h < minAspect) {
    h = Math.round(w / minAspect);
  }

  const x = Math.round((width - w) * 0.5);
  const y = Math.round(padTop + (availH - h) * 0.5);

  const innerPad = clamp(Math.round(Math.min(w, h) * 0.042), 10, 32);
  return {
    x,
    y,
    w,
    h,
    innerX: x + innerPad,
    innerY: y + innerPad,
    innerW: Math.max(120, w - innerPad * 2),
    innerH: Math.max(120, h - innerPad * 2),
  };
}

/** Exports the framed print area cleanly from the live canvas (free of header chrome) */
export function exportFramePng(
  canvas: HTMLCanvasElement,
  frame: ArtFrame,
  dpr: number,
  groundCss: string,
  filename: string,
): { dataUrl: string; filename: string } | null {
  try {
    const pad = Math.round(Math.min(frame.w, frame.h) * 0.04);
    const sx = Math.max(0, Math.round((frame.x - pad) * dpr));
    const sy = Math.max(0, Math.round((frame.y - pad) * dpr));
    const sw = Math.min(canvas.width - sx, Math.round((frame.w + pad * 2) * dpr));
    const sh = Math.min(canvas.height - sy, Math.round((frame.h + pad * 2) * dpr));
    if (sw <= 0 || sh <= 0) return null;

    const out = document.createElement('canvas');
    out.width = sw;
    out.height = sh;
    const octx = out.getContext('2d');
    if (!octx) return null;

    octx.fillStyle = groundCss;
    octx.fillRect(0, 0, sw, sh);
    octx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
    return {
      dataUrl: out.toDataURL('image/png'),
      filename,
    };
  } catch {
    return null;
  }
}
