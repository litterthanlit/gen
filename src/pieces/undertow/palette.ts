export type Vec3 = [number, number, number];

export interface UndertowPalette {
  ground: Vec3;
  warmDeep: Vec3;
  warmMid: Vec3;
  warmBright: Vec3;
  warmLight: Vec3;
  coolDeep: Vec3;
  coolMid: Vec3;
  coolBright: Vec3;
  coolLight: Vec3;
}

function srgbChannelToLinear(value255: number): number {
  const c = Math.min(1, Math.max(0, value255 / 255));
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function linearChannelToByte(linear: number): number {
  const c = Math.min(1, Math.max(0, linear));
  const srgb = c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
  return Math.round(srgb * 255);
}

function parseCssColorToLinear(raw: string, fallback: Vec3): Vec3 {
  const value = raw.trim();
  if (value.startsWith('#')) {
    const hex = value.slice(1);
    if (hex.length === 6) {
      const r = Number.parseInt(hex.slice(0, 2), 16);
      const g = Number.parseInt(hex.slice(2, 4), 16);
      const b = Number.parseInt(hex.slice(4, 6), 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return [
          srgbChannelToLinear(r),
          srgbChannelToLinear(g),
          srgbChannelToLinear(b),
        ];
      }
    }
  }

  const rgbMatch = value.match(/rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
  if (rgbMatch) {
    return [
      srgbChannelToLinear(Number(rgbMatch[1])),
      srgbChannelToLinear(Number(rgbMatch[2])),
      srgbChannelToLinear(Number(rgbMatch[3])),
    ];
  }

  return fallback;
}

export function readUndertowPalette(): UndertowPalette {
  const styles = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: Vec3): Vec3 =>
    parseCssColorToLinear(styles.getPropertyValue(name), fallback);

  return {
    ground: read('--undertow-ground', [0.003, 0.0027, 0.0024]),
    warmDeep: read('--undertow-warm-deep', [0.068, 0.004, 0.009]),
    warmMid: read('--undertow-warm-mid', [0.694, 0.039, 0.022]),
    warmBright: read('--undertow-warm-bright', [0.888, 0.328, 0.016]),
    warmLight: read('--undertow-warm-light', [0.965, 0.8, 0.597]),
    coolDeep: read('--undertow-cool-deep', [0.0027, 0.012, 0.037]),
    coolMid: read('--undertow-cool-mid', [0.012, 0.125, 0.48]),
    coolBright: read('--undertow-cool-bright', [0.011, 0.392, 0.332]),
    coolLight: read('--undertow-cool-light', [0.68, 0.888, 0.823]),
  };
}

export function sampleCurrentColor(
  palette: UndertowPalette,
  warmth: number,
  energy: number,
  out: Float32Array,
  offset: number,
): void {
  const w = Math.min(1, Math.max(0, warmth));
  const e = Math.min(1, Math.max(0, energy));

  let wr: number;
  let wg: number;
  let wb: number;

  if (e < 0.45) {
    const t = e / 0.45;
    wr = palette.warmDeep[0] + (palette.warmMid[0] - palette.warmDeep[0]) * t;
    wg = palette.warmDeep[1] + (palette.warmMid[1] - palette.warmDeep[1]) * t;
    wb = palette.warmDeep[2] + (palette.warmMid[2] - palette.warmDeep[2]) * t;
  } else if (e < 0.85) {
    const t = (e - 0.45) / 0.4;
    wr = palette.warmMid[0] + (palette.warmBright[0] - palette.warmMid[0]) * t;
    wg = palette.warmMid[1] + (palette.warmBright[1] - palette.warmMid[1]) * t;
    wb = palette.warmMid[2] + (palette.warmBright[2] - palette.warmMid[2]) * t;
  } else {
    const t = (e - 0.85) / 0.15;
    wr = palette.warmBright[0] + (palette.warmLight[0] - palette.warmBright[0]) * t;
    wg = palette.warmBright[1] + (palette.warmLight[1] - palette.warmBright[1]) * t;
    wb = palette.warmBright[2] + (palette.warmLight[2] - palette.warmBright[2]) * t;
  }

  let cr: number;
  let cg: number;
  let cb: number;

  if (e < 0.45) {
    const t = e / 0.45;
    cr = palette.coolDeep[0] + (palette.coolMid[0] - palette.coolDeep[0]) * t;
    cg = palette.coolDeep[1] + (palette.coolMid[1] - palette.coolDeep[1]) * t;
    cb = palette.coolDeep[2] + (palette.coolMid[2] - palette.coolDeep[2]) * t;
  } else if (e < 0.85) {
    const t = (e - 0.45) / 0.4;
    cr = palette.coolMid[0] + (palette.coolBright[0] - palette.coolMid[0]) * t;
    cg = palette.coolMid[1] + (palette.coolBright[1] - palette.coolMid[1]) * t;
    cb = palette.coolMid[2] + (palette.coolBright[2] - palette.coolMid[2]) * t;
  } else {
    const t = (e - 0.85) / 0.15;
    cr = palette.coolBright[0] + (palette.coolLight[0] - palette.coolBright[0]) * t;
    cg = palette.coolBright[1] + (palette.coolLight[1] - palette.coolBright[1]) * t;
    cb = palette.coolBright[2] + (palette.coolLight[2] - palette.coolBright[2]) * t;
  }

  // Route intermediate warmth through burnished mineral bronze/jade rather than red+blue violet
  const midR = (palette.warmBright[0] * 0.34 + palette.coolBright[0] * 0.42) * 0.52;
  const midG = (palette.warmBright[1] * 0.46 + palette.coolBright[1] * 0.48) * 0.58;
  const midB = (palette.warmDeep[2] * 0.2 + palette.coolBright[2] * 0.38) * 0.48;

  if (w < 0.5) {
    const u = w * 2;
    out[offset] = cr + (midR - cr) * u;
    out[offset + 1] = cg + (midG - cg) * u;
    out[offset + 2] = cb + (midB - cb) * u;
  } else {
    const u = (w - 0.5) * 2;
    out[offset] = midR + (wr - midR) * u;
    out[offset + 1] = midG + (wg - midG) * u;
    out[offset + 2] = midB + (wb - midB) * u;
  }
}
