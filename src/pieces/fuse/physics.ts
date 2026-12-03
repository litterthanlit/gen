export type IsoPieceKind = 'compound' | 'cylinder' | 'wedge';

export interface IsoCell {
  dx: number;
  dy: number;
  dz: number;
}

export interface FusePalette {
  ground: string;
  ink: string;
}

export interface IsoAudioHooks {
  onLift?(normX: number): void;
  onDrop?(height: number, normX: number): void;
  onFuse?(cellCount: number, normX: number): void;
  onSplit?(normX: number): void;
  onTransform?(normX: number): void;
  onSpawn?(normX: number): void;
}

export interface IsoPiece {
  id: number;
  kind: IsoPieceKind;
  /** World isometric grid coordinates (continuous during drag/bounce, integer at rest) */
  wx: number;
  wy: number;
  wz: number;
  /** Target rest coordinates on the isometric grid */
  targetX: number;
  targetY: number;
  targetZ: number;
  /** Velocities for spring settle and drop bounce */
  vx: number;
  vy: number;
  vz: number;
  /** Local occupied cells (for 'compound' 1..12 cells; single {0,0,0} for cylinder/wedge) */
  cells: IsoCell[];
  /** Rotation 0..3 for wedges */
  rot: number;
  /** Elastic scale pop spring */
  pop: number;
  popVel: number;
  heldByPointer: number | null;
}

export const ISO_GRID_HALF = 4; // -4..+4 => 9x9 drafting floor grid
export const MAX_COMPOUND_CELLS = 14;
export const MAX_TOTAL_CELLS = 36;

export const COS30 = Math.sqrt(3) * 0.5;
export const SIN30 = 0.5;

export function cellKey(dx: number, dy: number, dz: number): string {
  return `${dx},${dy},${dz}`;
}

export function readFusePalette(): FusePalette {
  const s = getComputedStyle(document.documentElement);
  const token = (name: string) => s.getPropertyValue(name).trim();
  return {
    ground: token('--fuse-ground'),
    ink: token('--fuse-ink'),
  };
}

export interface IsoViewport {
  originX: number;
  originY: number;
  unit: number;
  height: number;
}

export function computeIsoViewport(width: number, height: number, topInset: number): IsoViewport {
  const usableH = Math.max(200, height - topInset - 24);
  const unit = Math.max(24, Math.min(58, Math.min(width / 15.5, usableH / 10.8)));
  return {
    originX: width * 0.5,
    originY: topInset + usableH * 0.54,
    unit,
    height: unit * 0.96,
  };
}

export function isoToScreen(
  vp: IsoViewport,
  ix: number,
  iy: number,
  iz: number,
): { x: number; y: number } {
  return {
    x: vp.originX + (ix - iy) * COS30 * vp.unit,
    y: vp.originY + (ix + iy) * SIN30 * vp.unit - iz * vp.height,
  };
}

export function screenToIso(
  vp: IsoViewport,
  sx: number,
  sy: number,
  planeZ = 0,
): { ix: number; iy: number } {
  const diff = (sx - vp.originX) / (COS30 * vp.unit); // ix - iy
  const sum = (sy - vp.originY + planeZ * vp.height) / (SIN30 * vp.unit); // ix + iy
  return {
    ix: (diff + sum) * 0.5,
    iy: (sum - diff) * 0.5,
  };
}

interface PresetBlueprint {
  kind: IsoPieceKind;
  wx: number;
  wy: number;
  wz: number;
  cells: IsoCell[];
  rot?: number;
}

