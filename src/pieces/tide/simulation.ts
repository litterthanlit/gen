import { clamp, createPrng, Noise2D, randInt, randRange } from '../art-utils.ts';

export type SculptureTopology = 'caustic-ridge' | 'shear-canyon' | 'twin-basin' | 'silk-curtain';

const TOPOLOGIES: readonly SculptureTopology[] = [
  'caustic-ridge',
  'shear-canyon',
  'twin-basin',
  'silk-curtain',
];

export interface HarmonicVoice {
  x: number;
  y: number;
  freq: number;
  amp: number;
  speed: number;
  phase: number;
  decay: number;
}

export class SculptSimulation {
  readonly cols: number;
  readonly rows: number;
  readonly count: number;
  readonly widthWorld: number;
  readonly heightWorld: number;

  seed = 0;
  topology: SculptureTopology = 'caustic-ridge';
  lineDensity = 78;
  warpStrength = 3.2;
  echoPhase = 0.65;

  private noise: Noise2D;
  private voices: HarmonicVoice[] = [];
  private shearAngle = 0.4;
  private shearOffset = 0;

  /** Persistent visco-elastic sculpted mold heightfield (user-molded + initial relief) */
  readonly mold: Float32Array;
  private readonly moldScratch: Float32Array;
  /** Live 2D damped acoustic wave PDE heightfield */
  private waveCurr: Float32Array;
  private wavePrev: Float32Array;
  private waveNext: Float32Array;
  /** Combined output height at every vertex */
  readonly height: Float32Array;
  /** Per-vertex local caustic compression / ridge energy [0..1] */
  readonly curvature: Float32Array;

  constructor(cols = 152, rows = 104, widthWorld = 4.6, heightWorld = 3.0) {
    this.cols = cols;
    this.rows = rows;
    this.count = cols * rows;
    this.widthWorld = widthWorld;
    this.heightWorld = heightWorld;

    this.mold = new Float32Array(this.count);
    this.moldScratch = new Float32Array(this.count);
    this.waveCurr = new Float32Array(this.count);
    this.wavePrev = new Float32Array(this.count);
    this.waveNext = new Float32Array(this.count);
    this.height = new Float32Array(this.count);
    this.curvature = new Float32Array(this.count);
    this.noise = new Noise2D(1);
  }

  reseed(seed: number, forcedTopology?: number): void {
    this.seed = seed;
    const rng = createPrng(seed);
    this.noise = new Noise2D(seed ^ 0x517cc1b7);
    this.topology =
      forcedTopology !== undefined
        ? TOPOLOGIES[forcedTopology % TOPOLOGIES.length]
        : TOPOLOGIES[randInt(rng, 0, TOPOLOGIES.length - 1)];

    this.lineDensity =
      this.topology === 'silk-curtain'
        ? randRange(rng, 104, 122)
        : randRange(rng, 88, 108);
    this.warpStrength = randRange(rng, 1.9, 2.65);
    this.echoPhase = randRange(rng, 0.52, 0.85);
    this.shearAngle = randRange(rng, -0.78, 0.78);
    this.shearOffset = randRange(rng, -0.12, 0.12);

    const voiceCount = this.topology === 'twin-basin' ? 2 : 3;
    this.voices = [];
    for (let i = 0; i < voiceCount; i++) {
      this.voices.push({
        x: randRange(rng, 0.22, 0.78),
        y: randRange(rng, 0.24, 0.76),
        freq: randRange(rng, 14, 24),
        amp: randRange(rng, 0.045, 0.085),
        speed: randRange(rng, 0.65, 1.15) * (i % 2 === 0 ? 1 : -1),
        phase: randRange(rng, 0, Math.PI * 2),
        decay: randRange(rng, 1.4, 2.4),
      });
    }

    // Clear live wave buffers and cast an initial sculptural relief into `mold`
    this.waveCurr.fill(0);
    this.wavePrev.fill(0);
    this.waveNext.fill(0);

    const p1x = randRange(rng, 0.26, 0.44);
    const p1y = randRange(rng, 0.34, 0.68);
    const p2x = randRange(rng, 0.56, 0.76);
    const p2y = randRange(rng, 0.28, 0.66);
    const cA = Math.cos(this.shearAngle);
    const sA = Math.sin(this.shearAngle);

    for (let r = 0; r < this.rows; r++) {
      const v = r / (this.rows - 1);
      // Soft edge fade so the material sits naturally pinned to its archival frame
      const edgeV = Math.sin(v * Math.PI);
      const envV = Math.pow(edgeV, 0.35);

      for (let c = 0; c < this.cols; c++) {
        const u = c / (this.cols - 1);
        const edgeU = Math.sin(u * Math.PI);
        const env = envV * Math.pow(edgeU, 0.35);
        const idx = r * this.cols + c;

        let h = 0;
        const nBase = this.noise.fbm(u * 2.6 + 1.4, v * 2.2 - 0.8, 3, 2.0, 0.48);

        if (this.topology === 'caustic-ridge') {
          const d1 = Math.hypot((u - p1x) * 1.4, v - p1y);
          const d2 = Math.hypot((u - p2x) * 1.4, v - p2y);
          const ridge1 = Math.cos(d1 * 7.5) * Math.exp(-d1 * 2.5) * 0.44;
          const ridge2 = Math.sin(d2 * 8.2) * Math.exp(-d2 * 2.4) * 0.36;
          h = ridge1 + ridge2 + nBase * 0.32;
        } else if (this.topology === 'shear-canyon') {
          const signed = (u - 0.5) * cA + (v - 0.5) * sA - this.shearOffset;
          const canyon = Math.tanh(signed * 5.2) * 0.26;
          const rim = Math.sin(signed * 14.0) * Math.exp(-(signed * signed) * 14.0) * 0.3;
          h = canyon + rim + nBase * 0.22;
        } else if (this.topology === 'twin-basin') {
          const d1 = Math.hypot((u - p1x) * 1.45, v - p1y);
          const d2 = Math.hypot((u - p2x) * 1.45, v - p2y);
          const dome = Math.exp(-(d1 * d1) / 0.075) * 0.52;
          const basin = -Math.exp(-(d2 * d2) / 0.085) * 0.46;
          const collar = Math.cos(d2 * 13.0) * Math.exp(-d2 * 3.1) * 0.16;
          h = dome + basin + collar + nBase * 0.18;
        } else {
          // silk-curtain: vertical architectural drapery waves
          const fold = Math.sin(u * Math.PI * 5.5 + nBase * 2.4) * 0.26;
          const cross = Math.cos(v * Math.PI * 3.2 - u * 4.0) * 0.14;
          h = fold + cross + nBase * 0.2;
        }

        this.mold[idx] = h * env;
      }
    }
  }

