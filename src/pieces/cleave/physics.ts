export interface CleaveMood {
  base: string;
  primary: string;
  secondary: string;
}

export interface CleavePalette {
  ground: string;
  veilLight: string;
  moods: CleaveMood[];
}

export interface CleaveBlock {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  pop: number;
  popVel: number;
  heldByPointer: number | null;
  heldTargetX: number;
  heldTargetY: number;
  wallCooldown: number;
}

export interface LivingLightNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  anchorX: number;
  anchorY: number;
  radiusScale: number;
  alpha: number;
  phase: number;
  speed: number;
  /** 'primary' | 'secondary' | 'veil' role within the active curated mood */
  role: 'primary' | 'secondary' | 'veil';
}

export interface FieldBloom {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  progress: number;
  moodIndex: number;
  strength: number;
}

export interface LightWake {
  x: number;
  y: number;
  radius: number;
  life: number; // 1 -> 0
  role: 'primary' | 'secondary';
}

interface StageBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const MOOD_COUNT = 5;

const SUBSTEPS = 8;
const SOLVER_PASSES = 14;
// Buoyant, crisp medium weight: immediate under the hand, clean rebounds, graceful return
const BLOCK_RESTITUTION = 0.5;
const WALL_RESTITUTION = 0.52;
const MAGNET_KX = 2.5;
const MAGNET_KY = 3.0;
const ESCAPE_SPEED = 420;
const MAX_SPEED = 1600;

const EDGE_ALIGN_RANGE = 16;
const EDGE_ALIGN_GAIN = 13;

const WALL_LEFT = 1;
const WALL_RIGHT = 2;
const WALL_TOP = 4;
const WALL_BOTTOM = 8;