const PRESETS: readonly PresetBlueprint[][] = [
  // Preset 0: Balanced Swiss architectural playground (L-monolith, stepped plinth, column, wedge, cubes)
  [
    {
      kind: 'compound',
      wx: -2,
      wy: -1,
      wz: 0,
      cells: [
        { dx: 0, dy: 0, dz: 0 },
        { dx: 1, dy: 0, dz: 0 },
        { dx: 0, dy: 1, dz: 0 },
        { dx: 0, dy: 0, dz: 1 },
      ],
    },
    {
      kind: 'compound',
      wx: 1,
      wy: -2,
      wz: 0,
      cells: [
        { dx: 0, dy: 0, dz: 0 },
        { dx: 0, dy: 1, dz: 0 },
      ],
    },
    { kind: 'cylinder', wx: 1, wy: -2, wz: 1, cells: [{ dx: 0, dy: 0, dz: 0 }] },
    { kind: 'wedge', wx: 1, wy: 1, wz: 0, cells: [{ dx: 0, dy: 0, dz: 0 }], rot: 0 },
    { kind: 'compound', wx: -1, wy: 2, wz: 0, cells: [{ dx: 0, dy: 0, dz: 0 }] },
    { kind: 'compound', wx: 2, wy: 2, wz: 0, cells: [{ dx: 0, dy: 0, dz: 0 }] },
    { kind: 'cylinder', wx: -2, wy: 1, wz: 0, cells: [{ dx: 0, dy: 0, dz: 0 }] },
  ],
  // Preset 1: Courtyard pavilion (twin pillars, stepped bridge, wedge, loose blocks)
  [
    {
      kind: 'compound',
      wx: -2,
      wy: -2,
      wz: 0,
      cells: [
        { dx: 0, dy: 0, dz: 0 },
        { dx: 0, dy: 0, dz: 1 },
        { dx: 1, dy: 0, dz: 1 },
        { dx: 2, dy: 0, dz: 1 },
        { dx: 2, dy: 0, dz: 0 },
      ],
    },
    { kind: 'cylinder', wx: 0, wy: 1, wz: 0, cells: [{ dx: 0, dy: 0, dz: 0 }] },
    { kind: 'wedge', wx: -2, wy: 1, wz: 0, cells: [{ dx: 0, dy: 0, dz: 0 }], rot: 1 },
    { kind: 'compound', wx: 2, wy: 1, wz: 0, cells: [{ dx: 0, dy: 0, dz: 0 }] },
    { kind: 'compound', wx: 1, wy: 2, wz: 0, cells: [{ dx: 0, dy: 0, dz: 0 }] },
  ],
  // Preset 2: Stepped ziggurat & satellites
  [
    {
      kind: 'compound',
      wx: -1,
      wy: -1,
      wz: 0,
      cells: [
        { dx: 0, dy: 0, dz: 0 },
        { dx: 1, dy: 0, dz: 0 },
        { dx: 0, dy: 1, dz: 0 },
        { dx: 1, dy: 1, dz: 0 },
        { dx: 0, dy: 0, dz: 1 },
      ],
    },
    { kind: 'wedge', wx: 1, wy: 0, wz: 1, cells: [{ dx: 0, dy: 0, dz: 0 }], rot: 2 },
    { kind: 'cylinder', wx: -2, wy: 2, wz: 0, cells: [{ dx: 0, dy: 0, dz: 0 }] },
    { kind: 'compound', wx: 2, wy: -2, wz: 0, cells: [{ dx: 0, dy: 0, dz: 0 }] },
    { kind: 'compound', wx: 2, wy: 2, wz: 0, cells: [{ dx: 0, dy: 0, dz: 0 }] },
  ],
];

export class IsoPlayground {
  width: number;
  height: number;
  topInset: number;
  reducedMotion: boolean;
  palette: FusePalette;
  pieces: IsoPiece[] = [];
  audioHooks: IsoAudioHooks = {};

  hoveredPieceId: number | null = null;
  hoveredCell: { gx: number; gy: number } | null = null;
  modified = false;

  private nextId = 1;
  private presetIndex = 0;
  private awakeTimer = 2.0;

  constructor(width: number, height: number, topInset: number, reducedMotion: boolean) {
    this.width = Math.max(320, width);
    this.height = Math.max(240, height);
    this.topInset = topInset;
    this.reducedMotion = reducedMotion;
    this.palette = readFusePalette();
    this.loadPreset(0);
  }

  refreshPalette(): void {
    this.palette = readFusePalette();
  }

  getViewport(): IsoViewport {
    return computeIsoViewport(this.width, this.height, this.topInset);
  }

  private totalCells(): number {
    let n = 0;
    for (const p of this.pieces) n += p.cells.length;
    return n;
  }

