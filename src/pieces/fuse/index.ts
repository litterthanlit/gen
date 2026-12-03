import type {
  PieceDefinition,
  PieceMountContext,
  PiecePreviewOptions,
} from '../../gallery/types.ts';
import {
  COS30,
  ISO_GRID_HALF,
  IsoPlayground,
  SIN30,
  cellKey,
  computeIsoViewport,
  isoToScreen,
  readFusePalette,
  screenToIso,
  type IsoCell,
  type IsoPiece,
  type IsoViewport,
} from './physics.ts';
import { FuseSound } from './sound.ts';

interface PointerSession {
  pointerId: number;
  piece: IsoPiece | null;
  hitCell: IsoCell | null;
  offsetIx: number;
  offsetIy: number;
  startX: number;
  startY: number;
  travel: number;
  downTime: number;
}

interface RgbColor {
  r: number;
  g: number;
  b: number;
}

function parseCssColor(value: string): RgbColor {
  const clean = value.trim();
  if (clean.startsWith('#')) {
    const hex = clean.slice(1);
    if (hex.length === 3) {
      return {
        r: parseInt(hex[0] + hex[0], 16),
        g: parseInt(hex[1] + hex[1], 16),
        b: parseInt(hex[2] + hex[2], 16),
      };
    }
    if (hex.length >= 6) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
      };
    }
  }
  const m = clean.match(/rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
  if (m) {
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
  }
  return { r: 20, g: 18, b: 16 };
}

function rgbaOf(c: RgbColor, alpha: number): string {
  return `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${alpha.toFixed(3)})`;
}

function tracePoly(ctx: CanvasRenderingContext2D, pts: ReadonlyArray<{ x: number; y: number }>): void {
  if (pts.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(pts[i].x, pts[i].y);
  }
  ctx.closePath();
}

function strokeSeg(
  ctx: CanvasRenderingContext2D,
  a: { x: number; y: number },
  b: { x: number; y: number },
): void {
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
}

/**
 * Draw one unit cell of a compound block with exact dissolved internal seams.
 * Every visible face fills with the canvas ground colour (true hidden-line removal),
 * and only exposed silhouette / crease edges are stroked in crisp monochrome ink.
 */
