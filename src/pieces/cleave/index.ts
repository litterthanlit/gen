import type { PieceDefinition, PieceMountContext } from '../../gallery/types.ts';
import { CleavePhysics, type CleaveBlock } from './physics.ts';

interface PointerSession {
  pointerId: number;
  block: CleaveBlock | null;
  offsetX: number;
  offsetY: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  vx: number;
  vy: number;
  travel: number;
  downTime: number;
  lastMoveTime: number;
  holdTimer: number;
  fusedDuringHold: boolean;
  slicedIds: Set<number>;
  samples: Array<{ x: number; y: number; t: number }>;
}

interface BladePoint {
  x: number;
  y: number;
  life: number;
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

function buildFlutePattern(
  ctx: CanvasRenderingContext2D,
  lightRgb: RgbColor,
  groundRgb: RgbColor,
): CanvasPattern | null {
  const tile = document.createElement('canvas');
  tile.width = 4;
  tile.height = 4;
  const tctx = tile.getContext('2d');
  if (!tctx) return null;

  // Fine architectural vertical reed-glass ribs (4px pitch)
  tctx.fillStyle = rgbaOf(lightRgb, 0.13);
  tctx.fillRect(0, 0, 1, 4);
  tctx.fillStyle = rgbaOf(groundRgb, 0.22);
  tctx.fillRect(2, 0, 1, 4);

  return ctx.createPattern(tile, 'repeat');
}

const FUSE_HOLD_MS = 360;
const FUSE_PREVIEW_START_MS = 75;

export const cleavePiece: PieceDefinition = {
  id: 'cleave',
  title: 'Cleave',
  hint: 'Swipe to slice · fling to break · hold to fuse',
  theme: 'dark',

  mount(context: PieceMountContext) {
    const { stage, getTopInset, announce, prefersReducedMotion } = context;

    const canvas = document.createElement('canvas');
    canvas.className = 'stage-canvas';
    canvas.id = 'cleave-canvas';
    canvas.setAttribute('aria-label', 'Cleave luminous fluted-glass block study');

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

    const physics = new CleavePhysics(initW, initH, getTopInset(), prefersReducedMotion());

    let groundRgb = parseCssColor(physics.palette.ground);
    let glassDarkRgb = parseCssColor(physics.palette.glassDark);
    let glassMidRgb = parseCssColor(physics.palette.glassMid);
    let glassLightRgb = parseCssColor(physics.palette.glassLight);
    let toneRgbs = physics.palette.tones.map(parseCssColor);
    let flutePattern = buildFlutePattern(ctx, glassLightRgb, groundRgb);

    function syncPaletteRgb(): void {
      groundRgb = parseCssColor(physics.palette.ground);
      glassDarkRgb = parseCssColor(physics.palette.glassDark);
      glassMidRgb = parseCssColor(physics.palette.glassMid);
      glassLightRgb = parseCssColor(physics.palette.glassLight);
      toneRgbs = physics.palette.tones.map(parseCssColor);
      if (ctx) {
        flutePattern = buildFlutePattern(ctx, glassLightRgb, groundRgb);
      }
    }

    const sessions = new Map<number, PointerSession>();
    const handleButtons = new Map<number, HTMLButtonElement>();
    const bladeTrail: BladePoint[] = [];
    let dpr = getDpr();
    let rafId = 0;
    let running = false;
    let lastTime = performance.now();

    function syncCanvasSize(w: number, h: number): void {
      dpr = getDpr();
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
    }

    function drawGlassBlock(
      c: CanvasRenderingContext2D,
      b: CleaveBlock,
      x: number,
      y: number,
      drawW: number,
      drawH: number,
      r: number,
      isHeld: boolean,
    ): void {
      const prevRgb = toneRgbs[b.prevToneIndex % toneRgbs.length] ?? toneRgbs[0];
      const nextRgb = toneRgbs[b.toneIndex % toneRgbs.length] ?? toneRgbs[0];
      const coreRgb = mixRgbObj(prevRgb, nextRgb, easeInOutQuad(b.toneBlend));

      // Subtle darkroom elevation behind held glass block
      if (isHeld) {
        c.save();
        c.shadowColor = rgbaOf(groundRgb, 0.72);
        c.shadowBlur = 24;
        c.shadowOffsetX = 0;
        c.shadowOffsetY = 10;
        c.fillStyle = rgbaOf(glassDarkRgb, 0.95);
        c.beginPath();
        c.roundRect(x, y, drawW, drawH, r);
        c.fill();
        c.restore();
      }

      c.save();
      c.beginPath();
      c.roundRect(x, y, drawW, drawH, r);
      c.clip();

      // A. Architectural backlit glass veil: deep nocturnal top -> cool mist -> luminous alabaster base
      const tiltX = b.lightX * drawW * 0.22;
      const bodyGrad = c.createLinearGradient(
        x + drawW * 0.5 - tiltX,
        y,
        x + drawW * 0.5 + tiltX,
        y + drawH,
      );
      bodyGrad.addColorStop(0, rgbaOf(glassDarkRgb, 1));
      bodyGrad.addColorStop(0.24, rgbaOf(glassMidRgb, 0.96));
      bodyGrad.addColorStop(0.72, rgbaOf(mixRgbObj(glassMidRgb, glassLightRgb, 0.68), 0.96));
      bodyGrad.addColorStop(0.92, rgbaOf(mixRgbObj(glassMidRgb, glassLightRgb, 0.9), 0.98));
      bodyGrad.addColorStop(1, rgbaOf(glassLightRgb, 1));
      c.fillStyle = bodyGrad;
      c.fillRect(x, y, drawW, drawH);

      // B. Luminous frosted side flanks (echoing translucent alabaster pavilion edges)
      const leftBoost = Math.max(0.28, Math.min(0.76, 0.52 - b.lightX * 0.28));
      const rightBoost = Math.max(0.28, Math.min(0.76, 0.52 + b.lightX * 0.28));
      const flankGrad = c.createLinearGradient(x, y, x + drawW, y);
      flankGrad.addColorStop(0, rgbaOf(glassLightRgb, leftBoost));
      flankGrad.addColorStop(0.24, rgbaOf(glassLightRgb, 0));
      flankGrad.addColorStop(0.76, rgbaOf(glassLightRgb, 0));
      flankGrad.addColorStop(1, rgbaOf(glassLightRgb, rightBoost));
      c.fillStyle = flankGrad;
      c.fillRect(x, y, drawW, drawH);

      // C. Moving diffused internal luminous core (soft elliptical radial gradient)
      const coreX = x + drawW * (0.5 + b.lightX * 0.42);
      const coreY = y + drawH * (0.54 + b.lightY * 0.36);
      const radX = Math.max(18, drawW * 0.56);
      const radY = Math.max(18, drawH * 0.58);

      c.save();
      c.translate(coreX, coreY);
      c.scale(radX, radY);
      const coreGrad = c.createRadialGradient(0, 0, 0.02, 0, 0, 1);
      coreGrad.addColorStop(0, rgbaOf(coreRgb, 0.94));
      coreGrad.addColorStop(0.42, rgbaOf(coreRgb, 0.68));
      coreGrad.addColorStop(0.78, rgbaOf(coreRgb, 0.22));
      coreGrad.addColorStop(1, rgbaOf(coreRgb, 0));
      c.fillStyle = coreGrad;
      c.fillRect(-1, -1, 2, 2);
      c.restore();

      // D. Wall-impact directional light splash washing inward from the struck edge
      if (b.wallPulse > 0.005 && b.wallHitSide !== 0) {
        const pAlpha = b.wallPulse * 0.82;
        const splashRgb = mixRgbObj(coreRgb, glassLightRgb, 0.55);
        let wg: CanvasGradient;
        if (b.wallHitSide === 1) {
          wg = c.createLinearGradient(x, y, x + drawW * 0.55, y);
        } else if (b.wallHitSide === 2) {
          wg = c.createLinearGradient(x + drawW, y, x + drawW * 0.45, y);
        } else if (b.wallHitSide === 3) {
          wg = c.createLinearGradient(x, y, x, y + drawH * 0.55);
        } else {
          wg = c.createLinearGradient(x, y + drawH, x, y + drawH * 0.45);
        }
        wg.addColorStop(0, rgbaOf(glassLightRgb, pAlpha));
        wg.addColorStop(0.35, rgbaOf(splashRgb, pAlpha * 0.65));
        wg.addColorStop(1, rgbaOf(coreRgb, 0));
        c.fillStyle = wg;
        c.fillRect(x, y, drawW, drawH);
      }

      // E. Fine vertical fluted-glass architectural ribs
      if (flutePattern) {
        c.save();
        c.translate(Math.round(x), Math.round(y));
        c.fillStyle = flutePattern;
        c.fillRect(0, 0, drawW + 4, drawH + 4);
        c.restore();
      }

      c.restore();

      // F. Crisp frosted architectural edge rim
      const rimAlpha = isHeld ? 0.52 : 0.24 + b.wallPulse * 0.36;
      c.save();
      c.strokeStyle = rgbaOf(glassLightRgb, rimAlpha);
      c.lineWidth = 1;
      c.beginPath();
      c.roundRect(x + 0.5, y + 0.5, Math.max(1, drawW - 1), Math.max(1, drawH - 1), r);
      c.stroke();
      c.restore();
    }

    function draw(): void {
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = physics.palette.ground;
      ctx.fillRect(0, 0, physics.width, physics.height);

      const preview = physics.fusePreview;
      const easedPull = preview && !physics.reducedMotion ? easeInOutQuad(preview.progress) : 0;

      // 1. Draw non-held fluted glass slabs first, then held slabs elevated on top
      for (let pass = 0; pass < 2; pass++) {
        for (const b of physics.blocks) {
          const isHeld = b.heldByPointer !== null;
          if ((pass === 0 && isHeld) || (pass === 1 && !isHeld)) {
            continue;
          }

          let visualDx = 0;
          let visualDy = 0;
          let holdCompression = 1;
          if (preview && easedPull > 0) {
            if (b.id === preview.partnerId) {
              const shift = physics.gap * 0.72 * easedPull;
              visualDx = preview.dirX * shift;
              visualDy = preview.dirY * shift;
            } else if (b.id === preview.heldId) {
              const shift = physics.gap * 0.28 * easedPull;
              visualDx = -preview.dirX * shift;
              visualDy = -preview.dirY * shift;
              holdCompression = 1 - 0.012 * easedPull;
            }
          }

          const sx = b.pop * b.deform * holdCompression;
          const sy = (b.pop / b.deform) * holdCompression;
          const drawW = Math.max(6, b.w * sx);
          const drawH = Math.max(6, b.h * sy);
          const x = b.x + visualDx - drawW * 0.5;
          const y = b.y + visualDy - drawH * 0.5;
          const r = Math.min(3, Math.min(drawW, drawH) * 0.16);

          drawGlassBlock(ctx, b, x, y, drawW, drawH, r, isHeld);
        }
      }

      // 2. Razor-thin luminous alabaster blade trail during swipe-to-slice
      if (bladeTrail.length >= 2 && !physics.reducedMotion) {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (let i = 1; i < bladeTrail.length; i++) {
          const p0 = bladeTrail[i - 1];
          const p1 = bladeTrail[i];
          const life = Math.min(p0.life, p1.life);
          if (life <= 0.01) continue;
          ctx.strokeStyle = rgbaOf(glassLightRgb, life * 0.72);
          ctx.lineWidth = 0.8 + life * 1.8;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();
        }
        ctx.restore();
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
            physics.cancelOpeningCleave();
            const target = physics.blocks.find((item) => item.id === b.id);
            if (!target) return;

            if (event.key === 'Enter' || event.code === 'Space') {
              event.preventDefault();
              if (event.shiftKey) {
                const merged = physics.fuseWithNearestNeighbor(target);
                if (merged) {
                  syncHandles();
                  handleButtons.get(merged.id)?.focus();
                  ensureRunning();
                  announce('Fused two blocks');
                }
              } else if (physics.cleaveBlock(target, target.x, target.y)) {
                syncHandles();
                const newest = physics.blocks[physics.blocks.length - 2];
                if (newest) handleButtons.get(newest.id)?.focus();
                ensureRunning();
                announce('Split block');
              }
              return;
            }

            const step = event.shiftKey ? 78 : 34;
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
              physics.wake(1.6);
              ensureRunning();
            }
          });

          handleButtons.set(b.id, btn);
          anchorLayer.appendChild(btn);
        }