  private loadPreset(index: number): void {
    const preset = PRESETS[index % PRESETS.length];
    this.pieces = [];
    for (let i = 0; i < preset.length; i++) {
      const bp = preset[i];
      const dropLift = this.reducedMotion ? 0 : 0.45 + i * 0.14;
      this.pieces.push({
        id: this.nextId++,
        kind: bp.kind,
        wx: bp.wx,
        wy: bp.wy,
        wz: bp.wz + dropLift,
        targetX: bp.wx,
        targetY: bp.wy,
        targetZ: bp.wz,
        vx: 0,
        vy: 0,
        vz: 0,
        cells: bp.cells.map((c) => ({ ...c })),
        rot: bp.rot ?? 0,
        pop: this.reducedMotion ? 1 : 0.92,
        popVel: this.reducedMotion ? 0 : 1.4,
        heldByPointer: null,
      });
    }
    this.wake(2.2);
  }

  resize(width: number, height: number, topInset: number): void {
    this.width = Math.max(320, width);
    this.height = Math.max(240, height);
    this.topInset = topInset;
    this.wake(0.4);
  }

  reset(): void {
    this.presetIndex = (this.presetIndex + 1) % PRESETS.length;
    this.modified = false;
    this.hoveredPieceId = null;
    this.hoveredCell = null;
    this.refreshPalette();
    this.loadPreset(this.presetIndex);
  }

  wake(seconds = 1.8): void {
    this.awakeTimer = Math.max(this.awakeTimer, seconds);
  }

  isAwake(): boolean {
    if (this.awakeTimer > 0) return true;
    for (const p of this.pieces) {
      if (p.heldByPointer !== null) return true;
      if (
        Math.abs(p.wx - p.targetX) > 0.002 ||
        Math.abs(p.wy - p.targetY) > 0.002 ||
        Math.abs(p.wz - p.targetZ) > 0.002
      ) {
        return true;
      }
      if (
        Math.abs(p.vx) > 0.01 ||
        Math.abs(p.vy) > 0.01 ||
        Math.abs(p.vz) > 0.01 ||
        Math.abs(p.pop - 1) > 0.003 ||
        Math.abs(p.popVel) > 0.01
      ) {
        return true;
      }
    }
    return false;
  }

  /** Normalized X in [0..1] for stereo audio panning */
  private normScreenX(piece: IsoPiece): number {
    const vp = this.getViewport();
    const s = isoToScreen(vp, piece.wx + 0.5, piece.wy + 0.5, piece.wz);
    return Math.max(0, Math.min(1, s.x / Math.max(1, this.width)));
  }

  /** Point-in-hexagon test against each cell's projected isometric silhouette (front-to-back) */
  findPieceAt(sx: number, sy: number): { piece: IsoPiece; cell: IsoCell } | null {
    const vp = this.getViewport();
    const candidates: Array<{ piece: IsoPiece; cell: IsoCell; depth: number }> = [];

    for (const p of this.pieces) {
      for (const c of p.cells) {
        const x = p.wx + c.dx;
        const y = p.wy + c.dy;
        const z = p.wz + c.dz;
        candidates.push({ piece: p, cell: c, depth: (x + y) * 1.001 + z });
      }
    }

    // Front-to-back hit testing
    candidates.sort((a, b) => b.depth - a.depth);

    for (const item of candidates) {
      const x = item.piece.wx + item.cell.dx;
      const y = item.piece.wy + item.cell.dy;
      const z = item.piece.wz + item.cell.dz;
      // 6 outer vertices of unit cube silhouette in clockwise order
      const v0 = isoToScreen(vp, x, y, z + 1); // top back
      const v1 = isoToScreen(vp, x + 1, y, z + 1); // top right
      const v2 = isoToScreen(vp, x + 1, y, z); // bottom right
      const v3 = isoToScreen(vp, x + 1, y + 1, z); // bottom front
      const v4 = isoToScreen(vp, x, y + 1, z); // bottom left
      const v5 = isoToScreen(vp, x, y + 1, z + 1); // top left

      if (pointInPoly(sx, sy, [v0, v1, v2, v3, v4, v5])) {
        return { piece: item.piece, cell: item.cell };
      }
    }
    return null;
  }

