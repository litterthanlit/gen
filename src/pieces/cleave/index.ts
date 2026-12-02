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
  return { r: 235, g: 241, b: 248 };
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

export const cleavePiece: PieceDefinition = {
  id: 'cleave',
  title: 'Cleave',
  hint: 'Drag or fling the slabs',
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

    // Offscreen shared living gradient field (1/3 resolution upscaled smoothly for velvety gradients)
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
    let glassDarkRgb = parseCssColor(physics.palette.glassDark);
    let glassMidRgb = parseCssColor(physics.palette.glassMid);
    let glassLightRgb = parseCssColor(physics.palette.glassLight);
    let toneRgbs = physics.palette.tones.map(parseCssColor);

    function syncPaletteRgb(): void {
      groundRgb = parseCssColor(physics.palette.ground);
      glassDarkRgb = parseCssColor(physics.palette.glassDark);
      glassMidRgb = parseCssColor(physics.palette.glassMid);
      glassLightRgb = parseCssColor(physics.palette.glassLight);
      toneRgbs = physics.palette.tones.map(parseCssColor);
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
      fieldCanvas.width = Math.max(120, Math.round(w / 3));
      fieldCanvas.height = Math.max(90, Math.round(h / 3));
    }

    /** Paint ONE continuous living architectural gradient shared across the entire canvas */
    function renderSharedLightField(): void {
      if (!fieldCtx) return;
      const fw = fieldCanvas.width;
      const fh = fieldCanvas.height;
      const sx = fw / Math.max(1, physics.width);
      const sy = fh / Math.max(1, physics.height);

      fieldCtx.setTransform(1, 0, 0, 1, 0, 0);

      // 1. Base nocturnal pavilion sky: deep midnight top -> misty slate -> backlit alabaster lower horizon
      const centerOffsetNorm = (physics.packCenterX / Math.max(1, physics.width) - 0.5) * 0.45;
      const skyGrad = fieldCtx.createLinearGradient(
        fw * (0.5 - centerOffsetNorm),
        0,
        fw * (0.5 + centerOffsetNorm),
        fh,
      );
      skyGrad.addColorStop(0, rgbaOf(glassDarkRgb, 1));
      skyGrad.addColorStop(0.24, rgbaOf(glassMidRgb, 0.96));
      skyGrad.addColorStop(0.72, rgbaOf(mixRgbObj(glassMidRgb, glassLightRgb, 0.66), 0.98));
      skyGrad.addColorStop(0.92, rgbaOf(mixRgbObj(glassMidRgb, glassLightRgb, 0.9), 1));
      skyGrad.addColorStop(1, rgbaOf(glassLightRgb, 1));
      fieldCtx.fillStyle = skyGrad;
      fieldCtx.fillRect(0, 0, fw, fh);

      // 2. Soft luminous frosted flanks framing the living cluster
      const pMinX = physics.packMinX * sx;
      const pMaxX = physics.packMaxX * sx;
      const pSpanX = Math.max(24, pMaxX - pMinX);
      const flankGrad = fieldCtx.createLinearGradient(pMinX, 0, pMaxX, 0);
      flankGrad.addColorStop(0, rgbaOf(glassLightRgb, 0.64));
      flankGrad.addColorStop(0.2, rgbaOf(glassLightRgb, 0.08));
      flankGrad.addColorStop(0.5, rgbaOf(glassLightRgb, 0));
      flankGrad.addColorStop(0.8, rgbaOf(glassLightRgb, 0.08));
      flankGrad.addColorStop(1, rgbaOf(glassLightRgb, 0.64));
      fieldCtx.fillStyle = flankGrad;
      fieldCtx.fillRect(Math.max(0, pMinX - pSpanX * 0.25), 0, pSpanX * 1.5, fh);

      // 3. Living luminous cores drifting, stretching, and reacting to the moving slabs
      const baseRef = Math.min(fw, fh);
      for (const node of physics.lightNodes) {
        const prevRgb = toneRgbs[node.prevToneIndex % toneRgbs.length] ?? toneRgbs[0];
        const nextRgb = toneRgbs[node.toneIndex % toneRgbs.length] ?? toneRgbs[0];
        const rgb = mixRgbObj(prevRgb, nextRgb, easeInOutQuad(node.toneBlend));

        const nx = node.x * sx;
        const ny = node.y * sy;
        const speed = Math.hypot(node.vx, node.vy);
        const stretch = 1 + Math.min(0.45, speed / 700);
        const rad = Math.max(28, baseRef * node.radiusScale);

        fieldCtx.save();
        fieldCtx.translate(nx, ny);
        if (speed > 8) {
          fieldCtx.rotate(Math.atan2(node.vy, node.vx));
        }
        fieldCtx.scale(rad * stretch, rad / Math.sqrt(stretch));
        const g = fieldCtx.createRadialGradient(0, 0, 0.02, 0, 0, 1);
        g.addColorStop(0, rgbaOf(rgb, node.alpha));
        g.addColorStop(0.42, rgbaOf(rgb, node.alpha * 0.64));
        g.addColorStop(0.76, rgbaOf(rgb, node.alpha * 0.2));
        g.addColorStop(1, rgbaOf(rgb, 0));
        fieldCtx.fillStyle = g;
        fieldCtx.fillRect(-1, -1, 2, 2);
        fieldCtx.restore();
      }

      // 4. Wall-impact luminous blooms washing seamlessly across the shared field
      for (const bloom of physics.blooms) {
        const toneRgb = toneRgbs[bloom.toneIndex % toneRgbs.length] ?? glassLightRgb;
        const fade = Math.pow(1 - bloom.progress, 1.5) * bloom.strength;
        const bx = bloom.x * sx;
        const by = bloom.y * sy;
        const br = Math.max(16, bloom.radius * ((sx + sy) * 0.5));

        fieldCtx.save();
        fieldCtx.translate(bx, by);
        fieldCtx.scale(br, br);
        const bg = fieldCtx.createRadialGradient(0, 0, 0.04, 0, 0, 1);
        bg.addColorStop(0, rgbaOf(glassLightRgb, fade * 0.72));
        bg.addColorStop(0.38, rgbaOf(mixRgbObj(toneRgb, glassLightRgb, 0.3), fade * 0.58));
        bg.addColorStop(0.78, rgbaOf(toneRgb, fade * 0.2));
        bg.addColorStop(1, rgbaOf(toneRgb, 0));
        fieldCtx.fillStyle = bg;
        fieldCtx.fillRect(-1, -1, 2, 2);
        fieldCtx.restore();
      }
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
      // every slab clips into the SAME continuous shared gradient canvas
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
            ctx.shadowColor = rgbaOf(groundRgb, 0.78);
            ctx.shadowBlur = 28;
            ctx.shadowOffsetX = 0;
            ctx.shadowOffsetY = 12;
            ctx.fillStyle = rgbaOf(glassDarkRgb, 0.96);
            ctx.beginPath();
            ctx.roundRect(x, y, drawW, drawH, r);
            ctx.fill();
            ctx.restore();
          }

          // Reveal the living shared gradient canvas cleanly through this heavy slab
          ctx.save();
          ctx.beginPath();
          ctx.roundRect(x, y, drawW, drawH, r);
          ctx.clip();
          ctx.drawImage(fieldCanvas, 0, 0, physics.width, physics.height);
          ctx.restore();

          // Whisper-thin frosted catchlight edge defining the slab silhouette
          ctx.save();
          ctx.strokeStyle = rgbaOf(glassLightRgb, isHeld ? 0.36 : 0.15);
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

            const step = event.shiftKey ? 52 : 26;
            let moved = false;
            if (event.key === 'ArrowLeft') {
              target.vx -= step * 10;
              moved = true;
            } else if (event.key === 'ArrowRight') {
              target.vx += step * 10;
              moved = true;
            } else if (event.key === 'ArrowUp') {
              target.vy -= step * 10;
              moved = true;
            } else if (event.key === 'ArrowDown') {
              target.vy += step * 10;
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
          // Deliberate, weighty throw speed preserving exact angle
          let vx = rawVx * 0.92;
          let vy = rawVy * 0.92;
          const speed = Math.hypot(vx, vy);
          if (speed > 1280) {
            const scale = 1280 / speed;
            vx *= scale;
            vy *= scale;
          }
          physics.releaseBlock(block, vx, vy);
        }
      }

      physics.wake(2.2);
      ensureRunning();
      updateCursor(event.clientX, event.clientY);
    }

    function onPointerLeave(): void {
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