        if (!anchorLayer.contains(document.activeElement)) {
          anchorLayer.appendChild(btn);
        }

        const label = `Block ${i + 1} of ${ordered.length}, ${Math.round(b.w)} by ${Math.round(b.h)} pixels`;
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

    function updateActiveFusePreview(now: number): void {
      let updated = false;
      for (const s of sessions.values()) {
        if (s.block && !s.fusedDuringHold && s.travel < 7) {
          const heldMs = now - s.downTime;
          if (heldMs > FUSE_PREVIEW_START_MS) {
            const p = (heldMs - FUSE_PREVIEW_START_MS) / (FUSE_HOLD_MS - FUSE_PREVIEW_START_MS);
            physics.updateFusePreview(s.block, p);
            updated = true;
            break;
          }
        }
      }
      if (!updated && physics.fusePreview !== null) {
        physics.clearFusePreview();
      }
    }

    function stepBladeTrail(dt: number): void {
      for (let i = bladeTrail.length - 1; i >= 0; i--) {
        bladeTrail[i].life -= dt * 4.4;
        if (bladeTrail[i].life <= 0) {
          bladeTrail.splice(i, 1);
        }
      }
    }

    function tick(now: number): void {
      const dt = Math.min(0.032, Math.max(0.002, (now - lastTime) / 1000));
      lastTime = now;

      physics.reducedMotion = prefersReducedMotion();
      updateActiveFusePreview(now);
      stepBladeTrail(dt);
      physics.step(dt);
      draw();
      syncHandles();

      if (physics.isAwake() || sessions.size > 0 || bladeTrail.length > 0) {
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

      physics.cancelOpeningCleave();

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
        startX: px,
        startY: py,
        lastX: px,
        lastY: py,
        vx: 0,
        vy: 0,
        travel: 0,
        downTime: now,
        lastMoveTime: now,
        holdTimer: 0,
        fusedDuringHold: false,
        slicedIds: new Set<number>(),
        samples: [{ x: px, y: py, t: now }],
      };

      if (hit && hit.heldByPointer === null) {
        physics.grabBlock(hit, event.pointerId);
        session.block = hit;
        session.offsetX = hit.x - px;
        session.offsetY = hit.y - py;

        session.holdTimer = window.setTimeout(() => {
          if (session.travel < 7 && session.block) {
            const merged = physics.fuseWithNearestNeighbor(session.block);
            if (merged) {
              session.block = merged;
              session.offsetX = merged.x - session.lastX;
              session.offsetY = merged.y - session.lastY;
              merged.heldTargetX = merged.x;
              merged.heldTargetY = merged.y;
              session.fusedDuringHold = true;
              announce('Fused two blocks');
              ensureRunning();
            }
          }
        }, FUSE_HOLD_MS);
      } else {
        bladeTrail.length = 0;
        bladeTrail.push({ x: px, y: py, life: 1 });
      }

      sessions.set(event.pointerId, session);
      updateCursor(event.clientX, event.clientY);
      physics.wake(1.4);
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

      if (session.travel >= 7) {
        window.clearTimeout(session.holdTimer);
        physics.clearFusePreview();
      }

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
        bladeTrail.push({ x: px, y: py, life: 1 });
        if (bladeTrail.length > 28) {
          bladeTrail.shift();
        }
        const sliced = physics.sliceSegment(
          session.lastX,
          session.lastY,
          px,
          py,
          session.slicedIds,
        );
        if (sliced > 0) {
          announce(sliced > 1 ? `Sliced ${sliced} blocks` : 'Split block');
        } else {
          physics.plow(px, py, session.vx, session.vy);
        }
      }

