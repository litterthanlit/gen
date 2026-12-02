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
  /** Elastic aspect deformation (>1 wider/shorter, <1 narrower/taller), area-preserving */
  deform: number;
  deformVel: number;
  /** Scale pop on split or fuse */
  pop: number;
  popVel: number;
  toneIndex: number;
  prevToneIndex: number;
  /** 0..1 smooth crossfade from prevToneIndex -> toneIndex on wall hit */
  toneBlend: number;
  /** Normalized internal luminous core offset (-0.65..0.65) moving inside the fluted glass */
  lightX: number;
  lightY: number;
  lightVx: number;
  lightVy: number;
  lightPhase: number;
  /** Edge glow pulse when striking a stage wall (0..1) */
  wallPulse: number;
  /** 0=none, 1=left, 2=right, 3=top, 4=bottom */
  wallHitSide: 0 | 1 | 2 | 3 | 4;
  wallShiftCooldown: number;
  name: string;
  heldByPointer: number | null;
  /** Target position while dragged so 8-substep solver prevents tunneling */
  heldTargetX: number;
  heldTargetY: number;
  /** Brief grace timer after splitting so a single impact doesn't immediately micro-shred children */
  splitCooldown: number;
}

export interface FusePreview {
  heldId: number;
  partnerId: number;
  /** 0..1 eased pull progress during the press-and-hold beat */
  progress: number;
  /** Direction vector from partner toward held block */
  dirX: number;
  dirY: number;
}

interface StageBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface PendingImpactCleave {
  block: CleaveBlock;
  hitX: number;
  hitY: number;
  preferVert: boolean;
  carryVx: number;
  carryVy: number;
}

const TONE_NAMES = ['terracotta', 'ice', 'amber', 'cobalt', 'jade', 'rose'] as const;

const SUBSTEPS = 8;
const SOLVER_PASSES = 14;
const BLOCK_RESTITUTION = 0.64;
const WALL_RESTITUTION = 0.62;
const MAGNET_KX = 3.2;
const MAGNET_KY = 3.8;
const ESCAPE_SPEED = 420;
const MAX_SPEED = 2100;

const IMPACT_CLEAVE_SPEED = 580;
const MAX_IMPACT_CLEAVES_PER_STEP = 2;
const IMPACT_CLEAVE_BLOCK_CAP = 42;

const EDGE_ALIGN_RANGE = 16;
const EDGE_ALIGN_GAIN = 14;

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

/** Liang-Barsky segment-vs-AABB intersection returning entry/exit midpoint if hit */
function intersectSegmentBox(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): { x: number; y: number } | null {
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;

  const p = [-dx, dx, -dy, dy];
  const q = [x1 - minX, maxX - x1, y1 - minY, maxY - y1];

  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-8) {
      if (q[i] < 0) return null;
    } else {
      const r = q[i] / p[i];
      if (p[i] < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }

  if (t0 > t1) return null;
  const tm = (t0 + t1) * 0.5;
  return { x: x1 + dx * tm, y: y1 + dy * tm };
}

const SEEDS = [0x2f91a4b7, 0x7c3e19d5, 0x94a26f11, 0x41b8d203];

export class CleavePhysics {
  width = 1280;
  height = 800;
  topInset = 56;
  gap = 6;
  reducedMotion = false;

  blocks: CleaveBlock[] = [];
  palette: CleavePalette;
  modified = false;
  fusePreview: FusePreview | null = null;
  totalImpactCleaves = 0;
  totalWallShifts = 0;
  elapsed = 0;

  private nextId = 1;
  private seedIndex = 0;
  private settleTimer = 0;
  /** Single quiet opening cleave on fresh load; canceled immediately on user input */
  private openingCleaveTimer: number | null = 0.55;
  private supportBuf = new Uint8Array(64);
  private pendingImpactCleaves: PendingImpactCleave[] = [];
  private impactCleavesThisStep = 0;

  constructor(width: number, height: number, topInset: number, reducedMotion: boolean) {
    this.width = Math.max(280, width);
    this.height = Math.max(240, height);
    this.topInset = topInset;
    this.reducedMotion = reducedMotion;
    this.gap = this.width < 520 ? 4 : 6;
    this.palette = readCleavePalette();
    this.openingCleaveTimer = reducedMotion ? null : 0.55;
    this.buildInitial(SEEDS[0]);
  }

  getStageBounds(): StageBounds {
    const minX = 12;
    const minY = this.topInset + 8;
    const maxX = Math.max(minX + 64, this.width - 12);
    const maxY = Math.max(minY + 64, this.height - 12);
    return { minX, minY, maxX, maxY };
  }

