export interface StrataWorld {
  stops: [string, string, string, string, string];
}

export interface StrataPalette {
  ground: string;
  rim: string;
  shadow: string;
  worlds: StrataWorld[];
}

export interface StrataAudioHooks {
  onPluck?(bandNorm: number, normX: number, strength: number, worldIndex: number): void;
  onWorldShift?(worldIndex: number): void;
}

export interface StrataBand {
  index: number;
  baseY: number;
  /** Sampled vertical displacements along [0..NODES-1] */
  y: Float32Array;
  /** Sampled vertical velocities along [0..NODES-1] */
  vy: Float32Array;
  /** Luminous excitation energy [0..1] */
  energy: number;
  /** Subtle ambient phase offset */
  phase: number;
  /** Cooldown (s) preventing double-triggering strum audio on jitter */
  strumCooldown: number;
}

export const STRATA_NODES = 64;
const WORLD_COUNT = 5;
const SUBSTEPS = 4;

export function readStrataPalette(): StrataPalette {
  const s = getComputedStyle(document.documentElement);
  const token = (name: string) => s.getPropertyValue(name).trim();
  const worlds: StrataWorld[] = [];
  for (let w = 0; w < WORLD_COUNT; w++) {
    worlds.push({
      stops: [
        token(`--strata-w${w}-c0`),
        token(`--strata-w${w}-c1`),
        token(`--strata-w${w}-c2`),
        token(`--strata-w${w}-c3`),
        token(`--strata-w${w}-c4`),
      ],
    });
  }
  return {
    ground: token('--strata-ground'),
    rim: token('--strata-rim'),
    shadow: token('--strata-shadow'),
    worlds,
  };
}

export class StrataField {
  width: number;
  height: number;
  topInset: number;
  reducedMotion: boolean;
  palette: StrataPalette;
  bands: StrataBand[] = [];

  worldIndex = 0;
  prevWorldIndex = 0;
  worldBlend = 1;
  elapsed = 0;
  modified = false;
  audioHooks: StrataAudioHooks = {};

  private awakeTimer = 2.0;
  private worldShiftCooldown = 0;
  private scratchY = new Float32Array(STRATA_NODES);

  constructor(width: number, height: number, topInset: number, reducedMotion: boolean) {
    this.width = Math.max(320, width);
    this.height = Math.max(240, height);
    this.topInset = topInset;
    this.reducedMotion = reducedMotion;
    this.palette = readStrataPalette();
    this.rebuildBands(true);
  }

  refreshPalette(): void {
    this.palette = readStrataPalette();
  }

  private targetBandCount(): number {
    return this.width < 640 ? 12 : 16;
  }

  private computeMargin(): { top: number; bottom: number; side: number } {
    const side = this.width < 640 ? 16 : this.width < 1024 ? 24 : 32;
    const top = Math.max(this.topInset + 12, 60);
    const bottom = side;
    return { top, bottom, side };
  }

  getFrameRect(): { x: number; y: number; w: number; h: number } {
    const { top, bottom, side } = this.computeMargin();
    return {
      x: side,
      y: top,
      w: Math.max(120, this.width - side * 2),
      h: Math.max(120, this.height - top - bottom),
    };
  }

  private rebuildBands(withOpeningWave: boolean): void {
    const count = this.targetBandCount();
    const frame = this.getFrameRect();
    const spanTop = frame.y + frame.h * 0.1;
    const spanBottom = frame.y + frame.h * 0.94;
    const step = count > 1 ? (spanBottom - spanTop) / (count - 1) : 0;

    this.bands = [];
    for (let i = 0; i < count; i++) {
      const y = new Float32Array(STRATA_NODES);
      const vy = new Float32Array(STRATA_NODES);
      const frac = count > 1 ? i / (count - 1) : 0.5;
      // Gentle resting architectural contour so horizons feel alive immediately
      const contourAmp = frame.h * 0.016;
      for (let j = 0; j < STRATA_NODES; j++) {
        const u = j / (STRATA_NODES - 1);
        const env = Math.sin(u * Math.PI);
        const swell = Math.sin(u * Math.PI * 2 + frac * 1.9 + 0.4) * contourAmp * env;
        if (withOpeningWave && !this.reducedMotion) {
          y[j] = swell * 1.45;
          vy[j] = Math.cos(u * Math.PI * 1.5 - frac * 2.1) * 18 * env;
        } else {
          y[j] = swell * 0.65;
        }
      }
      this.bands.push({
        index: i,
        baseY: spanTop + i * step,
        y,
        vy,
        energy: withOpeningWave && !this.reducedMotion ? 0.25 : 0,
        phase: i * 0.42,
        strumCooldown: 0,
      });
    }
    this.wake(2.2);
  }

