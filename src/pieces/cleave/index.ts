import type {
  PieceDefinition,
  PieceMountContext,
  PiecePreviewOptions,
} from '../../gallery/types.ts';
import { CleavePhysics, readCleavePalette, type CleaveBlock } from './physics.ts';
import { CleaveSound } from './sound.ts';

interface PointerSession {
  pointerId: number;
  block: CleaveBlock | null;
  offsetX: number;
  offsetY: number;
  lastX: number;
  lastY: number;
  vx: number;
  vy: number;
  travel: number;
  lastMoveTime: number;
  samples: Array<{ x: number; y: number; t: number }>;
}

interface RgbColor {
  r: number;
  g: number;
  b: number;
}

interface ParsedMood {
  c0: RgbColor;
  c1: RgbColor;
  c2: RgbColor;
  c3: RgbColor;
}

function parseCssColor(value: string): RgbColor {
  const trimmed = value.trim();
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);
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
  const match = trimmed.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  if (match) {
    return {
      r: Number(match[1]),
      g: Number(match[2]),
      b: Number(match[3]),
    };
  }
  return { r: 247, g: 248, b: 252 };
}

function mixRgbObj(a: RgbColor, b: RgbColor, t: number): RgbColor {
  const k = Math.max(0, Math.min(1, t));
  return {
    r: a.r + (b.r - a.r) * k,
    g: a.g + (b.g - a.g) * k,
    b: a.b + (b.b - a.b) * k,
  };
}

function rgbaOf(color: RgbColor, alpha: number): string {
  return `rgba(${Math.round(color.r)}, ${Math.round(color.g)}, ${Math.round(color.b)}, ${alpha.toFixed(3)})`;
}

function easeInOutQuad(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

/** Subtle frosted architectural micro-grain (cached 96x96 tile, zero hex literals) */
function buildGrainPattern(
  ctx: CanvasRenderingContext2D,
  rimRgb: RgbColor,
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
  let s = 0x9e3779b9;
  for (let i = 0; i < data.length; i += 4) {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const v = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    const c = v > 0.5 ? rimRgb : groundRgb;
    data[i] = Math.round(c.r);
    data[i + 1] = Math.round(c.g);
    data[i + 2] = Math.round(c.b);
    data[i + 3] = Math.round(Math.abs(v - 0.5) * 18);
  }
  tctx.putImageData(img, 0, 0);
  return ctx.createPattern(tile, 'repeat');
}

const FLUID_W = 140;
const FLUID_H = 88;
const PREVIEW_FLUID_W = 84;
const PREVIEW_FLUID_H = 60;

let previewFluidCanvas: HTMLCanvasElement | null = null;
let previewFluidCtx: CanvasRenderingContext2D | null = null;
let previewFluidImg: ImageData | null = null;

function ensurePreviewFluid(): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  img: ImageData;
} | null {
  if (previewFluidCanvas && previewFluidCtx && previewFluidImg) {
    return { canvas: previewFluidCanvas, ctx: previewFluidCtx, img: previewFluidImg };
  }
  const c = document.createElement('canvas');
  c.width = PREVIEW_FLUID_W;
  c.height = PREVIEW_FLUID_H;
  const context = c.getContext('2d');
  if (!context) return null;
  previewFluidCanvas = c;
  previewFluidCtx = context;
  previewFluidImg = context.createImageData(PREVIEW_FLUID_W, PREVIEW_FLUID_H);
  return { canvas: c, ctx: context, img: previewFluidImg };
}

const PREVIEW_SLABS: readonly [number, number, number, number][] = [
  // [cx, cy, w, h] in normalized frame coordinates — crisp non-overlapping architectural pack
  [0.245, 0.305, 0.37, 0.43],
  [0.575, 0.29, 0.23, 0.4],
  [0.825, 0.215, 0.21, 0.25],
  [0.825, 0.48, 0.21, 0.22],
  [0.19, 0.725, 0.26, 0.35],
  [0.43, 0.655, 0.17, 0.21],
  [0.43, 0.84, 0.17, 0.12],
  [0.64, 0.725, 0.19, 0.35],
  [0.845, 0.76, 0.17, 0.28],
];