  refreshPalette(): void {
    this.palette = readCleavePalette();
  }

  cancelOpeningCleave(): void {
    this.openingCleaveTimer = null;
  }

  grabBlock(block: CleaveBlock, pointerId: number): void {
    this.cancelOpeningCleave();
    block.heldByPointer = pointerId;
    block.heldTargetX = block.x;
    block.heldTargetY = block.y;
    block.vx = 0;
    block.vy = 0;
  }

  dragBlock(block: CleaveBlock, targetX: number, targetY: number, vx: number, vy: number): void {
    this.modified = true;
    this.clearFusePreview();
    block.heldTargetX = targetX;
    block.heldTargetY = targetY;
    block.vx = vx;
    block.vy = vy;
    // Gently slosh internal light opposite to hand acceleration for optical glass weight
    if (!this.reducedMotion) {
      block.lightVx += Math.max(-2.2, Math.min(2.2, -vx * 0.0007));
      block.lightVy += Math.max(-2.2, Math.min(2.2, -vy * 0.0007));
    }
  }

  releaseBlock(block: CleaveBlock, vx: number, vy: number): void {
    block.heldByPointer = null;
    block.heldTargetX = block.x;
    block.heldTargetY = block.y;
    block.vx = vx;
    block.vy = vy;
    if (this.fusePreview?.heldId === block.id) {
      this.fusePreview = null;
    }
  }

  updateFusePreview(block: CleaveBlock, progress: number): void {
    const clamped = Math.max(0, Math.min(1, progress));
    if (clamped <= 0.001) {
      if (this.fusePreview?.heldId === block.id) {
        this.fusePreview = null;
      }
      return;
    }
    const partner = this.findNearestFusePartner(block);
    if (!partner) {
      if (this.fusePreview?.heldId === block.id) {
        this.fusePreview = null;
      }
      return;
    }
    const dx = block.x - partner.x;
    const dy = block.y - partner.y;
    const len = Math.max(1, Math.hypot(dx, dy));
    this.fusePreview = {
      heldId: block.id,
      partnerId: partner.id,
      progress: clamped,
      dirX: dx / len,
      dirY: dy / len,
    };
  }

  clearFusePreview(): void {
    this.fusePreview = null;
  }

  resize(width: number, height: number, topInset: number): void {
    const prevBounds = this.getStageBounds();
    const prevCenterX = (prevBounds.minX + prevBounds.maxX) * 0.5;
    const prevCenterY = (prevBounds.minY + prevBounds.maxY) * 0.5;

    this.width = Math.max(280, width);
    this.height = Math.max(240, height);
    this.topInset = topInset;
    this.gap = this.width < 520 ? 4 : 6;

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
    this.solveCollisions(SOLVER_PASSES, false);
    this.wake(0.9);
  }

  reset(): void {
    if (!this.modified) {
      this.seedIndex = (this.seedIndex + 1) % SEEDS.length;
    }
    this.cancelOpeningCleave();
    this.clearFusePreview();
    this.totalImpactCleaves = 0;
    this.totalWallShifts = 0;
    this.refreshPalette();
    this.buildInitial(SEEDS[this.seedIndex]);
  }

  wake(duration = 1.8): void {
    this.settleTimer = Math.max(this.settleTimer, duration);
  }

  private hasBlockMotion(): boolean {
    if (this.settleTimer > 0.001) return true;
    for (const b of this.blocks) {
      if (
        b.heldByPointer !== null ||
        Math.abs(b.vx) > 0.4 ||
        Math.abs(b.vy) > 0.4 ||
        Math.abs(b.pop - 1) > 0.002 ||
        Math.abs(b.deform - 1) > 0.002
      ) {
        return true;
      }
    }
    return false;
  }

  isAwake(): boolean {
    // Keep serene internal light drift alive when motion is allowed
    if (!this.reducedMotion) {
      return true;
    }
    if (this.openingCleaveTimer !== null || this.fusePreview !== null) {
      return true;
    }
    for (const b of this.blocks) {
      if (b.toneBlend < 0.999 || b.wallPulse > 0.002) {
        return true;
      }
    }
    return this.hasBlockMotion();
  }

