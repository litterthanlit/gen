import type {
  PieceDefinition,
  PieceMountContext,
  PiecePreviewOptions,
} from '../../gallery/types.ts';
import {
  COS30,
  IsoArchField,
  MODULE_HEIGHT,
  SIN30,
  computeIsoViewport,
  isoToScreen,
  readFusePalette,
  type IsoViewport,
  type ModuleKind,
} from './physics.ts';
import { FuseSound } from './sound.ts';

interface PointerSession {
  pointerId: number;
  carveMode: boolean;
  startX: number;
  startY: number;
  cells: Array<{ gx: number; gy: number }>;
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

function buildPaperGrain(
  ctx: CanvasRenderingContext2D,
  inkRgb: RgbColor,
  groundRgb: RgbColor,
): CanvasPattern | null {
  const size = 96;
  const tile = document.createElement('canvas');
  tile.width = size;
  tile.height = size;
  const tctx = tile.getContext('2d');
  if (!tctx) return null;

  const img = tctx.createImageData(size, size);
  const data = img.data;
  let s = 0x7f4a7c15;
  for (let i = 0; i < data.length; i += 4) {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const v = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    const c = v > 0.5 ? inkRgb : groundRgb;
    data[i] = Math.round(c.r);
    data[i + 1] = Math.round(c.g);
    data[i + 2] = Math.round(c.b);
    data[i + 3] = Math.round(Math.abs(v - 0.5) * 14);
  }
  tctx.putImageData(img, 0, 0);
  return ctx.createPattern(tile, 'repeat');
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

function strokeEdge(
  ctx: CanvasRenderingContext2D,
  a: { x: number; y: number },
  b: { x: number; y: number },
  width: number,
): void {
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
}

/**
 * Architectural Monograph Ink — dissolved-seam rectilinear volume.
 * Double-weight outer/inner lines + whisper-fine vertical pen-hatching on shaded right face.
 */
function drawMonographBox(
  ctx: CanvasRenderingContext2D,
  vp: IsoViewport,
  x: number,
  y: number,
  z0: number,
  height: number,
  squash: number,
  gx: number,
  gy: number,
  level: number,
  hasBox: (x: number, y: number, lv: number) => boolean,
  ground: string,
  ink: string,
  hatchColor: string,
  outerW: number,
  innerW: number,
): void {
  const showTop = !hasBox(gx, gy, level + 1);
  const showRight = !hasBox(gx + 1, gy, level);
  const showLeft = !hasBox(gx, gy + 1, level);

  // Subtle volume-preserving squash-and-stretch during drop bounce
  const invSq = Math.abs(squash - 1) > 0.004 ? 1 / Math.sqrt(squash) : 1;
  const h = height * squash;
  const x0 = x + (1 - invSq) * 0.5;
  const x1 = x + 1 - (1 - invSq) * 0.5;
  const y0 = y + (1 - invSq) * 0.5;
  const y1 = y + 1 - (1 - invSq) * 0.5;
  const z1 = z0 + h;

  const t00 = isoToScreen(vp, x0, y0, z1);
  const t10 = isoToScreen(vp, x1, y0, z1);
  const t11 = isoToScreen(vp, x1, y1, z1);
  const t01 = isoToScreen(vp, x0, y1, z1);
  const b10 = isoToScreen(vp, x1, y0, z0);
  const b11 = isoToScreen(vp, x1, y1, z0);
  const b01 = isoToScreen(vp, x0, y1, z0);

  // Opaque paper mask with subtle ground stroke to seal subpixel cracks between merged faces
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

  // Whisper-fine vertical architectural pen-hatching on shaded front-right (+x) face
  if (showRight) {
    ctx.save();
    tracePoly(ctx, [t10, t11, b11, b10]);
    ctx.clip();
    ctx.strokeStyle = hatchColor;
    ctx.lineWidth = 0.8;
    const hatchLines = 5;
    for (let s = 1; s < hatchLines; s++) {
      const f = s / hatchLines;
      ctx.beginPath();
      ctx.moveTo(t10.x + (t11.x - t10.x) * f, t10.y + (t11.y - t10.y) * f);
      ctx.lineTo(b10.x + (b11.x - b10.x) * f, b10.y + (b11.y - b10.y) * f);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Double-weight ink edges (bold outer silhouettes, fine internal creases; dissolved coplanar seams)
  ctx.strokeStyle = ink;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (showTop) {
    if (!(hasBox(gx, gy - 1, level) && !hasBox(gx, gy - 1, level + 1))) {
      strokeEdge(ctx, t00, t10, outerW);
    }
    if (!(hasBox(gx - 1, gy, level) && !hasBox(gx - 1, gy, level + 1))) {
      strokeEdge(ctx, t01, t00, outerW);
    }
    if (!(hasBox(gx + 1, gy, level) && !hasBox(gx + 1, gy, level + 1))) {
      strokeEdge(ctx, t10, t11, innerW);
    }
    if (!(hasBox(gx, gy + 1, level) && !hasBox(gx, gy + 1, level + 1))) {
      strokeEdge(ctx, t11, t01, innerW);
    }
  }

  if (showRight) {
    if (!(hasBox(gx, gy, level + 1) && !hasBox(gx + 1, gy, level + 1))) {
      strokeEdge(ctx, t10, t11, innerW);
    }
    if (!(hasBox(gx, gy, level - 1) && !hasBox(gx + 1, gy, level - 1))) {
      strokeEdge(ctx, b10, b11, outerW);
    }
    if (!(hasBox(gx, gy - 1, level) && !hasBox(gx + 1, gy - 1, level))) {
      strokeEdge(ctx, t10, b10, outerW);
    }
    if (!(hasBox(gx, gy + 1, level) && !hasBox(gx + 1, gy + 1, level))) {
      strokeEdge(ctx, t11, b11, innerW);
    }
  }

  if (showLeft) {
    if (!(hasBox(gx, gy, level + 1) && !hasBox(gx, gy + 1, level + 1))) {
      strokeEdge(ctx, t01, t11, innerW);
    }
    if (!(hasBox(gx, gy, level - 1) && !hasBox(gx, gy + 1, level - 1))) {
      strokeEdge(ctx, b01, b11, outerW);
    }
    if (!(hasBox(gx - 1, gy, level) && !hasBox(gx - 1, gy + 1, level))) {
      strokeEdge(ctx, t01, b01, outerW);
    }
    if (!(hasBox(gx + 1, gy, level) && !hasBox(gx + 1, gy + 1, level))) {
      strokeEdge(ctx, t11, b11, innerW);
    }
  }
}

/** Architectural Monograph cylindrical column with subtle right-side shade pen lines */
function drawMonographColumn(
  ctx: CanvasRenderingContext2D,
  vp: IsoViewport,
  x: number,
  y: number,
  z0: number,
  height: number,
  squash: number,
  ground: string,
  ink: string,
  hatchColor: string,
  outerW: number,
  innerW: number,
): void {
  const invSq = Math.abs(squash - 1) > 0.004 ? 1 / Math.sqrt(squash) : 1;
  const top = isoToScreen(vp, x + 0.5, y + 0.5, z0 + height * squash);
  const bot = isoToScreen(vp, x + 0.5, y + 0.5, z0);
  const rx = vp.unit * COS30 * 0.44 * invSq;
  const ry = vp.unit * SIN30 * 0.44 * invSq;

  // Paper mask
  ctx.fillStyle = ground;
  ctx.beginPath();
  ctx.ellipse(top.x, top.y, rx, ry, 0, Math.PI, Math.PI * 2);
  ctx.lineTo(bot.x + rx, bot.y);
  ctx.ellipse(bot.x, bot.y, rx, ry, 0, 0, Math.PI);
  ctx.closePath();
  ctx.fill();

  // Whisper-fine architectural shading flutes on right side of cylinder shaft
  ctx.save();
  ctx.strokeStyle = hatchColor;
  ctx.lineWidth = 0.8;
  for (const frac of [0.35, 0.58, 0.78]) {
    const ox = rx * frac;
    const dy = Math.sqrt(Math.max(0, 1 - frac * frac)) * ry;
    ctx.beginPath();
    ctx.moveTo(top.x + ox, top.y + dy);
    ctx.lineTo(bot.x + ox, bot.y + dy);
    ctx.stroke();
  }
  ctx.restore();

  ctx.strokeStyle = ink;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Crisp outer silhouette
  ctx.lineWidth = outerW;
  ctx.beginPath();
  ctx.ellipse(bot.x, bot.y, rx, ry, 0, 0, Math.PI);
  ctx.stroke();

  strokeEdge(ctx, { x: top.x - rx, y: top.y }, { x: bot.x - rx, y: bot.y }, outerW);
  strokeEdge(ctx, { x: top.x + rx, y: top.y }, { x: bot.x + rx, y: bot.y }, outerW);

  // Crisp top rim
  ctx.lineWidth = innerW + 0.35;
  ctx.beginPath();
  ctx.ellipse(top.x, top.y, rx, ry, 0, 0, Math.PI * 2);
  ctx.stroke();
}

/** Crisp dashed ghost preview while dragging out a multi-tile architectural wing */
function drawDragWingPreview(
  ctx: CanvasRenderingContext2D,
  vp: IsoViewport,
  field: IsoArchField,
  cells: ReadonlyArray<{ gx: number; gy: number }>,
  inkRgb: RgbColor,
): void {
  if (cells.length === 0) return;
  const half = field.gridSize * 0.5;
  const cellSet = new Set(cells.map((c) => `${c.gx},${c.gy}`));

  let minLen = 4;
  for (const c of cells) {
    const t = field.tiles[c.gx]?.[c.gy];
    if (!t) continue;
    const eff =
      t.modules.length > 0 && t.modules[t.modules.length - 1] === 'cylinder'
        ? t.modules.length - 1
        : t.modules.length;
    if (eff < minLen) minLen = eff;
  }
  const previewLevel = Math.min(3, minLen + 1);

  ctx.save();
  ctx.strokeStyle = rgbaOf(inkRgb, 0.52);
  ctx.lineWidth = 1.25;
  ctx.setLineDash([4, 3]);
  ctx.lineCap = 'round';

  for (const { gx, gy } of cells) {
    const t = field.tiles[gx]?.[gy];
    if (!t) continue;
    const x = gx - half;
    const y = gy - half;
    const z1 = t.floorZ + previewLevel * MODULE_HEIGHT + 0.14;
    const t00 = isoToScreen(vp, x, y, z1);
    const t10 = isoToScreen(vp, x + 1, y, z1);
    const t11 = isoToScreen(vp, x + 1, y + 1, z1);
    const t01 = isoToScreen(vp, x, y + 1, z1);

    if (!cellSet.has(`${gx},${gy - 1}`)) strokeEdge(ctx, t00, t10, 1.25);
    if (!cellSet.has(`${gx + 1},${gy}`)) strokeEdge(ctx, t10, t11, 1.25);
    if (!cellSet.has(`${gx},${gy + 1}`)) strokeEdge(ctx, t11, t01, 1.25);
    if (!cellSet.has(`${gx - 1},${gy}`)) strokeEdge(ctx, t01, t00, 1.25);
  }
  ctx.restore();
}

export const fusePiece: PieceDefinition = {
  id: 'fuse',
  title: 'Fuse',
  year: '2026',
  medium: 'Isometric architectural playground',
  hint: 'Brush to ripple · drag to build wings · tap to stack',
  theme: 'light',

  renderPreview(ctx: CanvasRenderingContext2D, options: PiecePreviewOptions): void {
    const { width, height, hoverX, hoverY, hoverAmount, time } = options;
    const palette = readFusePalette();
    const inkRgb = parseCssColor(palette.ink);
    const hatchCol = rgbaOf(inkRgb, 0.14);
    const gridCol = rgbaOf(inkRgb, 0.09);

    ctx.fillStyle = palette.ground;
    ctx.fillRect(0, 0, width, height);

    const N = 6;
    const half = N * 0.5;
    const vp = computeIsoViewport(width, height, 0, N);
    vp.unit = Math.min(width / (N * 1.92), height / (N * 1.48));
    vp.height = vp.unit * 0.9;
    vp.originX = width * 0.5;
    vp.originY = height * 0.62;

    const previewStacks: ModuleKind[][][] = Array.from({ length: N }, () =>
      Array.from({ length: N }, () => []),
    );
    previewStacks[1][1] = ['box', 'box', 'box'];
    previewStacks[2][1] = ['box', 'box'];
    previewStacks[1][2] = ['box', 'box'];
    previewStacks[3][1] = ['box'];
    previewStacks[4][2] = ['box', 'cylinder'];
    previewStacks[3][4] = ['box'];
    previewStacks[4][4] = ['box', 'box'];

    const hasBox = (gx: number, gy: number, lv: number) => {
      if (gx < 0 || gx >= N || gy < 0 || gy >= N) return false;
      const m = previewStacks[gx][gy];
      return lv >= 0 && lv < m.length && m[lv] === 'box';
    };

    const hx = hoverX * N;
    const hy = hoverY * N;
    const floorOffset = (i: number, j: number) => {
      if (hoverAmount <= 0.001) return 0;
      const d = Math.hypot(i + 0.5 - hx, j + 0.5 - hy);
      return Math.exp(-d * d * 0.45) * Math.cos(d * 2.2 - time * 4.5) * 0.2 * hoverAmount;
    };

    // Elastic drafting grid
    for (let sum = 0; sum <= (N - 1) * 2; sum++) {
      for (let i = 0; i < N; i++) {
        const j = sum - i;
        if (j < 0 || j >= N) continue;
        const x = i - half;
        const y = j - half;
        const fz = floorOffset(i, j);
        ctx.strokeStyle = gridCol;
        ctx.lineWidth = 0.9;
        tracePoly(ctx, [
          isoToScreen(vp, x, y, fz),
          isoToScreen(vp, x + 1, y, fz),
          isoToScreen(vp, x + 1, y + 1, fz),
          isoToScreen(vp, x, y + 1, fz),
        ]);
        ctx.stroke();
      }
    }

    // Painter-sorted modernist structures
    for (let sum = 0; sum <= (N - 1) * 2; sum++) {
      for (let i = 0; i < N; i++) {
        const j = sum - i;
        if (j < 0 || j >= N) continue;
        const mods = previewStacks[i][j];
        const x = i - half;
        const y = j - half;
        const fz = floorOffset(i, j);
        for (let lv = 0; lv < mods.length; lv++) {
          const z0 = fz + lv * MODULE_HEIGHT;
          if (mods[lv] === 'cylinder') {
            drawMonographColumn(
              ctx,
              vp,
              x,
              y,
              z0,
              MODULE_HEIGHT,
              1,
              palette.ground,
              palette.ink,
              hatchCol,
              1.65,
              0.9,
            );
          } else {
            drawMonographBox(
              ctx,
              vp,
              x,
              y,
              z0,
              MODULE_HEIGHT,
              1,
              i,
              j,
              lv,
              hasBox,
              palette.ground,
              palette.ink,
              hatchCol,
              1.65,
              0.9,
            );
          }
        }
      }
    }
  },

  mount(context: PieceMountContext) {
    const { stage, getTopInset, announce, prefersReducedMotion } = context;

    const canvas = document.createElement('canvas');
    canvas.className = 'stage-canvas';
    canvas.id = 'fuse-canvas';
    canvas.setAttribute('aria-label', 'Fuse monochrome isometric architectural playground');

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

    const field = new IsoArchField(initW, initH, getTopInset(), prefersReducedMotion());
    const sound = new FuseSound();
    sound.muted = prefersReducedMotion();
    field.audioHooks = {
      onRipple: (nx, ny) => sound.playRipple(nx, ny),
      onBuild: (lvl, nx) => sound.playBuild(lvl, nx),
      onExtrude: (cnt, nx) => sound.playExtrude(cnt, nx),
      onCrown: (nx) => sound.playCrown(nx),
      onCarve: (nx) => sound.playCarve(nx),
    };

    let inkRgb = parseCssColor(field.palette.ink);
    let groundRgb = parseCssColor(field.palette.ground);
    let grainPattern: CanvasPattern | null = null;

    function syncPalette(): void {
      inkRgb = parseCssColor(field.palette.ink);
      groundRgb = parseCssColor(field.palette.ground);
      if (ctx) {
        grainPattern = buildPaperGrain(ctx, inkRgb, groundRgb);
      }
    }
    syncPalette();

    // Single roving keyboard tile cursor button (clean single tab stop for the entire grid!)
    const focusHandle = document.createElement('button');
    focusHandle.type = 'button';
    focusHandle.className = 'anchor-handle';
    focusHandle.id = 'fuse-grid-cursor';
    focusHandle.addEventListener('keydown', (event: KeyboardEvent) => {
      sound.unlock();
      const { gx, gy } = field.focusedTile;
      const maxIdx = field.gridSize - 1;

      if (event.key === 'ArrowRight') {
        event.preventDefault();
        field.focusedTile.gx = Math.min(maxIdx, gx + 1);
        field.brushTile(field.focusedTile.gx, field.focusedTile.gy);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        field.focusedTile.gx = Math.max(0, gx - 1);
        field.brushTile(field.focusedTile.gx, field.focusedTile.gy);
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        field.focusedTile.gy = Math.min(maxIdx, gy + 1);
        field.brushTile(field.focusedTile.gx, field.focusedTile.gy);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        field.focusedTile.gy = Math.max(0, gy - 1);
        field.brushTile(field.focusedTile.gx, field.focusedTile.gy);
      } else if (event.key === 'Enter' || event.code === 'Space') {
        event.preventDefault();
        field.tapTile(gx, gy);
        announce(`Updated tile ${gx + 1}, ${gy + 1}`);
      } else if (event.key === 'Backspace' || event.key === 'Delete') {
        event.preventDefault();
        field.carveTile(gx, gy);
        announce(`Carved tile ${gx + 1}, ${gy + 1}`);
      } else {
        return;
      }

      syncFocusHandle();
      draw();
      ensureRunning();
    });
    anchorLayer.appendChild(focusHandle);

    const sessions = new Map<number, PointerSession>();
    let dpr = getDpr();
    let rafId = 0;
    let running = false;
    let lastTime = performance.now();

    function syncCanvasSize(w: number, h: number): void {
      dpr = getDpr();
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
    }

    function syncFocusHandle(): void {
      const vp = field.getViewport();
      const half = field.gridSize * 0.5;
      const { gx, gy } = field.focusedTile;
      const t = field.tiles[gx]?.[gy];
      const topZ = t ? t.floorZ + t.modules.length * MODULE_HEIGHT : 0;
      const pt = isoToScreen(vp, gx - half + 0.5, gy - half + 0.5, topZ);
      const size = Math.round(vp.unit * 1.15);
      focusHandle.style.width = `${size}px`;
      focusHandle.style.height = `${size}px`;
      focusHandle.style.transform = `translate3d(${Math.round(pt.x - size * 0.5)}px, ${Math.round(pt.y - size * 0.5)}px, 0)`;
      focusHandle.setAttribute(
        'aria-label',
        `Grid tile ${gx + 1}, ${gy + 1}, ${t?.modules.length ?? 0} stories. Arrow keys move, Space builds, Backspace carves.`,
      );
    }

    function draw(): void {
      if (!ctx) return;

      const vp = field.getViewport();
      const { ground, ink } = field.palette;
      const hatchCol = rgbaOf(inkRgb, 0.145);
      const gridCol = rgbaOf(inkRgb, 0.09);
      const gridBorderCol = rgbaOf(inkRgb, 0.22);
      const N = field.gridSize;
      const half = N * 0.5;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = ground;
      ctx.fillRect(0, 0, field.width, field.height);

      if (grainPattern) {
        ctx.fillStyle = grainPattern;
        ctx.fillRect(0, 0, field.width, field.height);
      }

      // Collect currently dragged cells for crisp selection highlight
      const draggedSet = new Set<string>();
      let activeDragCells: Array<{ gx: number; gy: number }> | null = null;
      for (const s of sessions.values()) {
        if (!s.carveMode && s.cells.length > 0) {
          activeDragCells = s.cells;
          for (const c of s.cells) draggedSet.add(`${c.gx},${c.gy}`);
        }
      }

      // 1. Elastic isometric drafting floor tiles
      for (let sum = 0; sum <= (N - 1) * 2; sum++) {
        for (let i = 0; i < N; i++) {
          const j = sum - i;
          if (j < 0 || j >= N) continue;
          const t = field.tiles[i][j];
          const x = i - half;
          const y = j - half;
          const z = t.floorZ;

          const p0 = isoToScreen(vp, x, y, z);
          const p1 = isoToScreen(vp, x + 1, y, z);
          const p2 = isoToScreen(vp, x + 1, y + 1, z);
          const p3 = isoToScreen(vp, x, y + 1, z);

          const isSelected = draggedSet.has(`${i},${j}`);
          const isHovered = field.hoveredTile?.gx === i && field.hoveredTile?.gy === j;

          ctx.strokeStyle = isSelected
            ? ink
            : isHovered
              ? rgbaOf(inkRgb, 0.42)
              : gridCol;
          ctx.lineWidth = isSelected ? 1.35 : isHovered ? 1.15 : 0.9;
          tracePoly(ctx, [p0, p1, p2, p3]);
          ctx.stroke();

          // Subtle registration corner tick on outer perimeter
          if (i === N - 1 || j === N - 1) {
            ctx.strokeStyle = gridBorderCol;
            ctx.lineWidth = 1;
            if (i === N - 1) strokeEdge(ctx, p1, p2, 1);
            if (j === N - 1) strokeEdge(ctx, p3, p2, 1);
          }
        }
      }

      // 2. Painter-sorted modernist architectural stacks with dissolved seams
      const hasBox = (gx: number, gy: number, lv: number) => field.hasBoxAt(gx, gy, lv);

      for (let sum = 0; sum <= (N - 1) * 2; sum++) {
        for (let i = 0; i < N; i++) {
          const j = sum - i;
          if (j < 0 || j >= N) continue;
          const t = field.tiles[i][j];
          const len = t.modules.length;
          if (len === 0) continue;

          const x = i - half;
          const y = j - half;
          const isHovered = field.hoveredTile?.gx === i && field.hoveredTile?.gy === j;
          const outerW = isHovered ? 2.1 : 1.85;
          const innerW = 0.95;

          for (let lv = 0; lv < len; lv++) {
            const isTop = lv === len - 1;
            const z0 = t.floorZ + lv * MODULE_HEIGHT + (isTop ? t.dropZ : 0);
            const sq = isTop ? t.squash : 1;

            if (t.modules[lv] === 'cylinder') {
              drawMonographColumn(
                ctx,
                vp,
                x,
                y,
                z0,
                MODULE_HEIGHT,
                sq,
                ground,
                ink,
                hatchCol,
                outerW,
                innerW,
              );
            } else {
              drawMonographBox(
                ctx,
                vp,
                x,
                y,
                z0,
                MODULE_HEIGHT,
                sq,
                i,
                j,
                lv,
                hasBox,
                ground,
                ink,
                hatchCol,
                outerW,
                innerW,
              );
            }
          }
        }
      }

      // 3. Live dashed elevation preview when dragging out a multi-tile wing
      if (activeDragCells && activeDragCells.length > 1) {
        drawDragWingPreview(ctx, vp, field, activeDragCells, inkRgb);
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
      field.reducedMotion = reduced;
      sound.muted = reduced;

      field.step(dt);
      draw();
      syncFocusHandle();

      if (field.isAwake() || sessions.size > 0) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        running = false;
      }
    }

    function onContextMenu(event: MouseEvent): void {
      event.preventDefault();
    }

    function onPointerDown(event: PointerEvent): void {
      const isRightClick = event.button === 2;
      if (event.button !== 0 && !isRightClick && event.pointerType === 'mouse') return;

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

      const hit = field.hitTestTile(px, py);
      const carveMode = isRightClick || event.altKey || event.shiftKey;

      if (carveMode && hit) {
        field.carveTile(hit.gx, hit.gy);
        field.hoveredTile = hit;
        draw();
        ensureRunning();
        return;
      }

      const session: PointerSession = {
        pointerId: event.pointerId,
        carveMode,
        startX: px,
        startY: py,
        cells: hit ? [hit] : [],
        downTime: performance.now(),
      };
      if (hit) {
        field.hoveredTile = hit;
        field.focusedTile = { ...hit };
        field.brushTile(hit.gx, hit.gy);
      }

      sessions.set(event.pointerId, session);
      draw();
      ensureRunning();
    }

    function onPointerMove(event: PointerEvent): void {
      const bounds = getBounds();
      const px = event.clientX - bounds.left;
      const py = event.clientY - bounds.top;

      const hit = field.hitTestTile(px, py);
      const prevHover = field.hoveredTile;
      field.hoveredTile = hit;

      const session = sessions.get(event.pointerId);
      if (!session) {
        if (hit) {
          canvas.dataset.cursor = 'pointer';
          if (prevHover?.gx !== hit.gx || prevHover?.gy !== hit.gy) {
            field.brushTile(hit.gx, hit.gy);
            ensureRunning();
          }
        } else {
          delete canvas.dataset.cursor;
        }
        if (prevHover?.gx !== hit?.gx || prevHover?.gy !== hit?.gy) {
          draw();
        }
        return;
      }

      if (hit && !session.carveMode) {
        const exists = session.cells.some((c) => c.gx === hit.gx && c.gy === hit.gy);
        if (!exists && session.cells.length < 14) {
          session.cells.push(hit);
          field.brushTile(hit.gx, hit.gy);
          draw();
          ensureRunning();
        }
      }
    }

    function finishPointer(event: PointerEvent, cancelled: boolean): void {
      const session = sessions.get(event.pointerId);
      if (!session) return;
      sessions.delete(event.pointerId);

      if (!cancelled && !session.carveMode && session.cells.length > 0) {
        if (session.cells.length === 1) {
          field.tapTile(session.cells[0].gx, session.cells[0].gy);
        } else {
          field.extrudeWing(session.cells);
        }
      }

      draw();
      syncFocusHandle();
      ensureRunning();
    }

    function onPointerLeave(): void {
      if (sessions.size > 0) return;
      if (field.hoveredTile !== null) {
        field.hoveredTile = null;
        delete canvas.dataset.cursor;
        draw();
      }
    }

    canvas.addEventListener('contextmenu', onContextMenu);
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
      field.resize(w, h, getTopInset());
      draw();
      syncFocusHandle();
      ensureRunning();
    });
    resizeObserver.observe(stage);

    syncCanvasSize(initW, initH);
    draw();
    syncFocusHandle();
    ensureRunning();

    return {
      reset() {
        sessions.clear();
        delete canvas.dataset.cursor;
        field.reducedMotion = prefersReducedMotion();
        sound.muted = field.reducedMotion;
        field.reset();
        syncPalette();
        draw();
        syncFocusHandle();
        ensureRunning();
      },

      onThemeChange() {
        field.refreshPalette();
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