function drawCompoundCell(
  ctx: CanvasRenderingContext2D,
  vp: IsoViewport,
  x: number,
  y: number,
  z: number,
  dx: number,
  dy: number,
  dz: number,
  cellSet: ReadonlySet<string>,
  ground: string,
  ink: string,
  lineWidth: number,
  pop: number,
): void {
  const has = (ox: number, oy: number, oz: number) => cellSet.has(cellKey(ox, oy, oz));

  // Apply gentle pop scale around cell center when animating
  const s = pop;
  const cx = x + 0.5;
  const cy = y + 0.5;
  const cz = z + 0.5;
  const p = (lx: number, ly: number, lz: number) =>
    isoToScreen(vp, cx + (lx - 0.5) * s, cy + (ly - 0.5) * s, cz + (lz - 0.5) * s);

  const t00 = p(0, 0, 1); // top back
  const t10 = p(1, 0, 1); // top right
  const t11 = p(1, 1, 1); // top front
  const t01 = p(0, 1, 1); // top left
  const b10 = p(1, 0, 0); // bottom right
  const b11 = p(1, 1, 0); // bottom front
  const b01 = p(0, 1, 0); // bottom left

  const showTop = !has(dx, dy, dz + 1);
  const showRight = !has(dx + 1, dy, dz);
  const showLeft = !has(dx, dy + 1, dz);

  // Fill visible faces with canvas ground (+ subtle ground stroke to seal subpixel cracks)
  ctx.fillStyle = ground;
  ctx.strokeStyle = ground;
  ctx.lineWidth = 0.85;
  ctx.lineJoin = 'round';
  if (showLeft) {
    tracePoly(ctx, [t01, t11, b11, b01]);
    ctx.fill();
    ctx.stroke();
  }
  if (showRight) {
    tracePoly(ctx, [t10, t11, b11, b10]);
    ctx.fill();
    ctx.stroke();
  }
  if (showTop) {
    tracePoly(ctx, [t00, t10, t11, t01]);
    ctx.fill();
    ctx.stroke();
  }

  // Stroke only exposed outer boundaries and architectural creases (dissolving coplanar seams)
  ctx.strokeStyle = ink;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (showTop) {
    // Back-right (y-1), Front-right (x+1), Front-left (y+1), Back-left (x-1)
    if (!(has(dx, dy - 1, dz) && !has(dx, dy - 1, dz + 1))) strokeSeg(ctx, t00, t10);
    if (!(has(dx + 1, dy, dz) && !has(dx + 1, dy, dz + 1))) strokeSeg(ctx, t10, t11);
    if (!(has(dx, dy + 1, dz) && !has(dx, dy + 1, dz + 1))) strokeSeg(ctx, t11, t01);
    if (!(has(dx - 1, dy, dz) && !has(dx - 1, dy, dz + 1))) strokeSeg(ctx, t01, t00);
  }

  if (showRight) {
    if (!(has(dx, dy, dz + 1) && !has(dx + 1, dy, dz + 1))) strokeSeg(ctx, t10, t11);
    if (!(has(dx, dy, dz - 1) && !has(dx + 1, dy, dz - 1))) strokeSeg(ctx, b10, b11);
    if (!(has(dx, dy - 1, dz) && !has(dx + 1, dy - 1, dz))) strokeSeg(ctx, t10, b10);
    if (!(has(dx, dy + 1, dz) && !has(dx + 1, dy + 1, dz))) strokeSeg(ctx, t11, b11);
  }

  if (showLeft) {
    if (!(has(dx, dy, dz + 1) && !has(dx, dy + 1, dz + 1))) strokeSeg(ctx, t01, t11);
    if (!(has(dx, dy, dz - 1) && !has(dx, dy + 1, dz - 1))) strokeSeg(ctx, b01, b11);
    if (!(has(dx - 1, dy, dz) && !has(dx - 1, dy + 1, dz))) strokeSeg(ctx, t01, b01);
    if (!(has(dx + 1, dy, dz) && !has(dx + 1, dy + 1, dz))) strokeSeg(ctx, t11, b11);
  }
}

/** Crisp hidden-line monochrome isometric cylinder */
function drawCylinder(
  ctx: CanvasRenderingContext2D,
  vp: IsoViewport,
  x: number,
  y: number,
  z: number,
  ground: string,
  ink: string,
  lineWidth: number,
  pop: number,
): void {
  const topCenter = isoToScreen(vp, x + 0.5, y + 0.5, z + 0.5 + 0.5 * pop);
  const botCenter = isoToScreen(vp, x + 0.5, y + 0.5, z + 0.5 - 0.5 * pop);
  const rx = vp.unit * COS30 * 0.48 * pop;
  const ry = vp.unit * SIN30 * 0.48 * pop;

  // Mask body silhouette with ground paper colour
  ctx.fillStyle = ground;
  ctx.beginPath();
  ctx.ellipse(topCenter.x, topCenter.y, rx, ry, 0, Math.PI, Math.PI * 2);
  ctx.lineTo(botCenter.x + rx, botCenter.y);
  ctx.ellipse(botCenter.x, botCenter.y, rx, ry, 0, 0, Math.PI);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = ink;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Bottom front half-ellipse
  ctx.beginPath();
  ctx.ellipse(botCenter.x, botCenter.y, rx, ry, 0, 0, Math.PI);
  ctx.stroke();

  // Tangent vertical walls
  strokeSeg(ctx, { x: topCenter.x - rx, y: topCenter.y }, { x: botCenter.x - rx, y: botCenter.y });
  strokeSeg(ctx, { x: topCenter.x + rx, y: topCenter.y }, { x: botCenter.x + rx, y: botCenter.y });

  // Full top ellipse
  ctx.beginPath();
  ctx.ellipse(topCenter.x, topCenter.y, rx, ry, 0, 0, Math.PI * 2);
  ctx.stroke();
}