  /** Compute the highest resting Z for placing `moving` at integer grid (gx, gy) */
  computeLandingZ(moving: IsoPiece, gx: number, gy: number): number {
    let minAllowedZ = 0;
    for (const other of this.pieces) {
      if (other.id === moving.id) continue;
      for (const mc of moving.cells) {
        const mx = gx + mc.dx;
        const my = gy + mc.dy;
        for (const oc of other.cells) {
          const ox = Math.round(other.targetX) + oc.dx;
          const oy = Math.round(other.targetY) + oc.dy;
          if (mx === ox && my === oy) {
            const topOfOther = Math.round(other.targetZ) + oc.dz + 1;
            const neededBaseZ = topOfOther - mc.dz;
            if (neededBaseZ > minAllowedZ) {
              minAllowedZ = neededBaseZ;
            }
          }
        }
      }
    }
    return Math.min(4, minAllowedZ);
  }

  private clampPieceGrid(piece: IsoPiece, gx: number, gy: number): { gx: number; gy: number } {
    let minDx = 0;
    let maxDx = 0;
    let minDy = 0;
    let maxDy = 0;
    for (const c of piece.cells) {
      if (c.dx < minDx) minDx = c.dx;
      if (c.dx > maxDx) maxDx = c.dx;
      if (c.dy < minDy) minDy = c.dy;
      if (c.dy > maxDy) maxDy = c.dy;
    }
    return {
      gx: Math.max(-ISO_GRID_HALF - minDx, Math.min(ISO_GRID_HALF - 1 - maxDx, gx)),
      gy: Math.max(-ISO_GRID_HALF - minDy, Math.min(ISO_GRID_HALF - 1 - maxDy, gy)),
    };
  }

  grabPiece(piece: IsoPiece, pointerId: number): void {
    piece.heldByPointer = pointerId;
    piece.vx = 0;
    piece.vy = 0;
    piece.vz = 0;
    if (!this.reducedMotion) {
      piece.popVel += 2.2;
    }
    this.audioHooks.onLift?.(this.normScreenX(piece));
    this.wake(2.0);
  }

  dragPiece(piece: IsoPiece, ix: number, iy: number): void {
    let minDx = 0;
    let maxDx = 0;
    let minDy = 0;
    let maxDy = 0;
    for (const c of piece.cells) {
      if (c.dx < minDx) minDx = c.dx;
      if (c.dx > maxDx) maxDx = c.dx;
      if (c.dy < minDy) minDy = c.dy;
      if (c.dy > maxDy) maxDy = c.dy;
    }
    const clampedX = Math.max(-ISO_GRID_HALF - minDx - 0.35, Math.min(ISO_GRID_HALF - 1 - maxDx + 0.35, ix));
    const clampedY = Math.max(-ISO_GRID_HALF - minDy - 0.35, Math.min(ISO_GRID_HALF - 1 - maxDy + 0.35, iy));

    piece.wx = clampedX;
    piece.wy = clampedY;

    const snap = this.clampPieceGrid(piece, Math.round(clampedX), Math.round(clampedY));
    const landingZ = this.computeLandingZ(piece, snap.gx, snap.gy);
    piece.targetX = snap.gx;
    piece.targetY = snap.gy;
    piece.targetZ = landingZ;
    // Float cleanly above landing height while held
    const desiredFloatZ = landingZ + 0.42;
    piece.wz += (desiredFloatZ - piece.wz) * 0.35;

    this.modified = true;
    this.wake(2.2);
  }

  /** Drop piece onto snapped grid, auto-stacking and fusing adjacent/touching compound blocks */
  releasePiece(piece: IsoPiece): void {
    piece.heldByPointer = null;
    const snap = this.clampPieceGrid(piece, Math.round(piece.wx), Math.round(piece.wy));
    const landingZ = this.computeLandingZ(piece, snap.gx, snap.gy);
    piece.targetX = snap.gx;
    piece.targetY = snap.gy;
    piece.targetZ = landingZ;

    // Try merging with any face-adjacent compound piece!
    if (piece.kind === 'compound') {
      const merged = this.tryFuseTouchingCompounds(piece);
      if (merged) {
        this.settleGravity();
        this.wake(2.4);
        return;
      }
    }

    if (!this.reducedMotion) {
      piece.vz = -4.2;
      piece.pop = 0.94;
      piece.popVel = 2.4;
    } else {
      piece.wx = piece.targetX;
      piece.wy = piece.targetY;
      piece.wz = piece.targetZ;
    }

    this.settleGravity();
    this.audioHooks.onDrop?.(landingZ, this.normScreenX(piece));
    this.wake(2.2);
  }

