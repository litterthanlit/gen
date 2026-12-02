export interface CleavePalette {
  ground: string;
  glassDark: string;
  glassMid: string;
  glassLight: string;
  tones: string[];
}

export interface CleaveBlock {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  /** Subtle weighted scale settle on load/reset */
  pop: number;
  popVel: number;
  heldByPointer: number | null;
  /** Target position while dragged; heavy slabs follow with tactile weighted inertia */
  heldTargetX: number;
  heldTargetY: number;
  /** Brief per-block cooldown so resting on a wall doesn't re-trigger light waves */
  wallCooldown: number;
}

export interface LivingLightNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Relative orbit anchor around the composition center (-1..1) */
  anchorX: number;
  anchorY: number;
  /** Radius scale relative to min(width, height) */
  radiusScale: number;
  /** Intensity 0..1 */
  alpha: number;
  phase: number;
  speed: number;
  toneIndex: number;
  prevToneIndex: number;
  toneBlend: number;
}

export interface FieldBloom {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  progress: number; // 0..1
  toneIndex: number;
  strength: number;
}

interface StageBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const TONE_COUNT = 6;

const SUBSTEPS = 8;
const SOLVER_PASSES = 14;
// Heavy architectural stone / thick cast-glass feel: deliberate weight, low bounce, stately glide
const BLOCK_RESTITUTION = 0.34;
const WALL_RESTITUTION = 0.36;
const MAGNET_KX = 1.65;
const MAGNET_KY = 2.0;
const ESCAPE_SPEED = 320;
const MAX_SPEED = 1280;

const EDGE_ALIGN_RANGE = 16;
const EDGE_ALIGN_GAIN = 11;

const WALL_LEFT = 1;
const WALL_RIGHT = 2;
const WALL_TOP = 4;
const WALL_BOTTOM = 8;