/** Crisp hidden-line monochrome isometric architectural wedge / ramp (4 orientations) */
function drawWedge(
  ctx: CanvasRenderingContext2D,
  vp: IsoViewport,
  x: number,
  y: number,
  z: number,
  rot: number,
  ground: string,
  ink: string,
  lineWidth: number,
  pop: number,
): void {
  const cx = x + 0.5;
  const cy = y + 0.5;
  const cz = z + 0.5;
  const pt = (lx: number, ly: number, lz: number) =>
    isoToScreen(vp, cx + (lx - 0.5) * pop, cy + (ly - 0.5) * pop, cz + (lz - 0.5) * pop);

  const b00 = pt(0, 0, 0);
  const b10 = pt(1, 0, 0);
  const b11 = pt(1, 1, 0);
  const b01 = pt(0, 1, 0);
  const t00 = pt(0, 0, 1);
  const t10 = pt(1, 0, 1);
  const t11 = pt(1, 1, 1);
  const t01 = pt(0, 1, 1);

  const drawFace = (pts: ReadonlyArray<{ x: number; y: number }>) => {
    ctx.fillStyle = ground;
    tracePoly(ctx, pts);
    ctx.fill();
    ctx.strokeStyle = ink;
    ctx.lineWidth = lineWidth;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();
  };

  const r = ((rot % 4) + 4) % 4;
  if (r === 0) {
    // High at x=0, slopes down toward +x (front-right)
    drawFace([t00, t01, b11, b10]); // slope face
    drawFace([t01, b11, b01]); // front-left triangle
  } else if (r === 1) {
    // High at y=0, slopes down toward +y (front-left)
    drawFace([t00, t10, b11, b01]); // slope face
    drawFace([t10, b11, b10]); // front-right triangle
  } else if (r === 2) {
    // High at x=1 (front-right wall), slopes down toward back-left
    drawFace([t10, t11, b11, b10]); // vertical front-right wall
    drawFace([t11, b11, b01]); // front-left triangle
    // Back slope rim visible at top
    drawFace([b00, b01, t11, t10]);
    drawFace([t10, t11, b11, b10]);
    drawFace([t11, b11, b01]);
  } else {
    // High at y=1 (front-left wall), slopes down toward back-right
    drawFace([b00, b10, t11, t01]);
    drawFace([t01, t11, b11, b01]);
    drawFace([t11, b11, b10]);
  }
}

/** Subtle architectural drafting floor grid (whisper-faint isometric diamonds + corner ticks) */
function drawFloorGrid(
  ctx: CanvasRenderingContext2D,
  vp: IsoViewport,
  inkRgb: RgbColor,
  hoveredCell: { gx: number; gy: number } | null,
): void {
  ctx.save();
  ctx.strokeStyle = rgbaOf(inkRgb, 0.085);
  ctx.lineWidth = 1;

  for (let i = -ISO_GRID_HALF; i <= ISO_GRID_HALF; i++) {
    const a1 = isoToScreen(vp, i, -ISO_GRID_HALF, 0);
    const b1 = isoToScreen(vp, i, ISO_GRID_HALF, 0);
    strokeSeg(ctx, a1, b1);

    const a2 = isoToScreen(vp, -ISO_GRID_HALF, i, 0);
    const b2 = isoToScreen(vp, ISO_GRID_HALF, i, 0);
    strokeSeg(ctx, a2, b2);
  }

  // Crisp subtle registration border around the drafting floor
  ctx.strokeStyle = rgbaOf(inkRgb, 0.18);
  const c0 = isoToScreen(vp, -ISO_GRID_HALF, -ISO_GRID_HALF, 0);
  const c1 = isoToScreen(vp, ISO_GRID_HALF, -ISO_GRID_HALF, 0);
  const c2 = isoToScreen(vp, ISO_GRID_HALF, ISO_GRID_HALF, 0);
  const c3 = isoToScreen(vp, -ISO_GRID_HALF, ISO_GRID_HALF, 0);
  tracePoly(ctx, [c0, c1, c2, c3]);
  ctx.stroke();

  // Whisper-quiet tile outline under pointer on empty floor
  if (hoveredCell) {
    const { gx, gy } = hoveredCell;
    const h0 = isoToScreen(vp, gx, gy, 0);
    const h1 = isoToScreen(vp, gx + 1, gy, 0);
    const h2 = isoToScreen(vp, gx + 1, gy + 1, 0);
    const h3 = isoToScreen(vp, gx, gy + 1, 0);
    ctx.strokeStyle = rgbaOf(inkRgb, 0.36);
    ctx.lineWidth = 1.25;
    tracePoly(ctx, [h0, h1, h2, h3]);
    ctx.stroke();
  }
  ctx.restore();
}

