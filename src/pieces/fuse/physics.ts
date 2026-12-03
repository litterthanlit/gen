export type ModuleKind = 'box' | 'cylinder';

export interface FusePalette {
  ground: string;
  ink: string;
}

export interface BuilderAudioHooks {
  onRipple?(normX: number, normY: number): void;
  onBuild?(level: number, normX: number): void;
  onExtrude?(tileCount: number, normX: number): void;
  onCrown?(normX: number): void;
  onCarve?(normX: number): void;
}

export interface TileStack {
  gx: number;
  gy: number;
  /** Vertical modules stacked bottom-to-top (max 4) */
  modules: ModuleKind[];
  /** Elastic floor height displacement (wave-coupled across neighbors) */
  floorZ: number;
  floorVz: number;
  /** Drop/pop bounce offset for the topmost newly-added module */
  dropZ: number;
  dropVz: number;
  /** Squash & stretch factor on impact [0.8..1.2] */
  squash: number;
  squashV: number;
  /** Cooldown (s) so brushing doesn't spam hover audio on the same tile */
  brushCooldown: number;
}

export const COS30 = Math.sqrt(3) * 0.5;
export const SIN30 = 0.5;
export const MAX_STACK_LEVELS = 4;
export const MODULE_HEIGHT = 0.82;

export function readFusePalette(): FusePalette {
  const s = getComputedStyle(document.documentElement);
  const token = (name: string) => s.getPropertyValue(name).trim();
  return {
    ground: token('--fuse-ground'),
    ink: token('--fuse-ink'),
  };
}

export interface IsoViewport {
  originX: number;
  originY: number;
  unit: number;
  height: number;
}

export function computeIsoViewport(
  width: number,
  height: number,
  topInset: number,
  gridSize: number,
): IsoViewport {
  const usableH = Math.max(220, height - topInset - 28);
  const unit = Math.max(24, Math.min(56, Math.min(width / (gridSize * 2.05), usableH / (gridSize * 1.48))));
  return {
    originX: width * 0.5,
    originY: topInset + usableH * 0.58,
    unit,
    height: unit * 0.9,
  };
}

export function isoToScreen(
  vp: IsoViewport,
  ix: number,
  iy: number,
  iz: number,
): { x: number; y: number } {
  return {
    x: vp.originX + (ix - iy) * COS30 * vp.unit,
    y: vp.originY + (ix + iy) * SIN30 * vp.unit - iz * vp.height,
  };
}

export function screenToIso(
  vp: IsoViewport,
  sx: number,
  sy: number,
  planeZ = 0,
): { ix: number; iy: number } {
  const diff = (sx - vp.originX) / (COS30 * vp.unit);
  const sum = (sy - vp.originY + planeZ * vp.height) / (SIN30 * vp.unit);
  return {
    ix: (diff + sum) * 0.5,
    iy: (sum - diff) * 0.5,
  };
}

interface SeedSpec {
  /** Offsets relative to grid center */
  dx: number;
  dy: number;
  modules: ModuleKind[];
}

const PAVILION_PRESETS: readonly SeedSpec[][] = [
  // 0 · Modernist Courtyard — stepped L-pavilion, terrace, freestanding cylindrical column & plinth
  [
    { dx: -2, dy: -2, modules: ['box', 'box', 'box'] },
    { dx: -1, dy: -2, modules: ['box', 'box'] },
    { dx: 0, dy: -2, modules: ['box'] },
    { dx: -2, dy: -1, modules: ['box', 'box'] },
    { dx: -2, dy: 0, modules: ['box'] },
    { dx: 1, dy: -1, modules: ['box', 'cylinder'] },
    { dx: 1, dy: 1, modules: ['box'] },
    { dx: 2, dy: 1, modules: ['box', 'box'] },
    { dx: 2, dy: 0, modules: ['box'] },
    { dx: -1, dy: 2, modules: ['cylinder'] },
  ],
  // 1 · Twin Monoliths & Stepping Stones
  [
    { dx: -2, dy: -1, modules: ['box', 'box', 'box'] },
    { dx: -1, dy: -1, modules: ['box', 'box', 'box'] },
    { dx: -2, dy: 0, modules: ['box'] },
    { dx: 1, dy: -2, modules: ['box', 'box'] },
    { dx: 2, dy: -2, modules: ['box', 'box', 'cylinder'] },
    { dx: 1, dy: 1, modules: ['box'] },
    { dx: 0, dy: 1, modules: ['box'] },
    { dx: 0, dy: 2, modules: ['box'] },
  ],
  // 2 · Stepped Ziggurat Studio
  [
    { dx: -1, dy: -1, modules: ['box', 'box', 'box'] },
    { dx: 0, dy: -1, modules: ['box', 'box'] },
    { dx: -1, dy: 0, modules: ['box', 'box'] },
    { dx: 0, dy: 0, modules: ['box'] },
    { dx: 1, dy: -1, modules: ['box'] },
    { dx: -1, dy: 1, modules: ['box'] },
    { dx: 2, dy: 1, modules: ['box', 'cylinder'] },
    { dx: -2, dy: -2, modules: ['cylinder'] },
  ],
];