  /** Merge `subject` with any face-adjacent compound piece into one dissolved-seam silhouette */
  private tryFuseTouchingCompounds(subject: IsoPiece): boolean {
    const sx = Math.round(subject.targetX);
    const sy = Math.round(subject.targetY);
    const sz = Math.round(subject.targetZ);

    const neighbors: IsoPiece[] = [];
    for (const other of this.pieces) {
      if (other.id === subject.id || other.kind !== 'compound') continue;
      const ox = Math.round(other.targetX);
      const oy = Math.round(other.targetY);
      const oz = Math.round(other.targetZ);

      let touches = false;
      for (const sc of subject.cells) {
        const ax = sx + sc.dx;
        const ay = sy + sc.dy;
        const az = sz + sc.dz;
        for (const oc of other.cells) {
          const bx = ox + oc.dx;
          const by = oy + oc.dy;
          const bz = oz + oc.dz;
          const manhattan = Math.abs(ax - bx) + Math.abs(ay - by) + Math.abs(az - bz);
          if (manhattan === 1) {
            touches = true;
            break;
          }
        }
        if (touches) break;
      }
      if (touches) {
        neighbors.push(other);
      }
    }

    if (neighbors.length === 0) return false;

    // Merge all touching compounds if total cell budget allows
    const combinedWorld = new Map<string, { x: number; y: number; z: number }>();
    const addCells = (p: IsoPiece) => {
      const px = Math.round(p.targetX);
      const py = Math.round(p.targetY);
      const pz = Math.round(p.targetZ);
      for (const c of p.cells) {
        const x = px + c.dx;
        const y = py + c.dy;
        const z = pz + c.dz;
        combinedWorld.set(cellKey(x, y, z), { x, y, z });
      }
    };

    addCells(subject);
    const absorbed: IsoPiece[] = [];
    for (const n of neighbors) {
      if (combinedWorld.size + n.cells.length <= MAX_COMPOUND_CELLS) {
        addCells(n);
        absorbed.push(n);
      }
    }
    if (absorbed.length === 0) return false;

    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    for (const c of combinedWorld.values()) {
      if (c.x < minX) minX = c.x;
      if (c.y < minY) minY = c.y;
      if (c.z < minZ) minZ = c.z;
    }

    const newCells: IsoCell[] = [];
    for (const c of combinedWorld.values()) {
      newCells.push({ dx: c.x - minX, dy: c.y - minY, dz: c.z - minZ });
    }

    // Remove absorbed pieces and update subject cleanly
    const absorbedIds = new Set(absorbed.map((a) => a.id));
    this.pieces = this.pieces.filter((p) => !absorbedIds.has(p.id));

    subject.cells = newCells;
    subject.targetX = minX;
    subject.targetY = minY;
    subject.targetZ = minZ;
    subject.wx = minX;
    subject.wy = minY;
    subject.wz = minZ;
    if (!this.reducedMotion) {
      subject.pop = 1.09;
      subject.popVel = -2.2;
    }

    this.modified = true;
    this.audioHooks.onFuse?.(newCells.length, this.normScreenX(subject));
    return true;
  }

