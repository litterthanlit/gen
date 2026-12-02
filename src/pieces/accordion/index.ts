import type { PieceDefinition, PieceMountContext } from '../../gallery/types.ts';
import { AccordionSound } from './sound.ts';
import { AccordionWall, type SplitNode } from './tree.ts';

interface PointerSession {
  pointerId: number;
  splitX: SplitNode | null;
  splitY: SplitNode | null;
  seamOffsetX: number;
  seamOffsetY: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  vx: number;
  vy: number;
  travel: number;
  downTime: number;
  lastMoveTime: number;
}

interface RgbColor {
  r: number;
  g: number;
  b: number;
}

interface ParsedOpticalWorld {
  c0: RgbColor;
  c1: RgbColor;
  c2: RgbColor;
  c3: RgbColor;
}

const FLUID_W = 144;
const FLUID_H = 92;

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
  return { r: 24, g: 22, b: 20 };
}

function mixRgb(a: RgbColor, b: RgbColor, t: number): RgbColor {
  const k = Math.max(0, Math.min(1, t));
  return {
    r: a.r + (b.r - a.r) * k,
    g: a.g + (b.g - a.g) * k,
    b: a.b + (b.b - a.b) * k,
  };
}

function rgbaOf(c: RgbColor, alpha: number): string {
  return `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${alpha.toFixed(3)})`;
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
  let s = 0x85ebca6b;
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

export const accordionPiece: PieceDefinition = {
  id: 'accordion',
  title: 'Accordion',
  hint: 'Drag seams or blocks · tap to open · snap to shift',
  theme: 'dark',

  mount(context: PieceMountContext) {
    const { stage, getTopInset, announce, prefersReducedMotion } = context;

    const canvas = document.createElement('canvas');
    canvas.className = 'stage-canvas';
    canvas.id = 'accordion-canvas';
    canvas.setAttribute('aria-label', 'Accordion interactive optical pleat wall');

    const anchorLayer = document.createElement('div');
    anchorLayer.className = 'anchor-layer';

    stage.append(canvas, anchorLayer);

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D canvas context unavailable.');
    }

    // Offscreen procedural fluid light canvas refracted through each architectural glass pleat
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

    const wall = new AccordionWall(initW, initH, getTopInset(), prefersReducedMotion());
    const sound = new AccordionSound();
    sound.muted = prefersReducedMotion();
    wall.onWorldShift = (worldIdx) => {
      sound.playWorldShift(worldIdx);
    };

    let isLightMode = document.documentElement.dataset.theme === 'light';
    let groundRgb = parseCssColor(wall.palette.ground);
    let rimRgb = parseCssColor(wall.palette.rim);
    let seamRgb = parseCssColor(wall.palette.seam);
    let shadowRgb = parseCssColor(wall.palette.shadow);
    let parsedWorlds: ParsedOpticalWorld[] = [];
    let grainPattern: CanvasPattern | null = null;

    function syncPaletteRgb(): void {
      isLightMode = document.documentElement.dataset.theme === 'light';
      groundRgb = parseCssColor(wall.palette.ground);
      rimRgb = parseCssColor(wall.palette.rim);
      seamRgb = parseCssColor(wall.palette.seam);
      shadowRgb = parseCssColor(wall.palette.shadow);
      parsedWorlds = wall.palette.worlds.map((w) => ({
        c0: parseCssColor(w.c0),
        c1: parseCssColor(w.c1),
        c2: parseCssColor(w.c2),
        c3: parseCssColor(w.c3),
      }));
      if (ctx) {
        grainPattern = buildGrainPattern(ctx, rimRgb, groundRgb);
      }
    }
    syncPaletteRgb();

    const sessions = new Map<number, PointerSession>();
    const handleButtons = new Map<number, HTMLButtonElement>();
    let hoveredSplitX: SplitNode | null = null;
    let hoveredSplitY: SplitNode | null = null;
    let hoverPx = 0;
    let hoverPy = 0;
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
     * Real-time 2-stage curl-warped 4-stop optical field.
     * Sweeps luminous Cosmos colour ribbons across the wall; each Accordion pane
     * then refracts its own optical lens window through this living field.
     */
    function renderOpticalField(): void {
      if (!fieldCtx || parsedWorlds.length === 0) return;

      const prevWorld = parsedWorlds[wall.prevWorldIndex % parsedWorlds.length];
      const nextWorld = parsedWorlds[wall.worldIndex % parsedWorlds.length];
      const mt = easeInOutQuad(wall.worldBlend);

      const c0 = mixRgb(prevWorld.c0, nextWorld.c0, mt);
      const c1 = mixRgb(prevWorld.c1, nextWorld.c1, mt);
      const c2 = mixRgb(prevWorld.c2, nextWorld.c2, mt);
      const c3 = mixRgb(prevWorld.c3, nextWorld.c3, mt);

      const t = wall.reducedMotion ? 0 : wall.elapsed * 0.54;
      const warpAmp = wall.reducedMotion ? 0.1 : 0.28 + wall.opticalEnergy * 0.14;
      const aspect = wall.width / Math.max(1, wall.height);
      const scaleX = Math.min(1.4, Math.max(0.75, aspect * 0.86));
      const fx = wall.focusX;
      const fy = wall.focusY;

      let ptr = 0;
      for (let py = 0; py < FLUID_H; py++) {
        const ny = (py / (FLUID_H - 1)) * 2 - 1;
        const sinNy = Math.sin(ny * 2.05 + t * 0.72);
        const cosNy = Math.cos(ny * 1.55 - t * 0.48);

        for (let px = 0; px < FLUID_W; px++) {
          const nx = (px / (FLUID_W - 1)) * 2 - 1;

          // Stage-1 gentle liquid curl
          const qx = nx * scaleX + (sinNy * 0.56 + Math.cos((nx - ny) * 1.65 - t * 0.52) * 0.44) * warpAmp;
          const qy = ny + (Math.cos(nx * 1.85 - t * 0.64) * 0.56 + Math.sin((nx + ny) * 1.5 + t * 0.44) * 0.44) * warpAmp;

          // Stage-2 sweeping folded S-ribbon
          const wx = qx + Math.sin(qy * 2.25 - qx * 1.1 + t * 0.56) * 0.24;
          const wy = qy + Math.cos(qx * 2.1 + qy * 1.05 - t * 0.5) * 0.24;

          const relX = wx - fx * scaleX * 0.48;
          const relY = wy - fy * 0.48;
          const phase =
            relX * 1.38 +
            relY * 0.94 +
            Math.sin(relX * 1.28 - relY * 1.15 + t * 0.38) * 0.48 +
            cosNy * 0.14;
          let c = 0.5 + 0.49 * Math.sin(phase - 0.18);

          // Gentle warm glow around active interaction focus
          const dfx = (nx - fx) * scaleX;
          const dfy = ny - fy;
          c += Math.exp(-(dfx * dfx + dfy * dfy) * 1.9) * wall.opticalEnergy * 0.18;

          if (c < 0) c = -c * 0.6;
          else if (c > 1) c = 1 - (c - 1) * 0.6;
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

          fieldData[ptr++] = r;
          fieldData[ptr++] = g;
          fieldData[ptr++] = b;
          fieldData[ptr++] = 255;
        }
      }

      fieldCtx.putImageData(fieldImg, 0, 0);
    }

    function drawSeamPill(split: SplitNode, pointerCoord: number, active: boolean): void {
      if (!ctx) return;
      const b = split.bounds;
      const alpha = active ? (isLightMode ? 0.52 : 0.72) : isLightMode ? 0.28 : 0.4;
      ctx.save();
      ctx.fillStyle = rgbaOf(seamRgb, alpha);
      if (split.axis === 'x') {
        const pillH = Math.min(34, Math.max(14, b.h * 0.26));
        const cy = Math.max(b.y + pillH * 0.5 + 4, Math.min(b.y + b.h - pillH * 0.5 - 4, pointerCoord));
        const pillW = active ? 2.5 : 2;
        ctx.beginPath();
        ctx.roundRect(split.seamPos - pillW * 0.5, cy - pillH * 0.5, pillW, pillH, pillW);
        ctx.fill();
      } else {
        const pillW = Math.min(34, Math.max(14, b.w * 0.26));
        const cx = Math.max(b.x + pillW * 0.5 + 4, Math.min(b.x + b.w - pillW * 0.5 - 4, pointerCoord));
        const pillH = active ? 2.5 : 2;
        ctx.beginPath();
        ctx.roundRect(cx - pillW * 0.5, split.seamPos - pillH * 0.5, pillW, pillH, pillH);
        ctx.fill();
      }
      ctx.restore();
    }

    function draw(): void {
      if (!ctx || parsedWorlds.length === 0) return;

      renderOpticalField();

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = wall.palette.ground;
      ctx.fillRect(0, 0, wall.width, wall.height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      const invW = 1 / Math.max(1, wall.width);
      const invH = 1 / Math.max(1, wall.height);

      for (const leaf of wall.leaves) {
        const b = leaf.bounds;
        const scale = leaf.press;
        const w = Math.max(4, b.w * scale);
        const h = Math.max(4, b.h * scale);
        const x = b.x + (b.w - w) * 0.5;
        const y = b.y + (b.h - h) * 0.5;
        const r = Math.min(5, Math.min(w, h) * 0.14);

        if (isLightMode) {
          ctx.save();
          ctx.shadowColor = rgbaOf(shadowRgb, 0.08 + leaf.glow * 0.08);
          ctx.shadowBlur = 10;
          ctx.shadowOffsetX = 0;
          ctx.shadowOffsetY = 3;
          ctx.fillStyle = rgbaOf(groundRgb, 0.96);
          ctx.beginPath();
          ctx.roundRect(x, y, w, h, r);
          ctx.fill();
          ctx.restore();
        }

        // Optical glass-pleat lens refraction:
        // Each pane refracts a distinct, stretch-responsive slice of the shared fluid field
        // so light bends & steps crisply across every architectural seam as you stretch pleats.
        const areaFrac = Math.min(1, (w * h) * invW * invH);
        const lensZoom = 0.72 + Math.sqrt(areaFrac) * 0.42;
        const shiftU = ((leaf.toneIndex % 3) - 1) * 0.095;
        const shiftV = (Math.floor(leaf.toneIndex / 3) - 1) * 0.075;

        const baseSu = (x + w * 0.5) * invW + shiftU;
        const baseSv = (y + h * 0.5) * invH + shiftV;
        const srcW = Math.min(FLUID_W, Math.max(12, w * invW * FLUID_W * lensZoom));
        const srcH = Math.min(FLUID_H, Math.max(10, h * invH * FLUID_H * lensZoom));
        const srcX = Math.max(0, Math.min(FLUID_W - srcW, baseSu * FLUID_W - srcW * 0.5));
        const srcY = Math.max(0, Math.min(FLUID_H - srcH, baseSv * FLUID_H - srcH * 0.5));

        ctx.save();
        ctx.beginPath();
        ctx.roundRect(x, y, w, h, r);
        ctx.clip();

        ctx.drawImage(fieldCanvas, srcX, srcY, srcW, srcH, x, y, w, h);

        // Curved architectural glass-pleat sheen (subtle convex refraction catchlight)
        const isWide = w >= h;
        const sheen = isWide
          ? ctx.createLinearGradient(x, y, x, y + h)
          : ctx.createLinearGradient(x, y, x + w, y);
        sheen.addColorStop(0, rgbaOf(rimRgb, isLightMode ? 0.07 : 0.12 + leaf.glow * 0.1));
        sheen.addColorStop(0.28, rgbaOf(rimRgb, 0));
        sheen.addColorStop(0.76, rgbaOf(shadowRgb, 0));
        sheen.addColorStop(1, rgbaOf(shadowRgb, isLightMode ? 0.06 : 0.16));
        ctx.fillStyle = sheen;
        ctx.fillRect(x, y, w, h);

        if (leaf.glow > 0.01) {
          ctx.fillStyle = rgbaOf(rimRgb, leaf.glow * (isLightMode ? 0.1 : 0.15));
          ctx.fillRect(x, y, w, h);
        }

        if (grainPattern) {
          ctx.fillStyle = grainPattern;
          ctx.fillRect(x, y, w, h);
        }
        ctx.restore();

        // Crisp bevelled optical glass rim
        ctx.save();
        ctx.strokeStyle = rgbaOf(
          rimRgb,
          isLightMode ? 0.13 + leaf.glow * 0.12 : 0.2 + leaf.glow * 0.2,
        );
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(x + 0.5, y + 0.5, Math.max(1, w - 1), Math.max(1, h - 1), r);
        ctx.stroke();
        ctx.restore();
      }

      // Whisper-quiet tactile seam capsule indicator when hovering or actively dragging a seam
      let drewActive = false;
      for (const s of sessions.values()) {
        if (s.splitX) {
          drawSeamPill(s.splitX, s.lastY, true);
          drewActive = true;
        }
        if (s.splitY) {
          drawSeamPill(s.splitY, s.lastX, true);
          drewActive = true;
        }
      }
      if (!drewActive) {
        if (hoveredSplitX) drawSeamPill(hoveredSplitX, hoverPy, false);
        if (hoveredSplitY) drawSeamPill(hoveredSplitY, hoverPx, false);
      }
    }

    function syncHandles(): void {
      const activeIds = new Set<number>();
      const ordered = [...wall.leaves].sort((a, b) =>
        Math.abs(a.bounds.y - b.bounds.y) > 20 ? a.bounds.y - b.bounds.y : a.bounds.x - b.bounds.x,
      );

      for (let i = 0; i < ordered.length; i++) {
        const leaf = ordered[i];
        activeIds.add(leaf.id);

        let btn = handleButtons.get(leaf.id);
        if (!btn) {
          btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'anchor-handle';
          btn.dataset.leafId = String(leaf.id);

          btn.addEventListener('keydown', (event: KeyboardEvent) => {
            sound.unlock();
            const target = wall.leaves.find((l) => l.id === leaf.id);
            if (!target) return;

            if (event.key === 'Enter' || event.code === 'Space') {
              event.preventDefault();
              wall.reducedMotion = prefersReducedMotion();
              sound.muted = wall.reducedMotion;
              const areaFrac = (target.bounds.w * target.bounds.h) / Math.max(1, wall.width * wall.height);
              const expanded = wall.toggleFocusLeaf(target);
              wall.setLightFocus(
                target.bounds.x + target.bounds.w * 0.5,
                target.bounds.y + target.bounds.h * 0.5,
                0.35,
              );
              sound.playUnfurl(areaFrac, expanded, wall.worldIndex);
              draw();
              syncHandles();
              ensureRunning();
              announce(expanded ? 'Opened block' : 'Restored block proportions');
              return;
            }

            const delta = event.shiftKey ? 0.1 : 0.045;
            const chain = wall.findAncestorsOf(target);
            let adjusted = false;

            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              const entry = chain.find((c) => c.split.axis === 'x');
              if (entry) {
                const dir = event.key === 'ArrowRight' ? 1 : -1;
                entry.split.restRatio = Math.max(
                  entry.split.minRatio,
                  Math.min(entry.split.maxRatio, entry.split.restRatio + dir * delta),
                );
                if (prefersReducedMotion()) entry.split.ratio = entry.split.restRatio;
                sound.playSeamGlide(entry.split.restRatio, 0.8, wall.worldIndex);
                adjusted = true;
              }
            } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              const entry = chain.find((c) => c.split.axis === 'y');
              if (entry) {
                const dir = event.key === 'ArrowDown' ? 1 : -1;
                entry.split.restRatio = Math.max(
                  entry.split.minRatio,
                  Math.min(entry.split.maxRatio, entry.split.restRatio + dir * delta),
                );
                if (prefersReducedMotion()) entry.split.ratio = entry.split.restRatio;
                sound.playSeamGlide(entry.split.restRatio, 0.8, wall.worldIndex);
                adjusted = true;
              }
            }

            if (adjusted) {
              event.preventDefault();
              wall.modified = true;
              wall.layout();
              draw();
              syncHandles();
              ensureRunning();
            }
          });

          handleButtons.set(leaf.id, btn);
          anchorLayer.appendChild(btn);
        }

        if (!anchorLayer.contains(document.activeElement)) {
          anchorLayer.appendChild(btn);
        }

        const b = leaf.bounds;
        const label = `Panel ${i + 1} of ${ordered.length}, ${Math.round(b.w)} by ${Math.round(b.h)} pixels`;
        if (btn.getAttribute('aria-label') !== label) {
          btn.setAttribute('aria-label', label);
        }
        btn.style.width = `${Math.max(4, Math.round(b.w))}px`;
        btn.style.height = `${Math.max(4, Math.round(b.h))}px`;
        btn.style.transform = `translate3d(${Math.round(b.x * 100) / 100}px, ${Math.round(b.y * 100) / 100}px, 0)`;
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

      wall.reducedMotion = prefersReducedMotion();
      sound.muted = wall.reducedMotion;
      wall.step(dt);
      draw();
      syncHandles();

      if (wall.isAwake() || sessions.size > 0) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        running = false;
      }
    }

    function updateCursor(clientX?: number, clientY?: number): void {
      for (const s of sessions.values()) {
        if (s.splitX && s.splitY) {
          canvas.dataset.cursor = 'move';
          return;
        }
        if (s.splitX) {
          canvas.dataset.cursor = 'col-resize';
          return;
        }
        if (s.splitY) {
          canvas.dataset.cursor = 'row-resize';
          return;
        }
        if (s.travel >= 5) {
          canvas.dataset.cursor = 'grabbing';
          return;
        }
      }

      const prevX = hoveredSplitX;
      const prevY = hoveredSplitY;

      if (clientX !== undefined && clientY !== undefined) {
        const bounds = getBounds();
        const px = clientX - bounds.left;
        const py = clientY - bounds.top;
        hoverPx = px;
        hoverPy = py;
        const seams = wall.findSeamsNear(px, py, 12);
        hoveredSplitX = seams.splitX;
        hoveredSplitY = seams.splitY;

        if (prevX !== hoveredSplitX || prevY !== hoveredSplitY || hoveredSplitX || hoveredSplitY) {
          draw();
        }

        if (seams.splitX && seams.splitY) {
          canvas.dataset.cursor = 'move';
          return;
        }
        if (seams.splitX) {
          canvas.dataset.cursor = 'col-resize';
          return;
        }
        if (seams.splitY) {
          canvas.dataset.cursor = 'row-resize';
          return;
        }
        if (wall.findLeafAt(px, py)) {
          canvas.dataset.cursor = 'grab';
          return;
        }
      } else {
        hoveredSplitX = null;
        hoveredSplitY = null;
        if (prevX || prevY) {
          draw();
        }
      }

      delete canvas.dataset.cursor;
    }

    function onPointerDown(event: PointerEvent): void {
      if (event.button !== 0 && event.pointerType === 'mouse') {
        return;
      }

      sound.muted = prefersReducedMotion();
      sound.unlock();

      const bounds = getBounds();
      const px = event.clientX - bounds.left;
      const py = event.clientY - bounds.top;
      const now = performance.now();

      try {
        canvas.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic headless events may omit active pointer registration
      }

      const hitRadius = event.pointerType === 'touch' ? 20 : 13;
      const { splitX, splitY } = wall.findSeamsNear(px, py, hitRadius);

      if (splitX) {
        splitX.heldCount++;
        splitX.velocity = 0;
      }
      if (splitY) {
        splitY.heldCount++;
        splitY.velocity = 0;
      }

      wall.setLightFocus(px, py, 0.16);

      sessions.set(event.pointerId, {
        pointerId: event.pointerId,
        splitX,
        splitY,
        seamOffsetX: splitX ? splitX.seamPos - px : 0,
        seamOffsetY: splitY ? splitY.seamPos - py : 0,
        startX: px,
        startY: py,
        lastX: px,
        lastY: py,
        vx: 0,
        vy: 0,
        travel: 0,
        downTime: now,
        lastMoveTime: now,
      });

      draw();
      ensureRunning();
      updateCursor(event.clientX, event.clientY);
    }

    function onPointerMove(event: PointerEvent): void {
      const session = sessions.get(event.pointerId);
      if (!session) {
        updateCursor(event.clientX, event.clientY);
        return;
      }

      const bounds = getBounds();
      const px = event.clientX - bounds.left;
      const py = event.clientY - bounds.top;
      const now = performance.now();
      const dtSec = Math.max(0.004, (now - session.lastMoveTime) / 1000);

      const dx = px - session.lastX;
      const dy = py - session.lastY;
      session.travel += Math.hypot(dx, dy);

      session.vx = session.vx * 0.42 + (dx / dtSec) * 0.58;
      session.vy = session.vy * 0.42 + (dy / dtSec) * 0.58;

      wall.setLightFocus(px, py, Math.min(0.14, Math.hypot(dx, dy) * 0.004));

      if (session.splitX || session.splitY) {
        wall.modified = true;
        if (session.splitX) {
          const s = session.splitX;
          const avail = Math.max(20, s.bounds.w - wall.gap);
          const targetSeamX = px + session.seamOffsetX;
          const rawRatio = (targetSeamX - s.bounds.x - wall.gap * 0.5) / avail;
          const nextRatio = Math.max(s.minRatio, Math.min(s.maxRatio, rawRatio));
          const ratioVel = (nextRatio - s.ratio) / dtSec;
          const hitStop = (rawRatio <= s.minRatio && session.vx < -520) || (rawRatio >= s.maxRatio && session.vx > 520);
          s.ratio = nextRatio;
          s.restRatio = nextRatio;
          wall.propagateChildRipple(s, ratioVel);
          if (Math.abs(dx) > 1.2) {
            sound.playSeamGlide(nextRatio, Math.abs(ratioVel), wall.worldIndex);
          }
          if (hitStop) {
            wall.advanceWorld();
          }
        }

        if (session.splitY) {
          const s = session.splitY;
          const avail = Math.max(20, s.bounds.h - wall.gap);
          const targetSeamY = py + session.seamOffsetY;
          const rawRatio = (targetSeamY - s.bounds.y - wall.gap * 0.5) / avail;
          const nextRatio = Math.max(s.minRatio, Math.min(s.maxRatio, rawRatio));
          const ratioVel = (nextRatio - s.ratio) / dtSec;
          const hitStop = (rawRatio <= s.minRatio && session.vy < -520) || (rawRatio >= s.maxRatio && session.vy > 520);
          s.ratio = nextRatio;
          s.restRatio = nextRatio;
          wall.propagateChildRipple(s, ratioVel);
          if (Math.abs(dy) > 1.2) {
            sound.playSeamGlide(nextRatio, Math.abs(ratioVel), wall.worldIndex);
          }
          if (hitStop) {
            wall.advanceWorld();
          }
        }

        wall.layout();
        draw();
        syncHandles();
        ensureRunning();
      } else if (session.travel >= 5) {
        wall.shoveAt(px, py, dx, dy, session.vx, session.vy);
        const speed = Math.hypot(session.vx, session.vy) / 550;
        if (Math.hypot(dx, dy) > 2.2) {
          sound.playSeamGlide(px / Math.max(1, wall.width), speed, wall.worldIndex);
        }
        draw();
        syncHandles();
        ensureRunning();
      }

      session.lastX = px;
      session.lastY = py;
      session.lastMoveTime = now;
      updateCursor(event.clientX, event.clientY);
    }

    function finishPointer(event: PointerEvent, cancelled: boolean): void {
      const session = sessions.get(event.pointerId);
      if (!session) return;
      sessions.delete(event.pointerId);

      const now = performance.now();
      const elapsed = now - session.downTime;
      const idleMs = now - session.lastMoveTime;
      const isTap = !cancelled && session.travel < 7 && elapsed < 290;

      if (session.splitX) {
        const s = session.splitX;
        s.heldCount = Math.max(0, s.heldCount - 1);
        if (!cancelled && !isTap && idleMs <= 70 && !prefersReducedMotion()) {
          const avail = Math.max(40, s.bounds.w - wall.gap);
          const throwVel = Math.max(-3.6, Math.min(3.6, session.vx / avail));
          s.velocity = throwVel;
          s.restRatio = Math.max(s.minRatio, Math.min(s.maxRatio, s.ratio + throwVel * 0.09));
        }
      }

      if (session.splitY) {
        const s = session.splitY;
        s.heldCount = Math.max(0, s.heldCount - 1);
        if (!cancelled && !isTap && idleMs <= 70 && !prefersReducedMotion()) {
          const avail = Math.max(40, s.bounds.h - wall.gap);
          const throwVel = Math.max(-3.6, Math.min(3.6, session.vy / avail));
          s.velocity = throwVel;
          s.restRatio = Math.max(s.minRatio, Math.min(s.maxRatio, s.ratio + throwVel * 0.09));
        }
      }

      if (isTap) {
        const leaf = wall.findLeafAt(session.startX, session.startY);
        if (leaf) {
          wall.reducedMotion = prefersReducedMotion();
          sound.muted = wall.reducedMotion;
          const areaFrac = (leaf.bounds.w * leaf.bounds.h) / Math.max(1, wall.width * wall.height);
          const expanded = wall.toggleFocusLeaf(leaf);
          wall.setLightFocus(session.startX, session.startY, 0.35);
          sound.playUnfurl(areaFrac, expanded, wall.worldIndex);
          announce(expanded ? 'Opened block' : 'Restored block proportions');
        }
      }

      draw();
      syncHandles();
      ensureRunning();
      updateCursor(event.clientX, event.clientY);
    }

    function onPointerLeave(): void {
      hoveredSplitX = null;
      hoveredSplitY = null;
      if (sessions.size === 0) {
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
      wall.resize(w, h, getTopInset());
      draw();
      syncHandles();
    });
    resizeObserver.observe(stage);

    syncCanvasSize(initW, initH);
    wall.layout();
    draw();
    syncHandles();
    ensureRunning();

    return {
      reset() {
        for (const s of sessions.values()) {
          if (s.splitX) s.splitX.heldCount = 0;
          if (s.splitY) s.splitY.heldCount = 0;
        }
        sessions.clear();
        hoveredSplitX = null;
        hoveredSplitY = null;
        delete canvas.dataset.cursor;
        wall.reducedMotion = prefersReducedMotion();
        sound.muted = wall.reducedMotion;
        wall.reset();
        syncPaletteRgb();
        draw();
        syncHandles();
        ensureRunning();
      },

      onThemeChange() {
        wall.refreshPalette();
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
