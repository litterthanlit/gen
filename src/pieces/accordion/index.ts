import type { PieceDefinition, PieceMountContext } from '../../gallery/types.ts';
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

const HAND_TAKEOVER_IDLE_SEC = 4.2;

export const accordionPiece: PieceDefinition = {
  id: 'accordion',
  title: 'Accordion',
  hint: 'Drag any seam or block to stretch · tap a block to open',
  theme: 'dark',

  mount(context: PieceMountContext) {
    const { stage, getTopInset, announce, isPaused, prefersReducedMotion } = context;

    const canvas = document.createElement('canvas');
    canvas.className = 'stage-canvas';
    canvas.id = 'accordion-canvas';
    canvas.setAttribute('aria-label', 'Accordion interactive block wall');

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

    const wall = new AccordionWall(initW, initH, getTopInset(), prefersReducedMotion());

    const sessions = new Map<number, PointerSession>();
    const handleButtons = new Map<number, HTMLButtonElement>();
    let dpr = getDpr();
    let rafId = 0;
    let running = false;
    let lastTime = performance.now();
    let paused = isPaused();
    let idleSeconds = HAND_TAKEOVER_IDLE_SEC;

    function syncCanvasSize(w: number, h: number): void {
      dpr = getDpr();
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
    }

    function draw(): void {
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = wall.palette.ground;
      ctx.fillRect(0, 0, wall.width, wall.height);

      for (const leaf of wall.leaves) {
        const b = leaf.bounds;
        const scale = leaf.press;
        const w = Math.max(4, b.w * scale);
        const h = Math.max(4, b.h * scale);
        const x = b.x + (b.w - w) * 0.5;
        const y = b.y + (b.h - h) * 0.5;
        const r = Math.min(3, Math.min(w, h) * 0.14);

        ctx.fillStyle = wall.palette.tones[leaf.toneIndex % wall.palette.tones.length];
        ctx.beginPath();
        ctx.roundRect(x, y, w, h, r);
        ctx.fill();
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
            const target = wall.leaves.find((l) => l.id === leaf.id);
            if (!target) return;

            idleSeconds = 0;
            wall.cancelAutoForHand();

            if (event.key === 'Enter') {
              event.preventDefault();
              wall.reducedMotion = prefersReducedMotion();
              const expanded = wall.toggleFocusLeaf(target);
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

    function shouldKeepLooping(): boolean {
      const autoActive = !paused && !prefersReducedMotion();
      return autoActive || sessions.size > 0 || wall.isAwake();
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

      wall.reducedMotion = prefersReducedMotion();

      if (sessions.size === 0) {
        idleSeconds += dt;
        if (!paused && !wall.reducedMotion && idleSeconds >= HAND_TAKEOVER_IDLE_SEC) {
          wall.stepAutoPlay(dt);
        }
      } else {
        idleSeconds = 0;
      }

      wall.step(dt);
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

      if (clientX !== undefined && clientY !== undefined) {
        const bounds = getBounds();
        const px = clientX - bounds.left;
        const py = clientY - bounds.top;
        const seams = wall.findSeamsNear(px, py, 12);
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
      }

      delete canvas.dataset.cursor;
    }

    function onPointerDown(event: PointerEvent): void {
      if (event.button !== 0 && event.pointerType === 'mouse') {
        return;
      }

      // Immediate 1:1 user takeover on any touch
      idleSeconds = 0;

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
        splitX.restRatio = splitX.ratio;
      }
      if (splitY) {
        splitY.heldCount++;
        splitY.velocity = 0;
        splitY.restRatio = splitY.ratio;
      }
      wall.cancelAutoForHand();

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

      session.vx = session.vx * 0.42 + (dx / dtSec) * 0.58;
      session.vy = session.vy * 0.42 + (dy / dtSec) * 0.58;

      if (session.splitX || session.splitY) {
        wall.modified = true;
        if (session.splitX) {
          const s = session.splitX;
          const avail = Math.max(20, s.bounds.w - wall.gap);
          const targetSeamX = px + session.seamOffsetX;
          const nextRatio = Math.max(
            s.minRatio,
            Math.min(s.maxRatio, (targetSeamX - s.bounds.x - wall.gap * 0.5) / avail),
          );
          const ratioVel = (nextRatio - s.ratio) / dtSec;
          s.ratio = nextRatio;
          s.restRatio = nextRatio;
          wall.propagateChildRipple(s, ratioVel);
        }

        if (session.splitY) {
          const s = session.splitY;
          const avail = Math.max(20, s.bounds.h - wall.gap);
          const targetSeamY = py + session.seamOffsetY;
          const nextRatio = Math.max(
            s.minRatio,
            Math.min(s.maxRatio, (targetSeamY - s.bounds.y - wall.gap * 0.5) / avail),
          );
          const ratioVel = (nextRatio - s.ratio) / dtSec;
          s.ratio = nextRatio;
          s.restRatio = nextRatio;
          wall.propagateChildRipple(s, ratioVel);
        }

        wall.layout();
        draw();
        syncHandles();
        ensureRunning();
      } else if (session.travel >= 5) {
        wall.shoveAt(px, py, dx, dy, session.vx, session.vy);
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

      idleSeconds = 0;
      const now = performance.now();
      const elapsed = now - session.downTime;
      const idleMs = now - session.lastMoveTime;
      const isTap = !cancelled && session.travel < 7 && elapsed < 290;

      if (session.splitX) {
        const s = session.splitX;
        s.heldCount = Math.max(0, s.heldCount - 1);
        if (!cancelled && !isTap && idleMs <= 70 && !prefersReducedMotion()) {
          const avail = Math.max(40, s.bounds.w - wall.gap);
          const throwVel = Math.max(-3.2, Math.min(3.2, session.vx / avail));
          s.velocity = throwVel;
          s.restRatio = Math.max(s.minRatio, Math.min(s.maxRatio, s.ratio + throwVel * 0.08));
        }
      }

      if (session.splitY) {
        const s = session.splitY;
        s.heldCount = Math.max(0, s.heldCount - 1);
        if (!cancelled && !isTap && idleMs <= 70 && !prefersReducedMotion()) {
          const avail = Math.max(40, s.bounds.h - wall.gap);
          const throwVel = Math.max(-3.2, Math.min(3.2, session.vy / avail));
          s.velocity = throwVel;
          s.restRatio = Math.max(s.minRatio, Math.min(s.maxRatio, s.ratio + throwVel * 0.08));
        }
      }

      if (isTap) {
        const leaf = wall.findLeafAt(session.startX, session.startY);
        if (leaf) {
          wall.reducedMotion = prefersReducedMotion();
          const expanded = wall.toggleFocusLeaf(leaf);
          announce(expanded ? 'Opened block' : 'Restored block proportions');
        }
      }

      draw();
      syncHandles();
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
      wall.resize(w, h, getTopInset());
      draw();
      syncHandles();
      ensureRunning();
    });
    resizeObserver.observe(stage);

    syncCanvasSize(initW, initH);
    wall.layout();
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
          if (s.splitX) s.splitX.heldCount = 0;
          if (s.splitY) s.splitY.heldCount = 0;
        }
        sessions.clear();
        delete canvas.dataset.cursor;
        wall.reducedMotion = prefersReducedMotion();
        wall.reset();
        idleSeconds = HAND_TAKEOVER_IDLE_SEC;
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
