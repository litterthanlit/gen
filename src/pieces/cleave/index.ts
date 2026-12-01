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

const HAND_TAKEOVER_IDLE_SEC = 4.2;

export const cleavePiece: PieceDefinition = {
  id: 'cleave',
  title: 'Cleave',
  hint: 'Tap to split · hold to fuse · throw to bowl',
  theme: 'light',

  mount(context: PieceMountContext) {
    const { stage, getTopInset, announce, isPaused, prefersReducedMotion } = context;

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

    const sessions = new Map<number, PointerSession>();
    const handleButtons = new Map<number, HTMLButtonElement>();
    let dpr = getDpr();
    let rafId = 0;
    let running = false;
    let lastTime = performance.now();
    let paused = isPaused();
    // Start above HAND_TAKEOVER_IDLE_SEC so auto-play begins right away on open,
    // and drops to 0 the instant a user touches the canvas!
    let idleSeconds = HAND_TAKEOVER_IDLE_SEC;
    let lastGroundTapTime = 0;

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

      for (let pass = 0; pass < 2; pass++) {
        for (const b of physics.blocks) {
          const isLifted = b.lift > 0.02;
          if ((pass === 0 && isLifted) || (pass === 1 && !isLifted)) {
            continue;
          }

          const liftScale = 1 + b.lift * 0.018;
          const sx = b.pop * b.deform * liftScale;
          const sy = (b.pop / b.deform) * liftScale;
          const drawW = Math.max(8, b.w * sx);
          const drawH = Math.max(8, b.h * sy);
          const x = b.x - drawW * 0.5;
          const y = b.y - drawH * 0.5 - b.lift * 3;
          const r = Math.min(3, Math.min(drawW, drawH) * 0.14);

          if (b.lift > 0.04) {
            ctx.save();
            ctx.globalAlpha = 0.16 * b.lift;
            ctx.fillStyle = physics.palette.tones[0];
            ctx.beginPath();
            ctx.roundRect(x + 2 * b.lift, y + 7 * b.lift, drawW, drawH, r);
            ctx.fill();
            ctx.restore();
          }

          ctx.fillStyle = physics.palette.tones[b.toneIndex % physics.palette.tones.length];
          ctx.beginPath();
          ctx.roundRect(x, y, drawW, drawH, r);
          ctx.fill();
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

            idleSeconds = 0;
            physics.cancelAutoMomentumForHand();

            if (event.key === 'Enter') {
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

            const push = event.shiftKey ? 780 : 440;
            let moved = false;
            if (event.key === 'ArrowLeft') {
              target.vx = -push;
              moved = true;
            } else if (event.key === 'ArrowRight') {
              target.vx = push;
              moved = true;
            } else if (event.key === 'ArrowUp') {
              target.vy = -push;
              moved = true;
            } else if (event.key === 'ArrowDown') {
              target.vy = push;
              moved = true;
            }

            if (moved) {
              event.preventDefault();
              physics.modified = true;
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

    function shouldKeepLooping(): boolean {
      const autoActive = !paused && !prefersReducedMotion();
      return autoActive || sessions.size > 0 || physics.isMoving();
    }

    function ensureRunning(): void {
      if (running) return;
      running = true;
      lastTime = performance.now();
      rafId = window.requestAnimationFrame(tick);
    }

    function tick(now: number): void {
      const dt = Math.min(0.04, Math.max(0.002, (now - lastTime) / 1000));
      lastTime = now;

      physics.reducedMotion = prefersReducedMotion();

      if (sessions.size === 0) {
        idleSeconds += dt;
        if (!paused && !physics.reducedMotion && idleSeconds >= HAND_TAKEOVER_IDLE_SEC) {
          physics.stepAutoPlay(dt);
        }
      } else {
        idleSeconds = 0;
      }

      physics.step(dt);
      draw();
      syncHandles();

      if (shouldKeepLooping()) {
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

      // Immediate 1:1 user takeover on any touch
      idleSeconds = 0;
      physics.cancelAutoMomentumForHand();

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
        hit.heldByPointer = event.pointerId;
        hit.vx = 0;
        hit.vy = 0;
        hit.targetX = hit.x;
        hit.targetY = hit.y;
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
              merged.targetX = session.lastX + session.offsetX;
              merged.targetY = session.lastY + session.offsetY;
              session.fusedDuringHold = true;
              announce('Fused two blocks');
              ensureRunning();
            }
          }
        }, 340);
      }

      sessions.set(event.pointerId, session);
      updateCursor(event.clientX, event.clientY);
      ensureRunning();
    }

    function onPointerMove(event: PointerEvent): void {
      const session = sessions.get(event.pointerId);
      if (!session) {
        updateCursor(event.clientX, event.clientY);
        return;
      }

      idleSeconds = 0;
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
        physics.modified = true;
        session.block.targetX = px + session.offsetX;
        session.block.targetY = py + session.offsetY;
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

      idleSeconds = 0;
      const now = performance.now();
      const elapsed = now - session.downTime;
      const idleMs = now - session.lastMoveTime;
      const isTap = !cancelled && session.travel < 7 && elapsed < 300;

      if (session.block) {
        const block = session.block;
        block.heldByPointer = null;

        if (isTap && !session.fusedDuringHold) {
          if (physics.cleaveBlock(block, session.startX, session.startY)) {
            announce('Split block');
          }
        } else if (idleMs > 90 || cancelled) {
          block.vx = 0;
          block.vy = 0;
        } else {
          // Authoritative heavy shuffleboard release throw
          block.vx = Math.max(-1650, Math.min(1650, session.vx * 0.95));
          block.vy = Math.max(-1650, Math.min(1650, session.vy * 0.95));
        }
      } else if (isTap) {
        // Double-tap open ground magnetically packs scattered blocks together
        if (now - lastGroundTapTime < 340) {
          physics.triggerSnapPack(0.55);
          announce('Packed blocks together');
          lastGroundTapTime = 0;
        } else {
          lastGroundTapTime = now;
        }
      }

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
      setPaused(nextPaused: boolean) {
        paused = nextPaused;
        if (!paused) {
          idleSeconds = HAND_TAKEOVER_IDLE_SEC;
          ensureRunning();
        }
      },

      reset() {
        for (const s of sessions.values()) {
          window.clearTimeout(s.holdTimer);
        }
        sessions.clear();
        delete canvas.dataset.cursor;
        physics.reducedMotion = prefersReducedMotion();
        physics.reset();
        idleSeconds = HAND_TAKEOVER_IDLE_SEC;
        draw();
        syncHandles();
        ensureRunning();
      },

      destroy() {
        window.cancelAnimationFrame(rafId);
        for (const s of sessions.values()) {
          window.clearTimeout(s.holdTimer);
        }
        resizeObserver.disconnect();
        canvas.remove();
        anchorLayer.remove();
      },
    };
  },
};
