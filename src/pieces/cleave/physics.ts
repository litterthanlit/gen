export interface CleavePalette {
  ground: string;
  bracket: string;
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
  /** Scale pop on split, fuse, or corner spawn */
  pop: number;
  popVel: number;
  toneIndex: number;
  name: string;
  heldByPointer: number | null;
  /** Target position while dragged so 8-substep solver prevents tunneling */
  heldTargetX: number;
  heldTargetY: number;
  /** 4-bit mask locking a corner pocket until this block exits the 95px re-arm radius */
  cornerLockMask: number;
}

export interface CornerPocket {
  index: 0 | 1 | 2 | 3;
  x: number;
  y: number;
  dirX: 1 | -1; // Inward X normal (+1 on left corners, -1 on right corners)
  dirY: 1 | -1; // Inward Y normal (+1 on top corners, -1 on bottom corners)
  flash: number;      // 0..1 pigment flash envelope
  recoil: number;     // Spring kick on the L-bracket
  proximity: number;  // 0..1 anticipation as a block nears the pocket
  toneIndex: number;  // Pigment of last striking block
  cooldown: number;
}

export interface CornerWave {
  cornerIndex: 0 | 1 | 2 | 3;
  x: number;
  y: number;
  dirX: 1 | -1;
  dirY: 1 | -1;
  progress: number;   // 0..1 expansion envelope
  toneIndex: number;
  strength: number;
}

interface StageBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const TONE_NAMES = ['ink', 'vermilion', 'stone', 'cobalt', 'ochre', 'jade'] as const;

const SUBSTEPS = 8;
const SOLVER_PASSES = 14;
const BLOCK_RESTITUTION = 0.54;
const WALL_RESTITUTION = 0.62;
const MAGNET_KX = 4.2;
const MAGNET_KY = 4.8;
const DAMP_RATE = 3.1;
const ESCAPE_SPEED = 460;
const MAX_SPEED = 2400;

const CORNER_TRIGGER_RADIUS = 44;
const CORNER_REARM_RADIUS = 95;
const CORNER_PROXIMITY_FAR = 165;
const CORNER_COOLDOWN = 0.2;
const CHAIN_WINDOW = 2.0;
const MEGA_FUSE_THRESHOLD = 44;

const WALL_LEFT = 1;
const WALL_RIGHT = 2;
const WALL_TOP = 4;
const WALL_BOTTOM = 8;