  /**
   * Molds the visco-elastic material directly under the user's hand.
   * Positive strength lifts a sculpted silk ridge; negative strength carves a valley.
   * Velocity creates a directional bow wave & wakes the elastic membrane!
   */
  applyBrush(
    u: number,
    v: number,
    du: number,
    dv: number,
    radiusUv: number,
    moldStrength: number,
    waveImpulse: number,
  ): void {
    const aspect = this.widthWorld / this.heightWorld;
    const rCellsX = Math.ceil(radiusUv * this.cols);
    const rCellsY = Math.ceil(radiusUv * aspect * this.rows);
    const cx = Math.round(u * (this.cols - 1));
    const cy = Math.round(v * (this.rows - 1));
    const invR2 = 1 / Math.max(1e-5, radiusUv * radiusUv);

    const minC = Math.max(1, cx - rCellsX);
    const maxC = Math.min(this.cols - 2, cx + rCellsX);
    const minR = Math.max(1, cy - rCellsY);
    const maxR = Math.min(this.rows - 2, cy + rCellsY);

    const velLen = Math.hypot(du, dv);
    const dirU = velLen > 1e-4 ? du / velLen : 0;
    const dirV = velLen > 1e-4 ? dv / velLen : 0;

    for (let r = minR; r <= maxR; r++) {
      const rv = r / (this.rows - 1);
      const dy = (rv - v) / aspect;
      const edgeV = Math.sin(rv * Math.PI);
      for (let c = minC; c <= maxC; c++) {
        const cu = c / (this.cols - 1);
        const dx = cu - u;
        const distSq = dx * dx + dy * dy;
        const normSq = distSq * invR2;
        if (normSq >= 1) continue;

        const falloff = Math.pow(1 - normSq, 2.4);
        const edgeMask = Math.pow(Math.sin(cu * Math.PI) * edgeV, 0.35);
        const idx = r * this.cols + c;

        // Directional bow-wave sculpting: gently pushes clay forward along drag direction
        const ahead = (dx * dirU + dy * dirV) / Math.max(0.01, radiusUv);
        const bow = velLen > 1e-4 ? ahead * 0.2 : 0;

        if (moldStrength !== 0) {
          const nextMold = this.mold[idx] + moldStrength * (1 + bow) * falloff * edgeMask;
          this.mold[idx] = clamp(nextMold, -0.62, 0.68);
        }

        if (waveImpulse !== 0) {
          this.waveCurr[idx] = clamp(this.waveCurr[idx] + waveImpulse * falloff * edgeMask, -0.32, 0.32);
        }
      }
    }
  }

  /** Launches a crisp physical ring shockwave on click/tap */
  triggerRipple(u: number, v: number, strength = 0.16): void {
    this.applyBrush(u, v, 0, 0, 0.095, strength * 0.18, strength);
  }