  /** Tap a compound piece to cleave a block off, or tap a single piece to cycle its architectural form */
  tapPiece(piece: IsoPiece, hitCell?: IsoCell): void {
    if (piece.kind === 'compound' && piece.cells.length > 1) {
      // Split off the tapped cell (or highest/outermost cell) and hop it cleanly to a free adjacent tile
      const targetCell = hitCell ?? piece.cells[piece.cells.length - 1];
      const remaining = piece.cells.filter(
        (c) => !(c.dx === targetCell.dx && c.dy === targetCell.dy && c.dz === targetCell.dz),
      );
      if (remaining.length === 0) return;

      const worldHitX = Math.round(piece.targetX) + targetCell.dx;
      const worldHitY = Math.round(piece.targetY) + targetCell.dy;
      const worldHitZ = Math.round(piece.targetZ) + targetCell.dz;

      // Re-normalize remaining compound cells
      let minX = Infinity;
      let minY = Infinity;
      let minZ = Infinity;
      const baseX = Math.round(piece.targetX);
      const baseY = Math.round(piece.targetY);
      const baseZ = Math.round(piece.targetZ);
      for (const c of remaining) {
        minX = Math.min(minX, baseX + c.dx);
        minY = Math.min(minY, baseY + c.dy);
        minZ = Math.min(minZ, baseZ + c.dz);
      }
      piece.cells = remaining.map((c) => ({
        dx: baseX + c.dx - minX,
        dy: baseY + c.dy - minY,
        dz: baseZ + c.dz - minZ,
      }));
      piece.targetX = minX;
      piece.targetY = minY;
      piece.targetZ = minZ;
      piece.wx = minX;
      piece.wy = minY;
      piece.wz = minZ;
      if (!this.reducedMotion) {
        piece.pop = 0.94;
        piece.popVel = 2.0;
      }

      // Find nearest non-adjacent free floor tile so the split block hops cleanly away instead of re-fusing
      const hopOffsets: Array<[number, number]> = [
        [2, 0],
        [0, 2],
        [-2, 0],
        [0, -2],
        [1, 1],
        [-1, 1],
        [1, -1],
        [-1, -1],
      ];
      let destX = worldHitX;
      let destY = worldHitY;
      for (const [ox, oy] of hopOffsets) {
        const cx = Math.max(-ISO_GRID_HALF, Math.min(ISO_GRID_HALF - 1, worldHitX + ox));
        const cy = Math.max(-ISO_GRID_HALF, Math.min(ISO_GRID_HALF - 1, worldHitY + oy));
        if (!this.isTileOccupied(cx, cy)) {
          destX = cx;
          destY = cy;
          break;
        }
      }

      const spawned: IsoPiece = {
        id: this.nextId++,
        kind: 'compound',
        wx: worldHitX,
        wy: worldHitY,
        wz: worldHitZ + (this.reducedMotion ? 0 : 0.65),
        targetX: destX,
        targetY: destY,
        targetZ: 0,
        vx: 0,
        vy: 0,
        vz: this.reducedMotion ? 0 : 2.2,
        cells: [{ dx: 0, dy: 0, dz: 0 }],
        rot: 0,
        pop: this.reducedMotion ? 1 : 0.88,
        popVel: this.reducedMotion ? 0 : 2.6,
        heldByPointer: null,
      };
      spawned.targetZ = this.computeLandingZ(spawned, destX, destY);
      this.pieces.push(spawned);
      this.settleGravity();
      this.modified = true;
      this.audioHooks.onSplit?.(this.normScreenX(spawned));
      this.wake(2.4);
      return;
    }

    // Single-cell piece: cycle architectural primitive (Cube -> Cylinder -> Wedge 0..3 -> Cube)
    if (piece.kind === 'compound') {
      piece.kind = 'cylinder';
    } else if (piece.kind === 'cylinder') {
      piece.kind = 'wedge';
      piece.rot = 0;
    } else if (piece.rot < 3) {
      piece.rot += 1;
    } else {
      piece.kind = 'compound';
      piece.rot = 0;
    }

    if (!this.reducedMotion) {
      piece.pop = 1.12;
      piece.popVel = -2.4;
    }
    this.modified = true;
    this.audioHooks.onTransform?.(this.normScreenX(piece));
    this.wake(1.6);
  }

  private isTileOccupied(gx: number, gy: number): boolean {
    for (const p of this.pieces) {
      const bx = Math.round(p.targetX);
      const by = Math.round(p.targetY);
      for (const c of p.cells) {
        if (bx + c.dx === gx && by + c.dy === gy) return true;
      }
    }
    return false;
  }

  /** Tap empty isometric floor tile to drop a crisp new cube onto the drafting grid */
  spawnAtTile(gx: number, gy: number): IsoPiece | null {
    if (this.totalCells() >= MAX_TOTAL_CELLS) return null;
    const cx = Math.max(-ISO_GRID_HALF, Math.min(ISO_GRID_HALF - 1, gx));
    const cy = Math.max(-ISO_GRID_HALF, Math.min(ISO_GRID_HALF - 1, gy));

    const fresh: IsoPiece = {
      id: this.nextId++,
      kind: 'compound',
      wx: cx,
      wy: cy,
      wz: this.reducedMotion ? 0 : 1.5,
      targetX: cx,
      targetY: cy,
      targetZ: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      cells: [{ dx: 0, dy: 0, dz: 0 }],
      rot: 0,
      pop: this.reducedMotion ? 1 : 0.72,
      popVel: this.reducedMotion ? 0 : 3.2,
      heldByPointer: null,
    };
    fresh.targetZ = this.computeLandingZ(fresh, cx, cy);
    if (this.reducedMotion) {
      fresh.wz = fresh.targetZ;
    }
    this.pieces.push(fresh);
    // If dropped next to an existing compound, let it fuse cleanly!
    this.tryFuseTouchingCompounds(fresh);
    this.modified = true;
    this.audioHooks.onSpawn?.(this.normScreenX(fresh));
    this.wake(2.2);
    return fresh;
  }