  resize(width: number, height: number, topInset: number): void {
    this.width = Math.max(320, width);
    this.height = Math.max(240, height);
    this.topInset = topInset;

    const frame = this.getFrameRect();
    const count = this.bands.length;
    if (count === 0) {
      this.rebuildBands(false);
      return;
    }

    const spanTop = frame.y + frame.h * 0.1;
    const spanBottom = frame.y + frame.h * 0.94;
    const step = count > 1 ? (spanBottom - spanTop) / (count - 1) : 0;
    for (let i = 0; i < count; i++) {
      this.bands[i].baseY = spanTop + i * step;
    }
    this.wake(0.6);
  }

  reset(): void {
    this.prevWorldIndex = this.worldIndex;
    this.worldIndex = (this.worldIndex + 1) % WORLD_COUNT;
    this.worldBlend = this.reducedMotion ? 1 : 0;
    this.modified = false;
    this.worldShiftCooldown = 0.6;
    this.refreshPalette();
    this.rebuildBands(true);
  }

  advanceWorld(): void {
    if (this.worldShiftCooldown > 0) return;
    this.prevWorldIndex = this.worldIndex;
    this.worldIndex = (this.worldIndex + 1) % WORLD_COUNT;
    this.worldBlend = this.reducedMotion ? 1 : 0;
    this.worldShiftCooldown = 1.15;
    this.audioHooks.onWorldShift?.(this.worldIndex);
    this.wake(2.4);
  }

  wake(seconds = 2.0): void {
    this.awakeTimer = Math.max(this.awakeTimer, seconds);
  }

  isAwake(): boolean {
    if (this.worldBlend < 0.999) return true;
    if (this.awakeTimer > 0) return true;
    for (const band of this.bands) {
      if (band.energy > 0.008) return true;
      for (let j = 1; j < STRATA_NODES - 1; j += 4) {
        if (Math.abs(band.vy[j]) > 0.45) return true;
      }
    }
    return false;
  }

  findNearestBand(px: number, py: number): StrataBand | null {
    if (this.bands.length === 0) return null;
    const frame = this.getFrameRect();
    const normX = Math.max(0, Math.min(1, (px - frame.x) / Math.max(1, frame.w)));
    const idxF = normX * (STRATA_NODES - 1);
    const j0 = Math.min(STRATA_NODES - 1, Math.max(0, Math.round(idxF)));

    let best: StrataBand | null = null;
    let bestDist = Infinity;
    for (const band of this.bands) {
      const dist = Math.abs(py - (band.baseY + band.y[j0]));
      if (dist < bestDist) {
        bestDist = dist;
        best = band;
      }
    }
    return best;
  }

  /** Smooth 1:1 bow displacement while dragging a held ribbon */
  bowBand(band: StrataBand, px: number, targetY: number): number {
    const frame = this.getFrameRect();
    const normX = Math.max(0.02, Math.min(0.98, (px - frame.x) / Math.max(1, frame.w)));
    const maxPull = Math.min(frame.h * 0.28, 175);
    const desired = Math.max(-maxPull, Math.min(maxPull, targetY - band.baseY));

    const centerNode = normX * (STRATA_NODES - 1);
    const sigma = STRATA_NODES * 0.16;
    const invTwoSigSq = 1 / (2 * sigma * sigma);

    for (let j = 1; j < STRATA_NODES - 1; j++) {
      const d = j - centerNode;
      const g = Math.exp(-d * d * invTwoSigSq);
      const edgeTaper = Math.sin((j / (STRATA_NODES - 1)) * Math.PI);
      const target = desired * g * Math.pow(edgeTaper, 0.35);
      band.y[j] += (target - band.y[j]) * 0.42;
      band.vy[j] *= 0.65;
    }

    const stress = Math.min(1, Math.abs(desired) / Math.max(40, maxPull * 0.72));
    band.energy = Math.max(band.energy, 0.25 + stress * 0.65);
    this.modified = true;
    this.wake(2.5);
    return stress;
  }