/** Dashed architectural footprint & vertical alignment drop-lines beneath a held/lifted piece */
function drawDragGuides(
  ctx: CanvasRenderingContext2D,
  vp: IsoViewport,
  piece: IsoPiece,
  inkRgb: RgbColor,
): void {
  ctx.save();
  ctx.strokeStyle = rgbaOf(inkRgb, 0.34);
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);

  const tx = piece.targetX;
  const ty = piece.targetY;
  const tz = piece.targetZ;

  // Draw landing target diamond footprints on the target plane
  for (const c of piece.cells) {
    if (c.dz !== 0) continue;
    const fx = tx + c.dx;
    const fy = ty + c.dy;
    const p0 = isoToScreen(vp, fx, fy, tz);
    const p1 = isoToScreen(vp, fx + 1, fy, tz);
    const p2 = isoToScreen(vp, fx + 1, fy + 1, tz);
    const p3 = isoToScreen(vp, fx, fy + 1, tz);
    tracePoly(ctx, [p0, p1, p2, p3]);
    ctx.stroke();

    // Subtle vertical alignment drop-line from lifted front corner down to landing plane
    const topFront = isoToScreen(vp, piece.wx + c.dx + 1, piece.wy + c.dy + 1, piece.wz);
    const botFront = isoToScreen(vp, piece.wx + c.dx + 1, piece.wy + c.dy + 1, tz);
    strokeSeg(ctx, topFront, botFront);
  }

  ctx.restore();
}

