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

function rgbaOf(color: RgbColor, alpha: number): string {
  return `rgba(${color.r}, ${color.g}, ${color.b}, ${alpha.toFixed(3)})`;
}

function easeInOutQuad(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

const FUSE_HOLD_MS = 360;
const FUSE_PREVIEW_START_MS = 75;

export const cleavePiece: PieceDefinition = {
  id: 'cleave',
  title: 'Cleave',
  hint: 'Tap a block to split · hold to fuse · drag to pack',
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
    let inkRgb = parseCssColor(physics.palette.tones[0] ?? '');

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

      const preview = physics.fusePreview;
      const easedPull = preview && !physics.reducedMotion ? easeInOutQuad(preview.progress) : 0;

      // Draw non-held blocks first, then held blocks on top with quiet tactile elevation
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
              // Neighbor leans magnetically toward the held slab to close the mortar seam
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

          if (isHeld) {
            ctx.save();
            ctx.shadowColor = rgbaOf(inkRgb, 0.14);
            ctx.shadowBlur = 14;
            ctx.shadowOffsetX = 0;
            ctx.shadowOffsetY = 5;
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

            const step = event.shiftKey ? 48 : 24;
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
              physics.wake(1.2);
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

    function tick(now: number): void {
      const dt = (now - lastTime) / 1000;
      lastTime = now;

      physics.reducedMotion = prefersReducedMotion();
      updateActiveFusePreview(now);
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
      };

      if (hit && hit.heldByPointer === null) {
        physics.grabBlock(hit, event.pointerId);
        session.block = hit;
        session.offsetX = hit.x - px;
        session.offsetY = hit.y - py;

        // Stationary press-and-hold magnetically draws the closest neighbor in, then welds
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

      session.vx = session.vx * 0.4 + (dx / dtSec) * 0.6;
      session.vy = session.vy * 0.4 + (dy / dtSec) * 0.6;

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
        } else if (idleMs > 80 || cancelled) {
          physics.releaseBlock(block, 0, 0);
        } else {
          // Weighted calm glide across paper, clamped to 1150 px/s preserving exact throw angle
          let vx = session.vx * 0.85;
          let vy = session.vy * 0.85;
          const speed = Math.hypot(vx, vy);
          if (speed > 1150) {
            const scale = 1150 / speed;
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
        delete canvas.dataset.cursor;
        physics.reducedMotion = prefersReducedMotion();
        physics.reset();
        inkRgb = parseCssColor(physics.palette.tones[0] ?? '');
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