  releaseBow(band: StrataBand, px: number, stress: number, releaseVy: number): void {
    const frame = this.getFrameRect();
    const normX = Math.max(0.02, Math.min(0.98, (px - frame.x) / Math.max(1, frame.w)));
    const centerNode = normX * (STRATA_NODES - 1);
    const sigma = STRATA_NODES * 0.18;
    const invTwoSigSq = 1 / (2 * sigma * sigma);
    const clampedVy = Math.max(-680, Math.min(680, releaseVy * 0.45));

    for (let j = 1; j < STRATA_NODES - 1; j++) {
      const d = j - centerNode;
      const g = Math.exp(-d * d * invTwoSigSq);
      band.vy[j] += clampedVy * g;
    }

    const bandNorm = 1 - band.index / Math.max(1, this.bands.length - 1);
    if (stress > 0.12) {
      this.audioHooks.onPluck?.(bandNorm, normX, Math.min(1, 0.35 + stress * 0.65), this.worldIndex);
    }
    if (stress > 0.72) {
      this.advanceWorld();
    }
    this.wake(3.0);
  }

  /** Strum across ribbons as a pointer sweeps vertically or diagonally */
  strumSegment(prevX: number, prevY: number, px: number, py: number, vx: number, vy: number): number {
    const frame = this.getFrameRect();
    const normX = Math.max(0.02, Math.min(0.98, (px - frame.x) / Math.max(1, frame.w)));
    const centerNode = normX * (STRATA_NODES - 1);
    const jNear = Math.min(STRATA_NODES - 2, Math.max(1, Math.round(centerNode)));

    const speed = Math.hypot(vx, vy);
    const strength = Math.min(1, Math.max(0.18, speed / 1200));
    const dir = vy === 0 ? (py >= prevY ? 1 : -1) : Math.sign(vy);
    const impulse = dir * Math.min(640, Math.max(140, Math.abs(vy) * 0.48 + speed * 0.16));

    const sigma = STRATA_NODES * 0.11;
    const invTwoSigSq = 1 / (2 * sigma * sigma);
    let crossedCount = 0;

    for (const band of this.bands) {
      const lineY = band.baseY + band.y[jNear];
      const crossed =
        (prevY <= lineY && py >= lineY) ||
        (prevY >= lineY && py <= lineY) ||
        (Math.abs(py - lineY) < 8 && Math.abs(px - prevX) > 6);

      if (!crossed || band.strumCooldown > 0) continue;

      band.strumCooldown = 0.085;
      crossedCount++;
      this.modified = true;

      for (let j = 1; j < STRATA_NODES - 1; j++) {
        const d = j - centerNode;
        const g = Math.exp(-d * d * invTwoSigSq);
        const edge = Math.sin((j / (STRATA_NODES - 1)) * Math.PI);
        band.vy[j] += impulse * g * edge;
      }
      band.energy = Math.min(1, Math.max(band.energy, 0.35 + strength * 0.65));

      const bandNorm = 1 - band.index / Math.max(1, this.bands.length - 1);
      this.audioHooks.onPluck?.(bandNorm, normX, strength, this.worldIndex);
    }

    if (crossedCount > 0) {
      this.wake(2.8);
    }
    return crossedCount;
  }

  /** Drop a crisp concentric standing-wave soliton right where the user tapped */
  tapPulse(px: number, py: number): void {
    const hit = this.findNearestBand(px, py);
    if (!hit) return;

    const frame = this.getFrameRect();
    const normX = Math.max(0.04, Math.min(0.96, (px - frame.x) / Math.max(1, frame.w)));
    const centerNode = normX * (STRATA_NODES - 1);
    const sigma = STRATA_NODES * 0.095;
    const invTwoSigSq = 1 / (2 * sigma * sigma);
    const direction = py < hit.baseY ? -1 : 1;

    for (let di = -2; di <= 2; di++) {
      const idx = hit.index + di;
      if (idx < 0 || idx >= this.bands.length) continue;
      const band = this.bands[idx];
      const falloff = di === 0 ? 1 : di === -1 || di === 1 ? 0.45 : 0.18;
      const push = (di === 0 ? -360 : -direction * 240) * falloff;

      for (let j = 1; j < STRATA_NODES - 1; j++) {
        const d = j - centerNode;
        const g = Math.exp(-d * d * invTwoSigSq);
        const edge = Math.sin((j / (STRATA_NODES - 1)) * Math.PI);
        band.vy[j] += push * g * edge;
      }
      band.energy = Math.min(1, Math.max(band.energy, 0.72 * falloff));
    }

    const bandNorm = 1 - hit.index / Math.max(1, this.bands.length - 1);
    this.audioHooks.onPluck?.(bandNorm, normX, 0.75, this.worldIndex);
    this.modified = true;
    this.wake(3.0);
  }

