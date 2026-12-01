import type { PieceDefinition, PieceMountContext } from '../../gallery/types.ts';
import { UndertowPhysics, type Eddy } from './physics.ts';
import { createUndertowRenderer } from './renderer.ts';

interface PointerSession {
  pointerId: number;
  mode: 'eddy' | 'stir';
  eddy: Eddy | null;
  offsetX: number;
  offsetY: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  vx: number;
  vy: number;
  warmth: number;
  totalTravel: number;
  downTime: number;
  lastMoveTime: number;
}

export const undertowPiece: PieceDefinition = {
  id: 'undertow',
  title: 'Undertow',
  hint: 'Drag to stir · tap or pull an eddy',
  theme: 'dark',

  mount(context: PieceMountContext) {
    const { stage, announce } = context;

    const canvas = document.createElement('canvas');
    canvas.className = 'stage-canvas';
    canvas.id = 'undertow-canvas';
    canvas.setAttribute('aria-label', 'Undertow interactive darkroom canvas');

    const anchorLayer = document.createElement('div');
    anchorLayer.className = 'anchor-layer';

    stage.append(canvas, anchorLayer);

    const rect = () => stage.getBoundingClientRect();
    const initialBounds = rect();
    const initialW = Math.max(320, initialBounds.width || window.innerWidth);
    const initialH = Math.max(240, initialBounds.height || window.innerHeight);

    const renderer = createUndertowRenderer(canvas);
    const getDpr = () =>
      renderer.isSoftware ? 1 : Math.min(2, Math.max(1, window.devicePixelRatio || 1));

    const physics = new UndertowPhysics(initialW, initialH, getDpr());
    renderer.resize(initialW, initialH, getDpr());

    const sessions = new Map<number, PointerSession>();
    const handleButtons = new Map<number, HTMLButtonElement>();
    let hoveredEddyId: number | null = null;
    let rafId = 0;
    let lastFrameTime = performance.now();
    let paused = context.isPaused();

    function warmUpExposure(steps: number): void {
      const targetSteps = renderer.isSoftware ? Math.min(24, steps) : steps;
      const dt = 0.038;
      const start = performance.now();
      for (let i = 0; i < targetSteps; i++) {
        physics.step(dt);
        renderer.accumulateStep(physics, dt);
        if (i >= 12 && performance.now() - start > 350) {
          break;
        }
      }
      renderer.present(physics);
    }

    function stepInteractiveBurst(steps: number): void {
      const count = renderer.isSoftware ? Math.max(2, Math.ceil(steps * 0.5)) : steps;
      const dt = 0.028;
      for (let i = 0; i < count; i++) {
        physics.step(dt);
        renderer.accumulateStep(physics, dt);
      }
      renderer.present(physics);
      syncAnchorHandles();
    }

    function syncAnchorHandles(): void {
      const activeIds = new Set<number>();
      const total = physics.eddies.length;

      for (let index = 0; index < total; index++) {
        const eddy = physics.eddies[index];
        activeIds.add(eddy.id);

        let btn = handleButtons.get(eddy.id);
        if (!btn) {
          btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'anchor-handle';
          btn.dataset.eddyId = String(eddy.id);

          btn.addEventListener('focus', () => {
            const target = physics.eddies.find((e) => e.id === eddy.id);
            if (target) {
              target.focused = true;
              if (paused) renderer.present(physics);
            }
          });

          btn.addEventListener('blur', () => {
            const target = physics.eddies.find((e) => e.id === eddy.id);
            if (target) {
              target.focused = false;
              if (paused) renderer.present(physics);
            }
          });

          btn.addEventListener('keydown', (event: KeyboardEvent) => {
            const target = physics.eddies.find((e) => e.id === eddy.id);
            if (!target) return;

            const stepPx = event.shiftKey ? 36 : 16;
            let moved = false;

            if (event.key === 'ArrowLeft') {
              target.x = Math.max(32, target.x - stepPx);
              moved = true;
            } else if (event.key === 'ArrowRight') {
              target.x = Math.min(physics.width - 32, target.x + stepPx);
              moved = true;
            } else if (event.key === 'ArrowUp') {
              target.y = Math.max(54, target.y - stepPx);
              moved = true;
            } else if (event.key === 'ArrowDown') {
              target.y = Math.min(physics.height - 32, target.y + stepPx);
              moved = true;
            } else if (event.key === 'Enter') {
              event.preventDefault();
              physics.flipEddy(target);
              syncAnchorHandles();
              if (paused) stepInteractiveBurst(24);
              announce(
                `Reversed eddy to ${target.spin > 0 ? 'warm clockwise' : 'cool counter-clockwise'} flow`,
              );
              return;
            } else if (
              (event.key === 'Backspace' || event.key === 'Delete') &&
              physics.eddies.length > 1
            ) {
              event.preventDefault();
              physics.removeEddy(target.id);
              syncAnchorHandles();
              const remaining = Array.from(handleButtons.values())[0];
              remaining?.focus();
              if (paused) stepInteractiveBurst(24);
              announce('Removed eddy');
              return;
            }

            if (moved) {
              event.preventDefault();
              target.vx = 0;
              target.vy = 0;
              syncAnchorHandles();
              if (paused) stepInteractiveBurst(16);
            }
          });

          handleButtons.set(eddy.id, btn);
          anchorLayer.appendChild(btn);
        }

        const kind = eddy.spin > 0 ? 'Warm clockwise' : 'Cool counter-clockwise';
        const label = `${kind} eddy ${index + 1} of ${total}`;
        if (btn.getAttribute('aria-label') !== label) {
          btn.setAttribute('aria-label', label);
        }
        btn.style.transform = `translate3d(${Math.round(eddy.x * 100) / 100}px, ${Math.round(eddy.y * 100) / 100}px, 0)`;
      }

      for (const [id, btn] of handleButtons.entries()) {
        if (!activeIds.has(id)) {
          btn.remove();
          handleButtons.delete(id);
        }
      }
    }

    function updateCursorState(clientX?: number, clientY?: number): void {
      for (const s of sessions.values()) {
        if (s.mode === 'eddy') {
          canvas.dataset.cursor = 'grabbing';
          return;
        }
      }

      if (clientX !== undefined && clientY !== undefined) {
        const bounds = rect();
        const px = clientX - bounds.left;
        const py = clientY - bounds.top;
        const hit = physics.findEddyNear(px, py, 38);
        hoveredEddyId = hit ? hit.id : null;
        if (hit) {
          canvas.dataset.cursor = 'grab';
          return;
        }
      } else {
        hoveredEddyId = null;
      }

      delete canvas.dataset.cursor;
    }

    function onPointerDown(event: PointerEvent): void {
      if (event.button !== 0 && event.pointerType === 'mouse') {
        return;
      }

      const bounds = rect();
      const px = event.clientX - bounds.left;
      const py = event.clientY - bounds.top;
      const now = performance.now();

      const hitRadius = event.pointerType === 'touch' ? 46 : 38;
      const hitEddy = physics.findEddyNear(px, py, hitRadius);

      try {
        canvas.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic events in headless tests may omit active pointer registration
      }

      if (hitEddy && hitEddy.heldByPointer === null) {
        hitEddy.heldByPointer = event.pointerId;
        hitEddy.vx = 0;
        hitEddy.vy = 0;

        sessions.set(event.pointerId, {
          pointerId: event.pointerId,
          mode: 'eddy',
          eddy: hitEddy,
          offsetX: hitEddy.x - px,
          offsetY: hitEddy.y - py,
          startX: px,
          startY: py,
          lastX: px,
          lastY: py,
          vx: 0,
          vy: 0,
          warmth: hitEddy.spin > 0 ? 0.92 : 0.08,
          totalTravel: 0,
          downTime: now,
          lastMoveTime: now,
        });
      } else {
        sessions.set(event.pointerId, {
          pointerId: event.pointerId,
          mode: 'stir',
          eddy: null,
          offsetX: 0,
          offsetY: 0,
          startX: px,
          startY: py,
          lastX: px,
          lastY: py,
          vx: 0,
          vy: 0,
          warmth: 0.5,
          totalTravel: 0,
          downTime: now,
          lastMoveTime: now,
        });
      }

      updateCursorState(event.clientX, event.clientY);
      if (paused) {
        renderer.present(physics);
      }
    }

    function onPointerMove(event: PointerEvent): void {
      const session = sessions.get(event.pointerId);
      if (!session) {
        updateCursorState(event.clientX, event.clientY);
        return;
      }

      const bounds = rect();
      const px = event.clientX - bounds.left;
      const py = event.clientY - bounds.top;
      const now = performance.now();
      const dtMs = Math.max(4, now - session.lastMoveTime);
      const dtSec = dtMs / 1000;

      const dx = px - session.lastX;
      const dy = py - session.lastY;
      const stepDist = Math.hypot(dx, dy);
      session.totalTravel += stepDist;

      const instVx = dx / dtSec;
      const instVy = dy / dtSec;
      session.vx = session.vx * 0.45 + instVx * 0.55;
      session.vy = session.vy * 0.45 + instVy * 0.55;

      if (session.mode === 'eddy' && session.eddy) {
        const prevX = session.eddy.x;
        const prevY = session.eddy.y;
        session.eddy.x = Math.max(16, Math.min(physics.width - 16, px + session.offsetX));
        session.eddy.y = Math.max(24, Math.min(physics.height - 16, py + session.offsetY));

        if (stepDist > 0.5) {
          physics.stir({
            x0: prevX,
            y0: prevY,
            x1: session.eddy.x,
            y1: session.eddy.y,
            vx: session.vx * 0.55,
            vy: session.vy * 0.55,
            warmth: session.eddy.spin > 0 ? 0.92 : 0.08,
          });
        }

        syncAnchorHandles();
        if (paused) {
          stepInteractiveBurst(4);
        }
      } else if (session.mode === 'stir' && session.totalTravel >= 5) {
        // Direction-responsive warmth: rightward/upward gestures kindle warm Beni/Yamabuki,
        // leftward/downward gestures draw cool Gunjo/Hisui
        const targetWarmth = 0.5 + 0.45 * Math.tanh((session.vx - session.vy * 0.35) / 260);
        session.warmth = session.warmth * 0.72 + targetWarmth * 0.28;

        physics.stir({
          x0: session.lastX,
          y0: session.lastY,
          x1: px,
          y1: py,
          vx: session.vx,
          vy: session.vy,
          warmth: session.warmth,
        });

        if (paused) {
          stepInteractiveBurst(4);
        }
      }

      session.lastX = px;
      session.lastY = py;
      session.lastMoveTime = now;
    }

    function finishPointer(event: PointerEvent, cancelled: boolean): void {
      const session = sessions.get(event.pointerId);
      if (!session) {
        return;
      }
      sessions.delete(event.pointerId);

      const now = performance.now();
      const elapsed = now - session.downTime;
      const idleMs = now - session.lastMoveTime;
      const isTap = !cancelled && session.totalTravel < 6 && elapsed < 280;

      if (session.mode === 'eddy' && session.eddy) {
        const eddy = session.eddy;
        eddy.heldByPointer = null;

        if (isTap) {
          physics.flipEddy(eddy);
          announce(
            `Reversed eddy to ${eddy.spin > 0 ? 'warm clockwise' : 'cool counter-clockwise'} flow`,
          );
          if (paused) stepInteractiveBurst(24);
        } else if (!cancelled) {
          const merged = physics.tryMergeHeldEddy(eddy);
          if (merged) {
            announce('Merged two eddies');
            if (paused) stepInteractiveBurst(26);
          } else if (idleMs > 75) {
            // Held still before release -> lock right where the hand left it
            eddy.vx = 0;
            eddy.vy = 0;
          } else {
            eddy.vx = Math.max(-920, Math.min(920, session.vx * 0.78));
            eddy.vy = Math.max(-920, Math.min(920, session.vy * 0.78));
          }
        }
      } else if (session.mode === 'stir' && isTap) {
        const created = physics.addEddy(session.startX, session.startY);
        announce(
          `Placed ${created.spin > 0 ? 'warm clockwise' : 'cool counter-clockwise'} eddy`,
        );
        if (paused) {
          stepInteractiveBurst(28);
        }
      }

      syncAnchorHandles();
      updateCursorState(event.clientX, event.clientY);
    }

    function onPointerLeave(): void {
      hoveredEddyId = null;
      if (sessions.size === 0) {
        delete canvas.dataset.cursor;
      }
    }

    function onWheel(event: WheelEvent): void {
      const bounds = rect();
      const px = event.clientX - bounds.left;
      const py = event.clientY - bounds.top;
      const hit = physics.findEddyNear(px, py, 56);
      if (!hit) {
        return;
      }
      event.preventDefault();
      const factor = Math.exp(-event.deltaY * 0.0012);
      hit.strength = Math.max(0.65, Math.min(1.9, hit.strength * factor));
      if (paused) {
        stepInteractiveBurst(10);
      }
    }

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', (e) => finishPointer(e, false));
    canvas.addEventListener('pointercancel', (e) => finishPointer(e, true));
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });

    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = Math.max(1, Math.round(entry.contentRect.width));
      const h = Math.max(1, Math.round(entry.contentRect.height));
      if (Math.abs(w - physics.width) < 1 && Math.abs(h - physics.height) < 1) {
        return;
      }
      const dpr = getDpr();
      physics.resize(w, h, dpr);
      renderer.resize(w, h, dpr);
      renderer.clearExposure(physics);
      warmUpExposure(30);
      syncAnchorHandles();
    });
    resizeObserver.observe(stage);

    function frame(now: number): void {
      const elapsedSec = Math.max(0, (now - lastFrameTime) / 1000);
      if (renderer.isSoftware && sessions.size === 0 && elapsedSec < 0.03) {
        rafId = window.requestAnimationFrame(frame);
        return;
      }
      lastFrameTime = now;

      for (const eddy of physics.eddies) {
        const targetHover = eddy.id === hoveredEddyId ? 1 : 0;
        eddy.hover += (targetHover - eddy.hover) * 0.22;
      }

      if (!paused) {
        const dt = Math.min(0.038, Math.max(0.004, elapsedSec || 1 / 60));
        physics.step(dt);
        renderer.accumulateStep(physics, dt);
        renderer.present(physics);
        syncAnchorHandles();
      }

      rafId = window.requestAnimationFrame(frame);
    }

    // Develop initial darkroom frame before first paint so opening frame is rich and complete
    renderer.clearExposure(physics);
    warmUpExposure(36);
    syncAnchorHandles();
    lastFrameTime = performance.now();
    rafId = window.requestAnimationFrame(frame);

    return {
      setPaused(nextPaused: boolean) {
        paused = nextPaused;
        lastFrameTime = performance.now();
        if (paused) {
          renderer.present(physics);
        }
      },

      reset() {
        sessions.clear();
        delete canvas.dataset.cursor;
        physics.refreshPalette();
        physics.reset();
        renderer.clearExposure(physics);
        warmUpExposure(36);
        syncAnchorHandles();
      },

      destroy() {
        window.cancelAnimationFrame(rafId);
        resizeObserver.disconnect();
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerleave', onPointerLeave);
        canvas.removeEventListener('wheel', onWheel);
        renderer.destroy();
        canvas.remove();
        anchorLayer.remove();
      },
    };
  },
};