  private buildInitial(seed: number): void {
    const rng = createRng(seed);
    this.blocks = [];
    this.nextId = 1;
    this.modified = false;

    const availH = Math.max(180, this.height - this.topInset - 24);
    const isNarrow = this.width < 620;
    const clusterW = Math.round(this.width * (isNarrow ? 0.84 : 0.72));
    const clusterH = Math.round(availH * (isNarrow ? 0.78 : 0.76));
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
      const minSplitDim = isNarrow ? 26 : 34;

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

    // Hero monolith opens with warm terracotta light core (echoing reference image),
    // flanked by cool ice, amber, cobalt, jade, and rose glass cores
    const byArea = [...leaves].sort((a, b) => b.w * b.h - a.w * a.h);
    const pattern = [0, 1, 2, 3, 4, 5, 1, 0, 3, 2, 4, 1, 5, 0];

    for (let i = 0; i < byArea.length; i++) {
      const r = byArea[i];
      const toneIndex = pattern[i % pattern.length];
      this.blocks.push({
        id: this.nextId++,
        x: r.x,
        y: r.y,
        w: Math.max(16, Math.round(r.w)),
        h: Math.max(16, Math.round(r.h)),
        vx: 0,
        vy: 0,
        deform: 1,
        deformVel: 0,
        pop: this.reducedMotion ? 1 : 0.96,
        popVel: 0,
        toneIndex,
        prevToneIndex: toneIndex,
        toneBlend: 1,
        lightX: (rng() - 0.5) * 0.18,
        lightY: 0.1 + (rng() - 0.5) * 0.14,
        lightVx: 0,
        lightVy: 0,
        lightPhase: rng() * Math.PI * 2,
        wallPulse: 0,
        wallHitSide: 0,
        wallShiftCooldown: 0,
        name: TONE_NAMES[toneIndex],
        heldByPointer: null,
        heldTargetX: r.x,
        heldTargetY: r.y,
        splitCooldown: 0,
      });
    }

    this.solveCollisions(SOLVER_PASSES, false);
    this.wake(this.reducedMotion ? 0.05 : 0.8);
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

  private pickContrastingTone(excludeA: number, excludeB = -1): number {
    const candidates = [0, 1, 2, 3, 4, 5].filter((t) => t !== excludeA && t !== excludeB);
    return candidates[(this.nextId * 7) % candidates.length];
  }

  private triggerWallShift(block: CleaveBlock, side: 1 | 2 | 3 | 4, impact: number): void {
    if (impact < 55 || block.wallShiftCooldown > 0) return;

    block.wallShiftCooldown = 0.18;
    block.prevToneIndex = block.toneIndex;
    const step = 1 + ((side + block.id) % 3);
    block.toneIndex = (block.toneIndex + step) % TONE_NAMES.length;
    block.name = TONE_NAMES[block.toneIndex];
    block.toneBlend = this.reducedMotion ? 1 : 0;
    block.wallHitSide = side;
    block.wallPulse = this.reducedMotion ? 0 : Math.min(1, 0.55 + impact / 900);
    this.totalWallShifts++;

    // Splash the internal luminous core toward the struck wall so light ripples back through the flutes
    if (!this.reducedMotion) {
      const kick = Math.min(2.6, 0.9 + impact * 0.0018);
      if (side === 1) block.lightVx -= kick;
      else if (side === 2) block.lightVx += kick;
      else if (side === 3) block.lightVy -= kick;
      else if (side === 4) block.lightVy += kick;
    }
  }

  private emitCleaveRipple(cx: number, cy: number, radius: number, excludeA: number, excludeB: number): void {
    if (this.reducedMotion) return;
    for (const b of this.blocks) {
      if (b.id === excludeA || b.id === excludeB || b.heldByPointer !== null) continue;
      const dx = b.x - cx;
      const dy = b.y - cy;
      const d = Math.hypot(dx, dy);
      if (d > 1 && d < radius) {
        const falloff = (radius - d) / radius;
        const massScale = Math.min(1.6, 5200 / Math.max(1800, b.w * b.h));
        const pulse = 95 * falloff * massScale;
        b.vx += (dx / d) * pulse;
        b.vy += (dy / d) * pulse;
      }
    }
  }

  cleaveBlock(
    block: CleaveBlock,
    tapX: number,
    tapY: number,
    options?: {
      forceVert?: boolean;
      kick?: number;
      carryVx?: number;
      carryVy?: number;
    },
  ): [CleaveBlock, CleaveBlock] | null {
    const idx = this.blocks.indexOf(block);
    if (idx === -1) {
      return null;
    }

    const minSplittable = 30;
    if ((block.w < minSplittable && block.h < minSplittable) || this.blocks.length >= 72) {
      if (!this.reducedMotion) {
        block.popVel += 2.8;
      }
      this.wake(0.6);
      return null;
    }

    this.modified = true;
    this.blocks.splice(idx, 1);

    const g = this.gap;
    let splitVert: boolean;
    if (options?.forceVert !== undefined) {
      splitVert = options.forceVert ? block.w >= minSplittable : block.h < minSplittable;
    } else {
      splitVert = block.w >= block.h * 0.95;
    }

    const rippleRadius = Math.hypot(block.w, block.h) * 0.78 + 76;
    const baseKick = this.reducedMotion ? 18 : (options?.kick ?? 205);
    const carryVx = options?.carryVx ?? block.vx * 0.55;
    const carryVy = options?.carryVy ?? block.vy * 0.55;

    let first: CleaveBlock;
    let second: CleaveBlock;

    if (splitVert) {
      const rawT = (tapX - (block.x - block.w * 0.5)) / block.w;
      const ratio = Math.max(0.24, Math.min(0.76, rawT));
      const w1 = Math.max(14, (block.w - g) * ratio);
      const w2 = Math.max(14, block.w - g - w1);
      const toneB = this.pickContrastingTone(block.toneIndex);
      const x1 = block.x - block.w * 0.5 + w1 * 0.5;
      const x2 = block.x + block.w * 0.5 - w2 * 0.5;
      const tone1 = w1 >= w2 ? block.toneIndex : toneB;
      const tone2 = w1 >= w2 ? toneB : block.toneIndex;

      first = {
        id: this.nextId++,
        x: x1,
        y: block.y,
        w: w1,
        h: block.h,
        vx: carryVx - baseKick * (w2 / (w1 + w2) + 0.48),
        vy: carryVy,
        deform: this.reducedMotion ? 1 : 0.94,
        deformVel: 0,
        pop: this.reducedMotion ? 1 : 0.93,
        popVel: 0,
        toneIndex: tone1,
        prevToneIndex: block.toneIndex,
        toneBlend: tone1 === block.toneIndex ? 1 : 0.2,
        lightX: 0.28,
        lightY: block.lightY,
        lightVx: -1.1,
        lightVy: 0,
        lightPhase: block.lightPhase + 0.7,
        wallPulse: 0,
        wallHitSide: 0,
        wallShiftCooldown: 0.08,
        name: TONE_NAMES[tone1],
        heldByPointer: null,
        heldTargetX: x1,
        heldTargetY: block.y,
        splitCooldown: 0.35,
      };

      second = {
        id: this.nextId++,
        x: x2,
        y: block.y,
        w: w2,
        h: block.h,
        vx: carryVx + baseKick * (w1 / (w1 + w2) + 0.48),
        vy: carryVy,
        deform: this.reducedMotion ? 1 : 0.94,
        deformVel: 0,
        pop: this.reducedMotion ? 1 : 0.93,
        popVel: 0,
        toneIndex: tone2,
        prevToneIndex: block.toneIndex,
        toneBlend: tone2 === block.toneIndex ? 1 : 0.2,
        lightX: -0.28,
        lightY: block.lightY,
        lightVx: 1.1,
        lightVy: 0,
        lightPhase: block.lightPhase + 2.3,
        wallPulse: 0,
        wallHitSide: 0,
        wallShiftCooldown: 0.08,
        name: TONE_NAMES[tone2],
        heldByPointer: null,
        heldTargetX: x2,
        heldTargetY: block.y,
        splitCooldown: 0.35,
      };
    } else {
      const rawT = (tapY - (block.y - block.h * 0.5)) / block.h;
      const ratio = Math.max(0.24, Math.min(0.76, rawT));
      const h1 = Math.max(14, (block.h - g) * ratio);
      const h2 = Math.max(14, block.h - g - h1);
      const toneB = this.pickContrastingTone(block.toneIndex);
      const y1 = block.y - block.h * 0.5 + h1 * 0.5;
      const y2 = block.y + block.h * 0.5 - h2 * 0.5;
      const tone1 = h1 >= h2 ? block.toneIndex : toneB;
      const tone2 = h1 >= h2 ? toneB : block.toneIndex;

      first = {
        id: this.nextId++,
        x: block.x,
        y: y1,
        w: block.w,
        h: h1,
        vx: carryVx,
        vy: carryVy - baseKick * (h2 / (h1 + h2) + 0.48),
        deform: this.reducedMotion ? 1 : 1.06,
        deformVel: 0,
        pop: this.reducedMotion ? 1 : 0.93,
        popVel: 0,
        toneIndex: tone1,
        prevToneIndex: block.toneIndex,
        toneBlend: tone1 === block.toneIndex ? 1 : 0.2,
        lightX: block.lightX,
        lightY: 0.28,
        lightVx: 0,
        lightVy: -1.1,
        lightPhase: block.lightPhase + 0.9,
        wallPulse: 0,
        wallHitSide: 0,
        wallShiftCooldown: 0.08,
        name: TONE_NAMES[tone1],
        heldByPointer: null,
        heldTargetX: block.x,
        heldTargetY: y1,
        splitCooldown: 0.35,
      };

      second = {
        id: this.nextId++,
        x: block.x,
        y: y2,
        w: block.w,
        h: h2,
        vx: carryVx,
        vy: carryVy + baseKick * (h1 / (h1 + h2) + 0.48),
        deform: this.reducedMotion ? 1 : 1.06,
        deformVel: 0,
        pop: this.reducedMotion ? 1 : 0.93,
        popVel: 0,
        toneIndex: tone2,
        prevToneIndex: block.toneIndex,
        toneBlend: tone2 === block.toneIndex ? 1 : 0.2,
        lightX: block.lightX,
        lightY: -0.28,
        lightVx: 0,
        lightVy: 1.1,
        lightPhase: block.lightPhase + 2.5,
        wallPulse: 0,
        wallHitSide: 0,
        wallShiftCooldown: 0.08,
        name: TONE_NAMES[tone2],
        heldByPointer: null,
        heldTargetX: block.x,
        heldTargetY: y2,
        splitCooldown: 0.35,
      };
    }

    this.blocks.push(first, second);
    this.emitCleaveRipple(block.x, block.y, rippleRadius, first.id, second.id);
    this.solveCollisions(SOLVER_PASSES, false);
    this.wake(this.reducedMotion ? 0.35 : 2.0);
    return [first, second];
  }

  /**
   * Swipe-to-slice: drag across empty ground through blocks to cleave every slab crossed
   * along the exact blade direction in one fluid stroke.
   */
  sliceSegment(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    visitedIds: Set<number>,
  ): number {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 3) return 0;

    const preferVert = Math.abs(dy) > Math.abs(dx);
    const bladeDirX = dx / len;
    const bladeDirY = dy / len;

    const hits: Array<{ block: CleaveBlock; hitX: number; hitY: number }> = [];
    for (const b of this.blocks) {
      if (b.heldByPointer !== null || visitedIds.has(b.id) || b.splitCooldown > 0) continue;
      if (Math.max(b.w, b.h) < 34) continue;

      const hit = intersectSegmentBox(
        x1,
        y1,
        x2,
        y2,
        b.x - b.w * 0.5,
        b.y - b.h * 0.5,
        b.x + b.w * 0.5,
        b.y + b.h * 0.5,
      );
      if (hit) {
        hits.push({ block: b, hitX: hit.x, hitY: hit.y });
      }
    }

    let slicedCount = 0;
    for (const h of hits) {
      if (!this.blocks.includes(h.block)) continue;
      visitedIds.add(h.block.id);
      const children = this.cleaveBlock(h.block, h.hitX, h.hitY, {
        forceVert: preferVert,
        kick: 235,
        carryVx: h.block.vx * 0.45 + bladeDirX * 95,
        carryVy: h.block.vy * 0.45 + bladeDirY * 95,
      });
      if (children) {
        visitedIds.add(children[0].id);
        visitedIds.add(children[1].id);
        slicedCount++;
      }
    }

    return slicedCount;
  }