export class IsoArchField {
  width: number;
  height: number;
  topInset: number;
  reducedMotion: boolean;
  palette: FusePalette;
  gridSize: number;
  tiles: TileStack[][] = [];
  audioHooks: BuilderAudioHooks = {};

  hoveredTile: { gx: number; gy: number } | null = null;
  focusedTile: { gx: number; gy: number };
  modified = false;

  private presetIndex = 0;
  private awakeTimer = 2.4;
  private scratchAcc: Float32Array[] = [];

  constructor(width: number, height: number, topInset: number, reducedMotion: boolean) {
    this.width = Math.max(320, width);
    this.height = Math.max(240, height);
    this.topInset = topInset;
    this.reducedMotion = reducedMotion;
    this.palette = readFusePalette();
    this.gridSize = this.width < 640 ? 7 : 9;
    const mid = Math.floor(this.gridSize / 2);
    this.focusedTile = { gx: mid, gy: mid };
    this.initGrid(0);
  }

  refreshPalette(): void {
    this.palette = readFusePalette();
  }

  getViewport(): IsoViewport {
    return computeIsoViewport(this.width, this.height, this.topInset, this.gridSize);
  }

  private initGrid(presetIdx: number): void {
    const N = this.gridSize;
    this.tiles = [];
    this.scratchAcc = [];
    for (let i = 0; i < N; i++) {
      const row: TileStack[] = [];
      for (let j = 0; j < N; j++) {
        row.push({
          gx: i,
          gy: j,
          modules: [],
          floorZ: 0,
          floorVz: 0,
          dropZ: 0,
          dropVz: 0,
          squash: 1,
          squashV: 0,
          brushCooldown: 0,
        });
      }
      this.tiles.push(row);
      this.scratchAcc.push(new Float32Array(N));
    }

    const center = Math.floor(N / 2);
    const preset = PAVILION_PRESETS[presetIdx % PAVILION_PRESETS.length];
    preset.forEach((spec, idx) => {
      const gx = center + spec.dx;
      const gy = center + spec.dy;
      if (gx < 0 || gx >= N || gy < 0 || gy >= N) return;
      const tile = this.tiles[gx][gy];
      tile.modules = [...spec.modules];
      if (!this.reducedMotion) {
        tile.dropZ = 0.55 + (idx % 4) * 0.14;
        tile.dropVz = -0.8;
        tile.floorVz = -1.2;
      }
    });
    this.wake(2.6);
  }

  resize(width: number, height: number, topInset: number): void {
    this.width = Math.max(320, width);
    this.height = Math.max(240, height);
    this.topInset = topInset;
    this.wake(0.4);
  }

  reset(): void {
    this.presetIndex = (this.presetIndex + 1) % PAVILION_PRESETS.length;
    this.modified = false;
    this.hoveredTile = null;
    this.refreshPalette();
    this.initGrid(this.presetIndex);
  }

  wake(seconds = 2.0): void {
    this.awakeTimer = Math.max(this.awakeTimer, seconds);
  }

