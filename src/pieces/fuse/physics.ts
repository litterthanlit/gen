export type FuseShapeKind = 0 | 1 | 2; // 0 = circle, 1 = capsule/pill, 2 = rounded box

export interface FusePalette {
  ground: string;
  worlds: string[];
}

export interface FuseAudioHooks {
  onBridge?(normX: number, worldIndex: number): void;
  onMerge?(sizeNorm: number, normX: number, worldIndex: number): void;
  onSplit?(sizeNorm: number, normX: number, worldIndex: number): void;
  onSpawn?(normX: number, worldIndex: number): void;
}

export interface FuseBody {
  id: number;
  kind: FuseShapeKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  vAngle: number;
  /** Primary half-extent (radius for circle, half-length along X for pill/box) */
  rx: number;
  /** Secondary half-extent (radius for circle/pill, half-height for box) */
  ry: number;
  /** Corner radius for rounded box */
  corner: number;
  /** Elastic scale spring */
  pop: number;
  popVel: number;
  heldByPointer: number | null;
  /** Cooldown (s) after splitting so siblings can cleanly separate before re-merging */
  splitCooldown: number;
}

export const FUSE_MAX_BODIES = 16;
export const FUSE_WORLD_COUNT = 5;

export function readFusePalette(): FusePalette {
  const s = getComputedStyle(document.documentElement);
  const token = (name: string) => s.getPropertyValue(name).trim();
  const worlds: string[] = [];
  for (let i = 0; i < FUSE_WORLD_COUNT; i++) {
    worlds.push(token(`--fuse-w${i}`));
  }
  return {
    ground: token('--fuse-ground'),
    worlds,
  };
}

/** Exact 2D signed distance to a single FuseBody in CSS pixels */
export function evalBodySdf(b: FuseBody, px: number, py: number): number {
  const scale = Math.max(0.25, b.pop);
  const dx = (px - b.x) / scale;
  const dy = (py - b.y) / scale;

  if (b.kind === 0) {
    return (Math.hypot(dx, dy) - b.rx) * scale;
  }

  const c = Math.cos(-b.angle);
  const s = Math.sin(-b.angle);
  const lx = dx * c - dy * s;
  const ly = dx * s + dy * c;

  if (b.kind === 1) {
    // Horizontal capsule centered at origin: segment length 2*(rx - ry), radius ry
    const halfSeg = Math.max(0, b.rx - b.ry);
    const clampedX = Math.max(-halfSeg, Math.min(halfSeg, lx));
    return (Math.hypot(lx - clampedX, ly) - b.ry) * scale;
  }

  // Rounded box
  const r = Math.min(b.corner, b.rx, b.ry);
  const qx = Math.abs(lx) - (b.rx - r);
  const qy = Math.abs(ly) - (b.ry - r);
  const out = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inside = Math.min(Math.max(qx, qy), 0);
  return (out + inside - r) * scale;
}

/** Polynomial smooth-minimum for crisp concave 2D gooey fillet bridges */
export function sminPoly(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / Math.max(0.0001, k);
  return Math.min(a, b) - h * h * k * 0.25;
}

function bodyArea(b: FuseBody): number {
  if (b.kind === 0) {
    return Math.PI * b.rx * b.rx;
  }
  if (b.kind === 1) {
    const seg = Math.max(0, b.rx - b.ry) * 2;
    return Math.PI * b.ry * b.ry + seg * b.ry * 2;
  }
  const w = b.rx * 2;
  const h = b.ry * 2;
  const r = Math.min(b.corner, b.rx, b.ry);
  return w * h - (4 - Math.PI) * r * r;
}