  findNearestFusePartner(block: CleaveBlock): CleaveBlock | null {
    if (this.blocks.length <= 2) {
      return null;
    }

    let best: CleaveBlock | null = null;
    let bestEdgeDist = 42;

    for (const other of this.blocks) {
      if (other.id === block.id || other.heldByPointer !== null) {
        continue;
      }
      const dx = Math.max(0, Math.abs(other.x - block.x) - (other.w + block.w) * 0.5);
      const dy = Math.max(0, Math.abs(other.y - block.y) - (other.h + block.h) * 0.5);
      const edgeDist = Math.hypot(dx, dy);
      if (edgeDist < bestEdgeDist) {
        bestEdgeDist = edgeDist;
        best = other;
      }
    }
    return best;
  }

  fuseWithNearestNeighbor(block: CleaveBlock): CleaveBlock | null {
    const best = this.findNearestFusePartner(block);
    if (!best) {
      return null;
    }

    this.modified = true;
    this.clearFusePreview();

    const areaA = block.w * block.h;
    const areaB = best.w * best.h;
    const totalArea = areaA + areaB + this.gap * Math.min(block.w, block.h);

    const spanX =
      Math.max(block.x + block.w * 0.5, best.x + best.w * 0.5) -
      Math.min(block.x - block.w * 0.5, best.x - best.w * 0.5);
    const spanY =
      Math.max(block.y + block.h * 0.5, best.y + best.h * 0.5) -
      Math.min(block.y - block.h * 0.5, best.y - best.h * 0.5);

    const aspect = Math.max(0.42, Math.min(2.4, spanX / Math.max(16, spanY)));
    const { minX, minY, maxX, maxY } = this.getStageBounds();
    const maxW = Math.max(32, maxX - minX - 20);
    const maxH = Math.max(32, maxY - minY - 20);
    const newW = Math.min(maxW, Math.max(24, Math.sqrt(totalArea * aspect)));
    const newH = Math.min(maxH, Math.max(24, totalArea / newW));

    const dominant = areaA >= areaB ? block : best;
    const other = dominant === block ? best : block;
    const mx = (block.x * areaA + best.x * areaB) / (areaA + areaB);
    const my = (block.y * areaA + best.y * areaB) / (areaA + areaB);
    const merged: CleaveBlock = {
      id: this.nextId++,
      x: mx,
      y: my,
      w: newW,
      h: newH,
      vx: 0,
      vy: 0,
      deform: 1,
      deformVel: 0,
      pop: this.reducedMotion ? 1 : 1.07,
      popVel: 0,
      toneIndex: dominant.toneIndex,
      prevToneIndex: other.toneIndex,
      toneBlend: this.reducedMotion ? 1 : 0.25,
      lightX: 0,
      lightY: 0.1,
      lightVx: 0,
      lightVy: 0,
      lightPhase: dominant.lightPhase,
      wallPulse: 0,
      wallHitSide: 0,
      wallShiftCooldown: 0.12,
      name: dominant.name,
      heldByPointer: block.heldByPointer,
      heldTargetX: mx,
      heldTargetY: my,
      splitCooldown: 0.35,
    };

    this.blocks = this.blocks.filter((b) => b.id !== block.id && b.id !== best.id);
    this.blocks.push(merged);
    this.solveCollisions(SOLVER_PASSES, false);
    this.wake(this.reducedMotion ? 0.35 : 1.8);
    return merged;
  }