  isAwake(): boolean {
    if (this.awakeTimer > 0) return true;
    const N = this.gridSize;
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        const t = this.tiles[i][j];
        if (
          Math.abs(t.floorZ) > 0.002 ||
          Math.abs(t.floorVz) > 0.012 ||
          t.dropZ > 0.002 ||
          Math.abs(t.dropVz) > 0.015 ||
          Math.abs(t.squash - 1) > 0.003 ||
          Math.abs(t.squashV) > 0.015
        ) {
          return true;
        }
      }
    }
    return false;
  }

  /** Map screen pointer to exact isometric tile (checking elevated stack tops front-to-back first!) */
  hitTestTile(sx: number, sy: number): { gx: number; gy: number } | null {
    const vp = this.getViewport();
    const N = this.gridSize;
    const half = N * 0.5;

    // Check elevated stacks front-to-back so clicking a tall tower hits THAT tower accurately
    for (let sum = (N - 1) * 2; sum >= 0; sum--) {
      for (let i = N - 1; i >= 0; i--) {
        const j = sum - i;
        if (j < 0 || j >= N) continue;
        const t = this.tiles[i][j];
        if (t.modules.length === 0) continue;
        const x = i - half;
        const y = j - half;
        const z0 = t.floorZ;
        const z1 = z0 + t.modules.length * MODULE_HEIGHT;
        const polyPts = [
          isoToScreen(vp, x, y, z1),
          isoToScreen(vp, x + 1, y, z1),
          isoToScreen(vp, x + 1, y, z0),
          isoToScreen(vp, x + 1, y + 1, z0),
          isoToScreen(vp, x, y + 1, z0),
          isoToScreen(vp, x, y + 1, z1),
        ];
        if (pointInPoly(sx, sy, polyPts)) {
          return { gx: i, gy: j };
        }
      }
    }

    // Fallback to floor plane intersection
    const iso = screenToIso(vp, sx, sy, 0);
    const gx = Math.floor(iso.ix + half);
    const gy = Math.floor(iso.iy + half);
    if (gx >= 0 && gx < N && gy >= 0 && gy < N) {
      return { gx, gy };
    }
    return null;
  }

  /** Send a calm radial wave ripple across the elastic isometric baseplate */
  rippleAt(cx: number, cy: number, strength: number, radius = 3.1): void {
    if (this.reducedMotion) return;
    const N = this.gridSize;
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        const d = Math.hypot(i - cx, j - cy);
        if (d < radius) {
          const w = Math.exp(-d * d * 0.58);
          this.tiles[i][j].floorVz += w * strength;
        }
      }
    }
    this.wake(2.8);
  }

  /** Softly brush/ripple a tile under pointer hover */
  brushTile(gx: number, gy: number): void {
    const t = this.tiles[gx]?.[gy];
    if (!t) return;
    if (!this.reducedMotion) {
      t.floorVz -= 1.55;
      this.rippleAt(gx, gy, -0.55, 2.2);
    }
    if (t.brushCooldown <= 0) {
      t.brushCooldown = 0.22;
      this.audioHooks.onRipple?.(gx / Math.max(1, this.gridSize - 1), gy / Math.max(1, this.gridSize - 1));
    }
    this.wake(2.2);
  }

  /** Tap a single tile: build higher, crown tall stack with a cylindrical column, or gracefully clear */
  tapTile(gx: number, gy: number): void {
    const t = this.tiles[gx]?.[gy];
    if (!t) return;

    const normX = this.tileScreenNormX(gx, gy);
    const len = t.modules.length;

    if (len === 0) {
      t.modules.push('box');
      this.triggerLanding(t, 0.95);
      this.rippleAt(gx, gy, -3.4, 3.2);
      this.audioHooks.onBuild?.(1, normX);
    } else if (t.modules[len - 1] === 'cylinder') {
      // Collapse column cleanly back to floor with a buoyant upward rebound
      t.modules.length = 0;
      if (!this.reducedMotion) {
        t.floorVz += 3.2;
      }
      this.rippleAt(gx, gy, 2.4, 3.0);
      this.audioHooks.onCarve?.(normX);
    } else if (len < MAX_STACK_LEVELS - 1) {
      t.modules.push('box');
      this.triggerLanding(t, 0.9);
      this.rippleAt(gx, gy, -3.6, 3.4);
      this.audioHooks.onBuild?.(t.modules.length, normX);
    } else {
      // Crown the tower with a modernist cylindrical column!
      t.modules.push('cylinder');
      this.triggerLanding(t, 1.05);
      this.rippleAt(gx, gy, -4.1, 3.6);
      this.audioHooks.onCrown?.(normX);
    }

    this.modified = true;
    this.wake(2.8);
  }

  /** Extrude & weld a multi-tile modernist wing along all dragged tiles */
  extrudeWing(cells: ReadonlyArray<{ gx: number; gy: number }>): void {
    if (cells.length === 0) return;

    // Determine unified story height: raise every tile in the wing to (minLevel + 1), capped cleanly
    let minLen = MAX_STACK_LEVELS;
    for (const c of cells) {
      const t = this.tiles[c.gx]?.[c.gy];
      if (!t) continue;
      const effectiveLen =
        t.modules.length > 0 && t.modules[t.modules.length - 1] === 'cylinder'
          ? t.modules.length - 1
          : t.modules.length;
      if (effectiveLen < minLen) minLen = effectiveLen;
    }
    const targetLevel = Math.min(MAX_STACK_LEVELS - 1, minLen + 1);

    let sumX = 0;
    for (let idx = 0; idx < cells.length; idx++) {
      const { gx, gy } = cells[idx];
      const t = this.tiles[gx]?.[gy];
      if (!t) continue;
      // Convert any top cylinder into a structural box so the new wing fuses seamlessly
      if (t.modules.length > 0 && t.modules[t.modules.length - 1] === 'cylinder') {
        t.modules[t.modules.length - 1] = 'box';
      }
      while (t.modules.length < targetLevel) {
        t.modules.push('box');
      }
      this.triggerLanding(t, 0.85 + idx * 0.08);
      this.rippleAt(gx, gy, -2.1, 2.8);
      sumX += this.tileScreenNormX(gx, gy);
    }

    this.modified = true;
    this.audioHooks.onExtrude?.(cells.length, sumX / cells.length);
    this.wake(3.0);
  }

  /** Carve one level off a tile (right-click, Alt-click, or Backspace) */
  carveTile(gx: number, gy: number): void {
    const t = this.tiles[gx]?.[gy];
    if (!t || t.modules.length === 0) return;
    t.modules.pop();
    if (!this.reducedMotion) {
      t.floorVz += 2.8;
      t.squash = 1.08;
      t.squashV = -2.2;
    }
    this.rippleAt(gx, gy, 2.0, 2.8);
    this.modified = true;
    this.audioHooks.onCarve?.(this.tileScreenNormX(gx, gy));
    this.wake(2.4);
  }

  private triggerLanding(t: TileStack, height: number): void {
    if (this.reducedMotion) {
      t.dropZ = 0;
      t.dropVz = 0;
      t.squash = 1;
      t.squashV = 0;
      return;
    }
    t.dropZ = height;
    t.dropVz = -1.6;
    t.squash = 1.12;
    t.squashV = 0;
  }

  private tileScreenNormX(gx: number, gy: number): number {
    const vp = this.getViewport();
    const half = this.gridSize * 0.5;
    const pt = isoToScreen(vp, gx - half + 0.5, gy - half + 0.5, 0);
    return Math.max(0, Math.min(1, pt.x / Math.max(1, this.width)));
  }

  hasBoxAt(gx: number, gy: number, level: number): boolean {
    if (gx < 0 || gx >= this.gridSize || gy < 0 || gy >= this.gridSize) return false;
    const mods = this.tiles[gx][gy].modules;
    return level >= 0 && level < mods.length && mods[level] === 'box';
  }

  step(rawDt: number): void {
    const dt = Math.max(0, Math.min(0.032, rawDt));
    if (dt === 0) return;

    this.awakeTimer = Math.max(0, this.awakeTimer - dt);
    const N = this.gridSize;

    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        const t = this.tiles[i][j];
        t.brushCooldown = Math.max(0, t.brushCooldown - dt);
      }
    }

    if (this.reducedMotion) {
      for (let i = 0; i < N; i++) {
        for (let j = 0; j < N; j++) {
          const t = this.tiles[i][j];
          t.floorZ = 0;
          t.floorVz = 0;
          t.dropZ = 0;
          t.dropVz = 0;
          t.squash = 1;
          t.squashV = 0;
        }
      }
      return;
    }

    // 2D elastic wave PDE across the isometric drafting board
    for (let i = 0; i < N; i++) {
      const accRow = this.scratchAcc[i];
      for (let j = 0; j < N; j++) {
        const z = this.tiles[i][j].floorZ;
        let lap = 0;
        if (i > 0) lap += this.tiles[i - 1][j].floorZ - z;
        if (i < N - 1) lap += this.tiles[i + 1][j].floorZ - z;
        if (j > 0) lap += this.tiles[i][j - 1].floorZ - z;
        if (j < N - 1) lap += this.tiles[i][j + 1].floorZ - z;
        accRow[j] = lap * 32 - z * 24 - this.tiles[i][j].floorVz * 3.6;
      }
    }

    for (let i = 0; i < N; i++) {
      const accRow = this.scratchAcc[i];
      for (let j = 0; j < N; j++) {
        const t = this.tiles[i][j];
        t.floorVz += accRow[j] * dt;
        t.floorZ = Math.max(-0.34, Math.min(0.34, t.floorZ + t.floorVz * dt));

        // Squash & stretch elastic spring
        const sqAcc = (1 - t.squash) * 230 - t.squashV * 15;
        t.squashV += sqAcc * dt;
        t.squash = Math.max(0.76, Math.min(1.22, t.squash + t.squashV * dt));

        // Gravity drop with crisp architectural bounce
        if (t.dropZ > 0.001 || t.dropVz > 0.01) {
          t.dropVz -= 28 * dt;
          t.dropZ += t.dropVz * dt;
          if (t.dropZ <= 0) {
            t.dropZ = 0;
            if (Math.abs(t.dropVz) > 1.7) {
              t.dropVz = -t.dropVz * 0.28;
              t.squash = 0.84;
              t.squashV = 3.8;
            } else {
              t.dropVz = 0;
            }
          }
        }
      }
    }
  }
}

function pointInPoly(px: number, py: number, poly: ReadonlyArray<{ x: number; y: number }>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}
