import type {
  PieceDefinition,
  PieceMountContext,
  PiecePreviewOptions,
} from '../../gallery/types.ts';
import {
  STRATA_NODES,
  StrataField,
  readStrataPalette,
  type StrataBand,
} from './physics.ts';
import { StrataSound } from './sound.ts';

interface PointerSession {
  pointerId: number;
  mode: 'pending' | 'bow' | 'strum';
  heldBand: StrataBand | null;
  holdStress: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  vx: number;
  vy: number;
  travel: number;
  downTime: number;
  lastMoveTime: number;
  strumCount: number;
}

interface RgbColor {
  r: number;
  g: number;
  b: number;
}

function parseCssColor(value: string): RgbColor {
  const clean = value.trim();
  if (clean.startsWith('#')) {
    const hex = clean.slice(1);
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
  const m = clean.match(/rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
  if (m) {
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
  }
  return { r: 24, g: 24, b: 28 };
}

function mixRgb(a: RgbColor, b: RgbColor, t: number): RgbColor {
  const k = Math.max(0, Math.min(1, t));
  return {
    r: a.r + (b.r - a.r) * k,
    g: a.g + (b.g - a.g) * k,
    b: a.b + (b.b - a.b) * k,
  };
}

function rgbaOf(c: RgbColor, alpha: number): string {
  return `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${alpha.toFixed(3)})`;
}

function liftRgb(c: RgbColor, delta: number): RgbColor {
  return {
    r: Math.max(0, Math.min(255, c.r + delta)),
    g: Math.max(0, Math.min(255, c.g + delta)),
    b: Math.max(0, Math.min(255, c.b + delta)),
  };
}

function easeInOutQuad(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

function sampleFiveStop(stops: readonly RgbColor[], t: number): RgbColor {
  const clamped = Math.max(0, Math.min(1, t));
  const scaled = clamped * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const local = scaled - idx;
  const smooth = local * local * (3 - 2 * local);
  return mixRgb(stops[idx], stops[idx + 1], smooth);
}

function buildGrainPattern(
  ctx: CanvasRenderingContext2D,
  rimRgb: RgbColor,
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
  let s = 0x517cc1b7;
  for (let i = 0; i < data.length; i += 4) {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const v = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    const c = v > 0.5 ? rimRgb : groundRgb;
    data[i] = Math.round(c.r);
    data[i + 1] = Math.round(c.g);
    data[i + 2] = Math.round(c.b);
    data[i + 3] = Math.round(Math.abs(v - 0.5) * 16);
  }
  tctx.putImageData(img, 0, 0);
  return ctx.createPattern(tile, 'repeat');
}

function traceRibbonTop(
  ctx: CanvasRenderingContext2D,
  frameX: number,
  frameW: number,
  baseY: number,
  disp: Float32Array,
): void {
  const count = disp.length;
  const stepX = frameW / (count - 1);
  ctx.moveTo(frameX, baseY + disp[0]);
  for (let j = 1; j < count - 1; j++) {
    const x = frameX + j * stepX;
    const y = baseY + disp[j];
    const nextX = frameX + (j + 1) * stepX;
    const nextY = baseY + disp[j + 1];
    ctx.quadraticCurveTo(x, y, (x + nextX) * 0.5, (y + nextY) * 0.5);
  }
  ctx.lineTo(frameX + frameW, baseY + disp[count - 1]);
}

export const strataPiece: PieceDefinition = {
  id: 'strata',
  title: 'Strata',
  year: '2026',
  medium: 'Coupled wave ribbons',
  hint: 'Strum across the horizons · pull and release to shift the light',
  theme: 'dark',

  renderPreview(ctx: CanvasRenderingContext2D, options: PiecePreviewOptions): void {
    const { width, height, theme, hoverX, hoverY, hoverAmount, time } = options;
    const palette = readStrataPalette();
    const isLight = theme === 'light';
    const ground = palette.ground;
    const rimRgb = parseCssColor(palette.rim);
    const stops = palette.worlds[0].stops.map(parseCssColor);

    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);

    const padX = Math.max(10, width * 0.055);
    const padY = Math.max(10, height * 0.075);
    const fx = padX;
    const fy = padY;
    const fw = width - padX * 2;
    const fh = height - padY * 2;
    const r = Math.min(4, Math.min(fw, fh) * 0.03);

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(fx, fy, fw, fh, r);
    ctx.clip();

    // Velvety celestial twilight in dark mode, luminous mist in light mode
    const bgGrad = ctx.createLinearGradient(fx, fy, fx, fy + fh);
    if (isLight) {
      bgGrad.addColorStop(0, rgbaOf(stops[4], 0.38));
      bgGrad.addColorStop(0.55, rgbaOf(stops[3], 0.18));
      bgGrad.addColorStop(1, rgbaOf(stops[0], 0.2));
    } else {
      bgGrad.addColorStop(0, rgbaOf(stops[0], 0.92));
      bgGrad.addColorStop(0.32, rgbaOf(stops[1], 0.52));
      bgGrad.addColorStop(1, rgbaOf(stops[0], 0.96));
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(fx, fy, fw, fh);

    const bandCount = 11;
    const samples = 40;
    const disp = new Float32Array(samples);
    const spanTop = fy + fh * 0.13;
    const spanBottom = fy + fh * 0.94;
    const stepY = (spanBottom - spanTop) / (bandCount - 1);

    for (let i = 0; i < bandCount; i++) {
      const frac = i / (bandCount - 1);
      const baseY = spanTop + i * stepY;
      // Top bands catch brighter sky stops, bottom bands deepen into horizon indigo
      const colorT = 1 - frac * 0.92;
      const cCore = sampleFiveStop(stops, colorT);
      const cCrest = sampleFiveStop(stops, Math.min(1, colorT + 0.18));
      const cDeep = sampleFiveStop(stops, Math.max(0, colorT - 0.16));

      const distToHoverY = Math.abs(frac - hoverY);
      const hoverBand = Math.exp(-distToHoverY * distToHoverY * 14) * hoverAmount;

      for (let j = 0; j < samples; j++) {
        const u = j / (samples - 1);
        const env = Math.sin(u * Math.PI);
        const baseWave =
          Math.sin(u * Math.PI * 2 + frac * 2.1 + 0.35 + time * 1.15 * hoverAmount) *
          fh *
          0.032 *
          env;
        const dx = u - hoverX;
        const hoverPluck =
          Math.exp(-dx * dx * 22) *
          Math.cos(dx * 10 - time * 5.2) *
          fh *
          0.085 *
          hoverBand *
          env;
        disp[j] = baseWave + hoverPluck;
      }

      const skirtBottom = fy + fh + 2;
      const grad = ctx.createLinearGradient(fx, baseY - fh * 0.08, fx, baseY + stepY * 2.6);
      grad.addColorStop(0, rgbaOf(liftRgb(cCrest, hoverBand * 16), isLight ? 0.94 : 0.96));
      grad.addColorStop(0.32, rgbaOf(cCore, isLight ? 0.92 : 0.95));
      grad.addColorStop(1, rgbaOf(cDeep, isLight ? 0.95 : 0.98));

      ctx.beginPath();
      traceRibbonTop(ctx, fx, fw, baseY, disp);
      ctx.lineTo(fx + fw, skirtBottom);
      ctx.lineTo(fx, skirtBottom);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      ctx.beginPath();
      traceRibbonTop(ctx, fx, fw, baseY, disp);
      ctx.strokeStyle = rgbaOf(rimRgb, isLight ? 0.14 + hoverBand * 0.14 : 0.24 + hoverBand * 0.28);
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    ctx.restore();
  },

  mount(context: PieceMountContext) {
    const { stage, getTopInset, announce, prefersReducedMotion } = context;

    const canvas = document.createElement('canvas');
    canvas.className = 'stage-canvas';
    canvas.id = 'strata-canvas';
    canvas.setAttribute('aria-label', 'Strata interactive elastic chromatic horizon waves');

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

    const field = new StrataField(initW, initH, getTopInset(), prefersReducedMotion());
    const sound = new StrataSound();
    sound.muted = prefersReducedMotion();
    field.audioHooks = {
      onPluck: (bandNorm, normX, strength, worldIdx) =>
        sound.playPluck(bandNorm, normX, strength, worldIdx),
      onWorldShift: (worldIdx) => sound.playWorldShift(worldIdx),
    };

    let isLightMode = document.documentElement.dataset.theme === 'light';
    let groundRgb = parseCssColor(field.palette.ground);
    let rimRgb = parseCssColor(field.palette.rim);
    let parsedWorlds: RgbColor[][] = [];
    let grainPattern: CanvasPattern | null = null;

    function syncPaletteRgb(): void {
      isLightMode = document.documentElement.dataset.theme === 'light';
      groundRgb = parseCssColor(field.palette.ground);
      rimRgb = parseCssColor(field.palette.rim);
      parsedWorlds = field.palette.worlds.map((w) => w.stops.map(parseCssColor));
      if (ctx) {
        grainPattern = buildGrainPattern(ctx, rimRgb, groundRgb);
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
    }

    function draw(): void {
      if (!ctx || parsedWorlds.length === 0) return;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = field.palette.ground;
      ctx.fillRect(0, 0, field.width, field.height);

      const frame = field.getFrameRect();
      const radius = 4;

      const prevStops = parsedWorlds[field.prevWorldIndex % parsedWorlds.length];
      const nextStops = parsedWorlds[field.worldIndex % parsedWorlds.length];
      const blend = easeInOutQuad(field.worldBlend);
      const stops: RgbColor[] = prevStops.map((c, idx) => mixRgb(c, nextStops[idx], blend));

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(frame.x, frame.y, frame.w, frame.h, radius);
      ctx.clip();

      // Atmospheric skylight upper aperture behind the strata stack
      const skyGrad = ctx.createLinearGradient(frame.x, frame.y, frame.x, frame.y + frame.h);
      if (isLightMode) {
        skyGrad.addColorStop(0, rgbaOf(stops[4], 0.36));
        skyGrad.addColorStop(0.35, rgbaOf(stops[3], 0.18));
        skyGrad.addColorStop(0.75, rgbaOf(stops[1], 0.12));
        skyGrad.addColorStop(1, rgbaOf(stops[0], 0.22));
      } else {
        skyGrad.addColorStop(0, rgbaOf(stops[0], 0.94));
        skyGrad.addColorStop(0.24, rgbaOf(stops[1], 0.48));
        skyGrad.addColorStop(0.75, rgbaOf(stops[1], 0.36));
        skyGrad.addColorStop(1, rgbaOf(stops[0], 0.96));
      }
      ctx.fillStyle = skyGrad;
      ctx.fillRect(frame.x, frame.y, frame.w, frame.h);

      const count = field.bands.length;
      const bandSpacing = count > 1 ? (frame.h * 0.84) / (count - 1) : frame.h * 0.2;
      const skirtBottom = frame.y + frame.h + 4;

      for (let i = 0; i < count; i++) {
        const band = field.bands[i];
        const frac = count > 1 ? i / (count - 1) : 0.5;
        // High horizons sample luminous upper stops; low horizons anchor in deep pigment
        const colorT = 1 - frac * 0.92;
        const cCore = sampleFiveStop(stops, colorT);
        const cCrest = sampleFiveStop(stops, Math.min(1, colorT + 0.18));
        const cDeep = sampleFiveStop(stops, Math.max(0, colorT - 0.18));
        const glowLift = band.energy * (isLightMode ? 14 : 22);

        // Compute dynamic vertical extent for this ribbon's gradient
        let minY = band.baseY;
        let maxY = band.baseY;
        for (let j = 0; j < STRATA_NODES; j += 2) {
          const yy = band.baseY + band.y[j];
          if (yy < minY) minY = yy;
          if (yy > maxY) maxY = yy;
        }

        // Horizontal sheen shift adds subtle depth across wide screens
        const grad = ctx.createLinearGradient(
          frame.x + frame.w * 0.35,
          minY - bandSpacing * 0.4,
          frame.x + frame.w * 0.65,
          Math.max(maxY + bandSpacing * 2.2, band.baseY + bandSpacing * 2.5),
        );
        grad.addColorStop(0, rgbaOf(liftRgb(cCrest, glowLift), isLightMode ? 0.94 : 0.97));
        grad.addColorStop(0.32, rgbaOf(liftRgb(cCore, glowLift * 0.5), isLightMode ? 0.93 : 0.96));
        grad.addColorStop(1, rgbaOf(cDeep, isLightMode ? 0.96 : 0.99));

        ctx.beginPath();
        traceRibbonTop(ctx, frame.x, frame.w, band.baseY, band.y);
        ctx.lineTo(frame.x + frame.w, skirtBottom);
        ctx.lineTo(frame.x, skirtBottom);
        ctx.closePath();

        // Delicate shadow separation between overlapping architectural bands
        ctx.save();
        ctx.shadowColor = rgbaOf(
          isLightMode ? parseCssColor(field.palette.shadow) : stops[0],
          isLightMode ? 0.11 : 0.38,
        );
        ctx.shadowBlur = isLightMode ? 10 : 18;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = isLightMode ? -2 : -4;
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.restore();

        // Crisp luminous catchlight ridge along each horizon curve
        ctx.save();
        ctx.beginPath();
        traceRibbonTop(ctx, frame.x, frame.w, band.baseY, band.y);
        const ridgeAlpha = isLightMode
          ? 0.12 + band.energy * 0.24
          : 0.2 + band.energy * 0.42;
        ctx.strokeStyle = rgbaOf(rimRgb, ridgeAlpha);
        ctx.lineWidth = band.energy > 0.35 ? 1.4 : 1;
        ctx.stroke();
        ctx.restore();
      }

      if (grainPattern) {
        ctx.fillStyle = grainPattern;
        ctx.fillRect(frame.x, frame.y, frame.w, frame.h);
      }

      ctx.restore();

      // Quiet architectural outer hairline framing the horizon field
      ctx.save();
      ctx.strokeStyle = rgbaOf(rimRgb, isLightMode ? 0.14 : 0.18);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(
        frame.x + 0.5,
        frame.y + 0.5,
        Math.max(1, frame.w - 1),
        Math.max(1, frame.h - 1),
        radius,
      );
      ctx.stroke();
      ctx.restore();
    }

    function syncHandles(): void {
      const frame = field.getFrameRect();
      const count = field.bands.length;
      const activeIds = new Set<number>();
      const bandH = count > 1 ? Math.max(18, Math.round((frame.h * 0.84) / (count - 1))) : 36;

      for (let i = 0; i < count; i++) {
        const band = field.bands[i];
        activeIds.add(band.index);

        let btn = handleButtons.get(band.index);
        if (!btn) {
          btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'anchor-handle';
          btn.dataset.bandIndex = String(band.index);

          btn.addEventListener('keydown', (event: KeyboardEvent) => {
            sound.unlock();
            const target = field.bands[band.index];
            if (!target) return;

            if (event.key === 'Enter' || event.code === 'Space') {
              event.preventDefault();
              field.pluckBandKeyboard(target, -1);
              ensureRunning();
              announce(`Plucked horizon ${band.index + 1}`);
              return;
            }
            if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              event.preventDefault();
              const dir = event.key === 'ArrowUp' ? -1 : 1;
              field.pluckBandKeyboard(target, dir * 1.25);
              ensureRunning();
              return;
            }
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              event.preventDefault();
              field.advanceWorld();
              ensureRunning();
              announce('Shifted horizon light');
            }
          });

          handleButtons.set(band.index, btn);
          anchorLayer.appendChild(btn);
        }

        const label = `Horizon ${i + 1} of ${count}`;
        if (btn.getAttribute('aria-label') !== label) {
          btn.setAttribute('aria-label', label);
        }
        btn.style.width = `${Math.round(frame.w)}px`;
        btn.style.height = `${bandH}px`;
        btn.style.transform = `translate3d(${Math.round(frame.x)}px, ${Math.round(band.baseY - bandH * 0.5)}px, 0)`;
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

      const reduced = prefersReducedMotion();
      field.reducedMotion = reduced;
      sound.muted = reduced;
      field.step(dt);
      draw();

      if (field.isAwake() || sessions.size > 0) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        running = false;
      }
    }

    function onPointerDown(event: PointerEvent): void {
      if (event.button !== 0 && event.pointerType === 'mouse') return;

      sound.muted = prefersReducedMotion();
      sound.unlock();

      const bounds = getBounds();
      const px = event.clientX - bounds.left;
      const py = event.clientY - bounds.top;
      const now = performance.now();

      try {
        canvas.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic headless events may omit active pointer registration
      }

      const nearest = field.findNearestBand(px, py);
      sessions.set(event.pointerId, {
        pointerId: event.pointerId,
        mode: 'pending',
        heldBand: nearest,
        holdStress: 0,
        startX: px,
        startY: py,
        lastX: px,
        lastY: py,
        vx: 0,
        vy: 0,
        travel: 0,
        downTime: now,
        lastMoveTime: now,
        strumCount: 0,
      });

      canvas.dataset.cursor = 'grabbing';
      ensureRunning();
    }

    function onPointerMove(event: PointerEvent): void {
      const bounds = getBounds();
      const px = event.clientX - bounds.left;
      const py = event.clientY - bounds.top;

      const session = sessions.get(event.pointerId);
      if (!session) {
        const frame = field.getFrameRect();
        if (
          px >= frame.x &&
          px <= frame.x + frame.w &&
          py >= frame.y &&
          py <= frame.y + frame.h
        ) {
          canvas.dataset.cursor = 'grab';
        } else {
          delete canvas.dataset.cursor;
        }
        return;
      }

      const now = performance.now();
      const dtSec = Math.max(0.004, (now - session.lastMoveTime) / 1000);
      const dx = px - session.lastX;
      const dy = py - session.lastY;
      session.travel += Math.hypot(dx, dy);
      session.vx = session.vx * 0.38 + (dx / dtSec) * 0.62;
      session.vy = session.vy * 0.38 + (dy / dtSec) * 0.62;

      // Decide intuitively between a slow deliberate bow (pulling one horizon)
      // and a brisk sweeping strum across multiple horizons
      if (session.mode === 'pending' && session.travel >= 6) {
        const speed = Math.hypot(session.vx, session.vy);
        if (speed > 420 || Math.abs(py - session.startY) > 46) {
          session.mode = 'strum';
        } else {
          session.mode = 'bow';
        }
      }

      if (session.mode === 'bow' && session.heldBand) {
        // Transition to strumming if the user accelerates sharply across bands
        const speed = Math.hypot(session.vx, session.vy);
        if (speed > 950 && Math.abs(py - session.heldBand.baseY) > 72) {
          field.releaseBow(session.heldBand, px, session.holdStress, session.vy);
          session.mode = 'strum';
          session.heldBand = null;
        } else {
          session.holdStress = field.bowBand(session.heldBand, px, py);
        }
      }

      if (session.mode === 'strum') {
        session.strumCount += field.strumSegment(
          session.lastX,
          session.lastY,
          px,
          py,
          session.vx,
          session.vy,
        );
        if (session.strumCount >= 6) {
          field.advanceWorld();
          session.strumCount = 0;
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
      sessions.delete(event.pointerId);

      const now = performance.now();
      const isTap = !cancelled && session.travel < 7 && now - session.downTime < 280;

      if (isTap) {
        field.tapPulse(session.startX, session.startY);
      } else if (session.mode === 'bow' && session.heldBand) {
        field.releaseBow(session.heldBand, session.lastX, session.holdStress, cancelled ? 0 : session.vy);
      }

      if (sessions.size === 0) {
        canvas.dataset.cursor = 'grab';
      }
      ensureRunning();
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
      field.resize(w, h, getTopInset());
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
        field.reducedMotion = prefersReducedMotion();
        sound.muted = field.reducedMotion;
        field.reset();
        syncPaletteRgb();
        draw();
        syncHandles();
        ensureRunning();
      },

      onThemeChange() {
        field.refreshPalette();
        syncPaletteRgb();
        draw();
      },

      destroy() {
        window.cancelAnimationFrame(rafId);
        resizeObserver.disconnect();
        sound.destroy();
        canvas.remove();
        anchorLayer.remove();
      },
    };
  },
};