      session.lastX = px;
      session.lastY = py;
      session.lastMoveTime = now;
      ensureRunning();
    }

    function finishPointer(event: PointerEvent, cancelled: boolean): void {
      const session = sessions.get(event.pointerId);
      if (!session) return;
      window.clearTimeout(session.holdTimer);
      sessions.delete(event.pointerId);
      physics.clearFusePreview();

      const now = performance.now();
      const elapsed = now - session.downTime;
      const idleMs = now - session.lastMoveTime;

      if (session.block) {
        const block = session.block;

        if (!cancelled && !session.fusedDuringHold && session.travel < 7 && elapsed < 300) {
          physics.releaseBlock(block, 0, 0);
          if (physics.cleaveBlock(block, session.startX, session.startY)) {
            announce('Split block');
          }
        } else if (idleMs > 125 || cancelled) {
          physics.releaseBlock(block, 0, 0);
        } else {
          // Compute true release velocity from the recent 75ms sliding window (wind-up proof)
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
          let vx = rawVx * 1.18;
          let vy = rawVy * 1.18;
          const speed = Math.hypot(vx, vy);
          if (speed > 1850) {
            const scale = 1850 / speed;
            vx *= scale;
            vy *= scale;
          }
          physics.releaseBlock(block, vx, vy);
        }
      }

      physics.wake(1.8);
      ensureRunning();
      updateCursor(event.clientX, event.clientY);
    }

    function onPointerLeave(): void {
      if (sessions.size === 0) {
        delete canvas.dataset.cursor;
      }
    }

    function onWheel(): void {
      physics.cancelOpeningCleave();
    }

    function onWindowKeyDown(event: KeyboardEvent): void {
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      physics.cancelOpeningCleave();
    }

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', (e) => finishPointer(e, false));
    canvas.addEventListener('pointercancel', (e) => finishPointer(e, true));
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('wheel', onWheel, { passive: true });
    window.addEventListener('keydown', onWindowKeyDown);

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
        for (const s of sessions.values()) {
          window.clearTimeout(s.holdTimer);
        }
        sessions.clear();
        bladeTrail.length = 0;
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
        for (const s of sessions.values()) {
          window.clearTimeout(s.holdTimer);
        }
        window.removeEventListener('keydown', onWindowKeyDown);
        resizeObserver.disconnect();
        canvas.remove();
        anchorLayer.remove();
      },
    };
  },
};