export function readCleavePalette(): CleavePalette {
  const s = getComputedStyle(document.documentElement);
  const token = (name: string) => s.getPropertyValue(name).trim();
  return {
    ground: token('--cleave-ground'),
    bracket: token('--cleave-bracket'),
    tones: [
      token('--cleave-ink'),
      token('--cleave-vermilion'),
      token('--cleave-stone'),
      token('--cleave-cobalt'),
      token('--cleave-ochre'),
      token('--cleave-jade'),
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
  corners: CornerPocket[] = [];
  waves: CornerWave[] = [];
  palette: CleavePalette;
  modified = false;
  autoPlayActive = true;
  totalCornerHits = 0;
  totalMegaFuses = 0;

  private nextId = 1;
  private seedIndex = 0;
  private settleTimer = 0;
  private rng = createRng(SEEDS[0] ^ 0x51a7c3);
  private cornerRecoilVel: [number, number, number, number] = [0, 0, 0, 0];
  private chainTimer = 0;
  private chainCount = 0;
  private lastCornerIndex = -1;
  private autoPlayTimer = 0.65;
  private autoPlayStepIndex = 0;
  private autoCornerIndex = 0;
  private userHasInteracted = false;
  private supportBuf = new Uint8Array(64);

  constructor(width: number, height: number, topInset: number, reducedMotion: boolean) {
    this.width = Math.max(280, width);
    this.height = Math.max(240, height);
    this.topInset = topInset;
    this.reducedMotion = reducedMotion;
    this.gap = this.width < 520 ? 4 : 6;
    this.palette = readCleavePalette();
    this.autoPlayActive = !reducedMotion;
    this.initCorners();
    this.buildInitial(SEEDS[0]);
  }

  getStageBounds(): StageBounds {
    const minX = 14;
    const minY = this.topInset + 8;
    const maxX = Math.max(minX + 64, this.width - 14);
    const maxY = Math.max(minY + 64, this.height - 14);
    return { minX, minY, maxX, maxY };
  }

  private initCorners(): void {
    const { minX, minY, maxX, maxY } = this.getStageBounds();
    this.corners = [
      { index: 0, x: minX, y: minY, dirX: 1, dirY: 1, flash: 0, recoil: 0, proximity: 0, toneIndex: 1, cooldown: 0 },
      { index: 1, x: maxX, y: minY, dirX: -1, dirY: 1, flash: 0, recoil: 0, proximity: 0, toneIndex: 3, cooldown: 0 },
      { index: 2, x: minX, y: maxY, dirX: 1, dirY: -1, flash: 0, recoil: 0, proximity: 0, toneIndex: 4, cooldown: 0 },
      { index: 3, x: maxX, y: maxY, dirX: -1, dirY: -1, flash: 0, recoil: 0, proximity: 0, toneIndex: 5, cooldown: 0 },
    ];
    this.cornerRecoilVel = [0, 0, 0, 0];
  }

  private syncCornerGeometry(): void {
    const { minX, minY, maxX, maxY } = this.getStageBounds();
    if (this.corners.length !== 4) {
      this.initCorners();
      return;
    }
    this.corners[0].x = minX;
    this.corners[0].y = minY;
    this.corners[1].x = maxX;
    this.corners[1].y = minY;
    this.corners[2].x = minX;
    this.corners[2].y = maxY;
    this.corners[3].x = maxX;
    this.corners[3].y = maxY;
  }

  refreshPalette(): void {
    this.palette = readCleavePalette();
  }

  stopAutoPlay(): void {
    this.autoPlayActive = false;
    this.userHasInteracted = true;
  }

  grabBlock(block: CleaveBlock, pointerId: number): void {
    this.stopAutoPlay();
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
    this.gap = this.width < 520 ? 4 : 6;
    this.syncCornerGeometry();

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
    this.refreshPalette();
    this.waves = [];
    this.chainTimer = 0;
    this.chainCount = 0;
    this.lastCornerIndex = -1;
    this.totalCornerHits = 0;
    this.totalMegaFuses = 0;
    this.autoPlayTimer = 0.7;
    this.autoPlayStepIndex = 0;
    this.autoCornerIndex = this.seedIndex % 4;
    this.autoPlayActive = !this.reducedMotion && !this.userHasInteracted;
    this.initCorners();
    this.buildInitial(SEEDS[this.seedIndex]);
  }

  wake(duration = 1.6): void {
    this.settleTimer = Math.max(this.settleTimer, duration);
  }

  isAwake(): boolean {
    if (this.autoPlayActive && !this.reducedMotion) {
      return true;
    }
    if (this.settleTimer > 0.001 || this.waves.length > 0 || this.chainTimer > 0.001) {
      return true;
    }
    for (const c of this.corners) {
      if (c.flash > 0.002 || Math.abs(c.recoil) > 0.002 || c.proximity > 0.002 || c.cooldown > 0.001) {
        return true;
      }
    }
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

  private buildInitial(seed: number): void {
    const rng = createRng(seed);
    this.rng = createRng(seed ^ 0x51a7c3);
    this.blocks = [];
    this.nextId = 1;
    this.modified = false;
    this.syncCornerGeometry();

    const { minX, minY, maxX, maxY } = this.getStageBounds();
    const stageW = maxX - minX;
    const stageH = maxY - minY;
    const isNarrow = this.width < 620;
    const clusterW = Math.round(stageW * (isNarrow ? 0.78 : 0.7));
    const clusterH = Math.round(stageH * (isNarrow ? 0.7 : 0.72));
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;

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
      // Keep one commanding hero monolith at depth 1, one medium anchor at depth 2,
      // and subdivide the remaining branches down through depths 3, 4, and 5 for rich scale contrast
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

    // Sort largest first to assign iconic pigment balance:
    // largest hero gets vermilion, second gets dense ink, architectural stone + crisp accents across smaller scales
    const byArea = [...leaves].sort((a, b) => b.w * b.h - a.w * a.h);
    const pattern = [1, 0, 2, 0, 3, 2, 4, 0, 5, 2, 0, 1, 4, 2, 3, 0, 5];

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
        pop: this.reducedMotion ? 1 : 0.94,
        popVel: 0,
        toneIndex,
        name: TONE_NAMES[toneIndex],
        heldByPointer: null,
        heldTargetX: r.x,
        heldTargetY: r.y,
        cornerLockMask: 0,
      });
    }

    this.solveCollisions(SOLVER_PASSES, false);
    this.wake(this.reducedMotion ? 0.05 : 0.65);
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

  cleaveBlock(block: CleaveBlock, tapX: number, tapY: number): boolean {
    const idx = this.blocks.indexOf(block);
    if (idx === -1) {
      return false;
    }

    const minSplittable = 30;
    if ((block.w < minSplittable && block.h < minSplittable) || this.blocks.length >= 96) {
      // Too small to split further: give a playful rubbery bounce instead
      if (!this.reducedMotion) {
        block.popVel += 3.2;
      }
      this.wake(0.6);
      return false;
    }

    this.modified = true;
    this.blocks.splice(idx, 1);

    const g = this.gap;
    const splitVert = block.w >= block.h * 0.95;

    if (splitVert) {
      const rawT = (tapX - (block.x - block.w * 0.5)) / block.w;
      const ratio = Math.max(0.25, Math.min(0.75, rawT));
      const w1 = Math.max(14, (block.w - g) * ratio);
      const w2 = Math.max(14, block.w - g - w1);
      const toneB = this.pickContrastingTone(block.toneIndex);
      const kick = this.reducedMotion ? 20 : 210;
      const x1 = block.x - block.w * 0.5 + w1 * 0.5;
      const x2 = block.x + block.w * 0.5 - w2 * 0.5;

      const left: CleaveBlock = {
        id: this.nextId++,
        x: x1,
        y: block.y,
        w: w1,
        h: block.h,
        vx: -kick,
        vy: 0,
        deform: this.reducedMotion ? 1 : 0.94,
        deformVel: 0,
        pop: this.reducedMotion ? 1 : 0.92,
        popVel: 0,
        toneIndex: w1 >= w2 ? block.toneIndex : toneB,
        name: TONE_NAMES[w1 >= w2 ? block.toneIndex : toneB],
        heldByPointer: null,
        heldTargetX: x1,
        heldTargetY: block.y,
        cornerLockMask: block.cornerLockMask,
      };

      const right: CleaveBlock = {
        id: this.nextId++,
        x: x2,
        y: block.y,
        w: w2,
        h: block.h,
        vx: kick,
        vy: 0,
        deform: this.reducedMotion ? 1 : 0.94,
        deformVel: 0,
        pop: this.reducedMotion ? 1 : 0.92,
        popVel: 0,
        toneIndex: w1 >= w2 ? toneB : block.toneIndex,
        name: TONE_NAMES[w1 >= w2 ? toneB : block.toneIndex],
        heldByPointer: null,
        heldTargetX: x2,
        heldTargetY: block.y,
        cornerLockMask: block.cornerLockMask,
      };

      this.blocks.push(left, right);
    } else {
      const rawT = (tapY - (block.y - block.h * 0.5)) / block.h;
      const ratio = Math.max(0.25, Math.min(0.75, rawT));
      const h1 = Math.max(14, (block.h - g) * ratio);
      const h2 = Math.max(14, block.h - g - h1);
      const toneB = this.pickContrastingTone(block.toneIndex);
      const kick = this.reducedMotion ? 20 : 210;
      const y1 = block.y - block.h * 0.5 + h1 * 0.5;
      const y2 = block.y + block.h * 0.5 - h2 * 0.5;

      const top: CleaveBlock = {
        id: this.nextId++,
        x: block.x,
        y: y1,
        w: block.w,
        h: h1,
        vx: 0,
        vy: -kick,
        deform: this.reducedMotion ? 1 : 1.06,
        deformVel: 0,
        pop: this.reducedMotion ? 1 : 0.92,
        popVel: 0,
        toneIndex: h1 >= h2 ? block.toneIndex : toneB,
        name: TONE_NAMES[h1 >= h2 ? block.toneIndex : toneB],
        heldByPointer: null,
        heldTargetX: block.x,
        heldTargetY: y1,
        cornerLockMask: block.cornerLockMask,
      };

      const bottom: CleaveBlock = {
        id: this.nextId++,
        x: block.x,
        y: y2,
        w: block.w,
        h: h2,
        vx: 0,
        vy: kick,
        deform: this.reducedMotion ? 1 : 1.06,
        deformVel: 0,
        pop: this.reducedMotion ? 1 : 0.92,
        popVel: 0,
        toneIndex: h1 >= h2 ? toneB : block.toneIndex,
        name: TONE_NAMES[h1 >= h2 ? toneB : block.toneIndex],
        heldByPointer: null,
        heldTargetX: block.x,
        heldTargetY: y2,
        cornerLockMask: block.cornerLockMask,
      };

      this.blocks.push(top, bottom);
    }

    this.solveCollisions(SOLVER_PASSES, false);
    this.wake(this.reducedMotion ? 0.35 : 1.5);
    return true;
  }

  fuseWithNearestNeighbor(block: CleaveBlock): CleaveBlock | null {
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

    if (!best) {
      return null;
    }

    this.modified = true;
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
    const maxW = Math.max(32, maxX - minX - 24);
    const maxH = Math.max(32, maxY - minY - 24);
    const newW = Math.min(maxW, Math.max(24, Math.sqrt(totalArea * aspect)));
    const newH = Math.min(maxH, Math.max(24, totalArea / newW));

    const dominant = areaA >= areaB ? block : best;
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
      pop: this.reducedMotion ? 1 : 1.08,
      popVel: 0,
      toneIndex: dominant.toneIndex,
      name: dominant.name,
      heldByPointer: block.heldByPointer,
      heldTargetX: mx,
      heldTargetY: my,
      cornerLockMask: block.cornerLockMask | best.cornerLockMask,
    };

    this.blocks = this.blocks.filter((b) => b.id !== block.id && b.id !== best!.id);
    this.blocks.push(merged);
    this.solveCollisions(SOLVER_PASSES, false);
    this.wake(this.reducedMotion ? 0.35 : 1.5);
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
        // Smaller tiles scatter briskly; heavy monoliths shift with stately weight
        const invMass = Math.min(2.4, 2400 / Math.max(500, b.w * b.h));
        b.vx += ((dx / d) * falloff * 145 + vx * 0.28 * falloff) * invMass;
        b.vy += ((dy / d) * falloff * 145 + vy * 0.28 * falloff) * invMass;
      }
    }
    this.wake(1.4);
  }

  private sympatheticMegaFuse(): boolean {
    const candidates = this.blocks.filter((b) => b.heldByPointer === null);
    if (candidates.length < 5) {
      return false;
    }

    const { minX, minY, maxX, maxY } = this.getStageBounds();
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const stageW = maxX - minX;
    const stageH = maxY - minY;
    const stageArea = stageW * stageH;

    // Pick a small seed block near the center of the pack
    let seed = candidates[0];
    let bestScore = Infinity;
    for (const b of candidates) {
      const area = b.w * b.h;
      const dist = Math.hypot(b.x - cx, b.y - cy);
      const score = area * 0.6 + dist * 16;
      if (score < bestScore) {
        bestScore = score;
        seed = b;
      }
    }

    // Gather 3 closest small neighbors around the seed (total 4 blocks)
    const others = candidates
      .filter((b) => b.id !== seed.id)
      .sort((a, b) => {
        const distA = Math.hypot(a.x - seed.x, a.y - seed.y) + Math.sqrt(a.w * a.h) * 0.65;
        const distB = Math.hypot(b.x - seed.x, b.y - seed.y) + Math.sqrt(b.w * b.h) * 0.65;
        return distA - distB;
      });

    const group = [seed, others[0], others[1], others[2]];
    const groupIds = new Set(group.map((b) => b.id));

    let totalBlockArea = 0;
    for (const b of this.blocks) {
      totalBlockArea += b.w * b.h;
    }
    const fillRatio = totalBlockArea / Math.max(1, stageArea);
    // Compact slightly more when stage fill grows dense so corners can spawn forever
    const compactFactor = fillRatio > 0.52 ? 0.62 : fillRatio > 0.44 ? 0.78 : 0.92;

    let sumArea = 0;
    let sumX = 0;
    let sumY = 0;
    let sumVx = 0;
    let sumVy = 0;
    let minLeft = Infinity;
    let maxRight = -Infinity;
    let minTop = Infinity;
    let maxBottom = -Infinity;
    let dominant = group[0];

    for (const b of group) {
      const a = b.w * b.h;
      if (a > dominant.w * dominant.h) {
        dominant = b;
      }
      sumArea += a;
      sumX += b.x * a;
      sumY += b.y * a;
      sumVx += b.vx;
      sumVy += b.vy;
      minLeft = Math.min(minLeft, b.x - b.w * 0.5);
      maxRight = Math.max(maxRight, b.x + b.w * 0.5);
      minTop = Math.min(minTop, b.y - b.h * 0.5);
      maxBottom = Math.max(maxBottom, b.y + b.h * 0.5);
    }

    const spanX = Math.max(24, maxRight - minLeft);
    const spanY = Math.max(24, maxBottom - minTop);
    const aspect = Math.max(0.58, Math.min(1.75, spanX / spanY));
    const maxSlabW = Math.min(176, stageW * 0.28);
    const maxSlabH = Math.min(176, stageH * 0.28);
    const targetArea = Math.min(sumArea * compactFactor, maxSlabW * maxSlabH * 0.85);
    const newW = Math.round(Math.max(32, Math.min(maxSlabW, Math.sqrt(targetArea * aspect))));
    const newH = Math.round(Math.max(32, Math.min(maxSlabH, targetArea / newW)));

    const mx = Math.max(minX + newW * 0.5, Math.min(maxX - newW * 0.5, sumX / sumArea));
    const my = Math.max(minY + newH * 0.5, Math.min(maxY - newH * 0.5, sumY / sumArea));

    const slab: CleaveBlock = {
      id: this.nextId++,
      x: mx,
      y: my,
      w: newW,
      h: newH,
      vx: (sumVx / group.length) * 0.35,
      vy: (sumVy / group.length) * 0.35,
      deform: 1,
      deformVel: 0,
      pop: this.reducedMotion ? 1 : 1.12,
      popVel: 0,
      toneIndex: dominant.toneIndex,
      name: dominant.name,
      heldByPointer: null,
      heldTargetX: mx,
      heldTargetY: my,
      cornerLockMask: 0,
    };

    this.blocks = this.blocks.filter((b) => !groupIds.has(b.id));
    this.blocks.push(slab);
    this.totalMegaFuses++;
    this.solveCollisions(SOLVER_PASSES, false);
    this.wake(1.2);
    return true;
  }

  private triggerCornerHit(block: CleaveBlock, corner: CornerPocket): void {
    const { minX, minY, maxX, maxY } = this.getStageBounds();
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;

    corner.cooldown = CORNER_COOLDOWN;
    corner.flash = 1.0;
    corner.toneIndex = block.toneIndex;
    if (!this.reducedMotion) {
      corner.recoil = 1.0;
      this.cornerRecoilVel[corner.index] = 5.5;
    }

    block.cornerLockMask |= 1 << corner.index;
    this.totalCornerHits++;

    // Chain-reaction scaling within a 2.0s window
    if (this.chainTimer > 0) {
      const crossBonus = this.lastCornerIndex !== corner.index ? 1 : 0;
      this.chainCount = Math.min(5, this.chainCount + 1 + crossBonus * 0.5);
    } else {
      this.chainCount = 1;
    }
    this.chainTimer = CHAIN_WINDOW;
    this.lastCornerIndex = corner.index;

    const impactSpeed = Math.hypot(block.vx, block.vy);
    let spawnCount = 2;
    if (impactSpeed > 380) spawnCount++;
    if (impactSpeed > 820 || this.chainCount >= 2) spawnCount++;
    if (this.chainCount >= 3 || (impactSpeed > 1180 && this.chainCount >= 2)) spawnCount++;
    spawnCount = Math.max(2, Math.min(5, spawnCount));

    const strength = 1 + (spawnCount - 2) * 0.28;

    // Emit expanding rectangular shockwave in the striking pigment
    if (!this.reducedMotion) {
      this.waves.push({
        cornerIndex: corner.index,
        x: corner.x,
        y: corner.y,
        dirX: corner.dirX,
        dirY: corner.dirY,
        progress: 0,
        toneIndex: block.toneIndex,
        strength,
      });
      if (this.waves.length > 16) {
        this.waves.splice(0, this.waves.length - 16);
      }
    }

    // Rebound striking block diagonally back into the center pack (~820 px/s)
    if (block.heldByPointer === null) {
      const toCenterX = cx - block.x;
      const toCenterY = cy - block.y;
      const toCenterLen = Math.max(1, Math.hypot(toCenterX, toCenterY));
      const diagX = corner.dirX * Math.SQRT1_2;
      const diagY = corner.dirY * Math.SQRT1_2;
      const aimX = diagX * 0.65 + (toCenterX / toCenterLen) * 0.35 + (this.rng() - 0.5) * 0.16;
      const aimY = diagY * 0.65 + (toCenterY / toCenterLen) * 0.35 + (this.rng() - 0.5) * 0.16;
      const aimLen = Math.max(0.001, Math.hypot(aimX, aimY));
      const reboundSpeed = this.reducedMotion
        ? 260
        : Math.max(760, Math.min(960, 820 + Math.min(140, impactSpeed * 0.1)));

      block.vx = (aimX / aimLen) * reboundSpeed;
      block.vy = (aimY / aimLen) * reboundSpeed;

      // Step striker slightly inward so the corner fountain erupts cleanly behind/beside it
      const clearDist = Math.min(28, Math.max(12, Math.min(block.w, block.h) * 0.25));
      block.x = Math.max(
        minX + block.w * 0.5,
        Math.min(maxX - block.w * 0.5, block.x + corner.dirX * clearDist),
      );
      block.y = Math.max(
        minY + block.h * 0.5,
        Math.min(maxY - block.h * 0.5, block.y + corner.dirY * clearDist),
      );

      if (!this.reducedMotion) {
        block.pop = 1.07;
        block.popVel = 0;
        block.deformVel += (this.rng() < 0.5 ? -1 : 1) * 1.1;
      }
    }

    // Spawn 2..5 new cubes in a fanned inward arc (540..860 px/s, 20..36px side length)
    const baseAngle = Math.atan2(corner.dirY, corner.dirX);
    const fanSpread = Math.PI * 0.36;
    const isTinyStage = maxX - minX < 360;

    for (let k = 0; k < spawnCount; k++) {
      const side = isTinyStage
        ? 20 + Math.round(this.rng() * 10)
        : 20 + Math.round(this.rng() * 16);
      const frac = spawnCount === 1 ? 0 : k / (spawnCount - 1) - 0.5;
      const angle = baseAngle + frac * fanSpread + (this.rng() - 0.5) * 0.08;
      const speed = this.reducedMotion ? 220 : 540 + this.rng() * 320;
      const ring = Math.floor(k / 2);
      const radialOffset = 18 + side * 0.65 + ring * (side + this.gap + 4);
      const rawX = corner.x + Math.cos(angle) * radialOffset;
      const rawY = corner.y + Math.sin(angle) * radialOffset;
      const sx = Math.max(minX + side * 0.5, Math.min(maxX - side * 0.5, rawX));
      const sy = Math.max(minY + side * 0.5, Math.min(maxY - side * 0.5, rawY));

      const toneIndex =
        k === 0
          ? block.toneIndex
          : this.pickContrastingTone(block.toneIndex, k > 1 ? (block.toneIndex + k) % 6 : -1);

      this.blocks.push({
        id: this.nextId++,
        x: sx,
        y: sy,
        w: side,
        h: side,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        deform: 1,
        deformVel: 0,
        pop: this.reducedMotion ? 1 : 0.35,
        popVel: this.reducedMotion ? 0 : 4.2,
        toneIndex,
        name: TONE_NAMES[toneIndex],
        heldByPointer: null,
        heldTargetX: sx,
        heldTargetY: sy,
        cornerLockMask: 1 << corner.index,
      });
    }

    // Immediate static separation pass so newly spawned cubes never overlap
    this.solveCollisions(SOLVER_PASSES, false);

    // Sympathetic center mega-fuse whenever count exceeds 44 blocks (or tiny stage grows too dense)
    const stageArea = Math.max(1, (maxX - minX) * (maxY - minY));
    let fuseGuard = 0;
    while (fuseGuard < 4) {
      let totalArea = 0;
      for (const b of this.blocks) totalArea += b.w * b.h;
      const tooMany = this.blocks.length > MEGA_FUSE_THRESHOLD;
      const tooDense = this.blocks.length >= 22 && totalArea / stageArea > 0.58;
      if (!tooMany && !tooDense) {
        break;
      }
      if (!this.sympatheticMegaFuse()) {
        break;
      }
      fuseGuard++;
    }

    this.wake(2.2);
  }

  private checkCorners(subDt: number): void {
    const proxLerp = 1 - Math.exp(-16 * subDt);
    const maxNear: [number, number, number, number] = [0, 0, 0, 0];
    const pendingHits: Array<{ block: CleaveBlock; corner: CornerPocket }> = [];

    for (const c of this.corners) {
      const bit = 1 << c.index;
      let closestBlock: CleaveBlock | null = null;
      let closestDist = Infinity;

      for (const b of this.blocks) {
        const outerX = b.x - c.dirX * b.w * 0.5;
        const outerY = b.y - c.dirY * b.h * 0.5;
        const dist = Math.hypot(outerX - c.x, outerY - c.y);

        // Per-block re-arm once its outer corner exits the 95px radius
        if ((b.cornerLockMask & bit) !== 0 && dist > CORNER_REARM_RADIUS) {
          b.cornerLockMask &= ~bit;
        }

        if (dist < CORNER_PROXIMITY_FAR) {
          const p = Math.max(
            0,
            Math.min(1, (CORNER_PROXIMITY_FAR - dist) / (CORNER_PROXIMITY_FAR - 24)),
          );
          if (p > maxNear[c.index]) {
            maxNear[c.index] = p;
          }
        }

        if (
          dist <= CORNER_TRIGGER_RADIUS &&
          c.cooldown <= 0 &&
          (b.cornerLockMask & bit) === 0 &&
          dist < closestDist
        ) {
          closestDist = dist;
          closestBlock = b;
        }
      }

      c.proximity += (maxNear[c.index] - c.proximity) * proxLerp;
      if (c.proximity < 0.002 && maxNear[c.index] === 0) {
        c.proximity = 0;
      }

      if (closestBlock) {
        pendingHits.push({ block: closestBlock, corner: c });
      }
    }

    for (const hit of pendingHits) {
      if (hit.corner.cooldown <= 0 && this.blocks.includes(hit.block)) {
        this.triggerCornerHit(hit.block, hit.corner);
      }
    }
  }

  private stepAutoPlay(dt: number): void {
    if (!this.autoPlayActive || this.reducedMotion || this.blocks.length === 0) {
      return;
    }

    this.autoPlayTimer -= dt;
    if (this.autoPlayTimer > 0) {
      return;
    }

    const moveType = this.autoPlayStepIndex % 5;
    this.autoPlayStepIndex++;

    // Alternate between corner slingshots (primary), cleaving a large slab, and fusing small tiles
    if (moveType === 2 && this.blocks.length < 34) {
      // Cleave one of the larger slabs
      const splittable = this.blocks
        .filter((b) => b.heldByPointer === null && Math.max(b.w, b.h) >= 58)
        .sort((a, b) => b.w * b.h - a.w * a.h);
      if (splittable.length > 0) {
        const target = splittable[0];
        const tapOffset = (this.autoPlayStepIndex % 2 === 0 ? -0.14 : 0.14);
        this.cleaveBlock(target, target.x + target.w * tapOffset, target.y + target.h * tapOffset);
        this.modified = false;
        this.autoPlayTimer = 1.25;
        return;
      }
    } else if (moveType === 4 && this.blocks.length > 16) {
      // Fuse two small neighboring tiles near the center
      const { minX, minY, maxX, maxY } = this.getStageBounds();
      const cx = (minX + maxX) * 0.5;
      const cy = (minY + maxY) * 0.5;
      const smallNearCenter = this.blocks
        .filter((b) => b.heldByPointer === null && b.w * b.h < 4200)
        .sort(
          (a, b) =>
            Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy),
        );
      for (const candidate of smallNearCenter.slice(0, 5)) {
        if (this.fuseWithNearestNeighbor(candidate)) {
          this.modified = false;
          this.autoPlayTimer = 1.2;
          return;
        }
      }
    }

    // Slingshot the outermost block facing the next corner directly into the corner pocket
    const corner = this.corners[this.autoCornerIndex % 4];
    this.autoCornerIndex++;

    let shooter: CleaveBlock | null = null;
    let bestDist = Infinity;
    for (const b of this.blocks) {
      if (b.heldByPointer !== null) continue;
      const outerX = b.x - corner.dirX * b.w * 0.5;
      const outerY = b.y - corner.dirY * b.h * 0.5;
      const d = Math.hypot(outerX - corner.x, outerY - corner.y);
      // Prefer blocks outside the immediate corner pocket with clear line to the vertex
      const penalty = d < 52 ? 400 : 0;
      const sizePenalty = b.w * b.h > 28000 ? 120 : 0;
      if (d + penalty + sizePenalty < bestDist) {
        bestDist = d + penalty + sizePenalty;
        shooter = b;
      }
    }

    if (shooter) {
      const targetX = corner.x + corner.dirX * (shooter.w * 0.5 + 2);
      const targetY = corner.y + corner.dirY * (shooter.h * 0.5 + 2);
      const dx = targetX - shooter.x;
      const dy = targetY - shooter.y;
      const dist = Math.max(1, Math.hypot(dx, dy));
      // Enough speed to break the magnetic well cleanly and hit the corner pocket
      const launchSpeed = Math.max(1180, Math.min(1760, dist * 3.8 + 420));
      shooter.vx = (dx / dist) * launchSpeed;
      shooter.vy = (dy / dist) * launchSpeed;
      shooter.cornerLockMask &= ~(1 << corner.index);
      shooter.deformVel += Math.abs(dx) > Math.abs(dy) ? 0.9 : -0.9;
      this.wake(2.2);
    }

    this.autoPlayTimer = 1.55 + this.rng() * 0.35;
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
      // Clamp to stage walls and seed wall-support bits
      for (let i = 0; i < n; i++) {
        const b = this.blocks[i];
        const halfW = b.w * 0.5;
        const halfH = b.h * 0.5;
        const held = b.heldByPointer !== null;

        if (b.x <= minX + halfW + 0.05) {
          b.x = minX + halfW;
          support[i] |= WALL_LEFT;
          if (applyVelocity && p === 0 && !held && b.vx < 0) {
            b.vx = -b.vx * WALL_RESTITUTION;
          }
        } else if (b.x >= maxX - halfW - 0.05) {
          b.x = maxX - halfW;
          support[i] |= WALL_RIGHT;
          if (applyVelocity && p === 0 && !held && b.vx > 0) {
            b.vx = -b.vx * WALL_RESTITUTION;
          }
        }

        if (b.y <= minY + halfH + 0.05) {
          b.y = minY + halfH;
          support[i] |= WALL_TOP;
          if (applyVelocity && p === 0 && !held && b.vy < 0) {
            b.vy = -b.vy * WALL_RESTITUTION;
          }
        } else if (b.y >= maxY - halfH - 0.05) {
          b.y = maxY - halfH;
          support[i] |= WALL_BOTTOM;
          if (applyVelocity && p === 0 && !held && b.vy > 0) {
            b.vy = -b.vy * WALL_RESTITUTION;
          }
        }
      }

      // Alternate sweep order so wall support propagates symmetrically from all four sides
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

          // Propagate support across flush resting contacts before early-exit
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
                const imp = (1 + BLOCK_RESTITUTION) * relVx;
                if (!heldA && !pinAX) A.vx += signX * imp * wA;
                if (!heldB && !pinBX) B.vx -= signX * imp * wB;
                if (p === 0 && !this.reducedMotion && Math.abs(relVx) > 160) {
                  const kick = Math.min(1.1, Math.abs(relVx) * 0.0014);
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
                const imp = (1 + BLOCK_RESTITUTION) * relVy;
                if (!heldA && !pinAY) A.vy += signY * imp * wA;
                if (!heldB && !pinBY) B.vy -= signY * imp * wB;
                if (p === 0 && !this.reducedMotion && Math.abs(relVy) > 160) {
                  const kick = Math.min(1.1, Math.abs(relVy) * 0.0014);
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

  step(rawDt: number): void {
    const dt = Math.min(0.032, Math.max(0.002, rawDt));

    if (this.chainTimer > 0) {
      this.chainTimer = Math.max(0, this.chainTimer - dt);
      if (this.chainTimer === 0) {
        this.chainCount = 0;
        this.lastCornerIndex = -1;
      }
    }

    // Step corner flash, recoil springs, and cooldowns
    for (const c of this.corners) {
      if (c.cooldown > 0) {
        c.cooldown = Math.max(0, c.cooldown - dt);
      }
      if (c.flash > 0) {
        c.flash = Math.max(0, c.flash - dt * 2.6);
      }
      if (this.reducedMotion) {
        c.recoil = 0;
        this.cornerRecoilVel[c.index] = 0;
      } else {
        const acc = -c.recoil * 260 - this.cornerRecoilVel[c.index] * 22;
        this.cornerRecoilVel[c.index] += acc * dt;
        c.recoil += this.cornerRecoilVel[c.index] * dt;
        if (Math.abs(c.recoil) < 0.0015 && Math.abs(this.cornerRecoilVel[c.index]) < 0.01) {
          c.recoil = 0;
          this.cornerRecoilVel[c.index] = 0;
        }
      }
    }

    // Advance expanding corner shockwaves
    for (let i = this.waves.length - 1; i >= 0; i--) {
      this.waves[i].progress += dt * 2.25;
      if (this.waves[i].progress >= 1) {
        this.waves.splice(i, 1);
      }
    }

    // Run autonomous corner-shot choreography until the user takes over
    this.stepAutoPlay(dt);

    const anyHeld = this.blocks.some((b) => b.heldByPointer !== null);
    if (anyHeld) {
      this.settleTimer = 1.6;
    } else {
      this.settleTimer = Math.max(0, this.settleTimer - dt);
    }

    // Elastic pop & deform springs per frame
    for (const b of this.blocks) {
      if (this.reducedMotion) {
        b.pop = 1;
        b.popVel = 0;
        b.deform = 1;
        b.deformVel = 0;
      } else {
        const popAcc = (1 - b.pop) * 240 - b.popVel * 22;
        b.popVel += popAcc * dt;
        b.pop = Math.max(0.25, Math.min(1.18, b.pop + b.popVel * dt));

        const defAcc = (1 - b.deform) * 210 - b.deformVel * 19;
        b.deformVel += defAcc * dt;
        b.deform = Math.max(0.92, Math.min(1.08, b.deform + b.deformVel * dt));
      }
    }

    const { minX, minY, maxX, maxY } = this.getStageBounds();
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const subDt = dt / SUBSTEPS;
    const damp = Math.exp(-DAMP_RATE * subDt);
    const pullEnvelope =
      anyHeld || this.autoPlayActive ? 1 : Math.min(1, Math.max(0.25, this.settleTimer * 1.6));

    // 8-substep overlap-free magnetic + corner bumper integration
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

        // Speed-modulated magnetic center pull: fast throws escape cleanly to corners,
        // then curve elastically back into the center pack as they decelerate
        const speed = Math.hypot(b.vx, b.vy);
        const pullScale = 1 / (1 + speed / ESCAPE_SPEED);
        b.vx += (cx - b.x) * MAGNET_KX * pullScale * pullEnvelope * subDt;
        b.vy += (cy - b.y) * MAGNET_KY * pullScale * pullEnvelope * subDt;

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

      this.solveCollisions(SOLVER_PASSES, true);
      this.checkCorners(subDt);
    }

    if (!anyHeld && !this.autoPlayActive && this.settleTimer <= 0.001) {
      for (const b of this.blocks) {
        if (Math.abs(b.vx) < 1.2 && Math.abs(b.vy) < 1.2) {
          b.vx = 0;
          b.vy = 0;
        }
      }
    }
  }
}
