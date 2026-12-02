import type { PieceDefinition, PieceMountContext } from '../../gallery/types.ts';
import { CleavePhysics, type CleaveBlock } from './physics.ts';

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
  base: RgbColor;
  primary: RgbColor;
  secondary: RgbColor;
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
  return { r: 244, g: 247, b: 255 };
}

function mixRgbObj(a: RgbColor, b: RgbColor, t: number): RgbColor {
  const k = Math.max(0, Math.min(1, t));
  return {
    r: Math.round(a.r + (b.r - a.r) * k),
    g: Math.round(a.g + (b.g - a.g) * k),
    b: Math.round(a.b + (b.b - a.b) * k),
  };
}

function rgbaOf(color: RgbColor, alpha: number): string {
  return `rgba(${color.r}, ${color.g}, ${color.b}, ${alpha.toFixed(3)})`;
}

function easeInOutQuad(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

/** Subtle frosted architectural glass micro-grain (cached 96x96 tile, zero hexes) */
function buildGrainPattern(
  ctx: CanvasRenderingContext2D,
  lightRgb: RgbColor,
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
    const bright = v > 0.5;
    const c = bright ? lightRgb : groundRgb;
    data[i] = c.r;
    data[i + 1] = c.g;
    data[i + 2] = c.b;
    data[i + 3] = Math.round(Math.abs(v - 0.5) * 18); // Whisper-subtle frosted texture (~0..9 alpha)
  }
  tctx.putImageData(img, 0, 0);
  return ctx.createPattern(tile, 'repeat');
}