export function readCleavePalette(): CleavePalette {
  const s = getComputedStyle(document.documentElement);
  const token = (name: string) => s.getPropertyValue(name).trim();
  return {
    ground: token('--cleave-ground'),
    glassDark: token('--cleave-glass-dark'),
    glassMid: token('--cleave-glass-mid'),
    glassLight: token('--cleave-glass-light'),
    tones: [
      token('--cleave-terracotta'),
      token('--cleave-ice'),
      token('--cleave-amber'),
      token('--cleave-cobalt'),
      token('--cleave-jade'),
      token('--cleave-rose'),
    ],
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
  palette: CleavePalette;
  modified = false;
  elapsed = 0;
  totalWallWaves = 0;

  /** Smoothed center-of-mass of all slabs so the shared light field breathes with the sculpture */
  packCenterX = 640;
  packCenterY = 400;
  /** Smoothed bounding span of the slab cluster for ambient pavilion flanks */
  packMinX = 200;
  packMaxX = 1080;
  packMinY = 120;
  packMaxY = 700;

  private nextId = 1;
  private seedIndex = 0;
  private settleTimer = 0;
  private wallPaletteCursor = 0;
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

  grabBlock(block: CleaveBlock, pointerId: number): void {
    block.heldByPointer = pointerId;
    block.heldTargetX = block.x;
    block.heldTargetY = block.y;
    block.vx *= 0.25;
    block.vy *= 0.25;
  }

  dragBlock(block: CleaveBlock, targetX: number, targetY: number, vx: number, vy: number): void {
    this.modified = true;
    block.heldTargetX = targetX;
    block.heldTargetY = targetY;
    // Stir the living light field gently in the wake of the moving hand
    if (!this.reducedMotion) {
      this.stirLightField(block.x, block.y, vx, vy, block.w * block.h);
    }
  }

  releaseBlock(block: CleaveBlock, vx: number, vy: number): void {
    block.heldByPointer = null;
    block.heldTargetX = block.x;
    block.heldTargetY = block.y;
    // Heavier monoliths convert flick energy into deeper, more deliberate momentum
    const area = block.w * block.h;
    const weightScale = Math.max(0.62, Math.min(1.0, 1.05 - area / 280000));
    block.vx = vx * weightScale;
    block.vy = vy * weightScale;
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
    if (this.blooms.length > 0) return true;
    for (const n of this.lightNodes) {
      if (n.toneBlend < 0.999) return true;
    }
    return this.hasBlockMotion();
  }

  private initLightField(rng: () => number): void {
    const cx = this.packCenterX;
    const cy = this.packCenterY;
    const spanX = Math.max(200, this.packMaxX - this.packMinX);
    const spanY = Math.max(180, this.packMaxY - this.packMinY);

    // 5 living luminous cores sharing one continuous atmospheric field:
    // warm terracotta heart at center (echoing reference image), surrounded by ice, amber, cobalt, and rose
    const specs = [
      { ax: 0.0, ay: 0.1, r: 0.56, alpha: 0.92, tone: 0, speed: 0.34 },
      { ax: -0.34, ay: 0.24, r: 0.46, alpha: 0.7, tone: 1, speed: 0.28 },
      { ax: 0.34, ay: 0.16, r: 0.48, alpha: 0.72, tone: 2, speed: 0.31 },
      { ax: 0.12, ay: -0.26, r: 0.5, alpha: 0.64, tone: 3, speed: 0.24 },
      { ax: -0.22, ay: -0.14, r: 0.42, alpha: 0.56, tone: 5, speed: 0.37 },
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
      toneIndex: s.tone,
      prevToneIndex: s.tone,
      toneBlend: 1,
    }));
  }

  private buildInitial(seed: number): void {
    const rng = createRng(seed);
    this.blocks = [];
    this.nextId = 1;
    this.modified = false;
    this.blooms = [];

    const availH = Math.max(180, this.height - this.topInset - 28);
    const isNarrow = this.width < 620;
    const clusterW = Math.round(this.width * (isNarrow ? 0.84 : 0.7));
    const clusterH = Math.round(availH * (isNarrow ? 0.76 : 0.74));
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
      const minSplitDim = isNarrow ? 44 : 64;

      const shouldSplit =
        !keepHero &&
        !keepMid &&
        !keepSlab &&
        r.depth < 4 &&
        Math.max(r.w, r.h) > minSplitDim;

      if (!shouldSplit) {
        leaves.push(r);
        continue;
      }

      const splitVertical =
        r.w > r.h * 1.12 ? true : r.h > r.w * 1.12 ? false : rng() < 0.52;
      const ratio = 0.3 + rng() * 0.4;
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
        w: Math.max(28, Math.round(r.w)),
        h: Math.max(28, Math.round(r.h)),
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

  /** Moving slabs physically drag, swell, and wake the living shared light field */
  private stirLightField(x: number, y: number, vx: number, vy: number, area: number): void {
    const speed = Math.hypot(vx, vy);
    if (speed < 12) return;
    const massFactor = Math.max(0.45, Math.min(1.8, Math.sqrt(area) / 170));
    const reach = Math.max(220, Math.min(this.width, this.height) * 0.62);

    for (const node of this.lightNodes) {
      const dx = node.x - x;
      const dy = node.y - y;
      const dist = Math.hypot(dx, dy);
      if (dist < reach) {
        const falloff = 1 - dist / reach;
        const influence = falloff * falloff * massFactor;
        // Slipstream drag pulls light in the block's wake + subtle organic swirl
        node.vx += (vx * 0.16 - (dy / Math.max(24, dist)) * speed * 0.035) * influence * 0.14;
        node.vy += (vy * 0.16 + (dx / Math.max(24, dist)) * speed * 0.035) * influence * 0.14;
      }
    }
  }

  /** Wall impact sends a living luminous wave and hue transformation across the shared gradient */
  private triggerWallWave(block: CleaveBlock, hitX: number, hitY: number, impact: number): void {
    if (impact < 45 || block.wallCooldown > 0) return;

    block.wallCooldown = 0.22;
    this.totalWallWaves++;

    this.wallPaletteCursor = (this.wallPaletteCursor + 1) % TONE_COUNT;
    const nextTone = (this.wallPaletteCursor + (block.id % 3)) % TONE_COUNT;

    // Shift the two light nodes closest to the wall impact to fresh luminous hues
    const byDist = [...this.lightNodes].sort(
      (a, b) => Math.hypot(a.x - hitX, a.y - hitY) - Math.hypot(b.x - hitX, b.y - hitY),
    );
    const shiftCount = impact > 240 ? 2 : 1;
    for (let i = 0; i < Math.min(shiftCount, byDist.length); i++) {
      const node = byDist[i];
      node.prevToneIndex = node.toneIndex;
      node.toneIndex = (nextTone + i * 2) % TONE_COUNT;
      node.toneBlend = this.reducedMotion ? 1 : 0;

      // Pull the living node toward the impact point so the gradient visibly surges from the wall
      const dx = hitX - node.x;
      const dy = hitY - node.y;
      const d = Math.max(1, Math.hypot(dx, dy));
      const surge = Math.min(420, 140 + impact * 0.45);
      node.vx += (dx / d) * surge;
      node.vy += (dy / d) * surge;
    }

    if (!this.reducedMotion) {
      const diag = Math.hypot(this.width, this.height);
      this.blooms.push({
        x: hitX,
        y: hitY,
        radius: 40,
        maxRadius: Math.min(diag * 0.72, 260 + impact * 0.55),
        progress: 0,
        toneIndex: nextTone,
        strength: Math.min(1, 0.52 + impact / 720),
      });
      if (this.blooms.length > 8) {
        this.blooms.splice(0, this.blooms.length - 8);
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
        // Heavy slabs resist plowing with genuine tonnage
        const invMass = Math.min(1.4, 2600 / Math.max(1800, b.w * b.h));
        b.vx += ((dx / d) * falloff * 110 + vx * 0.22 * falloff) * invMass;
        b.vy += ((dy / d) * falloff * 110 + vy * 0.22 * falloff) * invMass;
      }
    }
    if (!this.reducedMotion) {
      this.stirLightField(px, py, vx * 1.4, vy * 1.4, 42000);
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
      if (speed > 85) continue;
      const slowFactor = 1 / (1 + speed / 28);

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
            this.triggerWallWave(b, minX, b.y, impact);
          }
        } else if (b.x >= maxX - halfW - 0.05) {
          b.x = maxX - halfW;
          support[i] |= WALL_RIGHT;
          if (applyVelocity && p === 0 && b.vx > 0) {
            const impact = b.vx;
            if (!held) b.vx = -impact * WALL_RESTITUTION;
            this.triggerWallWave(b, maxX, b.y, impact);
          }
        }

        if (b.y <= minY + halfH + 0.05) {
          b.y = minY + halfH;
          support[i] |= WALL_TOP;
          if (applyVelocity && p === 0 && b.vy < 0) {
            const impact = -b.vy;
            if (!held) b.vy = impact * WALL_RESTITUTION;
            this.triggerWallWave(b, b.x, minY, impact);
          }
        } else if (b.y >= maxY - halfH - 0.05) {
          b.y = maxY - halfH;
          support[i] |= WALL_BOTTOM;
          if (applyVelocity && p === 0 && b.vy > 0) {
            const impact = b.vy;
            if (!held) b.vy = -impact * WALL_RESTITUTION;
            this.triggerWallWave(b, b.x, maxY, impact);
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

    // Advance luminous wall blooms
    for (let i = this.blooms.length - 1; i >= 0; i--) {
      const bloom = this.blooms[i];
      bloom.progress += dt * 0.85;
      if (bloom.progress >= 1) {
        this.blooms.splice(i, 1);
      } else {
        const ease = 1 - Math.pow(1 - bloom.progress, 3);
        bloom.radius = 40 + ease * (bloom.maxRadius - 40);
      }
    }

    // Moving blocks continuously wake the living light field as they glide across the canvas
    if (!this.reducedMotion) {
      for (const b of this.blocks) {
        if (Math.abs(b.vx) > 25 || Math.abs(b.vy) > 25) {
          this.stirLightField(b.x, b.y, b.vx * 0.35, b.vy * 0.35, b.w * b.h);
        }
      }
    }

    // Update each living light node with serene breathing orbits + spring return to composition mass
    for (const node of this.lightNodes) {
      if (node.toneBlend < 1) {
        node.toneBlend = Math.min(1, node.toneBlend + dt * 1.15);
      }
      if (this.reducedMotion) {
        node.x = this.packCenterX + node.anchorX * spanX;
        node.y = this.packCenterY + node.anchorY * spanY;
        node.vx = 0;
        node.vy = 0;
        continue;
      }

      const orbitX = Math.sin(this.elapsed * node.speed + node.phase) * spanX * 0.14;
      const orbitY = Math.cos(this.elapsed * node.speed * 0.82 + node.phase * 1.4) * spanY * 0.13;
      const targetX = this.packCenterX + node.anchorX * spanX + orbitX;
      const targetY = this.packCenterY + node.anchorY * spanY + orbitY;

      node.vx += (targetX - node.x) * 2.4 * dt;
      node.vy += (targetY - node.y) * 2.4 * dt;

      const damp = Math.exp(-2.6 * dt);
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
        const popAcc = (1 - b.pop) * 180 - b.popVel * 20;
        b.popVel += popAcc * dt;
        b.pop = Math.max(0.9, Math.min(1.06, b.pop + b.popVel * dt));
      }
    }

    if (this.hasBlockMotion()) {
      const { minX, minY, maxX, maxY } = this.getStageBounds();
      const cx = (minX + maxX) * 0.5;
      const cy = (minY + maxY) * 0.5;
      const subDt = dt / SUBSTEPS;
      const pullEnvelope = anyHeld ? 1 : Math.min(1, Math.max(0.22, this.settleTimer * 1.2));

      for (let s = 0; s < SUBSTEPS; s++) {
        for (const b of this.blocks) {
          if (b.heldByPointer !== null) {
            // Tactile physical tonnage when dragging: massive monoliths carry subtle weighted inertia
            const area = b.w * b.h;
            const massNorm = Math.min(1, area / 180000);
            const followRate = 34 - massNorm * 16; // 34/s small -> 18/s giant monolith
            const alpha = 1 - Math.exp(-followRate * subDt);
            const halfW = b.w * 0.5;
            const halfH = b.h * 0.5;
            const nextX = b.x + (b.heldTargetX - b.x) * alpha;
            const nextY = b.y + (b.heldTargetY - b.y) * alpha;
            b.vx = (nextX - b.x) / subDt;
            b.vy = (nextY - b.y) / subDt;
            b.x = Math.max(minX + halfW, Math.min(maxX - halfW, nextX));
            b.y = Math.max(minY + halfH, Math.min(maxY - halfH, nextY));
            continue;
          }

          const speed = Math.hypot(b.vx, b.vy);
          const pullScale = 1 / (1 + speed / ESCAPE_SPEED);
          // Slightly gentler acceleration on massive monoliths for true sculptural weight
          const area = b.w * b.h;
          const massEase = 1 - Math.min(0.32, area / 420000);
          b.vx += (cx - b.x) * MAGNET_KX * pullScale * pullEnvelope * massEase * subDt;
          b.vy += (cy - b.y) * MAGNET_KY * pullScale * pullEnvelope * massEase * subDt;

          // Heavy slabs glide with stately inertia; smaller slabs settle smoothly
          const fastBlend = Math.min(1, speed / 90);
          const dampRate = (3.9 - massEase * 0.4) - fastBlend * 1.45;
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

    this.syncPackEnvelope(1 - Math.exp(-5.5 * dt));
    this.stepLightField(dt);
  }
}
