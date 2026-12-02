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
  return { r: 20, g: 18, b: 16 };
}

function mixRgb(a: RgbColor, b: RgbColor, t: number, alpha = 1): string {
  const k = Math.max(0, Math.min(1, t));
  const r = Math.round(a.r + (b.r - a.r) * k);
  const g = Math.round(a.g + (b.g - a.g) * k);
  const bl = Math.round(a.b + (b.b - a.b) * k);
  return alpha >= 0.999 ? `rgb(${r}, ${g}, ${bl})` : `rgba(${r}, ${g}, ${bl}, ${alpha.toFixed(3)})`;
}

export const cleavePiece: PieceDefinition = {
  id: 'cleave',
  title: 'Cleave',
  hint: 'Fling into a corner to spawn cubes · tap to split · hold to fuse',
  theme: 'light',

  mount(context: PieceMountContext) {
    const { stage, getTopInset, announce, prefersReducedMotion } = context;

    const canvas = document.createElement('canvas');
    canvas.className = 'stage-canvas';
    canvas.id = 'cleave-canvas';
    canvas.setAttribute('aria-label', 'Cleave interactive block study');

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

    let bracketRgb = parseCssColor(physics.palette.bracket);
    let toneRgbs = physics.palette.tones.map(parseCssColor);

    function syncPaletteRgb(): void {
      bracketRgb = parseCssColor(physics.palette.bracket);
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
    }

    function draw(): void {
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = physics.palette.ground;
      ctx.fillRect(0, 0, physics.width, physics.height);

      const inkRgb = toneRgbs[0] ?? bracketRgb;

      // 1. Expanding rectangular shockwaves from struck corners
      for (const w of physics.waves) {
        const ease = 1 - Math.pow(1 - w.progress, 3);
        const size = 26 + ease * 136 * w.strength;
        const rx = w.dirX > 0 ? w.x : w.x - size;
        const ry = w.dirY > 0 ? w.y : w.y - size;
        const alpha = Math.pow(1 - w.progress, 1.45) * 0.52;
        const toneRgb = toneRgbs[w.toneIndex % toneRgbs.length] ?? inkRgb;

        ctx.save();
        ctx.strokeStyle = mixRgb(toneRgb, toneRgb, 0, alpha);
        ctx.lineWidth = Math.max(1, (2.4 - w.progress * 1.4) * Math.min(1.25, w.strength));
        ctx.beginPath();
        ctx.roundRect(rx, ry, size, size, 3);
        ctx.stroke();

        if (w.strength > 1.2) {
          const innerSize = size * 0.64;
          const irx = w.dirX > 0 ? w.x : w.x - innerSize;
          const iry = w.dirY > 0 ? w.y : w.y - innerSize;
          ctx.strokeStyle = mixRgb(toneRgb, toneRgb, 0, alpha * 0.48);
          ctx.lineWidth = Math.max(0.9, 1.5 - w.progress * 0.8);
          ctx.beginPath();
          ctx.roundRect(irx, iry, innerSize, innerSize, 2.5);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 2. Architectural L-brackets in the four corner pockets
      ctx.save();
      ctx.lineCap = 'square';
      ctx.lineJoin = 'miter';
      ctx.lineWidth = 2.5;

      for (const c of physics.corners) {
        const outShift = c.proximity * 2.2 + c.recoil * 5.2;
        const vx = Math.max(5, Math.min(physics.width - 5, c.x - c.dirX * outShift));
        const vy = Math.max(
          physics.topInset + 2,
          Math.min(physics.height - 5, c.y - c.dirY * outShift),
        );
        const arm = 26 + c.proximity * 2.5 + Math.max(0, c.recoil) * 5;

        const toneRgb = toneRgbs[c.toneIndex % toneRgbs.length] ?? inkRgb;
        // Subtly deepen resting bracket on proximity anticipation, then flash full struck pigment
        const baseColor: RgbColor = {
          r: bracketRgb.r + (inkRgb.r - bracketRgb.r) * (c.proximity * 0.32),
          g: bracketRgb.g + (inkRgb.g - bracketRgb.g) * (c.proximity * 0.32),
          b: bracketRgb.b + (inkRgb.b - bracketRgb.b) * (c.proximity * 0.32),
        };
        ctx.strokeStyle = mixRgb(baseColor, toneRgb, c.flash);

        ctx.beginPath();
        ctx.moveTo(vx + c.dirX * arm, vy);
        ctx.lineTo(vx, vy);
        ctx.lineTo(vx, vy + c.dirY * arm);
        ctx.stroke();
      }
      ctx.restore();

      // 3. Draw non-held blocks first, then held blocks on top with lifted tactile shadow
      for (let pass = 0; pass < 2; pass++) {
        for (const b of physics.blocks) {
          const isHeld = b.heldByPointer !== null;
          if ((pass === 0 && isHeld) || (pass === 1 && !isHeld)) {
            continue;
          }

          const sx = b.pop * b.deform;
          const sy = b.pop / b.deform;
          const drawW = Math.max(6, b.w * sx);
          const drawH = Math.max(6, b.h * sy);
          const x = b.x - drawW * 0.5;
          const y = b.y - drawH * 0.5;
          const r = Math.min(3, Math.min(drawW, drawH) * 0.16);

          if (isHeld) {
            ctx.save();
            ctx.shadowColor = mixRgb(inkRgb, inkRgb, 0, 0.18);
            ctx.shadowBlur = 14;
            ctx.shadowOffsetX = 0;
            ctx.shadowOffsetY = 6;
          }

          ctx.fillStyle = physics.palette.tones[b.toneIndex % physics.palette.tones.length];
          ctx.beginPath();
          ctx.roundRect(x, y, drawW, drawH, r);
          ctx.fill();

          if (isHeld) {
            ctx.restore();
          }
        }
      }
    }

    function syncHandles(): void {
      const activeIds = new Set<number>();
      // Order handles top-to-bottom, left-to-right for natural keyboard Tab order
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
            physics.stopAutoPlay();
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

            const step = event.shiftKey ? 90 : 42;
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
              physics.wake(1.4);
              ensureRunning();
            }
          });

          handleButtons.set(b.id, btn);
          anchorLayer.appendChild(btn);
        }

        // Keep DOM order aligned with reading order only when not actively focused inside anchorLayer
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

      // Yield auto-play immediately on the exact frame of user input
      physics.stopAutoPlay();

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
      };

      if (hit && hit.heldByPointer === null) {
        physics.grabBlock(hit, event.pointerId);
        session.block = hit;
        session.offsetX = hit.x - px;
        session.offsetY = hit.y - py;

        // Stationary press-and-hold fuses the block with its closest neighbor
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
        }, 360);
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
      }

      session.vx = session.vx * 0.35 + (dx / dtSec) * 0.65;
      session.vy = session.vy * 0.35 + (dy / dtSec) * 0.65;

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
      window.clearTimeout(session.holdTimer);
      sessions.delete(event.pointerId);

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
        } else if (idleMs > 90 || cancelled) {
          physics.releaseBlock(block, 0, 0);
        } else {
          // Boost throw velocity (1.12x, clamped to 1950 px/s) so flicks reach all 4 corners
          let vx = session.vx * 1.12;
          let vy = session.vy * 1.12;
          const speed = Math.hypot(vx, vy);
          if (speed > 1950) {
            const scale = 1950 / speed;
            vx *= scale;
            vy *= scale;
          }
          physics.releaseBlock(block, vx, vy);
        }
      }

      physics.wake(1.6);
      ensureRunning();
      updateCursor(event.clientX, event.clientY);
    }

    function onPointerLeave(): void {
      if (sessions.size === 0) {
        delete canvas.dataset.cursor;
      }
    }

    function onWheel(): void {
      physics.stopAutoPlay();
    }

    function onWindowKeyDown(event: KeyboardEvent): void {
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      physics.stopAutoPlay();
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
