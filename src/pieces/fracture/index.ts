import type { PieceDefinition, PieceMountContext } from '../../gallery/types.ts';
import { FracturePhysics, type RockBody } from './physics.ts';
import { FractureRenderer } from './renderer.ts';

interface PointerSession {
  pointerId: number;
  rock: RockBody | null;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  vx: number;
  vy: number;
  travel: number;
  downTime: number;
  lastMoveTime: number;
  gatherTimer: number;
  gathering: boolean;
}

export const fracturePiece: PieceDefinition = {
  id: 'fracture',
  title: 'Fracture',
  hint: 'Fling rocks to smash · tap to crack · hold space to gather',
  theme: 'light',

  mount(context: PieceMountContext) {
    const { stage, getTopInset, announce, prefersReducedMotion } = context;

    const canvas = document.createElement('canvas');
    canvas.className = 'stage-canvas';
    canvas.id = 'fracture-canvas';
    canvas.setAttribute('aria-label', 'Fracture interactive rock study');

    const anchorLayer = document.createElement('div');
    anchorLayer.className = 'anchor-layer';

    stage.append(canvas, anchorLayer);

    const getBounds = () => stage.getBoundingClientRect();
    const getDpr = () => Math.min(2, Math.max(1, window.devicePixelRatio || 1));

    const initRect = getBounds();
    const initW = Math.max(320, initRect.width || window.innerWidth);
    const initH = Math.max(240, initRect.height || window.innerHeight);

    const physics = new FracturePhysics(initW, initH, getTopInset(), prefersReducedMotion());
    const renderer = new FractureRenderer(canvas, initW < 620);

    physics.onImpactFracture = () => {
      announce('Shattered stone');
    };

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
      renderer.render(
        physics.width,
        physics.height,
        canvas.width,
        canvas.height,
        physics.rocks,
        physics.chips,
        physics.dust,
        physics.palette,
      );
    }

    function syncHandles(): void {
      const activeIds = new Set<number>();
      const ordered = [...physics.rocks].sort((a, b) =>
        Math.abs(a.y - b.y) > 36 ? a.y - b.y : a.x - b.x,
      );

      for (let i = 0; i < ordered.length; i++) {
        const r = ordered[i];
        activeIds.add(r.id);

        let btn = handleButtons.get(r.id);
        if (!btn) {
          btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'anchor-handle';
          btn.dataset.rockId = String(r.id);

          btn.addEventListener('keydown', (event: KeyboardEvent) => {
            const target = physics.rocks.find((item) => item.id === r.id);
            if (!target) return;

            if (event.key === 'Enter' || event.code === 'Space') {
              event.preventDefault();
              physics.reducedMotion = prefersReducedMotion();
              const dirA = target.grainAngle + Math.PI * 0.5;
              const split = physics.crackRock(
                target,
                target.x,
                target.y,
                Math.cos(dirA),
                Math.sin(dirA),
                1.15,
              );
              if (split) {
                syncHandles();
                handleButtons.get(split[0].id)?.focus();
                ensureRunning();
                announce('Cracked stone');
              } else {
                ensureRunning();
              }
              return;
            }

            const impulse = event.shiftKey ? 820 : 420;
            let moved = false;
            if (event.key === 'ArrowLeft') {
              target.vx -= impulse;
              moved = true;
            } else if (event.key === 'ArrowRight') {
              target.vx += impulse;
              moved = true;
            } else if (event.key === 'ArrowUp') {
              target.vy -= impulse;
              moved = true;
            } else if (event.key === 'ArrowDown') {
              target.vy += impulse;
              moved = true;
            }

            if (moved) {
              event.preventDefault();
              physics.modified = true;
              physics.wake(1.8);
              ensureRunning();
            }
          });

          handleButtons.set(r.id, btn);
          anchorLayer.appendChild(btn);
        }

        if (!anchorLayer.contains(document.activeElement)) {
          anchorLayer.appendChild(btn);
        }

        const diam = Math.max(24, Math.round(r.radius * 1.65));
        const label = `Stone ${i + 1} of ${ordered.length}, ${diam} pixels wide`;
        if (btn.getAttribute('aria-label') !== label) {
          btn.setAttribute('aria-label', label);
        }
        btn.style.width = `${diam}px`;
        btn.style.height = `${diam}px`;
        btn.style.transform = `translate3d(${Math.round((r.x - diam * 0.5) * 100) / 100}px, ${Math.round((r.y - diam * 0.5) * 100) / 100}px, 0)`;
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
        if (s.rock) {
          canvas.dataset.cursor = 'grabbing';
          return;
        }
      }
      if (clientX !== undefined && clientY !== undefined) {
        const bounds = getBounds();
        const hit = physics.findRockAt(clientX - bounds.left, clientY - bounds.top);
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

      const hit = physics.findRockAt(px, py, event.pointerType === 'touch' ? 6 : 0);
      const session: PointerSession = {
        pointerId: event.pointerId,
        rock: null,
        startX: px,
        startY: py,
        lastX: px,
        lastY: py,
        vx: 0,
        vy: 0,
        travel: 0,
        downTime: now,
        lastMoveTime: now,
        gatherTimer: 0,
        gathering: false,
      };

      if (hit && hit.heldByPointer === null) {
        const local = physics.worldToLocal(hit, px, py);
        hit.heldByPointer = event.pointerId;
        hit.grabLocalX = local.x;
        hit.grabLocalY = local.y;
        hit.grabTargetX = px;
        hit.grabTargetY = py;
        session.rock = hit;
      } else if (!hit) {
        // Holding still on empty studio plate gently gathers stones together to collide
        session.gatherTimer = window.setTimeout(() => {
          if (session.travel < 12 && !session.rock) {
            session.gathering = true;
            physics.modified = true;
            physics.gatherPoint = { x: session.lastX, y: session.lastY };
            physics.wake(1.6);
            ensureRunning();
          }
        }, 220);
      }

      sessions.set(event.pointerId, session);
      updateCursor(event.clientX, event.clientY);
      physics.wake(1.0);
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

      if (session.travel >= 12 && !session.gathering) {
        window.clearTimeout(session.gatherTimer);
      }

      session.vx = session.vx * 0.38 + (dx / dtSec) * 0.62;
      session.vy = session.vy * 0.38 + (dy / dtSec) * 0.62;

      if (session.rock) {
        physics.modified = true;
        session.rock.grabTargetX = px;
        session.rock.grabTargetY = py;
      } else if (session.gathering) {
        physics.gatherPoint = { x: px, y: py };
      } else if (session.travel >= 6) {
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
      window.clearTimeout(session.gatherTimer);
      sessions.delete(event.pointerId);

      if (session.gathering) {
        physics.gatherPoint = null;
      }

      const now = performance.now();
      const elapsed = now - session.downTime;
      const idleMs = now - session.lastMoveTime;

      if (session.rock) {
        const rock = session.rock;
        rock.heldByPointer = null;

        if (!cancelled && session.travel < 7 && elapsed < 290) {
          // Sharp chisel tap right where the user touched
          const dirAngle = rock.grainAngle + (Math.random() - 0.5) * 0.8;
          const split = physics.crackRock(
            rock,
            session.startX,
            session.startY,
            Math.cos(dirAngle),
            Math.sin(dirAngle),
            1.1,
          );
          if (split) {
            announce('Cracked stone');
          }
        } else if (idleMs > 75 || cancelled) {
          rock.vx *= 0.2;
          rock.vy *= 0.2;
          rock.omega *= 0.25;
        } else {
          // Fling with weighty ballistic stone momentum
          const maxFling = 1750;
          const vx = session.vx * 0.85;
          const vy = session.vy * 0.85;
          const spd = Math.hypot(vx, vy);
          const scale = spd > maxFling ? maxFling / spd : 1;
          rock.vx = vx * scale;
          rock.vy = vy * scale;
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
    });
    resizeObserver.observe(stage);

    syncCanvasSize(initW, initH);
    draw();
    syncHandles();

    return {
      reset() {
        for (const s of sessions.values()) {
          window.clearTimeout(s.gatherTimer);
        }
        sessions.clear();
        delete canvas.dataset.cursor;
        physics.reducedMotion = prefersReducedMotion();
        physics.reset();
        draw();
        syncHandles();
      },

      destroy() {
        window.cancelAnimationFrame(rafId);
        for (const s of sessions.values()) {
          window.clearTimeout(s.gatherTimer);
        }
        sessions.clear();
        resizeObserver.disconnect();
        renderer.destroy();
        canvas.remove();
        anchorLayer.remove();
      },
    };
  },
};