  pluckBandKeyboard(band: StrataBand, direction = -1): void {
    const centerNode = (STRATA_NODES - 1) * 0.5;
    const sigma = STRATA_NODES * 0.14;
    const invTwoSigSq = 1 / (2 * sigma * sigma);
    for (let j = 1; j < STRATA_NODES - 1; j++) {
      const d = j - centerNode;
      const g = Math.exp(-d * d * invTwoSigSq);
      band.vy[j] += direction * 380 * g;
    }
    band.energy = 0.85;
    const bandNorm = 1 - band.index / Math.max(1, this.bands.length - 1);
    this.audioHooks.onPluck?.(bandNorm, 0.5, 0.72, this.worldIndex);
    this.modified = true;
    this.wake(2.8);
  }

  step(rawDt: number): void {
    const dt = Math.max(0, Math.min(0.032, rawDt));
    if (dt === 0) return;

    this.elapsed += dt;
    this.awakeTimer = Math.max(0, this.awakeTimer - dt);
    this.worldShiftCooldown = Math.max(0, this.worldShiftCooldown - dt);

    if (this.worldBlend < 1) {
      this.worldBlend = this.reducedMotion ? 1 : Math.min(1, this.worldBlend + dt * 0.85);
    }

    if (this.reducedMotion) {
      for (const band of this.bands) {
        band.strumCooldown = Math.max(0, band.strumCooldown - dt);
        band.energy = Math.max(0, band.energy - dt * 2.5);
        for (let j = 0; j < STRATA_NODES; j++) {
          band.y[j] *= 0.85;
          band.vy[j] = 0;
        }
      }
      return;
    }

    const subDt = dt / SUBSTEPS;
    const waveTension = 420; // along-ribbon wave propagation speed^2
    const springReturn = 24; // restoring pull to horizon baseline
    const neighborCouple = 13.5; // vertical harmonic bleed between adjacent strata
    const damping = 2.65; // smooth silky decay

    const count = this.bands.length;
    const maxDisp = Math.min(this.height * 0.3, 210);

    for (let stepIdx = 0; stepIdx < SUBSTEPS; stepIdx++) {
      // Snapshot current displacements for symmetric neighbor coupling
      for (let i = 0; i < count; i++) {
        const band = this.bands[i];
        const prevBand = i > 0 ? this.bands[i - 1] : null;
        const nextBand = i < count - 1 ? this.bands[i + 1] : null;
        const y = band.y;
        const vy = band.vy;

        for (let j = 1; j < STRATA_NODES - 1; j++) {
          const laplacian = y[j - 1] + y[j + 1] - 2 * y[j];
          let couple = 0;
          if (prevBand) couple += prevBand.y[j] - y[j];
          if (nextBand) couple += nextBand.y[j] - y[j];

          const accel =
            waveTension * laplacian -
            springReturn * y[j] +
            neighborCouple * couple -
            damping * vy[j];

          vy[j] += accel * subDt;
        }

        // Softly pinned edges so corners stay anchored to the frame
        y[0] = 0;
        vy[0] = 0;
        y[STRATA_NODES - 1] = 0;
        vy[STRATA_NODES - 1] = 0;
      }

      // Integrate positions cleanly
      for (let i = 0; i < count; i++) {
        const band = this.bands[i];
        const y = band.y;
        const vy = band.vy;
        this.scratchY.set(y);
        for (let j = 1; j < STRATA_NODES - 1; j++) {
          const next = this.scratchY[j] + vy[j] * subDt;
          y[j] = Math.max(-maxDisp, Math.min(maxDisp, next));
        }
      }
    }

    for (const band of this.bands) {
      band.strumCooldown = Math.max(0, band.strumCooldown - dt);
      let peakVel = 0;
      for (let j = 2; j < STRATA_NODES - 2; j += 3) {
        const av = Math.abs(band.vy[j]);
        if (av > peakVel) peakVel = av;
      }
      const kineticEnergy = Math.min(1, peakVel / 340);
      band.energy = Math.max(kineticEnergy, band.energy - dt * 0.9);
    }
  }
}
