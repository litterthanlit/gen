import * as THREE from 'three';
import type { PieceDefinition, PieceMountContext } from '../../gallery/types.ts';
import { clamp, formatSeed, lerp, parseCssColor, randomSeed, readCssToken } from '../art-utils.ts';
import { ANGLES, Growth, type Hand, plainRingWidth, RINGS } from './growth.ts';
import { BURL_FRAGMENT, BURL_VERTEX } from './shader.ts';

const TAU = Math.PI * 2;
/** Room kept under the trunk for the clock, in CSS pixels. */
const CLOCK_ROOM = 56;
const EXPORT_LONG_SIDE = 3000;
/** With reduced motion nothing grows on its own, so the trunk starts old enough to hold. */
const STILL_START_AGE = 14;

type HandKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';
const HAND_KEYS: readonly string[] = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];

function clockText(second: number): string {
  return `${Math.floor(second / 60)}:${String(second % 60).padStart(2, '0')}`;
}

function inkVector(token: string): THREE.Vector3 {
  const c = parseCssColor(readCssToken(token));
  return new THREE.Vector3(c.r / 255, c.g / 255, c.b / 255);
}

export const burlPiece: PieceDefinition = {
  id: 'burl',
  title: 'Burl',
  hint: 'One ring a second · hold near the edge to shape it',
  theme: 'light',
  resetLabel: 'New',

  mount(context: PieceMountContext) {
    const { stage, getTopInset, announce, prefersReducedMotion } = context;

    const canvas = document.createElement('canvas');
    canvas.className = 'stage-canvas';
    canvas.id = 'burl-canvas';
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'application');
    canvas.setAttribute(
      'aria-label',
      'Burl, a tree trunk that grows one ring a second for a minute. ' +
        'Left and right arrows move your hand around the edge. ' +
        'Hold the up arrow to draw the wood out, or the down arrow to hold it back.',
    );
    const clock = document.createElement('p');
    clock.className = 'burl-clock';
    stage.append(canvas, clock);

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false });
    const camera = new THREE.Camera();
    const scene = new THREE.Scene();

    const growth = new Growth();
    const ringTable = new THREE.DataTexture(
      growth.rings,
      ANGLES,
      RINGS,
      THREE.RedFormat,
      THREE.FloatType,
    );
    const plainWidths = new THREE.DataTexture(
      Float32Array.from({ length: RINGS }, (_, k) => plainRingWidth(k)),
      RINGS,
      1,
      THREE.RedFormat,
      THREE.FloatType,
    );
    plainWidths.needsUpdate = true;

    const uniforms = {
      uRings: { value: ringTable },
      uPlainWidth: { value: plainWidths },
      uCenter: { value: new THREE.Vector2() },
      uUnit: { value: 1 },
      uLive: { value: 0 },
      uLiveAge: { value: 0 },
      uBark: { value: 0 },
      uSeed: { value: 0 },
      /** Turn (0 to 1) and grip */
      uHand: { value: new THREE.Vector2() },
      /** Ring being read, and how strongly */
      uRead: { value: new THREE.Vector2(-1, 0) },
      uInk: { value: new THREE.Vector3() },
      uPaper: { value: new THREE.Vector3() },
    };
    const material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: BURL_VERTEX,
      fragmentShader: BURL_FRAGMENT,
      uniforms,
      depthTest: false,
      depthWrite: false,
    });
    const sheet = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    sheet.frustumCulled = false;
    scene.add(sheet);

    const hand: Hand = { angle: 0, radius: 1, grip: 0 };
    const pointer = { x: 0, y: 0, inside: false, pressedId: null as number | null };
    const heldKeys = new Set<HandKey>();
    let bark = 0;

    // Layout: where the trunk stands on the sheet, in CSS pixels
    let viewW = 1;
    let viewH = 1;
    let pixelRatio = 1;
    let centerX = 0;
    let centerY = 0;
    let unit = 1;
    const limit = new Float32Array(ANGLES);

    function syncLayout(): void {
      const rect = stage.getBoundingClientRect();
      viewW = Math.max(320, rect.width);
      viewH = Math.max(240, rect.height);
      pixelRatio = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(viewW, viewH, false);

      const margin = clamp(viewW * 0.03, 12, 40);
      const top = getTopInset() + 8;
      const halfW = viewW / 2 - margin;
      const halfH = (viewH - top - CLOCK_ROOM) / 2;
      centerX = viewW / 2;
      centerY = top + halfH;
      unit = Math.min(halfW, halfH) * 0.92;

      const roomAt = (i: number) => {
        const a = (i / ANGLES) * TAU;
        // A rounded box, so a trunk that fills the sheet keeps a natural outline
        return Math.hypot((Math.cos(a) / halfW) ** 2, (Math.sin(a) / halfH) ** 2) ** -0.5;
      };
      // A trunk drawn out on a wide window has to fit again when the window narrows
      for (let i = 0; i < ANGLES; i++) {
        unit = Math.min(unit, roomAt(i) / growth.edgeAt((i / ANGLES) * TAU));
      }
      for (let i = 0; i < ANGLES; i++) {
        limit[i] = Math.min(1.7, roomAt(i) / unit - 0.045);
      }
    }

    function pointHand(x: number, y: number): void {
      const dx = (x - centerX) / unit;
      const dy = (centerY - y) / unit;
      hand.angle = (Math.atan2(dy, dx) + TAU) % TAU;
      hand.radius = Math.hypot(dx, dy);
    }

    function isPressed(): boolean {
      return pointer.pressedId !== null || heldKeys.has('ArrowUp') || heldKeys.has('ArrowDown');
    }

    /** A click also focuses the canvas, so focus alone does not mean the keyboard is in use. */
    function usesKeys(): boolean {
      return heldKeys.size > 0 || (!pointer.inside && canvas.matches(':focus-visible'));
    }

    function moveHand(dt: number): void {
      if (pointer.pressedId !== null) {
        pointHand(pointer.x, pointer.y);
      } else if (usesKeys()) {
        const turn = Number(heldKeys.has('ArrowLeft')) - Number(heldKeys.has('ArrowRight'));
        hand.angle = (hand.angle + turn * dt * 1.5 + TAU) % TAU;
        hand.radius = growth.edgeAt(hand.angle) + (heldKeys.has('ArrowDown') ? -0.05 : 0.14);
      }
      const target = isPressed() ? 1 : 0;
      hand.grip = prefersReducedMotion() ? target : lerp(hand.grip, target, 1 - Math.exp(-14 * dt));
      if (Math.abs(hand.grip - target) < 0.004) hand.grip = target;
    }

    function readRing(dt: number): void {
      let ring = -1;
      if (pointer.inside && (pointer.pressedId === null || growth.done)) {
        const dx = (pointer.x - centerX) / unit;
        const dy = (centerY - pointer.y) / unit;
        ring = growth.ringAt((Math.atan2(dy, dx) + TAU) % TAU, Math.hypot(dx, dy));
      }
      if (ring >= 0) uniforms.uRead.value.x = ring;
      const target = ring >= 0 ? 1 : 0;
      const amount = uniforms.uRead.value.y;
      const eased = prefersReducedMotion() ? target : lerp(amount, target, 1 - Math.exp(-12 * dt));
      uniforms.uRead.value.y = Math.abs(eased - target) < 0.004 ? target : eased;

      const text = clockText(ring >= 0 ? ring + 1 : growth.seconds);
      if (clock.textContent !== text) clock.textContent = text;
      clock.dataset.reading = String(ring >= 0);
    }

    function draw(): void {
      const live = growth.liveRing;
      const keyboardHand = usesKeys() ? 0.45 : 0;
      ringTable.needsUpdate = true;
      uniforms.uLive.value = live;
      uniforms.uLiveAge.value = growth.done ? 1 : Math.max(0.02, growth.age - live);
      uniforms.uBark.value = bark;
      uniforms.uSeed.value = (growth.seed % 997) / 997;
      uniforms.uHand.value.set(
        hand.angle / TAU,
        growth.done ? 0 : Math.max(hand.grip, keyboardHand),
      );
      uniforms.uCenter.value.set(centerX * pixelRatio, (viewH - centerY) * pixelRatio);
      uniforms.uUnit.value = unit * pixelRatio;
      renderer.render(scene, camera);
    }

    let rafId = 0;
    let lastTime = performance.now();

    function advance(dt: number): void {
      moveHand(dt);
      const wasDone = growth.done;
      const grows = !prefersReducedMotion() || isPressed();
      if (grows) growth.step(dt, hand, limit);
      if (growth.done) {
        bark = prefersReducedMotion() ? 1 : Math.min(1, bark + dt / 1.4);
        if (!wasDone) announce('The trunk is a minute old and has stopped growing');
      }
      readRing(dt);
    }

    function isResting(): boolean {
      const settled = hand.grip === 0 && [0, 1].includes(uniforms.uRead.value.y);
      if (prefersReducedMotion()) return settled && heldKeys.size === 0;
      return growth.done && bark === 1 && settled;
    }

    function frame(now: number): void {
      // A slow device skips frames but still grows one ring a second
      const dt = clamp((now - lastTime) / 1000, 0, 0.25);
      lastTime = now;
      advance(dt);
      draw();
      rafId = isResting() ? 0 : window.requestAnimationFrame(frame);
    }

    function wake(): void {
      if (rafId === 0) {
        lastTime = performance.now();
        rafId = window.requestAnimationFrame(frame);
      }
    }

    function plant(): void {
      growth.reseed(randomSeed());
      bark = 0;
      hand.grip = 0;
      syncLayout();
      if (prefersReducedMotion()) growth.step(STILL_START_AGE, hand, limit);
      readRing(0);
      draw();
      wake();
    }

    function syncTheme(): void {
      uniforms.uInk.value.copy(inkVector('--burl-ink'));
      uniforms.uPaper.value.copy(inkVector('--burl-paper'));
    }

    function trackPointer(event: PointerEvent): void {
      const rect = canvas.getBoundingClientRect();
      pointer.x = event.clientX - rect.left;
      pointer.y = event.clientY - rect.top;
      pointer.inside = true;
    }

    const onPointerDown = (event: PointerEvent): void => {
      if (pointer.pressedId !== null || event.button !== 0) return;
      trackPointer(event);
      pointer.pressedId = event.pointerId;
      canvas.setPointerCapture(event.pointerId);
      canvas.setAttribute('data-cursor', 'grabbing');
      wake();
    };

    const onPointerMove = (event: PointerEvent): void => {
      if (pointer.pressedId !== null && pointer.pressedId !== event.pointerId) return;
      trackPointer(event);
      if (pointer.pressedId === null) canvas.setAttribute('data-cursor', growth.done ? '' : 'grab');
      wake();
    };

    const onPointerUp = (event: PointerEvent): void => {
      if (pointer.pressedId !== event.pointerId) return;
      pointer.pressedId = null;
      // A lifted finger is gone; a mouse is still there
      pointer.inside = event.pointerType === 'mouse' && event.type === 'pointerup';
      canvas.setAttribute('data-cursor', growth.done ? '' : 'grab');
      wake();
    };

    const onPointerLeave = (): void => {
      if (pointer.pressedId !== null) return;
      pointer.inside = false;
      wake();
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (!HAND_KEYS.includes(event.key)) return;
      event.preventDefault();
      pointer.inside = false;
      heldKeys.add(event.key as HandKey);
      wake();
    };

    const onKeyUp = (event: KeyboardEvent): void => {
      heldKeys.delete(event.key as HandKey);
      wake();
    };

    const onFocusChange = (): void => {
      heldKeys.clear();
      wake();
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('keydown', onKeyDown);
    canvas.addEventListener('keyup', onKeyUp);
    canvas.addEventListener('focus', onFocusChange);
    canvas.addEventListener('blur', onFocusChange);

    syncTheme();
    plant();

    const resizeObserver = new ResizeObserver(() => {
      syncLayout();
      draw();
    });
    resizeObserver.observe(stage);

    return {
      reset: plant,
      onThemeChange() {
        syncTheme();
        draw();
      },
      exportImage() {
        const live = pixelRatio;
        const readAmount = uniforms.uRead.value.y;
        try {
          // The print is computed, not sampled, so it can be saved far larger than the screen
          pixelRatio = Math.max(live, EXPORT_LONG_SIDE / Math.max(viewW, viewH));
          uniforms.uRead.value.y = 0;
          renderer.setPixelRatio(pixelRatio);
          draw();
          return {
            dataUrl: canvas.toDataURL('image/png'),
            filename: `gen-burl-${formatSeed(growth.seed)}.png`,
          };
        } catch {
          return null;
        } finally {
          pixelRatio = live;
          uniforms.uRead.value.y = readAmount;
          renderer.setPixelRatio(live);
          draw();
        }
      },
      destroy() {
        window.cancelAnimationFrame(rafId);
        resizeObserver.disconnect();
        ringTable.dispose();
        plainWidths.dispose();
        sheet.geometry.dispose();
        material.dispose();
        renderer.dispose();
        canvas.remove();
        clock.remove();
      },
    };
  },
};