export const cleavePiece: PieceDefinition = {
  id: 'cleave',
  title: 'Cleave',
  year: '2026',
  medium: 'Fluid light slabs',
  hint: 'Drag or fling the slabs · hit walls to shift the light',
  theme: 'dark',

  renderPreview(ctx: CanvasRenderingContext2D, options: PiecePreviewOptions): void {
    const { width, height, theme, hoverX, hoverY, hoverAmount, time } = options;
    const palette = readCleavePalette();
    const isLight = theme === 'light';
    const groundRgb = parseCssColor(palette.ground);
    const rimRgb = parseCssColor(palette.rim);
    const shadowRgb = parseCssColor(palette.shadow);
    const mood = palette.moods[0];
    const c0 = parseCssColor(mood.c0);
    const c1 = parseCssColor(mood.c1);
    const c2 = parseCssColor(mood.c2);
    const c3 = parseCssColor(mood.c3);

    ctx.fillStyle = palette.ground;
    ctx.fillRect(0, 0, width, height);

    const fluid = ensurePreviewFluid();
    if (!fluid) return;

    const data = fluid.img.data;
    const fx = (hoverX * 2 - 1) * 0.65 * hoverAmount;
    const fy = (hoverY * 2 - 1) * 0.65 * hoverAmount;
    const t = time * 0.75 * hoverAmount;
    const warpAmp = 0.26 + hoverAmount * 0.08;
    const scaleX = Math.min(1.35, Math.max(0.88, (width / Math.max(1, height)) * 0.82));

    let ptr = 0;
    for (let py = 0; py < PREVIEW_FLUID_H; py++) {
      const ny = (py / (PREVIEW_FLUID_H - 1)) * 2 - 1;
      const sinNy1 = Math.sin(ny * 2.1 + t * 0.85);
      const cosNy2 = Math.cos(ny * 1.6 - t * 0.55);
      for (let px = 0; px < PREVIEW_FLUID_W; px++) {
        const nx = (px / (PREVIEW_FLUID_W - 1)) * 2 - 1;
        const qx = nx * scaleX + (sinNy1 * 0.58 + Math.cos((nx - ny) * 1.7 - t * 0.6) * 0.42) * warpAmp;
        const qy = ny + (Math.cos(nx * 1.95 - t * 0.72) * 0.58 + Math.sin((nx + ny) * 1.55 + t * 0.52) * 0.42) * warpAmp;
        const wx = qx + Math.sin(qy * 2.4 - qx * 1.15 + t * 0.64) * 0.26;
        const wy = qy + Math.cos(qx * 2.25 + qy * 1.1 - t * 0.58) * 0.26;

        const relX = wx - fx * scaleX * 0.6;
        const relY = wy - fy * 0.6;
        const phase =
          relX * 1.48 +
          relY * 0.96 +
          Math.sin(relX * 1.38 - relY * 1.18 + t * 0.44) * 0.52 +
          cosNy2 * 0.14;
        let c = 0.5 + 0.48 * Math.sin(phase - 0.16);
        if (c < 0) c = 0;
        else if (c > 1) c = 1;

        let r: number;
        let g: number;
        let b: number;
        if (c < 0.31) {
          const k = c / 0.31;
          const s = k * k * (3 - 2 * k);
          r = c0.r + (c1.r - c0.r) * s;
          g = c0.g + (c1.g - c0.g) * s;
          b = c0.b + (c1.b - c0.b) * s;
        } else if (c < 0.65) {
          const k = (c - 0.31) / 0.34;
          const s = k * k * (3 - 2 * k);
          r = c1.r + (c2.r - c1.r) * s;
          g = c1.g + (c2.g - c1.g) * s;
          b = c1.b + (c2.b - c1.b) * s;
        } else {
          const k = (c - 0.65) / 0.35;
          const s = k * k * (3 - 2 * k);
          r = c2.r + (c3.r - c2.r) * s;
          g = c2.g + (c3.g - c2.g) * s;
          b = c2.b + (c3.b - c2.b) * s;
        }
        data[ptr++] = r;
        data[ptr++] = g;
        data[ptr++] = b;
        data[ptr++] = 255;
      }
    }
    fluid.ctx.putImageData(fluid.img, 0, 0);

    const padX = width * 0.06;
    const padY = height * 0.08;
    const areaW = width - padX * 2;
    const areaH = height - padY * 2;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    for (let i = 0; i < PREVIEW_SLABS.length; i++) {
      const [ncx, ncy, nw, nh] = PREVIEW_SLABS[i];
      const dx = ncx - hoverX;
      const dy = ncy - hoverY;
      const dist = Math.hypot(dx, dy);
      const push = Math.exp(-dist * dist * 6.5) * 0.022 * hoverAmount;
      const dirX = dist > 0.001 ? dx / dist : 0;
      const dirY = dist > 0.001 ? dy / dist : 0;

      const w = areaW * nw;
      const h = areaH * nh;
      const x = padX + areaW * (ncx + dirX * push) - w * 0.5;
      const y = padY + areaH * (ncy + dirY * push) - h * 0.5;
      const r = Math.min(3, Math.min(w, h) * 0.12);

      if (isLight) {
        ctx.save();
        ctx.shadowColor = rgbaOf(shadowRgb, 0.1);
        ctx.shadowBlur = 8;
        ctx.shadowOffsetY = 2;
        ctx.fillStyle = rgbaOf(groundRgb, 0.96);
        ctx.beginPath();
        ctx.roundRect(x, y, w, h, r);
        ctx.fill();
        ctx.restore();
      }

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, r);
      ctx.clip();
      ctx.drawImage(fluid.canvas, 0, 0, width, height);
      ctx.restore();

      ctx.strokeStyle = rgbaOf(rimRgb, isLight ? 0.14 : 0.22);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(x + 0.5, y + 0.5, Math.max(1, w - 1), Math.max(1, h - 1), r);
      ctx.stroke();
    }
  },

  mount(context: PieceMountContext) {
    const { stage, getTopInset, prefersReducedMotion } = context;

    const canvas = document.createElement('canvas');
    canvas.className = 'stage-canvas';
    canvas.id = 'cleave-canvas';
    canvas.setAttribute('aria-label', 'Cleave fluid light-field block study');

    const anchorLayer = document.createElement('div');
    anchorLayer.className = 'anchor-layer';

    stage.append(canvas, anchorLayer);

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D canvas context unavailable.');
    }

    // Compact procedural fluid buffer upscaled smoothly across all slabs (1:1 world coordinates)
    const fieldCanvas = document.createElement('canvas');
    fieldCanvas.width = FLUID_W;
    fieldCanvas.height = FLUID_H;
    const fieldCtx = fieldCanvas.getContext('2d');
    if (!fieldCtx) {
      throw new Error('Offscreen 2D canvas context unavailable.');
    }
    const fieldImg = fieldCtx.createImageData(FLUID_W, FLUID_H);
    const fieldData = fieldImg.data;

    const getBounds = () => stage.getBoundingClientRect();
    const getDpr = () => Math.min(2, Math.max(1, window.devicePixelRatio || 1));

    const initRect = getBounds();
    const initW = Math.max(320, initRect.width || window.innerWidth);
    const initH = Math.max(240, initRect.height || window.innerHeight);

    const physics = new CleavePhysics(initW, initH, getTopInset(), prefersReducedMotion());
    const sound = new CleaveSound();
    sound.muted = prefersReducedMotion();
    physics.audioHooks = {
      onGrab: (area, moodIdx) => sound.playGrab(area, moodIdx),
      onBlockTap: (area, speed, moodIdx) => sound.playBlockTap(area, speed, moodIdx),
      onWallWave: (moodIdx, speed) => sound.playWallWave(moodIdx, speed),
    };

    let groundRgb = parseCssColor(physics.palette.ground);
    let rimRgb = parseCssColor(physics.palette.rim);
    let shadowRgb = parseCssColor(physics.palette.shadow);
    let isLightMode = document.documentElement.dataset.theme === 'light';
    let parsedMoods: ParsedMood[] = [];
    let grainPattern: CanvasPattern | null = null;

    function syncPaletteRgb(): void {
      isLightMode = document.documentElement.dataset.theme === 'light';
      groundRgb = parseCssColor(physics.palette.ground);
      rimRgb = parseCssColor(physics.palette.rim);
      shadowRgb = parseCssColor(physics.palette.shadow);
      parsedMoods = physics.palette.moods.map((m) => ({
        c0: parseCssColor(m.c0),
        c1: parseCssColor(m.c1),
        c2: parseCssColor(m.c2),
        c3: parseCssColor(m.c3),
      }));
      if (ctx) {
        grainPattern = buildGrainPattern(ctx, rimRgb, groundRgb);
      }
    }
    syncPaletteRgb();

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

    /**
     * Real-time 2-stage curl-warped 4-stop fluid colour field.
     * Creates sweeping S-curves, oceanic ridges, and deep-to-luminous architectural light
     * across 8 Cosmos-inspired worlds (~0.4ms/frame, zero banding, zero jitter).
     */
    function renderSharedFluidField(): void {
      if (!fieldCtx || parsedMoods.length === 0) return;

      const prevMood = parsedMoods[physics.prevMoodIndex % parsedMoods.length];
      const nextMood = parsedMoods[physics.moodIndex % parsedMoods.length];
      const mt = easeInOutQuad(physics.moodBlend);

      const c0 = mixRgbObj(prevMood.c0, nextMood.c0, mt);
      const c1 = mixRgbObj(prevMood.c1, nextMood.c1, mt);
      const c2 = mixRgbObj(prevMood.c2, nextMood.c2, mt);
      const c3 = mixRgbObj(prevMood.c3, nextMood.c3, mt);

      const invW = 1 / Math.max(1, physics.width);
      const invH = 1 / Math.max(1, physics.height);

      // Normalized living focus coordinates in [-1, 1]
      const n0 = physics.lightNodes[0];
      const n1 = physics.lightNodes[1];
      const fx = n0 ? n0.x * invW * 2 - 1 : 0;
      const fy = n0 ? n0.y * invH * 2 - 1 : 0.08;
      const sx2 = n1 ? n1.x * invW * 2 - 1 : 0.25;
      const sy2 = n1 ? n1.y * invH * 2 - 1 : -0.15;

      // Active wall-hit liquid wave rings in normalized coordinates
      const blooms = physics.blooms;
      const bloomCount = blooms.length;
      const bX: number[] = [];
      const bY: number[] = [];
      const bR: number[] = [];
      const bS: number[] = [];
      const minStage = Math.max(1, Math.min(physics.width, physics.height));
      for (let i = 0; i < bloomCount; i++) {
        const bl = blooms[i];
        bX.push(bl.x * invW * 2 - 1);
        bY.push(bl.y * invH * 2 - 1);
        bR.push((bl.radius / minStage) * 1.9);
        bS.push(Math.pow(1 - bl.progress, 1.35) * bl.strength * 0.44);
      }

      const t = physics.reducedMotion ? 0 : physics.elapsed * 0.72;
      const warpAmp = physics.reducedMotion ? 0.08 : 0.28 + physics.fluidEnergy * 0.12;
      const aspect = physics.width / Math.max(1, physics.height);
      const scaleX = Math.min(1.4, Math.max(0.85, aspect * 0.82));

      let ptr = 0;
      for (let py = 0; py < FLUID_H; py++) {
        const ny = (py / (FLUID_H - 1)) * 2 - 1;
        const sinNy1 = Math.sin(ny * 2.1 + t * 0.85);
        const cosNy2 = Math.cos(ny * 1.6 - t * 0.55);

        for (let px = 0; px < FLUID_W; px++) {
          const nx = (px / (FLUID_W - 1)) * 2 - 1;

          // Stage-1 liquid warp
          const qx = nx * scaleX + (sinNy1 * 0.58 + Math.cos((nx - ny) * 1.7 - t * 0.6) * 0.42) * warpAmp;
          const qy = ny + (Math.cos(nx * 1.95 - t * 0.72) * 0.58 + Math.sin((nx + ny) * 1.55 + t * 0.52) * 0.42) * warpAmp;

          // Stage-2 folded curl S-current (creates sweeping IMG_1214 / IMG_1205 / IMG_1208 ribbons)
          const wx = qx + Math.sin(qy * 2.4 - qx * 1.15 + t * 0.64) * 0.26;
          const wy = qy + Math.cos(qx * 2.25 + qy * 1.1 - t * 0.58) * 0.26;

          // Diagonal folded harmonic S-ribbon anchored smoothly to living focus (fx, fy)
          const relX = wx - fx * scaleX * 0.52;
          const relY = wy - fy * 0.52;
          const phase =
            relX * 1.48 +
            relY * 0.96 +
            Math.sin(relX * 1.38 - relY * 1.18 + t * 0.44) * 0.52 +
            cosNy2 * 0.14;
          const sweep = 0.5 + 0.48 * Math.sin(phase - 0.16);

          // Secondary warm/cool living current lobe around lightNodes[1]
          const d2x = (nx - sx2) * scaleX;
          const d2y = ny - sy2;
          const lobe2 = (Math.exp(-(d2x * d2x + d2y * d2y) * 1.35) - 0.25) * 0.22;

          // Expanding fluid wave crests from wall impacts
          let wave = 0;
          for (let bi = 0; bi < bloomCount; bi++) {
            const bx = (nx - bX[bi]) * scaleX;
            const by = ny - bY[bi];
            const dist = Math.sqrt(bx * bx + by * by);
            const ring = (dist - bR[bi]) / 0.28;
            wave += Math.exp(-ring * ring) * bS[bi];
          }

          // Smooth triangle-fold at bounds so bright wall ripples shimmer instead of flat-clipping
          let c = sweep + lobe2 + wave;
          if (c < 0) c = -c * 0.65;
          else if (c > 1) c = 1 - (c - 1) * 0.65;
          if (c < 0) c = 0;
          else if (c > 1) c = 1;

          // Rich 4-stop smoothstep colour ramp (c0 -> c1 -> c2 -> c3)
          let r: number;
          let g: number;
          let b: number;
          if (c < 0.31) {
            const k = c / 0.31;
            const s = k * k * (3 - 2 * k);
            r = c0.r + (c1.r - c0.r) * s;
            g = c0.g + (c1.g - c0.g) * s;
            b = c0.b + (c1.b - c0.b) * s;
          } else if (c < 0.65) {
            const k = (c - 0.31) / 0.34;
            const s = k * k * (3 - 2 * k);
            r = c1.r + (c2.r - c1.r) * s;
            g = c1.g + (c2.g - c1.g) * s;
            b = c1.b + (c2.b - c1.b) * s;
          } else {
            const k = (c - 0.65) / 0.35;
            const s = k * k * (3 - 2 * k);
            r = c2.r + (c3.r - c2.r) * s;
            g = c2.g + (c3.g - c2.g) * s;
            b = c2.b + (c3.b - c2.b) * s;
          }

          fieldData[ptr++] = r;
          fieldData[ptr++] = g;
          fieldData[ptr++] = b;
          fieldData[ptr++] = 255;
        }
      }

      fieldCtx.putImageData(fieldImg, 0, 0);
    }

    function draw(): void {
      if (!ctx) return;

      renderSharedFluidField();

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = physics.palette.ground;
      ctx.fillRect(0, 0, physics.width, physics.height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      // Draw non-held slabs first, then held slabs elevated on top;
      // every slab clips 1:1 into the ONE shared fluid gradient canvas
      for (let pass = 0; pass < 2; pass++) {
        for (const b of physics.blocks) {
          const isHeld = b.heldByPointer !== null;
          if ((pass === 0 && isHeld) || (pass === 1 && !isHeld)) {
            continue;
          }

          const drawW = Math.max(8, b.w * b.pop);
          const drawH = Math.max(8, b.h * b.pop);
          const x = b.x - drawW * 0.5;
          const y = b.y - drawH * 0.5;
          const r = Math.min(3, Math.min(drawW, drawH) * 0.14);

          if (isHeld || isLightMode) {
            ctx.save();
            ctx.shadowColor = rgbaOf(
              shadowRgb,
              isHeld ? (isLightMode ? 0.24 : 0.78) : 0.09,
            );
            ctx.shadowBlur = isHeld ? (isLightMode ? 22 : 24) : 10;
            ctx.shadowOffsetX = 0;
            ctx.shadowOffsetY = isHeld ? (isLightMode ? 8 : 10) : 3;
            ctx.fillStyle = rgbaOf(groundRgb, 0.96);
            ctx.beginPath();
            ctx.roundRect(x, y, drawW, drawH, r);
            ctx.fill();
            ctx.restore();
          }

          ctx.save();
          ctx.beginPath();
          ctx.roundRect(x, y, drawW, drawH, r);
          ctx.clip();
          ctx.drawImage(fieldCanvas, 0, 0, physics.width, physics.height);

          if (grainPattern) {
            ctx.fillStyle = grainPattern;
            ctx.fillRect(x, y, drawW, drawH);
          }
          ctx.restore();

          // Subtle luminous catchlight in dark mode, fine architectural hairline in light mode
          ctx.save();
          ctx.strokeStyle = rgbaOf(
            rimRgb,
            isLightMode ? (isHeld ? 0.26 : 0.14) : isHeld ? 0.45 : 0.2,
          );
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(x + 0.5, y + 0.5, Math.max(1, drawW - 1), Math.max(1, drawH - 1), r);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    function syncHandles(): void {
      const activeIds = new Set<number>();
      const ordered = [...physics.blocks].sort((a, b) =>
        Math.abs(a.y - b.y) > 24 ? a.y - b.y : a.x - b.x,
      );

      for (let i = 0; i < ordered.length; i++) {
        const b = ordered[i];
        activeIds.add(b.id);

        let btn = handleButtons.get(b.id);
        if (!btn) {
          btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'anchor-handle';
          btn.dataset.blockId = String(b.id);

          btn.addEventListener('keydown', (event: KeyboardEvent) => {
            sound.unlock();
            const target = physics.blocks.find((item) => item.id === b.id);
            if (!target) return;

            const step = event.shiftKey ? 85 : 42;
            let moved = false;
            if (event.key === 'ArrowLeft') {
              target.vx -= step * 12;
              moved = true;
            } else if (event.key === 'ArrowRight') {
              target.vx += step * 12;
              moved = true;
            } else if (event.key === 'ArrowUp') {
              target.vy -= step * 12;
              moved = true;
            } else if (event.key === 'ArrowDown') {
              target.vy += step * 12;
              moved = true;
            }

            if (moved) {
              event.preventDefault();
              physics.modified = true;
              physics.wake(2.2);
              ensureRunning();
            }
          });

          handleButtons.set(b.id, btn);
          anchorLayer.appendChild(btn);
        }

        if (!anchorLayer.contains(document.activeElement)) {
          anchorLayer.appendChild(btn);
        }

        const label = `Slab ${i + 1} of ${ordered.length}, ${Math.round(b.w)} by ${Math.round(b.h)} pixels`;
        if (btn.getAttribute('aria-label') !== label) {
          btn.setAttribute('aria-label', label);
        }
        btn.style.width = `${Math.round(b.w)}px`;
        btn.style.height = `${Math.round(b.h)}px`;
        btn.style.transform = `translate3d(${Math.round((b.x - b.w * 0.5) * 100) / 100}px, ${Math.round((b.y - b.h * 0.5) * 100) / 100}px, 0)`;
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
      physics.reducedMotion = reduced;
      sound.muted = reduced;
      physics.step(dt);
      draw();
      syncHandles();

      if (physics.isAwake() || sessions.size > 0) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        running = false;
      }
    }

    function updateCursor(clientX?: number, clientY?: number): void {
      for (const s of sessions.values()) {
        if (s.block) {
          canvas.dataset.cursor = 'grabbing';
          return;
        }
      }
      if (clientX !== undefined && clientY !== undefined) {
        const bounds = getBounds();
        const hit = physics.findBlockAt(clientX - bounds.left, clientY - bounds.top);
        if (hit) {
          canvas.dataset.cursor = 'grab';
          return;
        }
      }
      delete canvas.dataset.cursor;
    }

    function onPointerDown(event: PointerEvent): void {
      if (event.button !== 0 && event.pointerType === 'mouse') {
        return;
      }

      sound.unlock();

      const bounds = getBounds();
      const px = event.clientX - bounds.left;
      const py = event.clientY - bounds.top;
      const now = performance.now();

      physics.setPointerHover(px, py, true);

      try {
        canvas.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic headless events may omit active pointer registration
      }

      const hit = physics.findBlockAt(px, py, event.pointerType === 'touch' ? 4 : 0);
      const session: PointerSession = {
        pointerId: event.pointerId,
        block: null,
        offsetX: 0,
        offsetY: 0,
        lastX: px,
        lastY: py,
        vx: 0,
        vy: 0,
        travel: 0,
        lastMoveTime: now,
        samples: [{ x: px, y: py, t: now }],
      };

      if (hit && hit.heldByPointer === null) {
        physics.grabBlock(hit, event.pointerId);
        session.block = hit;
        session.offsetX = hit.x - px;
        session.offsetY = hit.y - py;
      }

      sessions.set(event.pointerId, session);
      updateCursor(event.clientX, event.clientY);
      physics.wake(2.0);
      ensureRunning();
    }

    function onPointerMove(event: PointerEvent): void {
      const bounds = getBounds();
      const px = event.clientX - bounds.left;
      const py = event.clientY - bounds.top;
      physics.setPointerHover(px, py, true);

      const session = sessions.get(event.pointerId);
      if (!session) {
        updateCursor(event.clientX, event.clientY);
        ensureRunning();
        return;
      }

      const now = performance.now();
      const dtSec = Math.max(0.004, (now - session.lastMoveTime) / 1000);

      const dx = px - session.lastX;
      const dy = py - session.lastY;
      session.travel += Math.hypot(dx, dy);

      session.samples.push({ x: px, y: py, t: now });
      while (session.samples.length > 10 || (session.samples.length > 2 && now - session.samples[0].t > 75)) {
        session.samples.shift();
      }

      if (dtSec > 0.05) {
        session.vx = dx / dtSec;
        session.vy = dy / dtSec;
      } else {
        session.vx = session.vx * 0.35 + (dx / dtSec) * 0.65;
        session.vy = session.vy * 0.35 + (dy / dtSec) * 0.65;
      }

      if (session.block) {
        physics.dragBlock(
          session.block,
          px + session.offsetX,
          py + session.offsetY,
          session.vx,
          session.vy,
        );
      } else if (session.travel >= 4) {
        physics.plow(px, py, session.vx, session.vy);
      }

      session.lastX = px;
      session.lastY = py;
      session.lastMoveTime = now;
      ensureRunning();
    }

    function finishPointer(event: PointerEvent, cancelled: boolean): void {
      const session = sessions.get(event.pointerId);
      if (!session) return;
      sessions.delete(event.pointerId);

      const now = performance.now();
      const idleMs = now - session.lastMoveTime;

      if (session.block) {
        const block = session.block;

        if (idleMs > 125 || cancelled) {
          physics.releaseBlock(block, 0, 0);
        } else {
          let rawVx = session.vx;
          let rawVy = session.vy;
          if (session.samples.length >= 2) {
            const latest = session.samples[session.samples.length - 1];
            let anchor = session.samples[0];
            for (let i = session.samples.length - 2; i >= 0; i--) {
              anchor = session.samples[i];
              if (latest.t - anchor.t >= 20) break;
            }
            const spanSec = (latest.t - anchor.t) / 1000;
            if (spanSec >= 0.004) {
              rawVx = (latest.x - anchor.x) / spanSec;
              rawVy = (latest.y - anchor.y) / spanSec;
            }
          }
          let vx = rawVx * 1.22;
          let vy = rawVy * 1.22;
          const speed = Math.hypot(vx, vy);
          if (speed > 1950) {
            const scale = 1950 / speed;
            vx *= scale;
            vy *= scale;
          }
          physics.releaseBlock(block, vx, vy);
        }
      }

      if (event.pointerType !== 'mouse') {
        physics.setPointerHover(physics.hoverX, physics.hoverY, false);
      }
      physics.wake(2.4);
      ensureRunning();
      updateCursor(event.clientX, event.clientY);
    }

    function onPointerLeave(): void {
      physics.setPointerHover(physics.hoverX, physics.hoverY, false);
      if (sessions.size === 0) {
        delete canvas.dataset.cursor;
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
      physics.resize(w, h, getTopInset());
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
        physics.reducedMotion = prefersReducedMotion();
        sound.muted = physics.reducedMotion;
        physics.reset();
        syncPaletteRgb();
        draw();
        syncHandles();
        ensureRunning();
      },

      onThemeChange() {
        physics.refreshPalette();
        syncPaletteRgb();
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