export const fusePiece: PieceDefinition = {
  id: 'fuse',
  title: 'Fuse',
  year: '2026',
  medium: 'Isometric outline playground',
  hint: 'Drag to move, stack & merge · tap to split or reshape · tap grid to add',
  theme: 'light',

  renderPreview(ctx: CanvasRenderingContext2D, options: PiecePreviewOptions): void {
    const { width, height, hoverX, hoverY, hoverAmount, time } = options;
    const palette = readFusePalette();
    const inkRgb = parseCssColor(palette.ink);

    ctx.fillStyle = palette.ground;
    ctx.fillRect(0, 0, width, height);

    const vp = computeIsoViewport(width, height, 0);
    vp.unit = Math.min(width / 10.2, height / 6.8);
    vp.height = vp.unit * 0.96;
    vp.originX = width * 0.5;
    vp.originY = height * 0.54;

    // Subtle mini isometric floor grid
    ctx.save();
    ctx.strokeStyle = rgbaOf(inkRgb, 0.085);
    ctx.lineWidth = 1;
    const half = 3;
    for (let i = -half; i <= half; i++) {
      strokeSeg(ctx, isoToScreen(vp, i, -half, 0), isoToScreen(vp, i, half, 0));
      strokeSeg(ctx, isoToScreen(vp, -half, i, 0), isoToScreen(vp, half, i, 0));
    }
    ctx.restore();

    const lift = hoverAmount * (0.28 + Math.sin(time * 2.4) * 0.06);
    const driftX = (hoverX - 0.5) * 0.35 * hoverAmount;
    const driftY = (hoverY - 0.5) * 0.35 * hoverAmount;

    const lCells: IsoCell[] = [
      { dx: 0, dy: 0, dz: 0 },
      { dx: 1, dy: 0, dz: 0 },
      { dx: 0, dy: 1, dz: 0 },
      { dx: 0, dy: 0, dz: 1 },
    ];
    const lSet = new Set(lCells.map((c) => cellKey(c.dx, c.dy, c.dz)));

    type DrawItem = { depth: number; draw: () => void };
    const items: DrawItem[] = [];

    for (const c of lCells) {
      const x = -2 + c.dx;
      const y = -1 + c.dy;
      const z = c.dz;
      items.push({
        depth: (x + y) * 1.001 + z,
        draw: () =>
          drawCompoundCell(ctx, vp, x, y, z, c.dx, c.dy, c.dz, lSet, palette.ground, palette.ink, 1.35, 1),
      });
    }

    const singleSet = new Set([cellKey(0, 0, 0)]);
    // Base + stacked cylinder
    items.push({
      depth: (1 + -1) * 1.001 + 0,
      draw: () =>
        drawCompoundCell(ctx, vp, 1, -1, 0, 0, 0, 0, singleSet, palette.ground, palette.ink, 1.35, 1),
    });
    items.push({
      depth: (1 + -1) * 1.001 + 1 + lift,
      draw: () =>
        drawCylinder(ctx, vp, 1 + driftX * 0.3, -1 + driftY * 0.3, 1 + lift, palette.ground, palette.ink, 1.35, 1),
    });

    // Wedge + loose cube
    items.push({
      depth: (1 + 1) * 1.001 + 0,
      draw: () => drawWedge(ctx, vp, 1, 1, 0, 0, palette.ground, palette.ink, 1.35, 1),
    });
    items.push({
      depth: (-1 + 1) * 1.001 + lift * 0.7,
      draw: () =>
        drawCompoundCell(
          ctx,
          vp,
          -1 - driftX * 0.4,
          1 - driftY * 0.4,
          lift * 0.7,
          0,
          0,
          0,
          singleSet,
          palette.ground,
          palette.ink,
          1.35,
          1,
        ),
    });

    items.sort((a, b) => a.depth - b.depth);
    for (const item of items) item.draw();
  },

  mount(context: PieceMountContext) {
    const { stage, getTopInset, announce, prefersReducedMotion } = context;

    const canvas = document.createElement('canvas');
    canvas.className = 'stage-canvas';
    canvas.id = 'fuse-canvas';
    canvas.setAttribute('aria-label', 'Fuse isometric black and white outline playground');

    const anchorLayer = document.createElement('div');
    anchorLayer.className = 'anchor-layer';

    stage.append(canvas, anchorLayer);

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D canvas context unavailable.');
    }

    const getBounds = () => stage.getBoundingClientRect();
    const getDpr = () => Math.min(2, Math.max(1, window.devicePixelRatio || 1));

    const initRect = getBounds();
    const initW = Math.max(320, initRect.width || window.innerWidth);
    const initH = Math.max(240, initRect.height || window.innerHeight);

    const playground = new IsoPlayground(initW, initH, getTopInset(), prefersReducedMotion());
    const sound = new FuseSound();
    sound.muted = prefersReducedMotion();
    playground.audioHooks = {
      onLift: (nx) => sound.playLift(nx),
      onDrop: (h, nx) => sound.playDrop(h, nx),
      onFuse: (count, nx) => sound.playFuse(count, nx),
      onSplit: (nx) => sound.playSplit(nx),
      onTransform: (nx) => sound.playTransform(nx),
      onSpawn: (nx) => sound.playSpawn(nx),
    };

    let inkRgb = parseCssColor(playground.palette.ink);
    function syncPalette(): void {
      inkRgb = parseCssColor(playground.palette.ink);
    }

    const sessions = new Map<number, PointerSession>();
    const handleButtons = new Map<number, HTMLButtonElement>();
    let dpr = getDpr();
    let rafId = 0;
    let running = false;
    let lastTime = performance.now();

    function syncCanvasSize(w: number, h: number): void {
      dpr = getDpr();
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
    }

    function draw(): void {
      if (!ctx) return;

      const vp = playground.getViewport();
      const { ground, ink } = playground.palette;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = ground;
      ctx.fillRect(0, 0, playground.width, playground.height);

      drawFloorGrid(ctx, vp, inkRgb, playground.hoveredCell);

      // Draw dashed landing guides beneath any currently dragged piece
      for (const p of playground.pieces) {
        if (p.heldByPointer !== null) {
          drawDragGuides(ctx, vp, p, inkRgb);
        }
      }

      // Flatten all sub-cells across all pieces for mathematically exact isometric painter's sort
      type DrawTask = { depth: number; held: boolean; run: () => void };
      const tasks: DrawTask[] = [];

      for (const p of playground.pieces) {
        const isHeld = p.heldByPointer !== null;
        const isHovered = playground.hoveredPieceId === p.id;
        const lw = isHeld ? 2.0 : isHovered ? 1.8 : 1.45;
        const cellSet =
          p.kind === 'compound'
            ? new Set(p.cells.map((c) => cellKey(c.dx, c.dy, c.dz)))
            : null;

        for (const c of p.cells) {
          const x = p.wx + c.dx;
          const y = p.wy + c.dy;
          const z = p.wz + c.dz;
          const depth = (x + y) * 1.001 + z;

          tasks.push({
            depth,
            held: isHeld,
            run: () => {
              if (p.kind === 'compound' && cellSet) {
                drawCompoundCell(ctx, vp, x, y, z, c.dx, c.dy, c.dz, cellSet, ground, ink, lw, p.pop);
              } else if (p.kind === 'cylinder') {
                drawCylinder(ctx, vp, x, y, z, ground, ink, lw, p.pop);
              } else {
                drawWedge(ctx, vp, x, y, z, p.rot, ground, ink, lw, p.pop);
              }
            },
          });
        }
      }

      // Draw grounded pieces in exact depth order, then held floating pieces cleanly sorted above
      tasks.sort((a, b) => {
        if (a.held !== b.held) return a.held ? 1 : -1;
        return a.depth - b.depth;
      });
      for (const t of tasks) t.run();
    }

    function syncHandles(): void {
      const vp = playground.getViewport();
      const activeIds = new Set<number>();

      for (let i = 0; i < playground.pieces.length; i++) {
        const p = playground.pieces[i];
        activeIds.add(p.id);

        let btn = handleButtons.get(p.id);
        if (!btn) {
          btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'anchor-handle';
          btn.dataset.pieceId = String(p.id);

          btn.addEventListener('keydown', (event: KeyboardEvent) => {
            sound.unlock();
            const target = playground.pieces.find((item) => item.id === p.id);
            if (!target) return;

            if (event.key === 'Enter' || event.code === 'Space') {
              event.preventDefault();
              playground.tapPiece(target);
              draw();
              syncHandles();
              ensureRunning();
              announce(target.cells.length > 1 ? 'Split block' : 'Changed form');
              return;
            }
            if (event.key === 'ArrowRight') {
              event.preventDefault();
              playground.nudgePiece(target, 1, 0);
              draw();
              syncHandles();
              ensureRunning();
            } else if (event.key === 'ArrowLeft') {
              event.preventDefault();
              playground.nudgePiece(target, -1, 0);
              draw();
              syncHandles();
              ensureRunning();
            } else if (event.key === 'ArrowDown') {
              event.preventDefault();
              playground.nudgePiece(target, 0, 1);
              draw();
              syncHandles();
              ensureRunning();
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              playground.nudgePiece(target, 0, -1);
              draw();
              syncHandles();
              ensureRunning();
            }
          });

          handleButtons.set(p.id, btn);
          anchorLayer.appendChild(btn);
        }

        const kindLabel =
          p.kind === 'compound'
            ? p.cells.length > 1
              ? `Merged structure (${p.cells.length} blocks)`
              : 'Cube'
            : p.kind === 'cylinder'
              ? 'Cylinder'
              : 'Wedge';
        const label = `${kindLabel} ${i + 1} of ${playground.pieces.length}`;
        if (btn.getAttribute('aria-label') !== label) {
          btn.setAttribute('aria-label', label);
        }

        const center = isoToScreen(vp, p.wx + 0.5, p.wy + 0.5, p.wz + 0.5);
        const size = Math.round(vp.unit * 1.4);
        btn.style.width = `${size}px`;
        btn.style.height = `${size}px`;
        btn.style.transform = `translate3d(${Math.round(center.x - size * 0.5)}px, ${Math.round(center.y - size * 0.5)}px, 0)`;
      }

      for (const [id, btn] of handleButtons.entries()) {
        if (!activeIds.has(id)) {
          btn.remove();
          handleButtons.delete(id);
        }
      }
    }

    function ensureRunning(): void {
      if (running) return;
      running = true;
      lastTime = performance.now();
      rafId = window.requestAnimationFrame(tick);
    }

    function tick(now: number): void {
      const dt = (now - lastTime) / 1000;
      lastTime = now;

      const reduced = prefersReducedMotion();
      playground.reducedMotion = reduced;
      sound.muted = reduced;

      playground.step(dt);
      draw();
      syncHandles();

      if (playground.isAwake() || sessions.size > 0) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        running = false;
      }
    }

    function updateHover(px: number, py: number): void {
      for (const s of sessions.values()) {
        if (s.piece) {
          canvas.dataset.cursor = 'grabbing';
          return;
        }
      }

      const prevPiece = playground.hoveredPieceId;
      const prevCell = playground.hoveredCell;

      const hit = playground.findPieceAt(px, py);
      if (hit) {
        playground.hoveredPieceId = hit.piece.id;
        playground.hoveredCell = null;
        canvas.dataset.cursor = 'grab';
      } else {
        playground.hoveredPieceId = null;
        const iso = screenToIso(playground.getViewport(), px, py, 0);
        const gx = Math.floor(iso.ix);
        const gy = Math.floor(iso.iy);
        if (gx >= -ISO_GRID_HALF && gx < ISO_GRID_HALF && gy >= -ISO_GRID_HALF && gy < ISO_GRID_HALF) {
          playground.hoveredCell = { gx, gy };
          canvas.dataset.cursor = 'pointer';
        } else {
          playground.hoveredCell = null;
          delete canvas.dataset.cursor;
        }
      }

      const cellChanged =
        prevCell?.gx !== playground.hoveredCell?.gx || prevCell?.gy !== playground.hoveredCell?.gy;
      if (prevPiece !== playground.hoveredPieceId || cellChanged) {
        draw();
      }
    }

    function onPointerDown(event: PointerEvent): void {
      if (event.button !== 0 && event.pointerType === 'mouse') return;

      sound.muted = prefersReducedMotion();
      sound.unlock();

      const bounds = getBounds();
      const px = event.clientX - bounds.left;
      const py = event.clientY - bounds.top;

      try {
        canvas.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic headless events may omit active pointer registration
      }

      const hit = playground.findPieceAt(px, py);
      const vp = playground.getViewport();

      const session: PointerSession = {
        pointerId: event.pointerId,
        piece: null,
        hitCell: null,
        offsetIx: 0,
        offsetIy: 0,
        startX: px,
        startY: py,
        travel: 0,
        downTime: performance.now(),
      };

      if (hit && hit.piece.heldByPointer === null) {
        const iso = screenToIso(vp, px, py, hit.piece.wz);
        playground.grabPiece(hit.piece, event.pointerId);
        session.piece = hit.piece;
        session.hitCell = hit.cell;
        session.offsetIx = hit.piece.wx - iso.ix;
        session.offsetIy = hit.piece.wy - iso.iy;
        playground.hoveredPieceId = hit.piece.id;
        playground.hoveredCell = null;
        canvas.dataset.cursor = 'grabbing';
      }

      sessions.set(event.pointerId, session);
      draw();
      ensureRunning();
    }

    function onPointerMove(event: PointerEvent): void {
      const bounds = getBounds();
      const px = event.clientX - bounds.left;
      const py = event.clientY - bounds.top;

      const session = sessions.get(event.pointerId);
      if (!session) {
        updateHover(px, py);
        return;
      }

      session.travel = Math.max(session.travel, Math.hypot(px - session.startX, py - session.startY));

      if (session.piece && session.travel >= 4) {
        const iso = screenToIso(playground.getViewport(), px, py, session.piece.targetZ);
        playground.dragPiece(session.piece, iso.ix + session.offsetIx, iso.iy + session.offsetIy);
        draw();
        ensureRunning();
      }
    }

    function finishPointer(event: PointerEvent, cancelled: boolean): void {
      const session = sessions.get(event.pointerId);
      if (!session) return;
      sessions.delete(event.pointerId);

      const bounds = getBounds();
      const px = event.clientX - bounds.left;
      const py = event.clientY - bounds.top;
      const isTap = !cancelled && session.travel < 7 && performance.now() - session.downTime < 300;

      if (session.piece) {
        if (isTap) {
          session.piece.heldByPointer = null;
          playground.tapPiece(session.piece, session.hitCell ?? undefined);
        } else {
          playground.releasePiece(session.piece);
        }
      } else if (isTap) {
        const iso = screenToIso(playground.getViewport(), session.startX, session.startY, 0);
        const gx = Math.floor(iso.ix);
        const gy = Math.floor(iso.iy);
        if (gx >= -ISO_GRID_HALF && gx < ISO_GRID_HALF && gy >= -ISO_GRID_HALF && gy < ISO_GRID_HALF) {
          playground.spawnAtTile(gx, gy);
        }
      }

      draw();
      syncHandles();
      ensureRunning();
      updateHover(px, py);
    }

    function onPointerLeave(): void {
      if (sessions.size > 0) return;
      if (playground.hoveredPieceId !== null || playground.hoveredCell !== null) {
        playground.hoveredPieceId = null;
        playground.hoveredCell = null;
        delete canvas.dataset.cursor;
        draw();
      }
    }

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', (e) => finishPointer(e, false));
    canvas.addEventListener('pointercancel', (e) => finishPointer(e, true));
    canvas.addEventListener('pointerleave', onPointerLeave);

    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = Math.max(1, Math.round(entry.contentRect.width));
      const h = Math.max(1, Math.round(entry.contentRect.height));
      syncCanvasSize(w, h);
      playground.resize(w, h, getTopInset());
      draw();
      syncHandles();
      ensureRunning();
    });
    resizeObserver.observe(stage);

    syncCanvasSize(initW, initH);
    draw();
    syncHandles();
    ensureRunning();

    return {
      reset() {
        sessions.clear();
        delete canvas.dataset.cursor;
        playground.reducedMotion = prefersReducedMotion();
        sound.muted = playground.reducedMotion;
        playground.reset();
        syncPalette();
        draw();
        syncHandles();
        ensureRunning();
      },

      onThemeChange() {
        playground.refreshPalette();
        syncPalette();
        draw();
      },

      destroy() {
        window.cancelAnimationFrame(rafId);
        resizeObserver.disconnect();
        sound.destroy();
        canvas.remove();
        anchorLayer.remove();
      },
    };
  },
};