  /** Keyboard nudge along isometric axes */
  nudgePiece(piece: IsoPiece, dgx: number, dgy: number): void {
    const snap = this.clampPieceGrid(
      piece,
      Math.round(piece.targetX) + dgx,
      Math.round(piece.targetY) + dgy,
    );
    piece.targetX = snap.gx;
    piece.targetY = snap.gy;
    piece.targetZ = this.computeLandingZ(piece, snap.gx, snap.gy);
    if (piece.kind === 'compound') {
      this.tryFuseTouchingCompounds(piece);
    }
    this.settleGravity();
    this.modified = true;
    this.audioHooks.onDrop?.(piece.targetZ, this.normScreenX(piece));
    this.wake(2.0);
  }

  /** Ensure unsupported stacked pieces drop smoothly down to the floor or lower block */
  private settleGravity(): void {
    // Process bottom-up so towers settle cleanly in one pass
    const sorted = [...this.pieces].sort((a, b) => a.targetZ - b.targetZ);
    for (const p of sorted) {
      if (p.heldByPointer !== null) continue;
      let supportedZ = 0;
      const px = Math.round(p.targetX);
      const py = Math.round(p.targetY);
      for (const other of sorted) {
        if (other.id === p.id || other.targetZ > p.targetZ) continue;
        const ox = Math.round(other.targetX);
        const oy = Math.round(other.targetY);
        const oz = Math.round(other.targetZ);
        for (const pc of p.cells) {
          for (const oc of other.cells) {
            if (px + pc.dx === ox + oc.dx && py + pc.dy === oy + oc.dy) {
              const needed = oz + oc.dz + 1 - pc.dz;
              if (needed > supportedZ && needed <= p.targetZ) {
                supportedZ = needed;
              }
            }
          }
        }
      }
      if (supportedZ < p.targetZ) {
        p.targetZ = supportedZ;
      }
    }
  }

  step(rawDt: number): void {
    const dt = Math.max(0, Math.min(0.032, rawDt));
    if (dt === 0) return;

    this.awakeTimer = Math.max(0, this.awakeTimer - dt);

    for (const p of this.pieces) {
      if (this.reducedMotion) {
        if (p.heldByPointer === null) {
          p.wx = p.targetX;
          p.wy = p.targetY;
          p.wz = p.targetZ;
          p.vx = 0;
          p.vy = 0;
          p.vz = 0;
        }
        p.pop = 1;
        p.popVel = 0;
        continue;
      }

      // Elastic pop spring
      const popAcc = (1 - p.pop) * 210 - p.popVel * 16;
      p.popVel += popAcc * dt;
      p.pop = Math.max(0.6, Math.min(1.25, p.pop + p.popVel * dt));

      if (p.heldByPointer !== null) continue;

      // Crisp critically-damped glide onto isometric grid X/Y
      const kXY = 140;
      const dXY = 18;
      p.vx += ((p.targetX - p.wx) * kXY - p.vx * dXY) * dt;
      p.vy += ((p.targetY - p.wy) * kXY - p.vy * dXY) * dt;
      p.wx += p.vx * dt;
      p.wy += p.vy * dt;

      // Gravity drop with crisp architectural bounce on Z
      if (p.wz > p.targetZ + 0.001 || p.vz > 0.01) {
        p.vz -= 28 * dt;
        p.wz += p.vz * dt;
        if (p.wz <= p.targetZ) {
          p.wz = p.targetZ;
          if (Math.abs(p.vz) > 1.8) {
            p.vz = -p.vz * 0.24;
            p.pop = Math.min(p.pop, 0.96);
            p.popVel += 1.4;
          } else {
            p.vz = 0;
          }
        }
      } else {
        p.wz = p.targetZ;
        p.vz = 0;
      }
    }
  }
}

function pointInPoly(px: number, py: number, poly: ReadonlyArray<{ x: number; y: number }>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}