  /**
   * Advances the 2D wave PDE, subtly relaxes overly sharp brush edges,
   * and writes updated vertex Z positions, 3D normals, and caustic curvature
   * directly into Three.js BufferGeometry typed arrays.
   */
  stepAndWriteGeometry(
    dt: number,
    elapsed: number,
    reducedMotion: boolean,
    posArray: Float32Array,
    normalArray: Float32Array,
    curvatureArray: Float32Array,
  ): void {
    const cols = this.cols;
    const rows = this.rows;

    if (!reducedMotion) {
      // 1. Substepped 2D wave PDE (guaranteed Courant-stable for silky elastic propagation)
      const c2 = 0.19;
      const damping = 0.982;
      for (let step = 0; step < 2; step++) {
        for (let r = 1; r < rows - 1; r++) {
          const rowOff = r * cols;
          for (let c = 1; c < cols - 1; c++) {
            const i = rowOff + c;
            const lap =
              this.waveCurr[i - 1] +
              this.waveCurr[i + 1] +
              this.waveCurr[i - cols] +
              this.waveCurr[i + cols] -
              4 * this.waveCurr[i];
            const next = (2 * this.waveCurr[i] - this.wavePrev[i] + c2 * lap) * damping;
            this.waveNext[i] = clamp(next, -0.38, 0.38);
          }
        }
        // Soft damped edges
        for (let c = 0; c < cols; c++) {
          this.waveNext[c] = 0;
          this.waveNext[(rows - 1) * cols + c] = 0;
        }
        for (let r = 0; r < rows; r++) {
          this.waveNext[r * cols] = 0;
          this.waveNext[r * cols + cols - 1] = 0;
        }
        const tmp = this.wavePrev;
        this.wavePrev = this.waveCurr;
        this.waveCurr = this.waveNext;
        this.waveNext = tmp;
      }

      // 2. Silky visco-elastic diffusion on sculpted clay so strokes always flow like liquid metal/silk
      const smoothK = Math.min(0.09, dt * 3.8);
      for (let r = 1; r < rows - 1; r++) {
        const rowOff = r * cols;
        for (let c = 1; c < cols - 1; c++) {
          const i = rowOff + c;
          const avg =
            (this.mold[i - 1] + this.mold[i + 1] + this.mold[i - cols] + this.mold[i + cols]) * 0.25;
          this.moldScratch[i] = this.mold[i] + (avg - this.mold[i]) * smoothK;
        }
      }
      for (let r = 1; r < rows - 1; r++) {
        const rowOff = r * cols;
        for (let c = 1; c < cols - 1; c++) {
          const i = rowOff + c;
          this.mold[i] = this.moldScratch[i];
        }
      }
    }

    // 3. Combine sculpted mold + live elastic wave + calm living harmonic breath
    const aspect = this.widthWorld / this.heightWorld;
    const t = reducedMotion ? 0 : elapsed;

    for (let r = 0; r < rows; r++) {
      const v = r / (rows - 1);
      const envV = Math.pow(Math.sin(v * Math.PI), 0.25);
      const rowOff = r * cols;

      for (let c = 0; c < cols; c++) {
        const u = c / (cols - 1);
        const env = envV * Math.pow(Math.sin(u * Math.PI), 0.25);
        const i = rowOff + c;

        let breath = 0;
        for (let k = 0; k < this.voices.length; k++) {
          const vc = this.voices[k];
          const dx = (u - vc.x) * aspect;
          const dy = v - vc.y;
          const d = Math.hypot(dx, dy);
          breath += Math.sin(d * vc.freq - t * vc.speed + vc.phase) * vc.amp * Math.exp(-d * vc.decay);
        }

        const totalH = this.mold[i] + this.waveCurr[i] * 0.92 + breath * env;
        this.height[i] = totalH;
        posArray[i * 3 + 2] = totalH;
      }
    }

    // 4. Compute exact 3D vertex normals & optical caustic compression/ridge curvature
    const dxWorld = (2 * this.widthWorld) / (cols - 1);
    const dyWorld = (2 * this.heightWorld) / (rows - 1);

    for (let r = 0; r < rows; r++) {
      const rPrev = Math.max(0, r - 1);
      const rNext = Math.min(rows - 1, r + 1);
      const rowOff = r * cols;

      for (let c = 0; c < cols; c++) {
        const cPrev = Math.max(0, c - 1);
        const cNext = Math.min(cols - 1, c + 1);
        const i = rowOff + c;

        const hL = this.height[rowOff + cPrev];
        const hR = this.height[rowOff + cNext];
        const hD = this.height[rPrev * cols + c];
        const hU = this.height[rNext * cols + c];
        const hC = this.height[i];

        const dhdx = (hR - hL) / dxWorld;
        const dhdy = (hU - hD) / dyWorld;

        // PlaneGeometry sits in XY with Z up -> normal = normalize(-dhdx, -dhdy, 1)
        const nx = -dhdx;
        const ny = -dhdy;
        const nz = 1.0;
        const invLen = 1 / Math.hypot(nx, ny, nz);

        const nIdx = i * 3;
        normalArray[nIdx] = nx * invLen;
        normalArray[nIdx + 1] = ny * invLen;
        normalArray[nIdx + 2] = nz * invLen;

        // Optical caustic energy: combines vertical ridge slope + convex fold cresting (negative Laplacian)
        const slopeMag = Math.hypot(dhdx, dhdy);
        const laplacian = (hL + hR + hD + hU) * 0.25 - hC;
        const crest = Math.max(0, -laplacian * 16.0);
        const compression = clamp(Math.abs(dhdy) * 0.95 + slopeMag * 0.55 + crest * 0.65, 0, 1.5);
        this.curvature[i] = compression;
        curvatureArray[i] = compression;
      }
    }
  }
}