export const cleavePiece: PieceDefinition = {
  id: 'cleave',
  title: 'Cleave',
  hint: 'Drag or fling the slabs · hit walls to shift the light',
  theme: 'dark',

  mount(context: PieceMountContext) {
    const { stage, getTopInset, prefersReducedMotion } = context;

    const canvas = document.createElement('canvas');
    canvas.className = 'stage-canvas';
    canvas.id = 'cleave-canvas';
    canvas.setAttribute('aria-label', 'Cleave living light-field block study');

    const anchorLayer = document.createElement('div');
    anchorLayer.className = 'anchor-layer';

    stage.append(canvas, anchorLayer);

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D canvas context unavailable.');
    }

    const fieldCanvas = document.createElement('canvas');
    const fieldCtx = fieldCanvas.getContext('2d');
    if (!fieldCtx) {
      throw new Error('Offscreen 2D canvas context unavailable.');
    }

    const getBounds = () => stage.getBoundingClientRect();
    const getDpr = () => Math.min(2, Math.max(1, window.devicePixelRatio || 1));

    const initRect = getBounds();
    const initW = Math.max(320, initRect.width || window.innerWidth);
    const initH = Math.max(240, initRect.height || window.innerHeight);

    const physics = new CleavePhysics(initW, initH, getTopInset(), prefersReducedMotion());

    let groundRgb = parseCssColor(physics.palette.ground);
    let veilLightRgb = parseCssColor(physics.palette.veilLight);
    let parsedMoods: ParsedMood[] = [];
    let grainPattern: CanvasPattern | null = null;

    function syncPaletteRgb(): void {
      groundRgb = parseCssColor(physics.palette.ground);
      veilLightRgb = parseCssColor(physics.palette.veilLight);
      parsedMoods = physics.palette.moods.map((m) => ({
        base: parseCssColor(m.base),
        primary: parseCssColor(m.primary),
        secondary: parseCssColor(m.secondary),
      }));
      if (ctx) {
        grainPattern = buildGrainPattern(ctx, veilLightRgb, groundRgb);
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
      fieldCanvas.width = Math.max(140, Math.round(w / 3));
      fieldCanvas.height = Math.max(100, Math.round(h / 3));
    }

    /** Paint ONE pure, additive living light-field shared across the entire canvas */
    function renderSharedLightField(): void {
      if (!fieldCtx || parsedMoods.length === 0) return;
      const fw = fieldCanvas.width;
      const fh = fieldCanvas.height;
      const sx = fw / Math.max(1, physics.width);
      const sy = fh / Math.max(1, physics.height);

      const prevMood = parsedMoods[physics.prevMoodIndex % parsedMoods.length];
      const nextMood = parsedMoods[physics.moodIndex % parsedMoods.length];
      const mt = easeInOutQuad(physics.moodBlend);

      const baseRgb = mixRgbObj(prevMood.base, nextMood.base, mt);
      const primaryRgb = mixRgbObj(prevMood.primary, nextMood.primary, mt);
      const secondaryRgb = mixRgbObj(prevMood.secondary, nextMood.secondary, mt);

      fieldCtx.setTransform(1, 0, 0, 1, 0, 0);
      fieldCtx.globalCompositeOperation = 'source-over';

      // 1. Pure nocturnal base sky transitioning cleanly to luminous frosted lower horizon
      const tilt = (physics.packCenterX / Math.max(1, physics.width) - 0.5) * 0.35;
      const skyGrad = fieldCtx.createLinearGradient(
        fw * (0.5 - tilt),
        0,
        fw * (0.5 + tilt),
        fh,
      );
      skyGrad.addColorStop(0, rgbaOf(baseRgb, 1));
      skyGrad.addColorStop(0.45, rgbaOf(mixRgbObj(baseRgb, primaryRgb, 0.14), 1));
      skyGrad.addColorStop(0.84, rgbaOf(mixRgbObj(baseRgb, veilLightRgb, 0.42), 1));
      skyGrad.addColorStop(1, rgbaOf(mixRgbObj(baseRgb, veilLightRgb, 0.82), 1));
      fieldCtx.fillStyle = skyGrad;
      fieldCtx.fillRect(0, 0, fw, fh);

      // 2. Optical additive ('screen') compositing so overlapping light stays pure & radiant, never muddy
      fieldCtx.globalCompositeOperation = 'screen';

      // Frosted alabaster pavilion flanks framing the outer edges of the slab cluster
      const pMinX = physics.packMinX * sx;
      const pMaxX = physics.packMaxX * sx;
      const pSpanX = Math.max(24, pMaxX - pMinX);
      const flankGrad = fieldCtx.createLinearGradient(pMinX, 0, pMaxX, 0);
      flankGrad.addColorStop(0, rgbaOf(veilLightRgb, 0.62));
      flankGrad.addColorStop(0.18, rgbaOf(veilLightRgb, 0.08));
      flankGrad.addColorStop(0.5, rgbaOf(veilLightRgb, 0));
      flankGrad.addColorStop(0.82, rgbaOf(veilLightRgb, 0.08));
      flankGrad.addColorStop(1, rgbaOf(veilLightRgb, 0.62));
      fieldCtx.fillStyle = flankGrad;
      fieldCtx.fillRect(Math.max(0, pMinX - pSpanX * 0.25), 0, pSpanX * 1.5, fh);

      // Living harmonic cores (primary + secondary + alabaster veil)
      const baseRef = Math.min(fw, fh);
      for (const node of physics.lightNodes) {
        const rgb =
          node.role === 'primary'
            ? primaryRgb
            : node.role === 'secondary'
              ? secondaryRgb
              : veilLightRgb;

        const nx = node.x * sx;
        const ny = node.y * sy;
        const speed = Math.hypot(node.vx, node.vy);
        const stretch = 1 + Math.min(0.48, speed / 680);
        const rad = Math.max(30, baseRef * node.radiusScale);

        fieldCtx.save();
        fieldCtx.translate(nx, ny);
        if (speed > 8) {
          fieldCtx.rotate(Math.atan2(node.vy, node.vx));
        }
        fieldCtx.scale(rad * stretch, rad / Math.sqrt(stretch));
        const g = fieldCtx.createRadialGradient(0, 0, 0.02, 0, 0, 1);
        g.addColorStop(0, rgbaOf(rgb, node.alpha));
        g.addColorStop(0.38, rgbaOf(rgb, node.alpha * 0.66));
        g.addColorStop(0.74, rgbaOf(rgb, node.alpha * 0.2));
        g.addColorStop(1, rgbaOf(rgb, 0));
        fieldCtx.fillStyle = g;
        fieldCtx.fillRect(-1, -1, 2, 2);
        fieldCtx.restore();
      }

      // Luminous slipstream wakes painted by moving slabs
      for (const wake of physics.wakes) {
        const rgb = wake.role === 'primary' ? primaryRgb : secondaryRgb;
        const wx = wake.x * sx;
        const wy = wake.y * sy;
        const wr = Math.max(18, wake.radius * ((sx + sy) * 0.5));
        const a = wake.life * wake.life * 0.42;

        fieldCtx.save();
        fieldCtx.translate(wx, wy);
        fieldCtx.scale(wr, wr);
        const wg = fieldCtx.createRadialGradient(0, 0, 0.05, 0, 0, 1);
        wg.addColorStop(0, rgbaOf(mixRgbObj(rgb, veilLightRgb, 0.35), a));
        wg.addColorStop(0.55, rgbaOf(rgb, a * 0.45));
        wg.addColorStop(1, rgbaOf(rgb, 0));
        fieldCtx.fillStyle = wg;
        fieldCtx.fillRect(-1, -1, 2, 2);
        fieldCtx.restore();
      }

      // Subtle living warmth beneath hovering cursor
      if (physics.hoverEnergy > 0.02) {
        const hx = physics.hoverX * sx;
        const hy = physics.hoverY * sy;
        const hr = Math.max(26, baseRef * 0.34);
        const ha = physics.hoverEnergy * 0.24;

        fieldCtx.save();
        fieldCtx.translate(hx, hy);
        fieldCtx.scale(hr, hr);
        const hg = fieldCtx.createRadialGradient(0, 0, 0.04, 0, 0, 1);
        hg.addColorStop(0, rgbaOf(veilLightRgb, ha));
        hg.addColorStop(0.5, rgbaOf(secondaryRgb, ha * 0.55));
        hg.addColorStop(1, rgbaOf(secondaryRgb, 0));
        fieldCtx.fillStyle = hg;
        fieldCtx.fillRect(-1, -1, 2, 2);
        fieldCtx.restore();
      }

      // Wall-impact chromatic tide blooms washing across the shared canvas
      for (const bloom of physics.blooms) {
        const mood = parsedMoods[bloom.moodIndex % parsedMoods.length] ?? nextMood;
        const fade = Math.pow(1 - bloom.progress, 1.45) * bloom.strength;
        const bx = bloom.x * sx;
        const by = bloom.y * sy;
        const br = Math.max(20, bloom.radius * ((sx + sy) * 0.5));

        fieldCtx.save();
        fieldCtx.translate(bx, by);
        fieldCtx.scale(br, br);
        const bg = fieldCtx.createRadialGradient(0, 0, 0.04, 0, 0, 1);
        bg.addColorStop(0, rgbaOf(veilLightRgb, fade * 0.78));
        bg.addColorStop(0.36, rgbaOf(mood.primary, fade * 0.72));
        bg.addColorStop(0.75, rgbaOf(mood.secondary, fade * 0.26));
        bg.addColorStop(1, rgbaOf(mood.secondary, 0));
        fieldCtx.fillStyle = bg;
        fieldCtx.fillRect(-1, -1, 2, 2);
        fieldCtx.restore();
      }

      fieldCtx.globalCompositeOperation = 'source-over';
    }

    function draw(): void {
      if (!ctx) return;

      renderSharedLightField();

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = physics.palette.ground;
      ctx.fillRect(0, 0, physics.width, physics.height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      // Draw non-held slabs first, then held slabs elevated on top;
      // every slab acts as an optical glass window onto the SAME living light-field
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

          if (isHeld) {
            ctx.save();
            ctx.shadowColor = rgbaOf(groundRgb, 0.8);
            ctx.shadowBlur = 28;
            ctx.shadowOffsetX = 0;
            ctx.shadowOffsetY = 12;
            ctx.fillStyle = rgbaOf(groundRgb, 0.96);
            ctx.beginPath();
            ctx.roundRect(x, y, drawW, drawH, r);
            ctx.fill();
            ctx.restore();
          }

          // Clip to slab and sample the shared living gradient with subtle thick-glass optical refraction
          ctx.save();
          ctx.beginPath();
          ctx.roundRect(x, y, drawW, drawH, r);
          ctx.clip();

          const refractX = Math.max(-24, Math.min(24, b.vx * 0.02));
          const refractY = Math.max(-24, Math.min(24, b.vy * 0.02));
          const lensScale = isHeld ? 1.04 : 1.022;
          ctx.translate(b.x, b.y);
          ctx.scale(lensScale, lensScale);
          ctx.translate(-b.x + refractX, -b.y + refractY);
          ctx.drawImage(fieldCanvas, 0, 0, physics.width, physics.height);

          // Whisper-subtle frosted architectural grain so gradients feel photographic, never banded
          if (grainPattern) {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.fillStyle = grainPattern;
            ctx.fillRect(x, y, drawW, drawH);
          }
          ctx.restore();

          // Crisp architectural glass edge catchlight
          ctx.save();
          ctx.strokeStyle = rgbaOf(veilLightRgb, isHeld ? 0.42 : 0.18);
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
            const target = physics.blocks.find((item) => item.id === b.id);
            if (!target) return;

            const step = event.shiftKey ? 70 : 32;
            let moved = false;
            if (event.key === 'ArrowLeft') {
              target.vx -= step * 11;
              moved = true;
            } else if (event.key === 'ArrowRight') {
              target.vx += step * 11;
              moved = true;
            } else if (event.key === 'ArrowUp') {
              target.vy -= step * 11;
              moved = true;
            } else if (event.key === 'ArrowDown') {
              target.vy += step * 11;
              moved = true;
            }

            if (moved) {
              event.preventDefault();
              physics.modified = true;
              physics.wake(2.0);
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

      physics.reducedMotion = prefersReducedMotion();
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
      physics.wake(1.8);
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
          // Buoyant, crisp throw velocity preserving exact flick angle
          let vx = rawVx * 1.05;
          let vy = rawVy * 1.05;
          const speed = Math.hypot(vx, vy);
          if (speed > 1550) {
            const scale = 1550 / speed;
            vx *= scale;
            vy *= scale;
          }
          physics.releaseBlock(block, vx, vy);
        }
      }

      if (event.pointerType !== 'mouse') {
        physics.setPointerHover(physics.hoverX, physics.hoverY, false);
      }
      physics.wake(2.2);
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
        physics.reset();
        syncPaletteRgb();
        draw();
        syncHandles();
        ensureRunning();
      },

      destroy() {
        window.cancelAnimationFrame(rafId);
        resizeObserver.disconnect();
        canvas.remove();
        anchorLayer.remove();
      },
    };
  },
};