export function readCleavePalette(): CleavePalette {
  const s = getComputedStyle(document.documentElement);
  const token = (name: string) => s.getPropertyValue(name).trim();
  const moods: CleaveMood[] = [];
  for (let i = 0; i < MOOD_COUNT; i++) {
    moods.push({
      base: token(`--cleave-m${i}-base`),
      primary: token(`--cleave-m${i}-a`),
      secondary: token(`--cleave-m${i}-b`),
    });
  }
  return {
    ground: token('--cleave-ground'),
    veilLight: token('--cleave-veil-light'),
    moods,
  };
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

const SEEDS = [0x2f91a4b7, 0x7c3e19d5, 0x94a26f11, 0x41b8d203];

export class CleavePhysics {
  width = 1280;
  height = 800;
  topInset = 56;
  gap = 6;
  reducedMotion = false;

  blocks: CleaveBlock[] = [];
  lightNodes: LivingLightNode[] = [];
  blooms: FieldBloom[] = [];
  wakes: LightWake[] = [];
  palette: CleavePalette;
  modified = false;
  elapsed = 0;

  moodIndex = 0;
  prevMoodIndex = 0;
  moodBlend = 1;
  totalWallWaves = 0;

  /** Smoothed center-of-mass and span of all slabs */
  packCenterX = 640;
  packCenterY = 400;
  packMinX = 200;
  packMaxX = 1080;
  packMinY = 120;
  packMaxY = 700;

  /** Cursor proximity sensing so the living light subtly leans toward your hand */
  hoverX = 640;
  hoverY = 400;
  hoverActive = false;
  hoverEnergy = 0;

  private nextId = 1;
  private seedIndex = 0;
  private settleTimer = 0;
  private wakeEmitCooldown = 0;
  private supportBuf = new Uint8Array(64);

  constructor(width: number, height: number, topInset: number, reducedMotion: boolean) {
    this.width = Math.max(280, width);
    this.height = Math.max(240, height);
    this.topInset = topInset;
    this.reducedMotion = reducedMotion;
    this.gap = this.width < 520 ? 5 : 7;
    this.palette = readCleavePalette();
    this.buildInitial(SEEDS[0]);
  }

  getStageBounds(): StageBounds {
    const minX = 14;
    const minY = this.topInset + 8;
    const maxX = Math.max(minX + 64, this.width - 14);
    const maxY = Math.max(minY + 64, this.height - 14);
    return { minX, minY, maxX, maxY };
  }

  refreshPalette(): void {
    this.palette = readCleavePalette();
  }

  setPointerHover(x: number, y: number, active: boolean): void {
    this.hoverX = x;
    this.hoverY = y;
    this.hoverActive = active;
  }

  grabBlock(block: CleaveBlock, pointerId: number): void {
    block.heldByPointer = pointerId;
    block.heldTargetX = block.x;
    block.heldTargetY = block.y;
    block.vx = 0;
    block.vy = 0;
  }

  dragBlock(block: CleaveBlock, targetX: number, targetY: number, vx: number, vy: number): void {
    this.modified = true;
    block.heldTargetX = targetX;
    block.heldTargetY = targetY;
    block.vx = vx;
    block.vy = vy;
    if (!this.reducedMotion) {
      this.stirLightField(block.x, block.y, vx, vy, block.w * block.h);
      this.emitWake(block.x, block.y, Math.hypot(vx, vy), Math.min(block.w, block.h));
    }
  }

  releaseBlock(block: CleaveBlock, vx: number, vy: number): void {
    block.heldByPointer = null;
    block.heldTargetX = block.x;
    block.heldTargetY = block.y;
    block.vx = vx;
    block.vy = vy;
  }

  resize(width: number, height: number, topInset: number): void {
    const prevBounds = this.getStageBounds();
    const prevCenterX = (prevBounds.minX + prevBounds.maxX) * 0.5;
    const prevCenterY = (prevBounds.minY + prevBounds.maxY) * 0.5;

    this.width = Math.max(280, width);
    this.height = Math.max(240, height);
    this.topInset = topInset;
    this.gap = this.width < 520 ? 5 : 7;

    const nextBounds = this.getStageBounds();
    const nextCenterX = (nextBounds.minX + nextBounds.maxX) * 0.5;
    const nextCenterY = (nextBounds.minY + nextBounds.maxY) * 0.5;
    const dx = nextCenterX - prevCenterX;
    const dy = nextCenterY - prevCenterY;
    const maxW = Math.max(24, nextBounds.maxX - nextBounds.minX - 16);
    const maxH = Math.max(24, nextBounds.maxY - nextBounds.minY - 16);

    for (const b of this.blocks) {
      b.w = Math.min(b.w, maxW);
      b.h = Math.min(b.h, maxH);
      b.x += dx;
      b.y += dy;
      b.heldTargetX = b.x;
      b.heldTargetY = b.y;
    }
    for (const node of this.lightNodes) {
      node.x += dx;
      node.y += dy;
    }
    this.solveCollisions(SOLVER_PASSES, false);
    this.syncPackEnvelope(1);
    this.wake(0.9);
  }

  reset(): void {
    if (!this.modified) {
      this.seedIndex = (this.seedIndex + 1) % SEEDS.length;
    }
    this.refreshPalette();
    this.blooms = [];
    this.wakes = [];
    this.prevMoodIndex = this.moodIndex;
    this.moodIndex = this.seedIndex % MOOD_COUNT;
    this.moodBlend = this.reducedMotion ? 1 : 0;
    this.totalWallWaves = 0;
    this.buildInitial(SEEDS[this.seedIndex]);
  }

  wake(duration = 2.0): void {
    this.settleTimer = Math.max(this.settleTimer, duration);
  }

  hasBlockMotion(): boolean {
    if (this.settleTimer > 0.001) return true;
    for (const b of this.blocks) {
      if (
        b.heldByPointer !== null ||
        Math.abs(b.vx) > 0.35 ||
        Math.abs(b.vy) > 0.35 ||
        Math.abs(b.pop - 1) > 0.002
      ) {
        return true;
      }
    }
    return false;
  }

  isAwake(): boolean {
    if (!this.reducedMotion) {
      return true;
    }
    if (this.blooms.length > 0 || this.wakes.length > 0 || this.moodBlend < 0.999) {
      return true;
    }
    return this.hasBlockMotion();
  }

  private initLightField(rng: () => number): void {
    const cx = this.packCenterX;
    const cy = this.packCenterY;
    const spanX = Math.max(200, this.packMaxX - this.packMinX);
    const spanY = Math.max(180, this.packMaxY - this.packMinY);

    // 4 pure, non-muddy harmonic light nodes sharing one curated mood:
    // radiant primary core at center, secondary warmth below/side, and crisp alabaster flanks
    const specs: Array<{
      ax: number;
      ay: number;
      r: number;
      alpha: number;
      role: 'primary' | 'secondary' | 'veil';
      speed: number;
    }> = [
      { ax: 0.0, ay: 0.08, r: 0.56, alpha: 0.95, role: 'primary', speed: 0.42 },
      { ax: 0.24, ay: 0.22, r: 0.48, alpha: 0.78, role: 'secondary', speed: 0.35 },
      { ax: -0.36, ay: 0.28, r: 0.44, alpha: 0.62, role: 'veil', speed: 0.3 },
      { ax: 0.38, ay: 0.26, r: 0.42, alpha: 0.58, role: 'veil', speed: 0.33 },
    ];

    this.lightNodes = specs.map((s) => ({
      x: cx + s.ax * spanX,
      y: cy + s.ay * spanY,
      vx: 0,
      vy: 0,
      anchorX: s.ax,
      anchorY: s.ay,
      radiusScale: s.r,
      alpha: s.alpha,
      phase: rng() * Math.PI * 2,
      speed: s.speed,
      role: s.role,
    }));
  }

  private buildInitial(seed: number): void {
    const rng = createRng(seed);
    this.blocks = [];
    this.nextId = 1;
    this.modified = false;
    this.blooms = [];
    this.wakes = [];

    const availH = Math.max(180, this.height - this.topInset - 28);
    const isNarrow = this.width < 620;
    const clusterW = Math.round(this.width * (isNarrow ? 0.84 : 0.72));
    const clusterH = Math.round(availH * (isNarrow ? 0.76 : 0.75));
    const cx = this.width * 0.5;
    const cy = this.topInset + (this.height - this.topInset) * 0.5;

    interface SubRect {
      x: number;
      y: number;
      w: number;
      h: number;
      depth: number;
    }

    const queue: SubRect[] = [{ x: cx, y: cy, w: clusterW, h: clusterH, depth: 0 }];
    const leaves: SubRect[] = [];
    let step = 0;

    while (queue.length > 0) {
      const r = queue.shift()!;
      step++;
      const keepHero = r.depth === 1 && step === 2;
      const keepMid = r.depth === 2 && step === 4;
      const keepSlab = r.depth === 3 && step === 10;
      const minSplitDim = isNarrow ? 30 : 42;

      // Produce 8..10 rhythmic interlocking slabs with bold scale contrast
      const shouldSplit =
        !keepHero &&
        !keepMid &&
        !keepSlab &&
        (r.depth < 4 || (r.depth < 5 && step % 2 === 1)) &&
        Math.max(r.w, r.h) > minSplitDim;

      if (!shouldSplit) {
        leaves.push(r);
        continue;
      }

      const splitVertical =
        r.w > r.h * 1.12 ? true : r.h > r.w * 1.12 ? false : rng() < 0.52;
      const ratio = 0.28 + rng() * 0.44;
      const g = this.gap;

      if (splitVertical) {
        const w1 = (r.w - g) * ratio;
        const w2 = r.w - g - w1;
        queue.push({ x: r.x - r.w * 0.5 + w1 * 0.5, y: r.y, w: w1, h: r.h, depth: r.depth + 1 });
        queue.push({ x: r.x + r.w * 0.5 - w2 * 0.5, y: r.y, w: w2, h: r.h, depth: r.depth + 1 });
      } else {
        const h1 = (r.h - g) * ratio;
        const h2 = r.h - g - h1;
        queue.push({ x: r.x, y: r.y - r.h * 0.5 + h1 * 0.5, w: r.w, h: h1, depth: r.depth + 1 });
        queue.push({ x: r.x, y: r.y + r.h * 0.5 - h2 * 0.5, w: r.w, h: h2, depth: r.depth + 1 });
      }
    }

    const byArea = [...leaves].sort((a, b) => b.w * b.h - a.w * a.h);
    for (const r of byArea) {
      this.blocks.push({
        id: this.nextId++,
        x: r.x,
        y: r.y,
        w: Math.max(24, Math.round(r.w)),
        h: Math.max(24, Math.round(r.h)),
        vx: 0,
        vy: 0,
        pop: this.reducedMotion ? 1 : 0.97,
        popVel: 0,
        heldByPointer: null,
        heldTargetX: r.x,
        heldTargetY: r.y,
        wallCooldown: 0,
      });
    }

    this.solveCollisions(SOLVER_PASSES, false);
    this.syncPackEnvelope(1);
    this.initLightField(rng);
    this.wake(this.reducedMotion ? 0.05 : 0.6);
  }

  findBlockAt(x: number, y: number, pad = 0): CleaveBlock | null {
    for (let i = this.blocks.length - 1; i >= 0; i--) {
      const b = this.blocks[i];
      if (
        Math.abs(x - b.x) <= b.w * 0.5 + pad &&
        Math.abs(y - b.y) <= b.h * 0.5 + pad
      ) {
        return b;
      }
    }
    return null;
  }

  private emitWake(x: number, y: number, speed: number, minDim: number): void {
    if (speed < 140 || this.wakeEmitCooldown > 0) return;
    this.wakeEmitCooldown = 0.036;
    this.wakes.push({
      x,
      y,
      radius: Math.max(70, Math.min(220, minDim * 0.9 + speed * 0.06)),
      life: Math.min(1, 0.45 + speed / 1200),
      role: this.wakes.length % 2 === 0 ? 'primary' : 'secondary',
    });
    if (this.wakes.length > 14) {
      this.wakes.shift();
    }
  }

  private stirLightField(x: number, y: number, vx: number, vy: number, area: number): void {
    const speed = Math.hypot(vx, vy);
    if (speed < 12) return;
    const massFactor = Math.max(0.55, Math.min(1.8, Math.sqrt(area) / 160));
    const reach = Math.max(240, Math.min(this.width, this.height) * 0.68);

    for (const node of this.lightNodes) {
      const dx = node.x - x;
      const dy = node.y - y;
      const dist = Math.hypot(dx, dy);
      if (dist < reach) {
        const falloff = 1 - dist / reach;
        const influence = falloff * falloff * massFactor;
        node.vx += (vx * 0.22 - (dy / Math.max(24, dist)) * speed * 0.045) * influence * 0.16;
        node.vy += (vy * 0.22 + (dx / Math.max(24, dist)) * speed * 0.045) * influence * 0.16;
      }
    }
  }

  /**
   * Striking any stage wall launches a pure chromatic tide from the impact point
   * and smoothly shifts the entire living light field into the next curated mood.
   */
  private triggerWallWave(block: CleaveBlock, hitX: number, hitY: number, impact: number, wallId: number): void {
    if (impact < 55 || block.wallCooldown > 0) return;

    block.wallCooldown = 0.22;
    this.totalWallWaves++;

    // Advance cleanly to a fresh curated mood (each wall encourages a distinct shift)
    let nextMood = (this.moodIndex + 1 + (wallId % 2)) % MOOD_COUNT;
    if (nextMood === this.moodIndex) {
      nextMood = (this.moodIndex + 1) % MOOD_COUNT;
    }
    this.prevMoodIndex = this.moodIndex;
    this.moodIndex = nextMood;
    this.moodBlend = this.reducedMotion ? 1 : 0;

    // Surge the primary and secondary light cores toward the struck wall
    for (const node of this.lightNodes) {
      const dx = hitX - node.x;
      const dy = hitY - node.y;
      const d = Math.max(1, Math.hypot(dx, dy));
      const surge = Math.min(520, (160 + impact * 0.45) * (node.role === 'primary' ? 1.15 : 0.75));
      node.vx += (dx / d) * surge;
      node.vy += (dy / d) * surge;
    }

    if (!this.reducedMotion) {
      const diag = Math.hypot(this.width, this.height);
      this.blooms.push({
        x: hitX,
        y: hitY,
        radius: 50,
        maxRadius: Math.min(diag * 0.88, 320 + impact * 0.55),
        progress: 0,
        moodIndex: nextMood,
        strength: Math.min(1, 0.6 + impact / 750),
      });
      if (this.blooms.length > 6) {
        this.blooms.splice(0, this.blooms.length - 6);
      }
    }
  }

  private syncPackEnvelope(lerp: number): void {
    if (this.blocks.length === 0) return;
    let sumArea = 0;
    let sumX = 0;
    let sumY = 0;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const b of this.blocks) {
      const a = b.w * b.h;
      sumArea += a;
      sumX += b.x * a;
      sumY += b.y * a;
      minX = Math.min(minX, b.x - b.w * 0.5);
      maxX = Math.max(maxX, b.x + b.w * 0.5);
      minY = Math.min(minY, b.y - b.h * 0.5);
      maxY = Math.max(maxY, b.y + b.h * 0.5);
    }

    const tx = sumX / Math.max(1, sumArea);
    const ty = sumY / Math.max(1, sumArea);
    this.packCenterX += (tx - this.packCenterX) * lerp;
    this.packCenterY += (ty - this.packCenterY) * lerp;
    this.packMinX += (minX - this.packMinX) * lerp;
    this.packMaxX += (maxX - this.packMaxX) * lerp;
    this.packMinY += (minY - this.packMinY) * lerp;
    this.packMaxY += (maxY - this.packMaxY) * lerp;
  }

  plow(px: number, py: number, vx: number, vy: number): void {
    this.modified = true;
    const handRadius = Math.min(this.width, this.height) * 0.08 + 22;
    for (const b of this.blocks) {
      if (b.heldByPointer !== null) continue;
      const dx = b.x - px;
      const dy = b.y - py;
      const d = Math.hypot(dx, dy);
      const reach = Math.hypot(b.w, b.h) * 0.44 + handRadius;
      if (d < reach && d > 0.1) {
        const falloff = (reach - d) / reach;
        const invMass = Math.min(2.0, 2600 / Math.max(800, b.w * b.h));
        b.vx += ((dx / d) * falloff * 145 + vx * 0.28 * falloff) * invMass;
        b.vy += ((dy / d) * falloff * 145 + vy * 0.28 * falloff) * invMass;
      }
    }
    if (!this.reducedMotion) {
      this.stirLightField(px, py, vx * 1.3, vy * 1.3, 45000);
      this.emitWake(px, py, Math.hypot(vx, vy), 110);
    }
    this.wake(1.8);
  }

  private applyEdgeAlignment(subDt: number, pullEnvelope: number): void {
    const n = this.blocks.length;
    if (n < 2 || pullEnvelope <= 0.01) return;
    const g = this.gap;

    for (let i = 0; i < n; i++) {
      const A = this.blocks[i];
      if (A.heldByPointer !== null) continue;

      const speed = Math.hypot(A.vx, A.vy);
      if (speed > 105) continue;
      const slowFactor = 1 / (1 + speed / 34);

      const mA = A.w * A.h;
      const aLeft = A.x - A.w * 0.5;
      const aRight = A.x + A.w * 0.5;
      const aTop = A.y - A.h * 0.5;
      const aBottom = A.y + A.h * 0.5;

      let bestErrX = 0;
      let bestScoreX = Infinity;
      let weightX = 0;

      let bestErrY = 0;
      let bestScoreY = Infinity;
      let weightY = 0;

      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const B = this.blocks[j];
        const edgeDx = Math.max(0, Math.abs(B.x - A.x) - (A.w + B.w) * 0.5);
        const edgeDy = Math.max(0, Math.abs(B.y - A.y) - (A.h + B.h) * 0.5);
        if (edgeDx > 44 || edgeDy > 44) continue;

        const mB = B.w * B.h;
        const anchorWeight = mB / (mA + mB);

        const bLeft = B.x - B.w * 0.5;
        const bRight = B.x + B.w * 0.5;
        const bTop = B.y - B.h * 0.5;
        const bBottom = B.y + B.h * 0.5;

        if (edgeDy < 20 && edgeDx < 18) {
          const candsX = [
            bLeft - aLeft,
            bRight - aRight,
            bRight + g - aLeft,
            bLeft - g - aRight,
          ];
          for (let k = 0; k < 4; k++) {
            const err = candsX[k];
            const absErr = Math.abs(err);
            if (absErr > 0.25 && absErr <= EDGE_ALIGN_RANGE) {
              const score = absErr / (0.35 + anchorWeight);
              if (score < bestScoreX) {
                bestScoreX = score;
                bestErrX = err;
                weightX = anchorWeight;
              }
            }
          }
        }

        if (edgeDx < 20 && edgeDy < 18) {
          const candsY = [
            bTop - aTop,
            bBottom - aBottom,
            bBottom + g - aTop,
            bTop - g - aBottom,
          ];
          for (let k = 0; k < 4; k++) {
            const err = candsY[k];
            const absErr = Math.abs(err);
            if (absErr > 0.25 && absErr <= EDGE_ALIGN_RANGE) {
              const score = absErr / (0.35 + anchorWeight);
              if (score < bestScoreY) {
                bestScoreY = score;
                bestErrY = err;
                weightY = anchorWeight;
              }
            }
          }
        }
      }

      if (bestErrX !== 0) {
        A.vx += bestErrX * EDGE_ALIGN_GAIN * slowFactor * weightX * pullEnvelope * subDt;
      }
      if (bestErrY !== 0) {
        A.vy += bestErrY * EDGE_ALIGN_GAIN * slowFactor * weightY * pullEnvelope * subDt;
      }
    }
  }

  private solveCollisions(passes: number, applyVelocity: boolean): void {
    const n = this.blocks.length;
    if (n === 0) return;

    if (this.supportBuf.length < n) {
      this.supportBuf = new Uint8Array(Math.max(n * 2, 64));
    }
    const support = this.supportBuf;
    support.fill(0, 0, n);
    const { minX, minY, maxX, maxY } = this.getStageBounds();
    const pad = this.gap;

    for (let p = 0; p < passes; p++) {
      for (let i = 0; i < n; i++) {
        const b = this.blocks[i];
        const halfW = b.w * 0.5;
        const halfH = b.h * 0.5;
        const held = b.heldByPointer !== null;

        if (b.x <= minX + halfW + 0.05) {
          b.x = minX + halfW;
          support[i] |= WALL_LEFT;
          if (applyVelocity && p === 0 && b.vx < 0) {
            const impact = -b.vx;
            if (!held) b.vx = impact * WALL_RESTITUTION;
            this.triggerWallWave(b, minX, b.y, impact, 0);
          }
        } else if (b.x >= maxX - halfW - 0.05) {
          b.x = maxX - halfW;
          support[i] |= WALL_RIGHT;
          if (applyVelocity && p === 0 && b.vx > 0) {
            const impact = b.vx;
            if (!held) b.vx = -impact * WALL_RESTITUTION;
            this.triggerWallWave(b, maxX, b.y, impact, 1);
          }
        }

        if (b.y <= minY + halfH + 0.05) {
          b.y = minY + halfH;
          support[i] |= WALL_TOP;
          if (applyVelocity && p === 0 && b.vy < 0) {
            const impact = -b.vy;
            if (!held) b.vy = impact * WALL_RESTITUTION;
            this.triggerWallWave(b, b.x, minY, impact, 2);
          }
        } else if (b.y >= maxY - halfH - 0.05) {
          b.y = maxY - halfH;
          support[i] |= WALL_BOTTOM;
          if (applyVelocity && p === 0 && b.vy > 0) {
            const impact = b.vy;
            if (!held) b.vy = -impact * WALL_RESTITUTION;
            this.triggerWallWave(b, b.x, maxY, impact, 3);
          }
        }
      }

      const reverse = (p & 1) === 1;
      for (let outer = 0; outer < n; outer++) {
        const i = reverse ? n - 1 - outer : outer;
        const A = this.blocks[i];
        const mA = A.w * A.h;
        const heldA = A.heldByPointer !== null;

        const jStart = reverse ? i - 1 : i + 1;
        const jEnd = reverse ? -1 : n;
        const jStep = reverse ? -1 : 1;

        for (let j = jStart; j !== jEnd; j += jStep) {
          const B = this.blocks[j];
          const dx = B.x - A.x;
          const ox = (A.w + B.w) * 0.5 + pad - Math.abs(dx);
          if (ox <= -0.5) continue;

          const dy = B.y - A.y;
          const oy = (A.h + B.h) * 0.5 + pad - Math.abs(dy);
          if (oy <= -0.5) continue;

          const signX = dx > 0 ? 1 : dx < 0 ? -1 : A.id < B.id ? 1 : -1;
          const signY = dy > 0 ? 1 : dy < 0 ? -1 : A.id < B.id ? 1 : -1;

          const blockAX = signX > 0 ? WALL_LEFT : WALL_RIGHT;
          const blockBX = signX > 0 ? WALL_RIGHT : WALL_LEFT;
          const blockAY = signY > 0 ? WALL_TOP : WALL_BOTTOM;
          const blockBY = signY > 0 ? WALL_BOTTOM : WALL_TOP;

          if (ox <= 0 || oy <= 0) {
            if (oy > 0) {
              if ((support[i] & blockAX) !== 0) support[j] |= blockAX;
              if ((support[j] & blockBX) !== 0) support[i] |= blockBX;
            }
            if (ox > 0) {
              if ((support[i] & blockAY) !== 0) support[j] |= blockAY;
              if ((support[j] & blockBY) !== 0) support[i] |= blockBY;
            }
            continue;
          }

          const mB = B.w * B.h;
          const heldB = B.heldByPointer !== null;

          const pinAX = (support[i] & blockAX) !== 0;
          const pinBX = (support[j] & blockBX) !== 0;
          const pinAY = (support[i] & blockAY) !== 0;
          const pinBY = (support[j] & blockBY) !== 0;

          let resolveX = ox < oy;
          if (resolveX && pinAX && pinBX && !(pinAY && pinBY)) {
            resolveX = false;
          } else if (!resolveX && pinAY && pinBY && !(pinAX && pinBX)) {
            resolveX = true;
          }

          if (resolveX) {
            if (pinAX) support[j] |= blockAX;
            if (pinBX) support[i] |= blockBX;

            let wA: number;
            let wB: number;
            if (pinAX && !pinBX) {
              wA = 0;
              wB = 1;
            } else if (pinBX && !pinAX) {
              wA = 1;
              wB = 0;
            } else if (heldA && heldB) {
              wA = 0.5;
              wB = 0.5;
            } else if (heldA) {
              wA = 0;
              wB = 1;
            } else if (heldB) {
              wA = 1;
              wB = 0;
            } else {
              const invSum = 1 / (mA + mB);
              wA = mB * invSum;
              wB = mA * invSum;
            }

            const halfWA = A.w * 0.5;
            const halfWB = B.w * 0.5;
            const nextAx = A.x - signX * ox * wA;
            const clampedAx = Math.max(minX + halfWA, Math.min(maxX - halfWA, nextAx));
            const remA = clampedAx - nextAx;
            A.x = clampedAx;
            if (remA !== 0) {
              support[i] |= blockAX;
              support[j] |= blockAX;
            }

            const nextBx = B.x + signX * ox * wB + remA;
            const clampedBx = Math.max(minX + halfWB, Math.min(maxX - halfWB, nextBx));
            const remB = clampedBx - nextBx;
            B.x = clampedBx;
            if (remB !== 0) {
              support[j] |= blockBX;
              support[i] |= blockBX;
              A.x = Math.max(minX + halfWA, Math.min(maxX - halfWA, A.x + remB));
            }

            if (applyVelocity) {
              const relVx = (B.vx - A.vx) * signX;
              if (relVx < 0) {
                const impactSpeed = -relVx;
                const imp = (1 + BLOCK_RESTITUTION) * relVx;
                if (!heldA && !pinAX) A.vx += signX * imp * wA;
                if (!heldB && !pinBX) B.vx -= signX * imp * wB;
                if (p === 0 && !this.reducedMotion && impactSpeed > 180) {
                  const seamX = (A.x + B.x) * 0.5;
                  const seamY = (A.y + B.y) * 0.5;
                  this.stirLightField(seamX, seamY, (A.vx + B.vx) * 0.5, (A.vy + B.vy) * 0.5, Math.max(mA, mB));
                  this.emitWake(seamX, seamY, impactSpeed, 120);
                }
              }
            }
          } else {
            if (pinAY) support[j] |= blockAY;
            if (pinBY) support[i] |= blockBY;

            let wA: number;
            let wB: number;
            if (pinAY && !pinBY) {
              wA = 0;
              wB = 1;
            } else if (pinBY && !pinAY) {
              wA = 1;
              wB = 0;
            } else if (heldA && heldB) {
              wA = 0.5;
              wB = 0.5;
            } else if (heldA) {
              wA = 0;
              wB = 1;
            } else if (heldB) {
              wA = 1;
              wB = 0;
            } else {
              const invSum = 1 / (mA + mB);
              wA = mB * invSum;
              wB = mA * invSum;
            }

            const halfHA = A.h * 0.5;
            const halfHB = B.h * 0.5;
            const nextAy = A.y - signY * oy * wA;
            const clampedAy = Math.max(minY + halfHA, Math.min(maxY - halfHA, nextAy));
            const remA = clampedAy - nextAy;
            A.y = clampedAy;
            if (remA !== 0) {
              support[i] |= blockAY;
              support[j] |= blockAY;
            }

            const nextBy = B.y + signY * oy * wB + remA;
            const clampedBy = Math.max(minY + halfHB, Math.min(maxY - halfHB, nextBy));
            const remB = clampedBy - nextBy;
            B.y = clampedBy;
            if (remB !== 0) {
              support[j] |= blockBY;
              support[i] |= blockBY;
              A.y = Math.max(minY + halfHA, Math.min(maxY - halfHA, A.y + remB));
            }

            if (applyVelocity) {
              const relVy = (B.vy - A.vy) * signY;
              if (relVy < 0) {
                const impactSpeed = -relVy;
                const imp = (1 + BLOCK_RESTITUTION) * relVy;
                if (!heldA && !pinAY) A.vy += signY * imp * wA;
                if (!heldB && !pinBY) B.vy -= signY * imp * wB;
                if (p === 0 && !this.reducedMotion && impactSpeed > 180) {
                  const seamX = (A.x + B.x) * 0.5;
                  const seamY = (A.y + B.y) * 0.5;
                  this.stirLightField(seamX, seamY, (A.vx + B.vx) * 0.5, (A.vy + B.vy) * 0.5, Math.max(mA, mB));
                  this.emitWake(seamX, seamY, impactSpeed, 120);
                }
              }
            }
          }
        }
      }
    }
  }

  private stepLightField(dt: number): void {
    const spanX = Math.max(220, this.packMaxX - this.packMinX);
    const spanY = Math.max(200, this.packMaxY - this.packMinY);
    const { minX, minY, maxX, maxY } = this.getStageBounds();

    if (this.moodBlend < 1) {
      this.moodBlend = Math.min(1, this.moodBlend + dt * 1.1);
    }

    const hoverTarget = this.hoverActive && !this.reducedMotion ? 1 : 0;
    this.hoverEnergy += (hoverTarget - this.hoverEnergy) * (1 - Math.exp(-5.5 * dt));

    if (this.wakeEmitCooldown > 0) {
      this.wakeEmitCooldown = Math.max(0, this.wakeEmitCooldown - dt);
    }

    // Decay luminous wakes left by moving blocks
    for (let i = this.wakes.length - 1; i >= 0; i--) {
      this.wakes[i].life -= dt * 0.95;
      this.wakes[i].radius += dt * 42;
      if (this.wakes[i].life <= 0) {
        this.wakes.splice(i, 1);
      }
    }

    // Advance wall tide blooms
    for (let i = this.blooms.length - 1; i >= 0; i--) {
      const bloom = this.blooms[i];
      bloom.progress += dt * 0.92;
      if (bloom.progress >= 1) {
        this.blooms.splice(i, 1);
      } else {
        const ease = 1 - Math.pow(1 - bloom.progress, 3);
        bloom.radius = 50 + ease * (bloom.maxRadius - 50);
      }
    }

    // Moving slabs wake and stir the shared field continuously
    if (!this.reducedMotion) {
      for (const b of this.blocks) {
        const speed = Math.hypot(b.vx, b.vy);
        if (speed > 30) {
          this.stirLightField(b.x, b.y, b.vx * 0.35, b.vy * 0.35, b.w * b.h);
          if (speed > 280) {
            this.emitWake(b.x, b.y, speed, Math.min(b.w, b.h));
          }
        }
      }
    }

    for (const node of this.lightNodes) {
      if (this.reducedMotion) {
        node.x = this.packCenterX + node.anchorX * spanX;
        node.y = this.packCenterY + node.anchorY * spanY;
        node.vx = 0;
        node.vy = 0;
        continue;
      }

      const orbitX = Math.sin(this.elapsed * node.speed + node.phase) * spanX * 0.16;
      const orbitY = Math.cos(this.elapsed * node.speed * 0.85 + node.phase * 1.35) * spanY * 0.14;
      let targetX = this.packCenterX + node.anchorX * spanX + orbitX;
      let targetY = this.packCenterY + node.anchorY * spanY + orbitY;

      // Subtle living attraction toward the hand/cursor when hovering over the slabs
      if (this.hoverEnergy > 0.01 && node.role !== 'veil') {
        const attract = node.role === 'primary' ? 0.34 : 0.22;
        targetX += (this.hoverX - targetX) * attract * this.hoverEnergy;
        targetY += (this.hoverY - targetY) * attract * this.hoverEnergy;
      }

      node.vx += (targetX - node.x) * 3.2 * dt;
      node.vy += (targetY - node.y) * 3.2 * dt;

      const damp = Math.exp(-2.8 * dt);
      node.vx *= damp;
      node.vy *= damp;

      node.x = Math.max(minX - 60, Math.min(maxX + 60, node.x + node.vx * dt));
      node.y = Math.max(minY - 60, Math.min(maxY + 60, node.y + node.vy * dt));
    }
  }

  step(rawDt: number): void {
    const dt = Math.min(0.032, Math.max(0.002, rawDt));
    this.elapsed += dt;

    const anyHeld = this.blocks.some((b) => b.heldByPointer !== null);
    if (anyHeld) {
      this.settleTimer = 2.0;
    } else {
      this.settleTimer = Math.max(0, this.settleTimer - dt);
    }

    for (const b of this.blocks) {
      if (b.wallCooldown > 0) {
        b.wallCooldown = Math.max(0, b.wallCooldown - dt);
      }
      if (this.reducedMotion) {
        b.pop = 1;
        b.popVel = 0;
      } else {
        const popAcc = (1 - b.pop) * 210 - b.popVel * 21;
        b.popVel += popAcc * dt;
        b.pop = Math.max(0.92, Math.min(1.06, b.pop + b.popVel * dt));
      }
    }

    if (this.hasBlockMotion()) {
      const { minX, minY, maxX, maxY } = this.getStageBounds();
      const cx = (minX + maxX) * 0.5;
      const cy = (minY + maxY) * 0.5;
      const subDt = dt / SUBSTEPS;
      const pullEnvelope = anyHeld ? 1 : Math.min(1, Math.max(0.22, this.settleTimer * 1.3));

      for (let s = 0; s < SUBSTEPS; s++) {
        const heldFrac = 1 / (SUBSTEPS - s);

        for (const b of this.blocks) {
          if (b.heldByPointer !== null) {
            // Crisp 1:1 responsive hand tracking across 8 substeps (zero mushy lag)
            const halfW = b.w * 0.5;
            const halfH = b.h * 0.5;
            const nextX = b.x + (b.heldTargetX - b.x) * heldFrac;
            const nextY = b.y + (b.heldTargetY - b.y) * heldFrac;
            b.x = Math.max(minX + halfW, Math.min(maxX - halfW, nextX));
            b.y = Math.max(minY + halfH, Math.min(maxY - halfH, nextY));
            continue;
          }

          const speed = Math.hypot(b.vx, b.vy);
          const pullScale = 1 / (1 + speed / ESCAPE_SPEED);
          b.vx += (cx - b.x) * MAGNET_KX * pullScale * pullEnvelope * subDt;
          b.vy += (cy - b.y) * MAGNET_KY * pullScale * pullEnvelope * subDt;

          // Balanced medium-weight glide: lively when thrown, smooth calm settle
          const fastBlend = Math.min(1, speed / 95);
          const dampRate = 4.2 - fastBlend * 1.5;
          const damp = Math.exp(-dampRate * subDt);
          b.vx *= damp;
          b.vy *= damp;

          const nextSpeed = Math.hypot(b.vx, b.vy);
          if (nextSpeed > MAX_SPEED) {
            const scale = MAX_SPEED / nextSpeed;
            b.vx *= scale;
            b.vy *= scale;
          }

          b.x += b.vx * subDt;
          b.y += b.vy * subDt;
        }

        if (!anyHeld) {
          this.applyEdgeAlignment(subDt, pullEnvelope);
        }

        this.solveCollisions(SOLVER_PASSES, true);
      }

      if (!anyHeld && this.settleTimer <= 0.001) {
        for (const b of this.blocks) {
          if (Math.abs(b.vx) < 1.0 && Math.abs(b.vy) < 1.0) {
            b.vx = 0;
            b.vy = 0;
          }
        }
      }
    }

    this.syncPackEnvelope(1 - Math.exp(-6.5 * dt));
    this.stepLightField(dt);
  }
}