function effectiveRadius(b: FuseBody): number {
  return Math.sqrt(bodyArea(b) / Math.PI);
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

const SEEDS = [0x4b12d9c3, 0x91e7a205, 0x2f8c44b1, 0x7a319e6d];

export class FusePhysics {
  width: number;
  height: number;
  topInset: number;
  reducedMotion: boolean;
  palette: FusePalette;
  bodies: FuseBody[] = [];

  worldIndex = 0;
  prevWorldIndex = 0;
  worldBlend = 1;
  elapsed = 0;
  modified = false;
  audioHooks: FuseAudioHooks = {};

  private nextId = 1;
  private seedIndex = 0;
  private awakeTimer = 2.0;
  private activeBridges = new Set<string>();
  private worldShiftCooldown = 0;

  constructor(width: number, height: number, topInset: number, reducedMotion: boolean) {
    this.width = Math.max(320, width);
    this.height = Math.max(240, height);
    this.topInset = topInset;
    this.reducedMotion = reducedMotion;
    this.palette = readFusePalette();
    this.populateInitial();
  }

  refreshPalette(): void {
    this.palette = readFusePalette();
  }

  /** Smooth-min fillet bridge radius scaled cleanly to stage size */
  getBlendRadius(): number {
    return Math.max(24, Math.min(62, Math.min(this.width, this.height) * 0.072));
  }

  private getMargins(): { minX: number; maxX: number; minY: number; maxY: number } {
    const pad = this.width < 640 ? 22 : 36;
    const top = Math.max(this.topInset + 18, 66);
    return {
      minX: pad,
      maxX: Math.max(pad + 100, this.width - pad),
      minY: top,
      maxY: Math.max(top + 100, this.height - pad),
    };
  }

  private makeShapeForArea(
    kind: FuseShapeKind,
    area: number,
    x: number,
    y: number,
    angle: number,
    rng: () => number,
  ): FuseBody {
    const minDim = Math.min(this.width, this.height);
    const minArea = Math.PI * Math.pow(Math.max(18, minDim * 0.036), 2);
    const maxArea = Math.PI * Math.pow(Math.min(148, minDim * 0.22), 2);
    const clampedArea = Math.max(minArea, Math.min(maxArea, area));

    let rx = 36;
    let ry = 36;
    let corner = 14;

    if (kind === 0) {
      rx = Math.sqrt(clampedArea / Math.PI);
      ry = rx;
      corner = rx;
    } else if (kind === 1) {
      // Pill with aspect ~1.9..2.5
      const aspect = 1.9 + rng() * 0.6;
      // area = ry^2 * (pi + 4*(aspect - 1))
      ry = Math.sqrt(clampedArea / (Math.PI + 4 * (aspect - 1)));
      rx = ry * aspect;
      corner = ry;
    } else {
      // Architectural rounded block (aspect ~1.0..1.55)
      const aspect = 1.05 + rng() * 0.48;
      ry = Math.sqrt(clampedArea / (4 * aspect));
      rx = ry * aspect;
      corner = Math.min(rx, ry) * (0.34 + rng() * 0.16);
    }

    return {
      id: this.nextId++,
      kind,
      x,
      y,
      vx: 0,
      vy: 0,
      angle,
      vAngle: 0,
      rx,
      ry,
      corner,
      pop: 1,
      popVel: 0,
      heldByPointer: null,
      splitCooldown: 0,
    };
  }

  private populateInitial(): void {
    const rng = createRng(SEEDS[this.seedIndex % SEEDS.length]);
    const m = this.getMargins();
    const cx = (m.minX + m.maxX) * 0.5;
    const cy = (m.minY + m.maxY) * 0.5;
    const spanX = (m.maxX - m.minX) * 0.68;
    const spanY = (m.maxY - m.minY) * 0.64;
    const unitR = Math.max(26, Math.min(70, Math.min(this.width, this.height) * 0.088));

    // Curated Swiss poster composition: bold anchors + smaller satellites poised near bridge distance
    const specs: Array<{
      nx: number;
      ny: number;
      kind: FuseShapeKind;
      scale: number;
      angle: number;
    }> = [
      { nx: -0.24, ny: -0.1, kind: 2, scale: 1.32, angle: 0 },
      { nx: 0.06, ny: -0.18, kind: 0, scale: 1.04, angle: 0 },
      { nx: 0.28, ny: 0.02, kind: 1, scale: 1.12, angle: Math.PI * 0.5 },
      { nx: -0.05, ny: 0.2, kind: 1, scale: 1.15, angle: 0 },
      { nx: -0.34, ny: 0.24, kind: 0, scale: 0.72, angle: 0 },
      { nx: 0.34, ny: -0.28, kind: 0, scale: 0.64, angle: 0 },
      { nx: 0.18, ny: 0.32, kind: 2, scale: 0.78, angle: 0 },
      { nx: -0.12, ny: -0.35, kind: 1, scale: 0.74, angle: -0.22 },
    ];

    this.bodies = [];
    this.activeBridges.clear();
    for (const sp of specs) {
      const x = cx + sp.nx * spanX;
      const y = cy + sp.ny * spanY;
      const area = Math.PI * Math.pow(unitR * sp.scale, 2);
      const body = this.makeShapeForArea(sp.kind, area, x, y, sp.angle, rng);
      if (!this.reducedMotion) {
        body.pop = 0.86;
        body.popVel = 2.4;
      }
      this.bodies.push(body);
    }
    this.wake(2.0);
  }

  resize(width: number, height: number, topInset: number): void {
    const prevW = this.width;
    const prevH = this.height;
    this.width = Math.max(320, width);
    this.height = Math.max(240, height);
    this.topInset = topInset;

    const sx = this.width / Math.max(1, prevW);
    const sy = this.height / Math.max(1, prevH);
    const sScale = Math.sqrt(sx * sy);
    const m = this.getMargins();

    for (const b of this.bodies) {
      b.x = Math.max(m.minX + b.rx * 0.5, Math.min(m.maxX - b.rx * 0.5, b.x * sx));
      b.y = Math.max(m.minY + b.ry * 0.5, Math.min(m.maxY - b.ry * 0.5, b.y * sy));
      b.rx = Math.max(16, Math.min(160, b.rx * sScale));
      b.ry = Math.max(16, Math.min(160, b.ry * sScale));
      b.corner = Math.min(b.corner * sScale, b.rx, b.ry);
    }
    this.wake(0.8);
  }

  reset(): void {
    this.seedIndex = (this.seedIndex + 1) % SEEDS.length;
    this.prevWorldIndex = this.worldIndex;
    this.worldIndex = 0;
    this.worldBlend = this.reducedMotion ? 1 : 0;
    this.modified = false;
    this.refreshPalette();
    this.populateInitial();
  }

  advanceWorld(): void {
    if (this.worldShiftCooldown > 0) return;
    this.prevWorldIndex = this.worldIndex;
    this.worldIndex = (this.worldIndex + 1) % FUSE_WORLD_COUNT;
    this.worldBlend = this.reducedMotion ? 1 : 0;
    this.worldShiftCooldown = 0.45;
    this.wake(2.2);
  }

  wake(seconds = 2.0): void {
    this.awakeTimer = Math.max(this.awakeTimer, seconds);
  }

  isAwake(): boolean {
    if (this.worldBlend < 0.999) return true;
    if (this.awakeTimer > 0) return true;
    for (const b of this.bodies) {
      if (b.heldByPointer !== null) return true;
      if (Math.hypot(b.vx, b.vy) > 1.5 || Math.abs(b.vAngle) > 0.02) return true;
      if (Math.abs(b.pop - 1) > 0.004 || Math.abs(b.popVel) > 0.02) return true;
    }
    return false;
  }

  findBodyAt(px: number, py: number, slop = 6): FuseBody | null {
    let best: FuseBody | null = null;
    let bestD = slop;
    for (let i = this.bodies.length - 1; i >= 0; i--) {
      const b = this.bodies[i];
      const d = evalBodySdf(b, px, py);
      if (d <= bestD) {
        bestD = d;
        best = b;
      }
    }
    return best;
  }

  grabBody(body: FuseBody, pointerId: number): void {
    body.heldByPointer = pointerId;
    body.vx = 0;
    body.vy = 0;
    body.vAngle = 0;
    if (!this.reducedMotion) {
      body.popVel += 2.2;
    }
    this.wake(2.0);
  }

  dragBody(body: FuseBody, targetX: number, targetY: number, vx: number, vy: number): void {
    const m = this.getMargins();
    const boundR = Math.min(body.rx, body.ry) * 0.55;
    const clampedX = Math.max(m.minX + boundR, Math.min(m.maxX - boundR, targetX));
    const clampedY = Math.max(m.minY + boundR, Math.min(m.maxY - boundR, targetY));

    const prevX = body.x;
    const prevY = body.y;
    body.x = clampedX;
    body.y = clampedY;
    body.vx = vx * 0.25;
    body.vy = vy * 0.25;

    // Subtle tactile tilt while dragging non-circular shapes
    if (body.kind !== 0 && !this.reducedMotion) {
      const moveX = body.x - prevX;
      const moveY = body.y - prevY;
      body.vAngle += (moveX * 0.008 - moveY * 0.004);
      body.vAngle = Math.max(-3.2, Math.min(3.2, body.vAngle));
    }

    this.modified = true;
    this.wake(2.2);
  }

  releaseBody(body: FuseBody, vx: number, vy: number): void {
    body.heldByPointer = null;
    const speed = Math.hypot(vx, vy);
    const cap = 1450;
    if (speed > cap) {
      const s = cap / speed;
      body.vx = vx * s;
      body.vy = vy * s;
    } else {
      body.vx = vx;
      body.vy = vy;
    }
    this.wake(2.6);
  }

  /** Tap a shape to cleave it into two smaller forms that stretch a liquid neck as they part */
  splitBody(body: FuseBody, tapX: number, tapY: number): boolean {
    const minDim = Math.min(this.width, this.height);
    const minSplitArea = Math.PI * Math.pow(Math.max(24, minDim * 0.052), 2);
    const area = bodyArea(body);
    if (area < minSplitArea * 1.45 || this.bodies.length >= FUSE_MAX_BODIES) {
      // Too small to split — give it a playful tactile pop instead
      if (!this.reducedMotion) {
        body.pop = 1.14;
        body.popVel = -1.5;
      }
      this.wake(1.2);
      return false;
    }

    const idx = this.bodies.indexOf(body);
    if (idx === -1) return false;

    const rng = createRng((body.id * 2654435761) ^ Math.round(tapX * 17 + tapY * 31));
    // Split along primary axis or perpendicular to tap offset
    let axisAngle = body.kind === 0 ? Math.atan2(tapY - body.y, tapX - body.x) + Math.PI * 0.5 : body.angle;
    if (!Number.isFinite(axisAngle)) axisAngle = rng() * Math.PI;
    const nx = Math.cos(axisAngle);
    const ny = Math.sin(axisAngle);

    const frac = 0.44 + rng() * 0.12;
    const areaA = area * frac;
    const areaB = area * (1 - frac);

    const kindA: FuseShapeKind = body.kind === 2 ? 1 : body.kind === 1 ? 0 : ((rng() > 0.45 ? 0 : 1) as FuseShapeKind);
    const kindB: FuseShapeKind = body.kind === 0 ? 0 : ((rng() > 0.5 ? 2 : 1) as FuseShapeKind);

    const offset = Math.max(18, effectiveRadius(body) * 0.52);
    const a = this.makeShapeForArea(kindA, areaA, body.x - nx * offset, body.y - ny * offset, axisAngle, rng);
    const b = this.makeShapeForArea(kindB, areaB, body.x + nx * offset, body.y + ny * offset, axisAngle + (rng() - 0.5) * 0.35, rng);

    const pushSpeed = this.reducedMotion ? 0 : 240 + rng() * 90;
    a.vx = body.vx * 0.4 - nx * pushSpeed;
    a.vy = body.vy * 0.4 - ny * pushSpeed;
    b.vx = body.vx * 0.4 + nx * pushSpeed;
    b.vy = body.vy * 0.4 + ny * pushSpeed;
    a.splitCooldown = 0.65;
    b.splitCooldown = 0.65;
    if (!this.reducedMotion) {
      a.pop = 0.84;
      a.popVel = 3.6;
      b.pop = 0.84;
      b.popVel = 3.6;
    }

    this.bodies.splice(idx, 1, a, b);
    this.modified = true;

    const sizeNorm = Math.min(1, effectiveRadius(body) / Math.max(40, minDim * 0.18));
    this.audioHooks.onSplit?.(sizeNorm, body.x / Math.max(1, this.width), this.worldIndex);
    this.wake(2.8);
    return true;
  }

  /** Tap empty canvas to drop in a fresh crisp geometric primitive */
  spawnAt(px: number, py: number): FuseBody | null {
    if (this.bodies.length >= FUSE_MAX_BODIES) return null;
    const m = this.getMargins();
    const x = Math.max(m.minX + 26, Math.min(m.maxX - 26, px));
    const y = Math.max(m.minY + 26, Math.min(m.maxY - 26, py));

    const rng = createRng((this.nextId * 747796405) ^ Math.round(x * 13 + y * 29));
    const kind = Math.floor(rng() * 3) as FuseShapeKind;
    const baseR = Math.max(24, Math.min(54, Math.min(this.width, this.height) * 0.064));
    const area = Math.PI * Math.pow(baseR * (0.85 + rng() * 0.35), 2);
    const angle = kind === 0 ? 0 : (Math.floor(rng() * 4) * Math.PI) / 4;
    const body = this.makeShapeForArea(kind, area, x, y, angle, rng);
    if (!this.reducedMotion) {
      body.pop = 0.45;
      body.popVel = 5.4;
    }
    this.bodies.push(body);
    this.modified = true;
    this.audioHooks.onSpawn?.(x / Math.max(1, this.width), this.worldIndex);
    this.wake(2.2);
    return body;
  }

  /** Merge two overlapping bodies into one area-conserved 2D graphic silhouette */
  private performMerge(i: number, j: number): FuseBody {
    const a = this.bodies[i];
    const b = this.bodies[j];
    const areaA = bodyArea(a);
    const areaB = bodyArea(b);
    const totalArea = areaA + areaB;

    // Keep held pointer continuity seamlessly on the fused body!
    const heldBy = a.heldByPointer ?? b.heldByPointer;
    const wx = heldBy === a.heldByPointer && a.heldByPointer !== null
      ? a.x * 0.72 + b.x * 0.28
      : heldBy === b.heldByPointer && b.heldByPointer !== null
        ? b.x * 0.72 + a.x * 0.28
        : (a.x * areaA + b.x * areaB) / totalArea;
    const wy = heldBy === a.heldByPointer && a.heldByPointer !== null
      ? a.y * 0.72 + b.y * 0.28
      : heldBy === b.heldByPointer && b.heldByPointer !== null
        ? b.y * 0.72 + a.y * 0.28
        : (a.y * areaA + b.y * areaB) / totalArea;

    const vx = (a.vx * areaA + b.vx * areaB) / totalArea;
    const vy = (a.vy * areaA + b.vy * areaB) / totalArea;

    const rng = createRng((a.id * 374761393) ^ (b.id * 668265263));
    // Choose a compelling merged primitive silhouette
    let nextKind: FuseShapeKind;
    if (a.kind === 2 || b.kind === 2) {
      nextKind = rng() > 0.35 ? 2 : 1;
    } else if (a.kind === 1 || b.kind === 1) {
      nextKind = rng() > 0.45 ? 1 : 2;
    } else {
      nextKind = rng() > 0.5 ? 1 : 0;
    }

    const angle =
      nextKind === 0
        ? 0
        : Math.atan2(b.y - a.y, b.x - a.x);

    const merged = this.makeShapeForArea(nextKind, totalArea, wx, wy, angle, rng);
    merged.vx = heldBy !== null ? 0 : vx * 0.65;
    merged.vy = heldBy !== null ? 0 : vy * 0.65;
    merged.heldByPointer = heldBy;
    merged.splitCooldown = 0.25;
    if (!this.reducedMotion) {
      merged.pop = 1.15;
      merged.popVel = -2.2;
    }

    const high = Math.max(i, j);
    const low = Math.min(i, j);
    this.bodies.splice(high, 1);
    this.bodies.splice(low, 1, merged);

    this.advanceWorld();
    const minDim = Math.min(this.width, this.height);
    const sizeNorm = Math.min(1, effectiveRadius(merged) / Math.max(40, minDim * 0.2));
    this.audioHooks.onMerge?.(sizeNorm, merged.x / Math.max(1, this.width), this.worldIndex);
    this.modified = true;
    this.wake(3.0);
    return merged;
  }

  /** Returns the newly merged body if a held body merged, so active pointer sessions stay attached */
  step(rawDt: number): Map<number, FuseBody> {
    const remappedHeld = new Map<number, FuseBody>();
    const dt = Math.max(0, Math.min(0.032, rawDt));
    if (dt === 0) return remappedHeld;

    this.elapsed += dt;
    this.awakeTimer = Math.max(0, this.awakeTimer - dt);
    this.worldShiftCooldown = Math.max(0, this.worldShiftCooldown - dt);

    if (this.worldBlend < 1) {
      this.worldBlend = this.reducedMotion ? 1 : Math.min(1, this.worldBlend + dt * 1.15);
    }

    const m = this.getMargins();
    const blendR = this.getBlendRadius();

    // Integrate positions, rotations, pop springs, and boundary cushions
    for (const b of this.bodies) {
      b.splitCooldown = Math.max(0, b.splitCooldown - dt);

      if (!this.reducedMotion) {
        const popAcc = (1 - b.pop) * 180 - b.popVel * 14;
        b.popVel += popAcc * dt;
        b.pop = Math.max(0.35, Math.min(1.4, b.pop + b.popVel * dt));
      } else {
        b.pop = 1;
        b.popVel = 0;
      }

      if (b.heldByPointer === null) {
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        const damp = Math.exp(-dt * 2.9);
        b.vx *= damp;
        b.vy *= damp;

        // Soft wall bounce
        const padR = Math.min(b.rx, b.ry) * 0.72;
        if (b.x < m.minX + padR) {
          b.x = m.minX + padR;
          b.vx = Math.abs(b.vx) * 0.65;
        } else if (b.x > m.maxX - padR) {
          b.x = m.maxX - padR;
          b.vx = -Math.abs(b.vx) * 0.65;
        }
        if (b.y < m.minY + padR) {
          b.y = m.minY + padR;
          b.vy = Math.abs(b.vy) * 0.65;
        } else if (b.y > m.maxY - padR) {
          b.y = m.maxY - padR;
          b.vy = -Math.abs(b.vy) * 0.65;
        }
      }

      if (b.kind !== 0) {
        b.angle += b.vAngle * dt;
        b.vAngle *= Math.exp(-dt * 5.2);
      }
    }

    // Pairwise liquid surface tension, bridge detection, and true merging
    const currentBridges = new Set<string>();
    let mergedThisStep = false;

    for (let i = 0; i < this.bodies.length && !mergedThisStep; i++) {
      for (let j = i + 1; j < this.bodies.length; j++) {
        const a = this.bodies[i];
        const b = this.bodies[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy) || 0.001;
        const rA = effectiveRadius(a);
        const rB = effectiveRadius(b);
        const sumR = rA + rB;
        const canMerge = a.splitCooldown <= 0 && b.splitCooldown <= 0;

        // Detect crisp fillet bridge zone
        if (dist < sumR + blendR * 0.72) {
          const pairKey = a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`;
          currentBridges.add(pairKey);
          if (!this.activeBridges.has(pairKey) && canMerge) {
            const midX = (a.x + b.x) * 0.5;
            this.audioHooks.onBridge?.(midX / Math.max(1, this.width), this.worldIndex);
          }

          // Subtle liquid meniscus surface-tension attraction when close and free
          if (canMerge && dist > sumR * 0.68 && a.heldByPointer === null && b.heldByPointer === null) {
            const relSpeed = Math.hypot(b.vx - a.vx, b.vy - a.vy);
            if (relSpeed > 35 && relSpeed < 420) {
              const pull = 85 * dt;
              const nx = dx / dist;
              const ny = dy / dist;
              a.vx += nx * pull;
              a.vy += ny * pull;
              b.vx -= nx * pull;
              b.vy -= ny * pull;
            }
          }
        }

        // True merge condition: deep overlap when dragged together OR energetic fling collision
        const relSpeed = Math.hypot(b.vx - a.vx, b.vy - a.vy);
        const eitherHeld = a.heldByPointer !== null || b.heldByPointer !== null;
        const deepOverlap = dist < sumR * (eitherHeld ? 0.62 : 0.66);
        const energeticHit = !eitherHeld && dist < sumR * 0.86 && relSpeed > 240;

        if (canMerge && (deepOverlap || energeticHit)) {
          const prevAId = a.id;
          const prevBId = b.id;
          const merged = this.performMerge(i, j);
          remappedHeld.set(prevAId, merged);
          remappedHeld.set(prevBId, merged);
          mergedThisStep = true;
          break;
        }
      }
    }

    this.activeBridges = currentBridges;
    return remappedHeld;
  }
}