  plow(px: number, py: number, vx: number, vy: number): void {
    this.modified = true;
    const handRadius = Math.min(this.width, this.height) * 0.08 + 20;
    for (const b of this.blocks) {
      if (b.heldByPointer !== null) {
        continue;
      }
      const dx = b.x - px;
      const dy = b.y - py;
      const d = Math.hypot(dx, dy);
      const reach = Math.hypot(b.w, b.h) * 0.44 + handRadius;
      if (d < reach && d > 0.1) {
        const falloff = (reach - d) / reach;
        const invMass = Math.min(2.4, 2600 / Math.max(600, b.w * b.h));
        b.vx += ((dx / d) * falloff * 140 + vx * 0.28 * falloff) * invMass;
        b.vy += ((dy / d) * falloff * 140 + vy * 0.28 * falloff) * invMass;
      }
    }
    this.wake(1.6);
  }

  private applyEdgeAlignment(subDt: number, pullEnvelope: number): void {
    const n = this.blocks.length;
    if (n < 2 || pullEnvelope <= 0.01) return;
    const g = this.gap;

    for (let i = 0; i < n; i++) {
      const A = this.blocks[i];
      if (A.heldByPointer !== null) continue;

      const speed = Math.hypot(A.vx, A.vy);
      if (speed > 110) continue;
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

  private maybeQueueImpactCleave(
    A: CleaveBlock,
    B: CleaveBlock,
    impactSpeed: number,
    hitHorizontal: boolean,
  ): void {
    if (
      impactSpeed < IMPACT_CLEAVE_SPEED ||
      this.blocks.length + this.pendingImpactCleaves.length >= IMPACT_CLEAVE_BLOCK_CAP ||
      this.impactCleavesThisStep + this.pendingImpactCleaves.length >= MAX_IMPACT_CLEAVES_PER_STEP
    ) {
      return;
    }

    const speedA = Math.hypot(A.vx, A.vy);
    const speedB = Math.hypot(B.vx, B.vy);
    const ordered = speedA >= speedB ? [B, A] : [A, B];

    for (const victim of ordered) {
      if (
        victim.heldByPointer !== null ||
        victim.splitCooldown > 0 ||
        Math.max(victim.w, victim.h) < 68 ||
        Math.min(victim.w, victim.h) < 38
      ) {
        continue;
      }
      if (this.pendingImpactCleaves.some((item) => item.block.id === victim.id)) {
        continue;
      }

      const striker = victim === A ? B : A;
      const preferVert = hitHorizontal ? victim.w > victim.h * 1.35 : victim.w >= victim.h * 0.72;
      this.pendingImpactCleaves.push({
        block: victim,
        hitX: victim.x * 0.7 + striker.x * 0.3,
        hitY: victim.y * 0.7 + striker.y * 0.3,
        preferVert,
        carryVx: victim.vx * 0.75 + striker.vx * 0.16,
        carryVy: victim.vy * 0.75 + striker.vy * 0.16,
      });
      return;
    }
  }

  private flushPendingImpactCleaves(): void {
    if (this.pendingImpactCleaves.length === 0) return;
    const queue = this.pendingImpactCleaves.splice(0, this.pendingImpactCleaves.length);
    for (const item of queue) {
      if (this.impactCleavesThisStep >= MAX_IMPACT_CLEAVES_PER_STEP) break;
      if (!this.blocks.includes(item.block)) continue;
      const children = this.cleaveBlock(item.block, item.hitX, item.hitY, {
        forceVert: item.preferVert,
        kick: 250,
        carryVx: item.carryVx,
        carryVy: item.carryVy,
      });
      if (children) {
        this.impactCleavesThisStep++;
        this.totalImpactCleaves++;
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
      // Clamp to stage walls, seed wall-support bits, and shift block gradients on wall impacts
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
            this.triggerWallShift(b, 1, impact);
          }
        } else if (b.x >= maxX - halfW - 0.05) {
          b.x = maxX - halfW;
          support[i] |= WALL_RIGHT;
          if (applyVelocity && p === 0 && b.vx > 0) {
            const impact = b.vx;
            if (!held) b.vx = -impact * WALL_RESTITUTION;
            this.triggerWallShift(b, 2, impact);
          }
        }

        if (b.y <= minY + halfH + 0.05) {
          b.y = minY + halfH;
          support[i] |= WALL_TOP;
          if (applyVelocity && p === 0 && b.vy < 0) {
            const impact = -b.vy;
            if (!held) b.vy = impact * WALL_RESTITUTION;
            this.triggerWallShift(b, 3, impact);
          }
        } else if (b.y >= maxY - halfH - 0.05) {
          b.y = maxY - halfH;
          support[i] |= WALL_BOTTOM;
          if (applyVelocity && p === 0 && b.vy > 0) {
            const impact = b.vy;
            if (!held) b.vy = -impact * WALL_RESTITUTION;
            this.triggerWallShift(b, 4, impact);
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
                if (p === 0) {
                  this.maybeQueueImpactCleave(A, B, impactSpeed, true);
                  if (!this.reducedMotion && impactSpeed > 160) {
                    const slosh = Math.min(1.8, impactSpeed * 0.0014);
                    A.lightVx += signX * slosh;
                    B.lightVx -= signX * slosh;
                  }
                }
                const imp = (1 + BLOCK_RESTITUTION) * relVx;
                if (!heldA && !pinAX) A.vx += signX * imp * wA;
                if (!heldB && !pinBX) B.vx -= signX * imp * wB;
                if (p === 0 && !this.reducedMotion && impactSpeed > 150) {
                  const kick = Math.min(1.0, impactSpeed * 0.0012);
                  A.deformVel -= kick * wA;
                  B.deformVel -= kick * wB;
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
                if (p === 0) {
                  this.maybeQueueImpactCleave(A, B, impactSpeed, false);
                  if (!this.reducedMotion && impactSpeed > 160) {
                    const slosh = Math.min(1.8, impactSpeed * 0.0014);
                    A.lightVy += signY * slosh;
                    B.lightVy -= signY * slosh;
                  }
                }
                const imp = (1 + BLOCK_RESTITUTION) * relVy;
                if (!heldA && !pinAY) A.vy += signY * imp * wA;
                if (!heldB && !pinBY) B.vy -= signY * imp * wB;
                if (p === 0 && !this.reducedMotion && impactSpeed > 150) {
                  const kick = Math.min(1.0, impactSpeed * 0.0012);
                  A.deformVel += kick * wA;
                  B.deformVel += kick * wB;
                }
              }
            }
          }
        }
      }
    }
  }

  private performQuietOpeningCleave(): void {
    const candidate = this.blocks[1] ?? this.blocks[0];
    if (!candidate) return;
    this.cleaveBlock(candidate, candidate.x + candidate.w * 0.08, candidate.y - candidate.h * 0.06, {
      kick: 155,
    });
    this.modified = false;
  }

  step(rawDt: number): void {
    const dt = Math.min(0.032, Math.max(0.002, rawDt));
    this.elapsed += dt;
    this.impactCleavesThisStep = 0;

    if (this.openingCleaveTimer !== null) {
      if (this.reducedMotion) {
        this.openingCleaveTimer = null;
      } else {
        this.openingCleaveTimer -= dt;
        if (this.openingCleaveTimer <= 0) {
          this.openingCleaveTimer = null;
          this.performQuietOpeningCleave();
        }
      }
    }

    const anyHeld = this.blocks.some((b) => b.heldByPointer !== null);
    if (anyHeld) {
      this.settleTimer = 1.8;
    } else {
      this.settleTimer = Math.max(0, this.settleTimer - dt);
    }

    // Advance internal light cores, gradient crossfades, wall pulses, and elastic springs
    for (const b of this.blocks) {
      if (b.splitCooldown > 0) {
        b.splitCooldown = Math.max(0, b.splitCooldown - dt);
      }
      if (b.wallShiftCooldown > 0) {
        b.wallShiftCooldown = Math.max(0, b.wallShiftCooldown - dt);
      }
      if (b.toneBlend < 1) {
        b.toneBlend = Math.min(1, b.toneBlend + dt * 2.1);
      }
      if (b.wallPulse > 0) {
        b.wallPulse = Math.max(0, b.wallPulse - dt * 2.0);
        if (b.wallPulse === 0) {
          b.wallHitSide = 0;
        }
      }

      if (this.reducedMotion) {
        b.pop = 1;
        b.popVel = 0;
        b.deform = 1;
        b.deformVel = 0;
        b.lightX = 0;
        b.lightY = 0.1;
        b.lightVx = 0;
        b.lightVy = 0;
      } else {
        const popAcc = (1 - b.pop) * 225 - b.popVel * 21;
        b.popVel += popAcc * dt;
        b.pop = Math.max(0.84, Math.min(1.14, b.pop + b.popVel * dt));

        const defAcc = (1 - b.deform) * 205 - b.deformVel * 19;
        b.deformVel += defAcc * dt;
        b.deform = Math.max(0.92, Math.min(1.08, b.deform + b.deformVel * dt));

        // Serene breathing target + velocity-reactive optical light slosh inside the glass
        const driftX = Math.sin(this.elapsed * 0.48 + b.lightPhase) * 0.22;
        const driftY = 0.08 + Math.cos(this.elapsed * 0.36 + b.lightPhase * 1.3) * 0.16;
        const velShiftX = Math.max(-0.36, Math.min(0.36, b.vx * 0.00038));
        const velShiftY = Math.max(-0.36, Math.min(0.36, b.vy * 0.00038));
        const targetLx = driftX + velShiftX;
        const targetLy = driftY + velShiftY;

        b.lightVx += ((targetLx - b.lightX) * 18 - b.lightVx * 4.8) * dt;
        b.lightVy += ((targetLy - b.lightY) * 18 - b.lightVy * 4.8) * dt;
        b.lightX = Math.max(-0.68, Math.min(0.68, b.lightX + b.lightVx * dt));
        b.lightY = Math.max(-0.68, Math.min(0.68, b.lightY + b.lightVy * dt));
      }
    }

    // Only run the 8-substep packing solver when blocks are actively moving or settling
    if (!this.hasBlockMotion()) {
      return;
    }

    const { minX, minY, maxX, maxY } = this.getStageBounds();
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const subDt = dt / SUBSTEPS;
    const pullEnvelope = anyHeld ? 1 : Math.min(1, Math.max(0.2, this.settleTimer * 1.4));

    for (let s = 0; s < SUBSTEPS; s++) {
      const heldFrac = 1 / (SUBSTEPS - s);

      for (const b of this.blocks) {
        if (b.heldByPointer !== null) {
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

        const fastBlend = Math.min(1, speed / 95);
        const dampRate = 4.9 - fastBlend * 2.3;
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
      this.flushPendingImpactCleaves();
    }

    if (!anyHeld && this.settleTimer <= 0.001) {
      for (const b of this.blocks) {
        if (Math.abs(b.vx) < 1.2 && Math.abs(b.vy) < 1.2) {
          b.vx = 0;
          b.vy = 0;
        }
      }
    }
  }
}
