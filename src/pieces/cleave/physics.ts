export interface CleavePalette {
  ground: string;
  shadow: string;
  tones: string[];
}

export interface CleaveBlock {
  id: number;
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  targetX: number;
  targetY: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  mass: number;
  invMass: number;
  /** Area-preserving impact squash (>1 wider/shorter, <1 narrower/taller) */
  deform: number;
  deformVel: number;
  /** Scale pop on split, fuse, or knock */
  pop: number;
  popVel: number;
  /** Tactile 0..1 lift while held by a hand */
  lift: number;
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
    shadow: 'color-mix(in oklab, var(--cleave-ink) 18%, transparent)',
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

function computeMass(w: number, h: number): number {
  // Super-linear area weight: monoliths feel like cast iron, small chips feel like brisk tiles
  return Math.max(0.5, ((w * h) / 900) ** 1.18);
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
  private rng = createRng(0x8a31f42d);
  private packTimer = 0;
  private autoCooldown = 0.85;
  private autoPhase = -1;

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
      b.prevX = b.x;
      b.prevY = b.y;
      b.targetX = b.x;
      b.targetY = b.y;
    }
    this.resolveStaticOverlaps();
  }

  reset(): void {
    if (!this.modified) {
      this.seedIndex = (this.seedIndex + 1) % SEEDS.length;
    }
    this.refreshPalette();
    this.buildInitial(SEEDS[this.seedIndex]);
  }

  triggerSnapPack(duration = 0.52): void {
    this.packTimer = Math.max(this.packTimer, duration);
  }

  cancelAutoMomentumForHand(): void {
    this.packTimer = 0;
    this.autoCooldown = 1.8;
  }

  isMoving(): boolean {
    if (this.packTimer > 0.001) {
      return true;
    }
    for (const b of this.blocks) {
      if (
        b.heldByPointer !== null ||
        Math.abs(b.vx) > 0.2 ||
        Math.abs(b.vy) > 0.2 ||
        Math.abs(b.pop - 1) > 0.0015 ||
        Math.abs(b.deform - 1) > 0.0015 ||
        b.lift > 0.005
      ) {
        return true;
      }
    }
    return false;
  }

  private createBlock(
    x: number,
    y: number,
    w: number,
    h: number,
    toneIndex: number,
  ): CleaveBlock {
    const bw = Math.max(18, Math.round(w));
    const bh = Math.max(18, Math.round(h));
    const mass = computeMass(bw, bh);
    return {
      id: this.nextId++,
      x,
      y,
      prevX: x,
      prevY: y,
      targetX: x,
      targetY: y,
      w: bw,
      h: bh,
      vx: 0,
      vy: 0,
      mass,
      invMass: 1 / mass,
      deform: 1,
      deformVel: 0,
      pop: this.reducedMotion ? 1 : 0.95,
      popVel: 0,
      lift: 0,
      toneIndex,
      name: TONE_NAMES[toneIndex % TONE_NAMES.length],
      heldByPointer: null,
    };
  }

  private buildInitial(seed: number): void {
    const rng = createRng(seed);
    this.blocks = [];
    this.nextId = 1;
    this.modified = false;
    this.packTimer = 0;
    this.autoCooldown = 0.85;
    this.autoPhase = -1;

    const availH = Math.max(180, this.height - this.topInset - 28);
    const isNarrow = this.width < 620;
    const clusterW = Math.round(this.width * (isNarrow ? 0.84 : 0.72));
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
      const minSplitDim = isNarrow ? 28 : 36;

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
    const pattern = [1, 0, 2, 0, 3, 2, 4, 0, 5, 2, 0, 1, 4, 2, 3, 0, 5];

    for (let i = 0; i < byArea.length; i++) {
      const r = byArea[i];
      const toneIndex = pattern[i % pattern.length];
      this.blocks.push(this.createBlock(r.x, r.y, r.w, r.h, toneIndex));
    }

    this.resolveStaticOverlaps();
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
    return candidates[(this.nextId * 5 + Math.floor(this.rng() * 3)) % candidates.length];
  }

  cleaveBlock(block: CleaveBlock, tapX: number, tapY: number): boolean {
    const idx = this.blocks.indexOf(block);
    if (idx === -1) {
      return false;
    }

    const minSplittable = 38;
    if ((block.w < minSplittable && block.h < minSplittable) || this.blocks.length >= 64) {
      if (!this.reducedMotion) {
        block.popVel += 3.6;
      }
      return false;
    }

    this.modified = true;
    this.blocks.splice(idx, 1);

    const g = this.gap;
    const splitVert = block.w >= block.h * 0.95;

    if (splitVert) {
      const rawT = (tapX - (block.x - block.w * 0.5)) / block.w;
      const ratio = Math.max(0.28, Math.min(0.72, rawT));
      const w1 = Math.max(18, Math.floor((block.w - g) * ratio));
      const w2 = Math.max(18, block.w - g - w1);
      const toneB = this.pickContrastingTone(block.toneIndex);
      const kick = this.reducedMotion ? 0 : 285;

      const left = this.createBlock(
        block.x - block.w * 0.5 + w1 * 0.5,
        block.y,
        w1,
        block.h,
        w1 >= w2 ? block.toneIndex : toneB,
      );
      const right = this.createBlock(
        block.x + block.w * 0.5 - w2 * 0.5,
        block.y,
        w2,
        block.h,
        w1 >= w2 ? toneB : block.toneIndex,
      );

      left.vx = -kick;
      right.vx = kick;
      if (!this.reducedMotion) {
        left.deform = 0.92;
        right.deform = 0.92;
        left.pop = 0.93;
        right.pop = 0.93;
      }
      this.blocks.push(left, right);
    } else {
      const rawT = (tapY - (block.y - block.h * 0.5)) / block.h;
      const ratio = Math.max(0.28, Math.min(0.72, rawT));
      const h1 = Math.max(18, Math.floor((block.h - g) * ratio));
      const h2 = Math.max(18, block.h - g - h1);
      const toneB = this.pickContrastingTone(block.toneIndex);
      const kick = this.reducedMotion ? 0 : 285;

      const top = this.createBlock(
        block.x,
        block.y - block.h * 0.5 + h1 * 0.5,
        block.w,
        h1,
        h1 >= h2 ? block.toneIndex : toneB,
      );
      const bottom = this.createBlock(
        block.x,
        block.y + block.h * 0.5 - h2 * 0.5,
        block.w,
        h2,
        h1 >= h2 ? toneB : block.toneIndex,
      );

      top.vy = -kick;
      bottom.vy = kick;
      if (!this.reducedMotion) {
        top.deform = 1.08;
        bottom.deform = 1.08;
        top.pop = 0.93;
        bottom.pop = 0.93;
      }
      this.blocks.push(top, bottom);
    }

    return true;
  }

  fuseWithNearestNeighbor(block: CleaveBlock): CleaveBlock | null {
    if (this.blocks.length <= 3) {
      return null;
    }

    let best: CleaveBlock | null = null;
    let bestEdgeDist = 64;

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

    const aspect = Math.max(0.45, Math.min(2.2, spanX / Math.max(20, spanY)));
    const maxW = this.width * 0.65;
    const maxH = (this.height - this.topInset) * 0.72;
    const newW = Math.min(maxW, Math.max(28, Math.sqrt(totalArea * aspect)));
    const newH = Math.min(maxH, Math.max(28, totalArea / newW));

    const dominant = areaA >= areaB ? block : best;
    const merged = this.createBlock(
      (block.x * areaA + best.x * areaB) / (areaA + areaB),
      (block.y * areaA + best.y * areaB) / (areaA + areaB),
      newW,
      newH,
      dominant.toneIndex,
    );
    merged.heldByPointer = block.heldByPointer;
    merged.targetX = merged.x;
    merged.targetY = merged.y;
    if (!this.reducedMotion) {
      merged.pop = 1.07;
    }

    this.blocks = this.blocks.filter((b) => b.id !== block.id && b.id !== best!.id);
    this.blocks.push(merged);
    this.resolveStaticOverlaps();
    return merged;
  }

  plow(px: number, py: number, vx: number, vy: number): void {
    this.modified = true;
    const handRadius = Math.min(this.width, this.height) * 0.065 + 18;
    for (const b of this.blocks) {
      if (b.heldByPointer !== null) {
        continue;
      }
      const dx = b.x - px;
      const dy = b.y - py;
      const d = Math.hypot(dx, dy);
      const reach = Math.hypot(b.w, b.h) * 0.45 + handRadius;
      if (d < reach && d > 0.1) {
        const falloff = (reach - d) / reach;
        const massScale = Math.min(2.2, 14 / Math.max(1, b.mass));
        b.vx += ((dx / d) * falloff * 180 + vx * 0.34 * falloff) * massScale;
        b.vy += ((dy / d) * falloff * 180 + vy * 0.34 * falloff) * massScale;
      }
    }
  }

  /** Autonomous playful choreography when untouched (splits, heavy shuffleboard shoves, fuses, packs) */
  stepAutoPlay(dt: number): void {
    if (this.reducedMotion || this.blocks.length === 0) {
      return;
    }

    this.autoCooldown -= dt;
    if (this.autoCooldown > 0) {
      return;
    }

    this.autoPhase = (this.autoPhase + 1) % 5;
    const count = this.blocks.length;

    if ((this.autoPhase === 0 || count < 8) && count < 18) {
      // Pick one of the largest blocks and cleave it with crisp recoil
      const sorted = [...this.blocks].sort((a, b) => b.w * b.h - a.w * a.h);
      const target = sorted[Math.floor(this.rng() * Math.min(3, sorted.length))];
      if (target) {
        const offsetX = (this.rng() - 0.5) * target.w * 0.36;
        const offsetY = (this.rng() - 0.5) * target.h * 0.36;
        if (this.cleaveBlock(target, target.x + offsetX, target.y + offsetY)) {
          this.autoCooldown = 1.85 + this.rng() * 0.55;
          return;
        }
      }
    }

    if (this.autoPhase === 3 && count > 14) {
      // Fuse two small neighboring tiles back into a heavier slab
      const smallest = [...this.blocks].sort((a, b) => a.w * a.h - b.w * b.h);
      for (const candidate of smallest.slice(0, 5)) {
        if (this.fuseWithNearestNeighbor(candidate)) {
          this.autoCooldown = 1.9 + this.rng() * 0.5;
          return;
        }
      }
    }

    if (this.autoPhase === 4) {
      // Brisk magnetic snap-pack back toward a tight modernist island
      this.triggerSnapPack(0.5);
      this.autoCooldown = 2.1 + this.rng() * 0.5;
      return;
    }

    // Playful heavy shuffleboard shove: slide a block toward the cluster center or across a seam
    const mover = this.blocks[Math.floor(this.rng() * this.blocks.length)];
    if (mover) {
      const cx = this.width * 0.5 + (this.rng() - 0.5) * this.width * 0.24;
      const cy =
        this.topInset +
        (this.height - this.topInset) * 0.5 +
        (this.rng() - 0.5) * (this.height - this.topInset) * 0.24;
      const dx = cx - mover.x;
      const dy = cy - mover.y;
      const len = Math.max(1, Math.hypot(dx, dy));
      const speed = 560 + this.rng() * 340;
      mover.vx = (dx / len) * speed;
      mover.vy = (dy / len) * speed;
      mover.popVel += 1.8;
      this.modified = true;
    }
    this.autoCooldown = 1.65 + this.rng() * 0.55;
  }

  private resolveStaticOverlaps(): void {
    const pad = this.gap;
    const minX = 14;
    const maxX = this.width - 14;
    const minY = this.topInset + 8;
    const maxY = this.height - 14;

    for (let iter = 0; iter < 12; iter++) {
      for (let i = 0; i < this.blocks.length; i++) {
        const A = this.blocks[i];
        A.x = Math.max(minX + A.w * 0.5, Math.min(maxX - A.w * 0.5, A.x));
        A.y = Math.max(minY + A.h * 0.5, Math.min(maxY - A.h * 0.5, A.y));

        for (let j = i + 1; j < this.blocks.length; j++) {
          const B = this.blocks[j];
          const ox = (A.w + B.w) * 0.5 + pad - Math.abs(B.x - A.x);
          if (ox <= 0) continue;
          const oy = (A.h + B.h) * 0.5 + pad - Math.abs(B.y - A.y);
          if (oy <= 0) continue;

          const totalInv = A.invMass + B.invMass;
          const wA = A.invMass / totalInv;
          const wB = B.invMass / totalInv;

          if (ox < oy) {
            const s = B.x >= A.x ? 1 : -1;
            A.x -= s * ox * wA;
            B.x += s * ox * wB;
          } else {
            const s = B.y >= A.y ? 1 : -1;
            A.y -= s * oy * wA;
            B.y += s * oy * wB;
          }
        }
      }
    }

    for (const b of this.blocks) {
      b.prevX = b.x;
      b.prevY = b.y;
      b.targetX = b.x;
      b.targetY = b.y;
    }
  }

  step(rawDt: number): void {
    const dt = Math.min(0.032, Math.max(0.002, rawDt));
    this.packTimer = Math.max(0, this.packTimer - dt);

    // Update visual spring states once per frame
    for (const b of this.blocks) {
      const targetLift = b.heldByPointer !== null ? 1 : 0;
      b.lift += (targetLift - b.lift) * Math.min(1, dt * 22);

      if (this.reducedMotion) {
        b.pop = 1;
        b.popVel = 0;
        b.deform = 1;
        b.deformVel = 0;
      } else {
        b.popVel += ((1 - b.pop) * 240 - b.popVel * 20) * dt;
        b.pop += b.popVel * dt;

        b.deformVel += ((1 - b.deform) * 220 - b.deformVel * 19) * dt;
        b.deform = Math.max(0.86, Math.min(1.16, b.deform + b.deformVel * dt));
      }
    }

    // 8 swept sub-steps guarantee < 6.5px max displacement per step -> zero pass-throughs
    const SUBSTEPS = 8;
    const subDt = dt / SUBSTEPS;
    const MAX_SUB_MOVE = 6.5;
    const pad = this.gap;
    const minX = 14;
    const maxX = this.width - 14;
    const minY = this.topInset + 8;
    const maxY = this.height - 14;
    const cx = this.width * 0.5;
    const cy = this.topInset + (this.height - this.topInset) * 0.5;
    const count = this.blocks.length;

    const blockedL = new Uint8Array(count);
    const blockedR = new Uint8Array(count);
    const blockedT = new Uint8Array(count);
    const blockedB = new Uint8Array(count);

    for (let stepIdx = 0; stepIdx < SUBSTEPS; stepIdx++) {
      for (let i = 0; i < count; i++) {
        const b = this.blocks[i];
        b.prevX = b.x;
        b.prevY = b.y;

        if (b.heldByPointer !== null) {
          // Velocity-clamped hand motor: tracks 1:1 in open space, yields cleanly against solid wall-locked stacks
          const wantVx = (b.targetX - b.x) * 36;
          const wantVy = (b.targetY - b.y) * 36;
          const speed = Math.hypot(wantVx, wantVy);
          const maxVel = MAX_SUB_MOVE / subDt;
          const scale = speed > maxVel ? maxVel / speed : 1;
          b.vx = wantVx * scale;
          b.vy = wantVy * scale;
          b.x += b.vx * subDt;
          b.y += b.vy * subDt;
          continue;
        }

        if (this.packTimer > 0) {
          b.vx += (cx - b.x) * 14 * subDt;
          b.vy += (cy - b.y) * 16 * subDt;
          b.vx *= Math.exp(-5.5 * subDt);
          b.vy *= Math.exp(-5.5 * subDt);
        } else {
          // Heavy dry Coulomb tabletop friction: glides with authority, stops dead with zero creep
          b.vx *= Math.exp(-1.5 * subDt);
          b.vy *= Math.exp(-1.5 * subDt);
          const speed = Math.hypot(b.vx, b.vy);
          const frictionDrop = 1060 * subDt;
          if (speed <= frictionDrop) {
            b.vx = 0;
            b.vy = 0;
          } else {
            const ratio = (speed - frictionDrop) / speed;
            b.vx *= ratio;
            b.vy *= ratio;
          }
        }

        const speed = Math.hypot(b.vx, b.vy);
        const maxVel = MAX_SUB_MOVE / subDt;
        if (speed > maxVel) {
          const s = maxVel / speed;
          b.vx *= s;
          b.vy *= s;
        }

        b.x += b.vx * subDt;
        b.y += b.vy * subDt;
      }

      // 14-pass rigid AABB + wall solver: accumulate support chains across passes so multi-block stacks never crush
      blockedL.fill(0);
      blockedR.fill(0);
      blockedT.fill(0);
      blockedB.fill(0);

      for (let iter = 0; iter < 14; iter++) {
        for (let i = 0; i < count; i++) {
          const b = this.blocks[i];
          const loX = minX + b.w * 0.5;
          const hiX = maxX - b.w * 0.5;
          const loY = minY + b.h * 0.5;
          const hiY = maxY - b.h * 0.5;

          if (b.x <= loX + 0.05) {
            b.x = loX;
            blockedL[i] = 1;
            if (b.vx < 0 && b.heldByPointer === null) {
              b.vx = Math.abs(b.vx) > 65 && !this.reducedMotion ? -b.vx * 0.44 : 0;
            }
          } else if (b.x >= hiX - 0.05) {
            b.x = hiX;
            blockedR[i] = 1;
            if (b.vx > 0 && b.heldByPointer === null) {
              b.vx = Math.abs(b.vx) > 65 && !this.reducedMotion ? -b.vx * 0.44 : 0;
            }
          }

          if (b.y <= loY + 0.05) {
            b.y = loY;
            blockedT[i] = 1;
            if (b.vy < 0 && b.heldByPointer === null) {
              b.vy = Math.abs(b.vy) > 65 && !this.reducedMotion ? -b.vy * 0.44 : 0;
            }
          } else if (b.y >= hiY - 0.05) {
            b.y = hiY;
            blockedB[i] = 1;
            if (b.vy > 0 && b.heldByPointer === null) {
              b.vy = Math.abs(b.vy) > 65 && !this.reducedMotion ? -b.vy * 0.44 : 0;
            }
          }
        }

        for (let i = 0; i < count; i++) {
          const A = this.blocks[i];
          const halfWa = A.w * 0.5;
          const halfHa = A.h * 0.5;
          const posInvA = A.heldByPointer !== null ? 0.15 / Math.sqrt(A.w * A.h) : 1 / Math.sqrt(A.w * A.h);

          for (let j = i + 1; j < count; j++) {
            const B = this.blocks[j];
            const sumHalfW = halfWa + B.w * 0.5 + pad;
            const sumHalfH = halfHa + B.h * 0.5 + pad;

            const dx = B.x - A.x;
            const ox = sumHalfW - Math.abs(dx);
            if (ox <= 0) continue;

            const dy = B.y - A.y;
            const oy = sumHalfH - Math.abs(dy);
            if (oy <= 0) continue;

            let resolveX: boolean;
            if (iter === 0) {
              const prevOx = sumHalfW - Math.abs(B.prevX - A.prevX);
              const prevOy = sumHalfH - Math.abs(B.prevY - A.prevY);
              if (prevOx <= 0.5 && prevOy > 0.5) resolveX = true;
              else if (prevOy <= 0.5 && prevOx > 0.5) resolveX = false;
              else resolveX = ox < oy;
            } else {
              resolveX = ox < oy;
            }

            const posInvB = B.heldByPointer !== null ? 0.15 / Math.sqrt(B.w * B.h) : 1 / Math.sqrt(B.w * B.h);
            const impInvA = A.heldByPointer !== null ? A.invMass * 0.12 : A.invMass;
            const impInvB = B.heldByPointer !== null ? B.invMass * 0.12 : B.invMass;

            if (resolveX) {
              const sign = dx >= 0 ? 1 : -1;
              const aPinned = sign > 0 ? blockedL[i] === 1 : blockedR[i] === 1;
              const bPinned = sign > 0 ? blockedR[j] === 1 : blockedL[j] === 1;

              let wA: number;
              let wB: number;
              if (aPinned && bPinned) {
                wA = 0.5;
                wB = 0.5;
              } else if (aPinned) {
                wA = 0;
                wB = 1;
                if (sign > 0) blockedL[j] = 1;
                else blockedR[j] = 1;
              } else if (bPinned) {
                wA = 1;
                wB = 0;
                if (sign > 0) blockedR[i] = 1;
                else blockedL[i] = 1;
              } else {
                wA = posInvA / (posInvA + posInvB);
                wB = posInvB / (posInvA + posInvB);
              }

              A.x -= sign * ox * wA;
              B.x += sign * ox * wB;

              if (iter === 0) {
                const relVn = (B.vx - A.vx) * sign;
                if (relVn < 0) {
                  const restitution = -relVn > 65 && !this.reducedMotion ? 0.46 : 0;
                  const jn = (-(1 + restitution) * relVn) / (impInvA + impInvB);
                  if (A.heldByPointer === null && !aPinned) A.vx -= sign * jn * impInvA;
                  if (B.heldByPointer === null && !bPinned) B.vx += sign * jn * impInvB;

                  const relVt = B.vy - A.vy;
                  const jt = Math.max(-jn * 0.22, Math.min(jn * 0.22, -relVt / (impInvA + impInvB)));
                  if (A.heldByPointer === null) A.vy -= jt * impInvA;
                  if (B.heldByPointer === null) B.vy += jt * impInvB;

                  if (-relVn > 120 && !this.reducedMotion) {
                    const thud = Math.min(2.0, (-relVn - 120) * 0.0038);
                    A.deformVel -= thud * Math.min(1, A.invMass * 4);
                    B.deformVel -= thud * Math.min(1, B.invMass * 4);
                  }
                }
              }
            } else {
              const sign = dy >= 0 ? 1 : -1;
              const aPinned = sign > 0 ? blockedT[i] === 1 : blockedB[i] === 1;
              const bPinned = sign > 0 ? blockedB[j] === 1 : blockedT[j] === 1;

              let wA: number;
              let wB: number;
              if (aPinned && bPinned) {
                wA = 0.5;
                wB = 0.5;
              } else if (aPinned) {
                wA = 0;
                wB = 1;
                if (sign > 0) blockedT[j] = 1;
                else blockedB[j] = 1;
              } else if (bPinned) {
                wA = 1;
                wB = 0;
                if (sign > 0) blockedB[i] = 1;
                else blockedT[i] = 1;
              } else {
                wA = posInvA / (posInvA + posInvB);
                wB = posInvB / (posInvA + posInvB);
              }

              A.y -= sign * oy * wA;
              B.y += sign * oy * wB;

              if (iter === 0) {
                const relVn = (B.vy - A.vy) * sign;
                if (relVn < 0) {
                  const restitution = -relVn > 65 && !this.reducedMotion ? 0.46 : 0;
                  const jn = (-(1 + restitution) * relVn) / (impInvA + impInvB);
                  if (A.heldByPointer === null && !aPinned) A.vy -= sign * jn * impInvA;
                  if (B.heldByPointer === null && !bPinned) B.vy += sign * jn * impInvB;

                  const relVt = B.vx - A.vx;
                  const jt = Math.max(-jn * 0.22, Math.min(jn * 0.22, -relVt / (impInvA + impInvB)));
                  if (A.heldByPointer === null) A.vx -= jt * impInvA;
                  if (B.heldByPointer === null) B.vy += jt * impInvB;

                  if (-relVn > 120 && !this.reducedMotion) {
                    const thud = Math.min(2.0, (-relVn - 120) * 0.0038);
                    A.deformVel += thud * Math.min(1, A.invMass * 4);
                    B.deformVel += thud * Math.min(1, B.invMass * 4);
                  }
                }
              }
            }
          }
        }

        // Post-pass hard wall clamp so no block ever protrudes past stage margins
        for (let i = 0; i < count; i++) {
          const b = this.blocks[i];
          b.x = Math.max(minX + b.w * 0.5, Math.min(maxX - b.w * 0.5, b.x));
          b.y = Math.max(minY + b.h * 0.5, Math.min(maxY - b.h * 0.5, b.y));
        }
      }
    }
  }
}
