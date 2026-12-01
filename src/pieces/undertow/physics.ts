import {
  readUndertowPalette,
  sampleCurrentColor,
  type UndertowPalette,
} from './palette.ts';

export const MAX_EDDIES = 8;
export const FILAMENT_COUNT = 8400;

const GRID_COLS = 84;
const GRID_ROWS = 50;

export interface Eddy {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  spin: 1 | -1;
  strength: number;
  lobes: number;
  phase: number;
  omega: number;
  heldByPointer: number | null;
  hover: number;
  focused: boolean;
  pulse: number;
  pulseAge: number;
}

export interface StirStroke {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  vx: number;
  vy: number;
  warmth: number;
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class UndertowPhysics {
  width = 1280;
  height = 800;
  dpr = 1;
  time = 0;

  eddies: Eddy[] = [];
  palette: UndertowPalette;

  /** Packed per-filament GPU instance data: [x0, y0, x1, y1, r, g, b, halfWidth] in device pixels */
  readonly instanceData = new Float32Array(FILAMENT_COUNT * 8);

  private readonly fx = new Float32Array(FILAMENT_COUNT);
  private readonly fy = new Float32Array(FILAMENT_COUNT);
  private readonly fvx = new Float32Array(FILAMENT_COUNT);
  private readonly fvy = new Float32Array(FILAMENT_COUNT);
  private readonly fWarmth = new Float32Array(FILAMENT_COUNT);
  private readonly fAge = new Float32Array(FILAMENT_COUNT);
  private readonly fMaxAge = new Float32Array(FILAMENT_COUNT);
  private readonly fWidth = new Float32Array(FILAMENT_COUNT);

  private gridUx = new Float32Array(GRID_COLS * GRID_ROWS);
  private gridUy = new Float32Array(GRID_COLS * GRID_ROWS);
  private gridNextUx = new Float32Array(GRID_COLS * GRID_ROWS);
  private gridNextUy = new Float32Array(GRID_COLS * GRID_ROWS);

  private nextEddyId = 1;
  private rng = createRng(0x51f7a9c3);
  private spawnCursor = 0;
  private nextTapSpin: 1 | -1 = -1;
  private readonly colorScratch = new Float32Array(3);

  constructor(width: number, height: number, dpr: number) {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.dpr = Math.max(1, Math.min(2.5, dpr));
    this.palette = readUndertowPalette();
    this.reset();
  }

  refreshPalette(): void {
    this.palette = readUndertowPalette();
  }

  resize(width: number, height: number, dpr: number): void {
    const prevW = this.width;
    const prevH = this.height;
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.dpr = Math.max(1, Math.min(2.5, dpr));

    if (prevW > 0 && prevH > 0) {
      const sx = this.width / prevW;
      const sy = this.height / prevH;
      for (const eddy of this.eddies) {
        eddy.x *= sx;
        eddy.y *= sy;
      }
      for (let i = 0; i < FILAMENT_COUNT; i++) {
        this.fx[i] *= sx;
        this.fy[i] *= sy;
      }
    }
  }

  reset(): void {
    this.rng = createRng(0x51f7a9c3);
    this.time = 0;
    this.nextEddyId = 1;
    this.nextTapSpin = -1;
    this.gridUx.fill(0);
    this.gridUy.fill(0);

    const w = this.width;
    const h = this.height;

    this.eddies = [
      {
        id: this.nextEddyId++,
        x: w * 0.31,
        y: h * 0.53,
        vx: 0,
        vy: 0,
        spin: 1,
        strength: 1.18,
        lobes: 3,
        phase: 0.4,
        omega: 1.05,
        heldByPointer: null,
        hover: 0,
        focused: false,
        pulse: 0,
        pulseAge: 10,
      },
      {
        id: this.nextEddyId++,
        x: w * 0.68,
        y: h * 0.42,
        vx: 0,
        vy: 0,
        spin: -1,
        strength: 1.1,
        lobes: 2,
        phase: 2.1,
        omega: 1.5,
        heldByPointer: null,
        hover: 0,
        focused: false,
        pulse: 0,
        pulseAge: 10,
      },
      {
        id: this.nextEddyId++,
        x: w * 0.52,
        y: h * 0.71,
        vx: 0,
        vy: 0,
        spin: 1,
        strength: 0.94,
        lobes: 3,
        phase: 4.2,
        omega: 1.333,
        heldByPointer: null,
        hover: 0,
        focused: false,
        pulse: 0,
        pulseAge: 10,
      },
    ];

    for (let i = 0; i < FILAMENT_COUNT; i++) {
      this.respawnFilament(i, true);
    }
  }

  orbitRadiusFor(eddy: Eddy): number {
    const minDim = Math.min(this.width, this.height);
    const base = minDim * 0.112 * Math.sqrt(eddy.strength);
    return Math.min(126, Math.max(38, base));
  }

  findEddyNear(x: number, y: number, hitRadius: number): Eddy | null {
    let best: Eddy | null = null;
    let bestD2 = hitRadius * hitRadius;
    for (const eddy of this.eddies) {
      const dx = eddy.x - x;
      const dy = eddy.y - y;
      const d2 = dx * dx + dy * dy;
      if (d2 <= bestD2) {
        bestD2 = d2;
        best = eddy;
      }
    }
    return best;
  }

  addEddy(x: number, y: number, preferredSpin?: 1 | -1): Eddy {
    if (this.eddies.length >= MAX_EDDIES) {
      const idx = this.eddies.findIndex((e) => e.heldByPointer === null);
      if (idx !== -1) {
        this.eddies.splice(idx, 1);
      }
    }

    const spin = preferredSpin ?? this.nextTapSpin;
    this.nextTapSpin = spin === 1 ? -1 : 1;

    const harmonicRatios = [1.0, 1.333, 1.5, 2.0];
    const eddy: Eddy = {
      id: this.nextEddyId++,
      x: this.clampStageX(x),
      y: this.clampStageY(y),
      vx: 0,
      vy: 0,
      spin,
      strength: 1.04,
      lobes: spin === 1 ? 3 : 2,
      phase: this.rng() * Math.PI * 2,
      omega: harmonicRatios[this.eddies.length % harmonicRatios.length],
      heldByPointer: null,
      hover: 0,
      focused: false,
      pulse: 1,
      pulseAge: 0,
    };

    this.eddies.push(eddy);
    this.seedBurstAroundEddy(eddy, 220);
    return eddy;
  }

  flipEddy(eddy: Eddy): void {
    eddy.spin = eddy.spin === 1 ? -1 : 1;
    eddy.lobes = eddy.lobes === 3 ? 2 : 3;
    eddy.pulse = 1;
    eddy.pulseAge = 0;
    this.seedBurstAroundEddy(eddy, 160);
  }

  removeEddy(id: number): boolean {
    const idx = this.eddies.findIndex((e) => e.id === id);
    if (idx === -1) {
      return false;
    }
    this.eddies.splice(idx, 1);
    return true;
  }

  tryMergeHeldEddy(held: Eddy): Eddy | null {
    const mergeRadius = 26;
    for (let i = 0; i < this.eddies.length; i++) {
      const other = this.eddies[i];
      if (other.id === held.id || other.heldByPointer !== null) {
        continue;
      }
      const dx = other.x - held.x;
      const dy = other.y - held.y;
      if (dx * dx + dy * dy <= mergeRadius * mergeRadius) {
        const netSpin = held.spin * held.strength + other.spin * other.strength;
        other.x = (other.x + held.x) * 0.5;
        other.y = (other.y + held.y) * 0.5;
        other.spin = netSpin >= 0 ? 1 : -1;
        other.strength = Math.min(1.85, Math.hypot(held.strength, other.strength) * 0.88);
        other.lobes = 4;
        other.pulse = 1;
        other.pulseAge = 0;
        this.removeEddy(held.id);
        this.seedBurstAroundEddy(other, 240);
        return other;
      }
    }
    return null;
  }

  stir(stroke: StirStroke): void {
    const dx = stroke.x1 - stroke.x0;
    const dy = stroke.y1 - stroke.y0;
    const dist = Math.hypot(dx, dy);
    const steps = Math.min(16, Math.max(1, Math.ceil(dist / 12)));

    const cellW = this.width / GRID_COLS;
    const cellH = this.height / GRID_ROWS;
    const radiusPx = Math.max(36, Math.min(this.width, this.height) * 0.075);
    const rCellsX = Math.ceil(radiusPx / cellW);
    const rCellsY = Math.ceil(radiusPx / cellH);
    const invR2 = 1 / (radiusPx * radiusPx);

    const clampVx = Math.max(-950, Math.min(950, stroke.vx));
    const clampVy = Math.max(-950, Math.min(950, stroke.vy));

    for (let s = 0; s <= steps; s++) {
      const t = steps === 0 ? 1 : s / steps;
      const px = stroke.x0 + dx * t;
      const py = stroke.y0 + dy * t;

      const cx = Math.floor((px / this.width) * GRID_COLS);
      const cy = Math.floor((py / this.height) * GRID_ROWS);

      const minI = Math.max(0, cx - rCellsX);
      const maxI = Math.min(GRID_COLS - 1, cx + rCellsX);
      const minJ = Math.max(0, cy - rCellsY);
      const maxJ = Math.min(GRID_ROWS - 1, cy + rCellsY);

      for (let j = minJ; j <= maxJ; j++) {
        const gy = (j + 0.5) * cellH;
        const oy = gy - py;
        for (let i = minI; i <= maxI; i++) {
          const gx = (i + 0.5) * cellW;
          const ox = gx - px;
          const d2 = ox * ox + oy * oy;
          if (d2 >= radiusPx * radiusPx) {
            continue;
          }
          const falloff = Math.exp(-d2 * invR2 * 2.2);
          const idx = j * GRID_COLS + i;
          // Impart direct drag momentum + subtle vortex shear at stroke edges
          const swirl = 0.22 * falloff;
          this.gridUx[idx] = Math.max(
            -780,
            Math.min(780, this.gridUx[idx] + clampVx * falloff * 0.36 - oy * swirl),
          );
          this.gridUy[idx] = Math.max(
            -780,
            Math.min(780, this.gridUy[idx] + clampVy * falloff * 0.36 + ox * swirl),
          );
        }
      }
    }

    // Recruit wake filaments right along the hand's gesture
    const wakeCount = Math.min(64, Math.max(12, Math.round(dist * 1.15)));
    const speed = Math.hypot(clampVx, clampVy);
    const nx = dist > 0.001 ? -dy / dist : 0;
    const ny = dist > 0.001 ? dx / dist : 1;

    for (let k = 0; k < wakeCount; k++) {
      const idx = this.spawnCursor;
      this.spawnCursor = (this.spawnCursor + 1) % FILAMENT_COUNT;

      const u = this.rng();
      const spread = (this.rng() - 0.5) * 22;
      this.fx[idx] = stroke.x0 + dx * u + nx * spread;
      this.fy[idx] = stroke.y0 + dy * u + ny * spread;
      this.fvx[idx] = clampVx * 0.42 + (this.rng() - 0.5) * 40;
      this.fvy[idx] = clampVy * 0.42 + (this.rng() - 0.5) * 40;
      this.fWarmth[idx] = Math.min(1, Math.max(0, stroke.warmth + (this.rng() - 0.5) * 0.16));
      this.fAge[idx] = 0;
      this.fMaxAge[idx] = 1.1 + this.rng() * 1.9 + Math.min(0.8, speed / 900);
      this.fWidth[idx] = 0.58 + this.rng() * 0.55;
    }
  }

  private seedBurstAroundEddy(eddy: Eddy, count: number): void {
    const r0 = this.orbitRadiusFor(eddy);
    const targetWarmth = eddy.spin === 1 ? 0.92 : 0.08;
    for (let k = 0; k < count; k++) {
      const idx = this.spawnCursor;
      this.spawnCursor = (this.spawnCursor + 1) % FILAMENT_COUNT;

      const angle = this.rng() * Math.PI * 2;
      const radius = r0 * (0.45 + this.rng() * 0.85);
      this.fx[idx] = eddy.x + Math.cos(angle) * radius;
      this.fy[idx] = eddy.y + Math.sin(angle) * radius;
      this.fvx[idx] = -Math.sin(angle) * eddy.spin * 110;
      this.fvy[idx] = Math.cos(angle) * eddy.spin * 110;
      this.fWarmth[idx] = targetWarmth;
      this.fAge[idx] = 0;
      this.fMaxAge[idx] = 1.4 + this.rng() * 2.4;
      this.fWidth[idx] = 0.52 + this.rng() * 0.55;
    }
  }

  private clampStageX(x: number): number {
    const pad = Math.min(48, this.width * 0.06);
    return Math.min(this.width - pad, Math.max(pad, x));
  }

  private clampStageY(y: number): number {
    const topPad = Math.min(72, Math.max(52, this.height * 0.08));
    const bottomPad = Math.min(48, this.height * 0.06);
    return Math.min(this.height - bottomPad, Math.max(topPad, y));
  }

  private respawnFilament(i: number, randomizeAge: boolean): void {
    const eddyCount = this.eddies.length;
    const mode = this.rng();

    if (eddyCount > 0 && mode < 0.8) {
      const eddy = this.eddies[Math.floor(this.rng() * eddyCount)];
      const r0 = this.orbitRadiusFor(eddy);
      const angle = this.rng() * Math.PI * 2;
      const lobeWave = 1 + 0.14 * Math.sin(eddy.lobes * angle + eddy.phase);
      // Concentrated Gaussian-like band around caustic ring + bridge outreach
      const band = (this.rng() + this.rng() - 1) * 0.52;
      const radius = r0 * lobeWave * (1 + band);
      this.fx[i] = eddy.x + Math.cos(angle) * radius;
      this.fy[i] = eddy.y + Math.sin(angle) * radius;
      this.fWarmth[i] = eddy.spin === 1 ? 0.92 + this.rng() * 0.08 : this.rng() * 0.08;
    } else if (eddyCount >= 2 && mode < 0.95) {
      // Spawn along saddle bridge connecting two eddies
      const a = this.eddies[Math.floor(this.rng() * eddyCount)];
      const b = this.eddies[(this.eddies.indexOf(a) + 1) % eddyCount];
      const t = this.rng();
      const nx = -(b.y - a.y);
      const ny = b.x - a.x;
      const len = Math.max(1, Math.hypot(nx, ny));
      const spread = (this.rng() - 0.5) * Math.min(this.width, this.height) * 0.12;
      this.fx[i] = a.x + (b.x - a.x) * t + (nx / len) * spread;
      this.fy[i] = a.y + (b.y - a.y) * t + (ny / len) * spread;
      const wA = a.spin === 1 ? 0.94 : 0.06;
      const wB = b.spin === 1 ? 0.94 : 0.06;
      this.fWarmth[i] = wA + (wB - wA) * t;
    } else {
      // Sweeping outer ribbon streams entering from shadow
      const bandIndex = Math.floor(this.rng() * 3);
      const u = this.rng();
      const baseY = this.height * (0.3 + bandIndex * 0.2);
      const waveY = Math.sin(u * Math.PI * 2 + bandIndex * 1.7) * this.height * 0.09;
      const spread = (this.rng() - 0.5) * this.height * 0.045;
      this.fx[i] = u * this.width;
      this.fy[i] = baseY + waveY + spread;
      this.fWarmth[i] = bandIndex % 2 === 0 ? 0.9 : 0.1;
    }

    this.fvx[i] = 0;
    this.fvy[i] = 0;
    this.fMaxAge[i] = 1.6 + this.rng() * 2.9;
    this.fAge[i] = randomizeAge ? this.rng() * this.fMaxAge[i] : 0;
    this.fWidth[i] = 0.36 + this.rng() * 0.42;
  }

  private sampleGridVelocity(x: number, y: number, out: [number, number]): void {
    const gx = (x / this.width) * GRID_COLS - 0.5;
    const gy = (y / this.height) * GRID_ROWS - 0.5;
    const i0 = Math.max(0, Math.min(GRID_COLS - 1, Math.floor(gx)));
    const j0 = Math.max(0, Math.min(GRID_ROWS - 1, Math.floor(gy)));
    const i1 = Math.min(GRID_COLS - 1, i0 + 1);
    const j1 = Math.min(GRID_ROWS - 1, j0 + 1);
    const tx = Math.max(0, Math.min(1, gx - i0));
    const ty = Math.max(0, Math.min(1, gy - j0));

    const idx00 = j0 * GRID_COLS + i0;
    const idx10 = j0 * GRID_COLS + i1;
    const idx01 = j1 * GRID_COLS + i0;
    const idx11 = j1 * GRID_COLS + i1;

    const ux0 = this.gridUx[idx00] + (this.gridUx[idx10] - this.gridUx[idx00]) * tx;
    const ux1 = this.gridUx[idx01] + (this.gridUx[idx11] - this.gridUx[idx01]) * tx;
    const uy0 = this.gridUy[idx00] + (this.gridUy[idx10] - this.gridUy[idx00]) * tx;
    const uy1 = this.gridUy[idx01] + (this.gridUy[idx11] - this.gridUy[idx01]) * tx;

    out[0] = ux0 + (ux1 - ux0) * ty;
    out[1] = uy0 + (uy1 - uy0) * ty;
  }

  private stepFluidGrid(dt: number): void {
    const decay = Math.exp(-1.55 * dt);
    const cellW = this.width / GRID_COLS;
    const cellH = this.height / GRID_ROWS;
    const sample: [number, number] = [0, 0];

    for (let j = 0; j < GRID_ROWS; j++) {
      const y = (j + 0.5) * cellH;
      for (let i = 0; i < GRID_COLS; i++) {
        const idx = j * GRID_COLS + i;
        const ux = this.gridUx[idx];
        const uy = this.gridUy[idx];
        if (Math.abs(ux) < 0.05 && Math.abs(uy) < 0.05) {
          this.gridNextUx[idx] = 0;
          this.gridNextUy[idx] = 0;
          continue;
        }
        const x = (i + 0.5) * cellW;
        const backX = Math.max(0, Math.min(this.width, x - ux * dt));
        const backY = Math.max(0, Math.min(this.height, y - uy * dt));
        this.sampleGridVelocity(backX, backY, sample);
        this.gridNextUx[idx] = sample[0] * decay;
        this.gridNextUy[idx] = sample[1] * decay;
      }
    }

    const tmpX = this.gridUx;
    const tmpY = this.gridUy;
    this.gridUx = this.gridNextUx;
    this.gridUy = this.gridNextUy;
    this.gridNextUx = tmpX;
    this.gridNextUy = tmpY;
  }

  private stepEddies(dt: number): void {
    const drag = Math.exp(-4.2 * dt);
    const gridSample: [number, number] = [0, 0];

    for (let i = this.eddies.length - 1; i >= 0; i--) {
      const eddy = this.eddies[i];
      eddy.phase += eddy.omega * eddy.spin * dt;
      if (eddy.pulse > 0.001) {
        eddy.pulseAge += dt;
        eddy.pulse = Math.exp(-2.4 * eddy.pulseAge);
      } else {
        eddy.pulse = 0;
      }

      if (eddy.heldByPointer !== null) {
        continue;
      }

      this.sampleGridVelocity(eddy.x, eddy.y, gridSample);
      const totalVx = eddy.vx + gridSample[0] * 0.14;
      const totalVy = eddy.vy + gridSample[1] * 0.14;

      eddy.x += totalVx * dt;
      eddy.y += totalVy * dt;
      eddy.vx *= drag;
      eddy.vy *= drag;

      // Allow decisive throws past the frame edge to dismiss an eddy cleanly (keeping at least 1)
      const speed = Math.hypot(eddy.vx, eddy.vy);
      const outOfBounds =
        eddy.x < -12 ||
        eddy.x > this.width + 12 ||
        eddy.y < -12 ||
        eddy.y > this.height + 12;

      if (outOfBounds && speed > 220 && this.eddies.length > 1) {
        this.eddies.splice(i, 1);
        continue;
      }

      // Soft cushion at frame boundaries
      const minX = Math.min(44, this.width * 0.06);
      const maxX = this.width - minX;
      const minY = Math.min(68, Math.max(50, this.height * 0.08));
      const maxY = this.height - Math.min(44, this.height * 0.06);

      if (eddy.x < minX) {
        eddy.x = minX;
        eddy.vx = Math.abs(eddy.vx) * 0.45;
      } else if (eddy.x > maxX) {
        eddy.x = maxX;
        eddy.vx = -Math.abs(eddy.vx) * 0.45;
      }

      if (eddy.y < minY) {
        eddy.y = minY;
        eddy.vy = Math.abs(eddy.vy) * 0.45;
      } else if (eddy.y > maxY) {
        eddy.y = maxY;
        eddy.vy = -Math.abs(eddy.vy) * 0.45;
      }
    }
  }

  step(rawDt: number): void {
    const dt = Math.min(0.04, Math.max(0.001, rawDt));
    this.time += dt;

    this.stepFluidGrid(dt);
    this.stepEddies(dt);

    const w = this.width;
    const h = this.height;
    const dpr = this.dpr;
    const minDim = Math.min(w, h);
    const swirlScale = minDim * 245;
    const eddyCount = this.eddies.length;
    const gridVel: [number, number] = [0, 0];

    // Precompute per-eddy ring radii for tight inner loop
    const eddyR0 = new Float32Array(eddyCount);
    const eddyCore2 = new Float32Array(eddyCount);
    for (let e = 0; e < eddyCount; e++) {
      const r0 = this.orbitRadiusFor(this.eddies[e]);
      eddyR0[e] = r0;
      eddyCore2[e] = r0 * r0 * 0.34;
    }

    const invScaleX = 2.6 / Math.max(320, w);
    const invScaleY = 2.6 / Math.max(320, h);
    const tSlow = this.time * 0.28;

    for (let i = 0; i < FILAMENT_COUNT; i++) {
      this.fAge[i] += dt;
      if (this.fAge[i] >= this.fMaxAge[i]) {
        this.respawnFilament(i, false);
      }

      const x0 = this.fx[i];
      const y0 = this.fy[i];

      if (x0 < -60 || x0 > w + 60 || y0 < -60 || y0 > h + 60) {
        this.respawnFilament(i, false);
        continue;
      }

      // Divergence-free background curl drift
      const sx = x0 * invScaleX;
      const sy = y0 * invScaleY;
      let targetVx =
        Math.cos(sy * 2.1 + tSlow) * 18 + Math.sin((sx + sy) * 1.4 - tSlow * 0.7) * 11;
      let targetVy =
        -Math.sin(sx * 2.1 - tSlow * 0.8) * 18 + Math.cos((sx - sy) * 1.4 + tSlow) * 11;

      let dominantWeight = 0.0001;
      let weightedWarmth = this.fWarmth[i] * dominantWeight;
      let causticBoost = 0;

      for (let e = 0; e < eddyCount; e++) {
        const eddy = this.eddies[e];
        const dx = x0 - eddy.x;
        const dy = y0 - eddy.y;
        const r2 = dx * dx + dy * dy;
        const r = Math.sqrt(r2 + 1e-4);
        const core2 = eddyCore2[e];
        const r0 = eddyR0[e];

        // Smooth Biot-Savart rotational flow
        const tangMag = (eddy.spin * eddy.strength * swirlScale) / (r2 + core2);
        targetVx += -dy * tangMag;
        targetVy += dx * tangMag;

        // Harmonic standing-wave caustic ring confinement
        const theta = Math.atan2(dy, dx);
        const lobeMod = 1 + 0.15 * Math.sin(eddy.lobes * theta + eddy.phase);
        const ringR = r0 * lobeMod;
        const radialError = ringR - r;
        const ringBand = Math.exp(-(radialError * radialError) / (r0 * r0 * 0.55));

        // Keep darkroom eye open inside r < ringR, gently focus streamlines onto ringR
        const radialPull = (radialError / r0) * 86 * eddy.strength * ringBand;
        const invR = 1 / r;
        targetVx += dx * invR * radialPull;
        targetVy += dy * invR * radialPull;

        // Transient radial ripple on tap / flip / merge
        if (eddy.pulse > 0.01) {
          const waveFront = eddy.pulseAge * minDim * 0.55;
          const waveDist = r - waveFront;
          const waveEnv = Math.exp(-(waveDist * waveDist) / 1800) * eddy.pulse;
          const ripple = Math.sin(waveDist * 0.085) * 180 * waveEnv;
          targetVx += dx * invR * ripple;
          targetVy += dy * invR * ripple;
          causticBoost += waveEnv * 0.65;
        }

        const influence = (eddy.strength * r0 * r0) / (r2 + core2);
        dominantWeight += influence;
        weightedWarmth += (eddy.spin === 1 ? 1 : 0) * influence;
        causticBoost += ringBand * 0.42 * eddy.strength;
      }

      // Add live hand-stirred fluid grid velocity
      this.sampleGridVelocity(x0, y0, gridVel);
      targetVx += gridVel[0];
      targetVy += gridVel[1];

      // Smooth inertial filament response
      const blend = 1 - Math.exp(-9.5 * dt);
      let vx = this.fvx[i] + (targetVx - this.fvx[i]) * blend;
      let vy = this.fvy[i] + (targetVy - this.fvy[i]) * blend;

      const speed = Math.hypot(vx, vy);
      const maxSpeed = 520;
      if (speed > maxSpeed) {
        const scale = maxSpeed / speed;
        vx *= scale;
        vy *= scale;
      }

      const x1 = x0 + vx * dt;
      const y1 = y0 + vy * dt;

      this.fx[i] = x1;
      this.fy[i] = y1;
      this.fvx[i] = vx;
      this.fvy[i] = vy;

      // Adapt filament warmth smoothly toward dominant local current
      const targetWarmth = weightedWarmth / dominantWeight;
      const warmth = this.fWarmth[i] + (targetWarmth - this.fWarmth[i]) * (1 - Math.exp(-2.6 * dt));
      this.fWarmth[i] = warmth;

      // Smooth fade-in and fade-out envelope over filament lifetime
      const lifeProgress = this.fAge[i] / this.fMaxAge[i];
      const lifeEnv =
        Math.min(1, lifeProgress * 6.5) * Math.min(1, (1 - lifeProgress) * 4.2);

      const speedNorm = Math.min(1, speed / 310);
      const energy = Math.min(0.92, 0.18 + speedNorm * 0.46 + Math.min(0.8, causticBoost) * 0.26);

      sampleCurrentColor(this.palette, warmth, energy, this.colorScratch, 0);

      // Frame-rate-independent linear photon flux calibrated for rich darkroom chroma
      const exposureRate = (2.2 + speedNorm * 3.4 + Math.min(1.1, causticBoost) * 2.1) * lifeEnv * dt;

      const base = i * 8;
      this.instanceData[base] = x0 * dpr;
      this.instanceData[base + 1] = y0 * dpr;
      this.instanceData[base + 2] = x1 * dpr;
      this.instanceData[base + 3] = y1 * dpr;
      this.instanceData[base + 4] = this.colorScratch[0] * exposureRate;
      this.instanceData[base + 5] = this.colorScratch[1] * exposureRate;
      this.instanceData[base + 6] = this.colorScratch[2] * exposureRate;
      this.instanceData[base + 7] = this.fWidth[i] * dpr * (1.05 - speedNorm * 0.25);
    }
  }
}
