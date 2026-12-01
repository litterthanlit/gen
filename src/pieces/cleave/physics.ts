export interface CleavePalette {
  ground: string;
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
  name: string;
  heldByPointer: number | null;
}

const TONE_NAMES = ['ink', 'vermilion', 'stone', 'cobalt', 'ochre', 'jade'] as const;

export function readCleavePalette(): CleavePalette {
  const s = getComputedStyle(document.documentElement);
  const token = (name: string) => s.getPropertyValue(name).trim();
  return {
    ground: token('--cleave-ground'),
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
  palette: CleavePalette;
  modified = false;

  private nextId = 1;
  private seedIndex = 0;
  private settleTimer = 0;

  constructor(width: number, height: number, topInset: number, reducedMotion: boolean) {
    this.width = Math.max(320, width);
    this.height = Math.max(240, height);
    this.topInset = topInset;
    this.reducedMotion = reducedMotion;
    this.gap = this.width < 520 ? 4 : 6;
    this.palette = readCleavePalette();
    this.buildInitial(SEEDS[0]);
  }

  refreshPalette(): void {
    this.palette = readCleavePalette();
  }

  resize(width: number, height: number, topInset: number): void {
    const prevCenterX = this.width * 0.5;
    const prevCenterY = this.topInset + (this.height - this.topInset) * 0.5;

    this.width = Math.max(280, width);
    this.height = Math.max(240, height);
    this.topInset = topInset;
    this.gap = this.width < 520 ? 4 : 6;

    const nextCenterX = this.width * 0.5;
    const nextCenterY = this.topInset + (this.height - this.topInset) * 0.5;
    const dx = nextCenterX - prevCenterX;
    const dy = nextCenterY - prevCenterY;

    for (const b of this.blocks) {
      b.x += dx;
      b.y += dy;
    }
    this.wake(0.9);
  }

  reset(): void {
    if (!this.modified) {
      this.seedIndex = (this.seedIndex + 1) % SEEDS.length;
    }
    this.refreshPalette();
    this.buildInitial(SEEDS[this.seedIndex]);
  }

  wake(duration = 1.6): void {
    this.settleTimer = Math.max(this.settleTimer, duration);
  }

  isAwake(): boolean {
    if (this.settleTimer > 0.001) {
      return true;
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
      });
    }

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
      const kick = this.reducedMotion ? 20 : 195;

      const left: CleaveBlock = {
        id: this.nextId++,
        x: block.x - block.w * 0.5 + w1 * 0.5,
        y: block.y,
        w: w1,
        h: block.h,
        vx: -kick,
        vy: 0,
        deform: this.reducedMotion ? 1 : 0.93,
        deformVel: 0,
        pop: this.reducedMotion ? 1 : 0.92,
        popVel: 0,
        toneIndex: w1 >= w2 ? block.toneIndex : toneB,
        name: TONE_NAMES[w1 >= w2 ? block.toneIndex : toneB],
        heldByPointer: null,
      };

      const right: CleaveBlock = {
        id: this.nextId++,
        x: block.x + block.w * 0.5 - w2 * 0.5,
        y: block.y,
        w: w2,
        h: block.h,
        vx: kick,
        vy: 0,
        deform: this.reducedMotion ? 1 : 0.93,
        deformVel: 0,
        pop: this.reducedMotion ? 1 : 0.92,
        popVel: 0,
        toneIndex: w1 >= w2 ? toneB : block.toneIndex,
        name: TONE_NAMES[w1 >= w2 ? toneB : block.toneIndex],
        heldByPointer: null,
      };

      this.blocks.push(left, right);
    } else {
      const rawT = (tapY - (block.y - block.h * 0.5)) / block.h;
      const ratio = Math.max(0.25, Math.min(0.75, rawT));
      const h1 = Math.max(14, (block.h - g) * ratio);
      const h2 = Math.max(14, block.h - g - h1);
      const toneB = this.pickContrastingTone(block.toneIndex);
      const kick = this.reducedMotion ? 20 : 195;

      const top: CleaveBlock = {
        id: this.nextId++,
        x: block.x,
        y: block.y - block.h * 0.5 + h1 * 0.5,
        w: block.w,
        h: h1,
        vx: 0,
        vy: -kick,
        deform: this.reducedMotion ? 1 : 1.07,
        deformVel: 0,
        pop: this.reducedMotion ? 1 : 0.92,
        popVel: 0,
        toneIndex: h1 >= h2 ? block.toneIndex : toneB,
        name: TONE_NAMES[h1 >= h2 ? block.toneIndex : toneB],
        heldByPointer: null,
      };

      const bottom: CleaveBlock = {
        id: this.nextId++,
        x: block.x,
        y: block.y + block.h * 0.5 - h2 * 0.5,
        w: block.w,
        h: h2,
        vx: 0,
        vy: kick,
        deform: this.reducedMotion ? 1 : 1.07,
        deformVel: 0,
        pop: this.reducedMotion ? 1 : 0.92,
        popVel: 0,
        toneIndex: h1 >= h2 ? toneB : block.toneIndex,
        name: TONE_NAMES[h1 >= h2 ? toneB : block.toneIndex],
        heldByPointer: null,
      };

      this.blocks.push(top, bottom);
    }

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
    const maxW = this.width - 32;
    const maxH = this.height - this.topInset - 32;
    const newW = Math.min(maxW, Math.max(24, Math.sqrt(totalArea * aspect)));
    const newH = Math.min(maxH, Math.max(24, totalArea / newW));

    const dominant = areaA >= areaB ? block : best;
    const merged: CleaveBlock = {
      id: this.nextId++,
      x: (block.x * areaA + best.x * areaB) / (areaA + areaB),
      y: (block.y * areaA + best.y * areaB) / (areaA + areaB),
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
    };

    this.blocks = this.blocks.filter((b) => b.id !== block.id && b.id !== best!.id);
    this.blocks.push(merged);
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

  step(rawDt: number): void {
    const dt = Math.min(0.032, Math.max(0.002, rawDt));
    const anyHeld = this.blocks.some((b) => b.heldByPointer !== null);
    if (anyHeld) {
      this.settleTimer = 1.4;
    } else {
      this.settleTimer = Math.max(0, this.settleTimer - dt);
    }

    const pullEnvelope = anyHeld ? 1 : Math.min(1, this.settleTimer * 1.8);
    const cx = this.width * 0.5;
    const cy = this.topInset + (this.height - this.topInset) * 0.5;

    for (const b of this.blocks) {
      // Elastic pop & deform springs
      if (this.reducedMotion) {
        b.pop = 1;
        b.popVel = 0;
        b.deform = 1;
        b.deformVel = 0;
      } else {
        const popAcc = (1 - b.pop) * 210 - b.popVel * 18;
        b.popVel += popAcc * dt;
        b.pop += b.popVel * dt;

        const defAcc = (1 - b.deform) * 190 - b.deformVel * 17;
        b.deformVel += defAcc * dt;
        b.deform = Math.max(0.84, Math.min(1.18, b.deform + b.deformVel * dt));
      }

      if (b.heldByPointer !== null) {
        continue;
      }

      // Cohesive packing field draws blocks back into a tight island
      b.vx += (cx - b.x) * 3.4 * pullEnvelope * dt;
      b.vy += (cy - b.y) * 4.2 * pullEnvelope * dt;

      const damp = Math.pow(0.06, dt);
      b.vx *= damp;
      b.vy *= damp;

      b.x += b.vx * dt;
      b.y += b.vy * dt;
    }

    // Multi-pass area-weighted AABB packing solver
    const pad = this.gap;
    const minX = 12;
    const maxX = this.width - 12;
    const minY = this.topInset + 8;
    const maxY = this.height - 12;

    for (let iter = 0; iter < 8; iter++) {
      for (let i = 0; i < this.blocks.length; i++) {
        const A = this.blocks[i];
        A.x = Math.max(minX + A.w * 0.5, Math.min(maxX - A.w * 0.5, A.x));
        A.y = Math.max(minY + A.h * 0.5, Math.min(maxY - A.h * 0.5, A.y));
        const mA = A.w * A.h;

        for (let j = i + 1; j < this.blocks.length; j++) {
          const B = this.blocks[j];
          const ox = (A.w + B.w) * 0.5 + pad - Math.abs(B.x - A.x);
          if (ox <= 0) continue;
          const oy = (A.h + B.h) * 0.5 + pad - Math.abs(B.y - A.y);
          if (oy <= 0) continue;

          const mB = B.w * B.h;
          const heldA = A.heldByPointer !== null;
          const heldB = B.heldByPointer !== null;
          let wA: number;
          let wB: number;
          if (heldA && heldB) {
            wA = 0.5;
            wB = 0.5;
          } else if (heldA) {
            wA = 0;
            wB = 1;
          } else if (heldB) {
            wA = 1;
            wB = 0;
          } else {
            wA = mB / (mA + mB);
            wB = mA / (mA + mB);
          }

          if (ox < oy) {
            const sign = B.x >= A.x ? 1 : -1;
            A.x -= sign * ox * wA;
            B.x += sign * ox * wB;
            const relVx = (B.vx - A.vx) * sign;
            if (relVx < 0) {
              const imp = relVx * 0.72;
              if (!heldA) A.vx += sign * imp * wA;
              if (!heldB) B.vx -= sign * imp * wB;
            }
          } else {
            const sign = B.y >= A.y ? 1 : -1;
            A.y -= sign * oy * wA;
            B.y += sign * oy * wB;
            const relVy = (B.vy - A.vy) * sign;
            if (relVy < 0) {
              const imp = relVy * 0.72;
              if (!heldA) A.vy += sign * imp * wA;
              if (!heldB) B.vy -= sign * imp * wB;
            }
          }
        }
      }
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
