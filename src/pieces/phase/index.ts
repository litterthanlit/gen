import type { PieceDefinition, PieceMountContext, PieceTheme } from '../../gallery/types.ts';
import {
  type ArtFrame,
  buildArchivalGrain,
  clamp,
  computeArtFrame,
  createPrng,
  exportFramePng,
  formatSeed,
  lerp,
  mixRgb,
  Noise2D,
  parseCssColor,
  randInt,
  randRange,
  randomSeed,
  readCssToken,
  rgbaOf,
  type RgbColor,
} from '../art-utils.ts';

interface PhaseMonochromePalette {
  ground: RgbColor;
  groundCss: string;
  paper: RgbColor;
  frame: RgbColor;
  crest: RgbColor;
  primary: RgbColor;
  secondary: RgbColor;
  trough: RgbColor;
}

type WaveTopology = 'caustic-fold' | 'shear-rift' | 'lens-swell' | 'drapery-beat';

interface WaveEmitter {
  x: number;
  y: number;
  freq: number;
  amp: number;
  speed: number;
  phase: number;
  orbitR: number;
  orbitSpeed: number;
  decay: number;
}

interface PhaseComposition {
  seed: number;
  topology: WaveTopology;
  noise: Noise2D;
  emitters: WaveEmitter[];
  ribbonCount: number;
  tiltAngle: number;
  planeKx: number;
  planeKy: number;
  planeAmp: number;
  shearAngle: number;
  shearOffset: number;
  echoShiftA: number;
  echoShiftB: number;
}

interface ShockPulse {
  x: number;
  y: number;
  age: number;
  maxAge: number;
  strength: number;
}

const TOPOLOGIES: readonly WaveTopology[] = [
  'caustic-fold',
  'shear-rift',
  'lens-swell',
  'drapery-beat',
];

const SAMPLES_X = 144;
const TONAL_BUCKETS = 9;

function readPhasePalette(): PhaseMonochromePalette {
  const groundCss = readCssToken('--phase-ground');
  return {
    ground: parseCssColor(groundCss),
    groundCss,
    paper: parseCssColor(readCssToken('--phase-paper')),
    frame: parseCssColor(readCssToken('--phase-frame')),
    crest: parseCssColor(readCssToken('--phase-ink-crest')),
    primary: parseCssColor(readCssToken('--phase-ink-primary')),
    secondary: parseCssColor(readCssToken('--phase-ink-secondary')),
    trough: parseCssColor(readCssToken('--phase-ink-trough')),
  };
}

function generatePhaseComposition(seed: number, forcedTopology?: number): PhaseComposition {
  const rng = createPrng(seed);
  const noise = new Noise2D(seed ^ 0x6c8e9cf5);
  const topology =
    forcedTopology !== undefined
      ? TOPOLOGIES[forcedTopology % TOPOLOGIES.length]
      : TOPOLOGIES[randInt(rng, 0, TOPOLOGIES.length - 1)];

  const emitterCount =
    topology === 'lens-swell' ? 2 : topology === 'shear-rift' ? 3 : randInt(rng, 3, 4);

  const emitters: WaveEmitter[] = [];
  for (let i = 0; i < emitterCount; i++) {
    const isPrimary = i === 0;
    emitters.push({
      x: randRange(rng, 0.2, 0.8),
      y: randRange(rng, 0.2, 0.8),
      freq:
        topology === 'drapery-beat'
          ? randRange(rng, 22, 34)
          : topology === 'lens-swell'
            ? randRange(rng, 14, 22)
            : randRange(rng, 17, 29),
      amp:
        topology === 'caustic-fold'
          ? randRange(rng, 0.026, 0.044)
          : topology === 'lens-swell'
            ? randRange(rng, 0.036, 0.056)
            : randRange(rng, 0.02, 0.034),
      speed: randRange(rng, 0.42, 0.88) * (i % 2 === 0 ? 1 : -1),
      phase: randRange(rng, 0, Math.PI * 2),
      orbitR: isPrimary ? randRange(rng, 0.045, 0.085) : randRange(rng, 0.035, 0.095),
      orbitSpeed: randRange(rng, 0.11, 0.22) * (i % 2 === 0 ? 1 : -1),
      decay: topology === 'lens-swell' ? randRange(rng, 1.4, 2.2) : randRange(rng, 0.9, 1.65),
    });
  }

  const ribbonCount =
    topology === 'drapery-beat'
      ? randInt(rng, 88, 104)
      : topology === 'caustic-fold'
        ? randInt(rng, 72, 86)
        : randInt(rng, 76, 92);

  return {
    seed,
    topology,
    noise,
    emitters,
    ribbonCount,
    tiltAngle: randRange(rng, -0.18, 0.18),
    planeKx: randRange(rng, 10, 19) * (rng() > 0.5 ? 1 : -1),
    planeKy: randRange(rng, 6, 14) * (rng() > 0.5 ? 1 : -1),
    planeAmp: topology === 'drapery-beat' ? randRange(rng, 0.018, 0.028) : randRange(rng, 0.009, 0.016),
    shearAngle: randRange(rng, -0.75, 0.75),
    shearOffset: randRange(rng, -0.15, 0.15),
    echoShiftA: randRange(rng, 0.52, 0.78),
    echoShiftB: randRange(rng, 1.12, 1.52),
  };
}

export const phasePiece: PieceDefinition = {
  id: 'phase',
  title: 'Phase',
  hint: 'Move to sculpt the fold · tap to ripple',
  theme: 'dark',
  resetLabel: 'New',

  mount(context: PieceMountContext) {
    const { stage, getTopInset, prefersReducedMotion } = context;

    const canvas = document.createElement('canvas');
    canvas.className = 'stage-canvas';
    canvas.id = 'phase-canvas';
    canvas.setAttribute('aria-label', 'Phase monochrome wave interference silk artwork');
    stage.appendChild(canvas);

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D canvas context unavailable.');
    }

    const getBounds = () => stage.getBoundingClientRect();
    const getDpr = () => Math.min(2, Math.max(1, window.devicePixelRatio || 1));

    let width = Math.max(320, getBounds().width || window.innerWidth);
    let height = Math.max(240, getBounds().height || window.innerHeight);
    let dpr = getDpr();
    let frame: ArtFrame = computeArtFrame(width, height, getTopInset());

    let isLightMode = document.documentElement.dataset.theme !== 'dark';
    let palette = readPhasePalette();
    let grainPattern = buildArchivalGrain(ctx, palette.crest, palette.paper, isLightMode ? 10 : 13);

    let editionCounter = 0;
    let composition = generatePhaseComposition(randomSeed(), 0);
    let elapsed = 0;
    let introFade = prefersReducedMotion() ? 1 : 0;

    // Tactile harmonic pointer lens + traveling tap ripples
    let targetNodeX = 0.5;
    let targetNodeY = 0.5;
    let nodeX = 0.5;
    let nodeY = 0.5;
    let pointerInside = false;
    let pointerDown = false;
    let pointerStrength = 0;
    let pinnedNode: { x: number; y: number } | null = null;
    const pulses: ShockPulse[] = [];

    // Reusable typed grids for zero-GC 60fps caustic compression calculation
    let gridRows = composition.ribbonCount;
    const cols = SAMPLES_X + 1;
    let yGrid = new Float32Array(gridRows * cols);
    let xCoords = new Float32Array(cols);

    function ensureGridCapacity(rows: number): void {
      if (rows !== gridRows || yGrid.length < rows * cols) {
        gridRows = rows;
        yGrid = new Float32Array(rows * cols);
      }
    }

    function syncSizes(): void {
      const rect = getBounds();
      width = Math.max(320, rect.width || window.innerWidth);
      height = Math.max(240, rect.height || window.innerHeight);
      dpr = getDpr();
      frame = computeArtFrame(width, height, getTopInset());
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
    }

    function liveEmitters(t: number) {
      return composition.emitters.map((em, idx) => {
        let ex = em.x + Math.cos(t * em.orbitSpeed + em.phase) * em.orbitR;
        let ey = em.y + Math.sin(t * em.orbitSpeed * 0.85 + em.phase) * em.orbitR;
        if (idx === 0 && (pointerStrength > 0.01 || pinnedNode)) {
          const tx = pointerInside ? nodeX : (pinnedNode?.x ?? ex);
          const ty = pointerInside ? nodeY : (pinnedNode?.y ?? ey);
          const mix = pointerInside ? clamp(pointerStrength, 0, 1) * 0.88 : 0.76;
          ex = lerp(ex, tx, mix);
          ey = lerp(ey, ty, mix);
        }
        return {
          x: ex,
          y: ey,
          freq: em.freq,
          amp: em.amp,
          speed: em.speed,
          phase: em.phase,
          decay: em.decay,
        };
      });
    }

    /** Evaluates normalized vertical wave displacement at (u, v) for a given harmonic phase offset */
    function evalDisplacement(
      u: number,
      v: number,
      t: number,
      aspect: number,
      emitters: ReturnType<typeof liveEmitters>,
      phaseOffset: number,
    ): number {
      let disp = 0;

      for (let i = 0; i < emitters.length; i++) {
        const em = emitters[i];
        const dx = (u - em.x) * aspect;
        const dy = v - em.y;
        const dist = Math.hypot(dx, dy);
        const env = Math.exp(-dist * em.decay);
        const wave = Math.sin(dist * em.freq - t * em.speed + em.phase + phaseOffset);
        disp += wave * em.amp * (0.28 + 0.72 * env);

        // Sculptural lens bulge in lens-swell topology
        if (composition.topology === 'lens-swell') {
          const lensEnv = Math.exp(-(dist * dist) / 0.09);
          disp += (dy / (dist + 0.14)) * 0.048 * lensEnv * Math.cos(t * 0.35 + em.phase + phaseOffset * 0.45);
        }
      }

      // Oblique standing plane interference
      const plane =
        Math.sin(u * composition.planeKx + v * composition.planeKy + t * 0.36 + phaseOffset) *
        composition.planeAmp;
      disp += plane;

      // Sculpted diagonal shear fault in shear-rift topology
      if (composition.topology === 'shear-rift') {
        const cA = Math.cos(composition.shearAngle);
        const sA = Math.sin(composition.shearAngle);
        const signed = (u - 0.5) * cA + (v - 0.5) * sA - composition.shearOffset;
        const rift = Math.tanh(signed * 5.8);
        const ridge = Math.exp(-(signed * signed) * 18);
        disp += rift * 0.032 + Math.sin(signed * 26 - t * 0.55 + phaseOffset) * 0.022 * ridge;
      }

      // Vertical architectural compression curtains in drapery-beat topology
      if (composition.topology === 'drapery-beat') {
        const curtain =
          Math.sin(u * Math.PI * 6.5 + Math.sin(v * 5 + t * 0.25) * 1.1 + phaseOffset * 0.7) * 0.022;
        disp += curtain;
      }

      // Subtle organic silk undulation via low-frequency noise
      const driftN = composition.noise.sample(u * 2.1 + t * 0.06, v * 2.1 - t * 0.04);
      disp += driftN * 0.018;

      // Interactive pointer gravitational fold when hovering/dragging
      if (pointerStrength > 0.01) {
        const pdx = (u - nodeX) * aspect;
        const pdy = v - nodeY;
        const pDistSq = pdx * pdx + pdy * pdy;
        const pEnv = Math.exp(-pDistSq / 0.048) * pointerStrength * (pointerDown ? 1.45 : 0.95);
        disp += Math.sin(Math.sqrt(pDistSq) * 24 - t * 1.8 + phaseOffset) * 0.024 * pEnv;
      }

      // Traveling damped concentric shockwave pulses from taps/clicks
      for (let i = 0; i < pulses.length; i++) {
        const p = pulses[i];
        const dx = (u - p.x) * aspect;
        const dy = v - p.y;
        const d = Math.hypot(dx, dy);
        const front = p.age * 0.58;
        const ring = Math.exp(-Math.pow((d - front) / 0.085, 2));
        const fade = clamp(1 - p.age / p.maxAge, 0, 1);
        disp += Math.sin((d - front) * 42 + phaseOffset) * 0.036 * ring * fade * p.strength;
      }

      return disp + (u - 0.5) * composition.tiltAngle * 0.16;
    }

    /** Strokes a thin phase-offset monochrome moiré echo pass for woven silk interference */
    function drawMoireEchoPass(
      t: number,
      aspect: number,
      emitters: ReturnType<typeof liveEmitters>,
      phaseOffset: number,
      yOffsetPx: number,
      color: RgbColor,
      alpha: number,
      lineWidth: number,
    ): void {
      if (!ctx) return;
      const rows = composition.ribbonCount;
      ctx.save();
      ctx.strokeStyle = rgbaOf(color, alpha);
      ctx.lineWidth = lineWidth;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();

      for (let r = 0; r < rows; r++) {
        const v = (r + 0.5) / rows;
        for (let s = 0; s <= SAMPLES_X; s++) {
          const u = s / SAMPLES_X;
          const disp = evalDisplacement(u, v, t, aspect, emitters, phaseOffset);
          const px = xCoords[s];
          const py = frame.innerY + (v + disp) * frame.innerH + yOffsetPx;
          if (s === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    function draw(): void {
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Quiet monochrome gallery ground
      ctx.fillStyle = palette.groundCss;
      ctx.fillRect(0, 0, width, height);

      // Archival print sheet
      ctx.fillStyle = rgbaOf(palette.paper, 1);
      ctx.fillRect(frame.x, frame.y, frame.w, frame.h);

      const t = prefersReducedMotion() ? 0 : elapsed;
      const rows = composition.ribbonCount;
      ensureGridCapacity(rows);

      for (let s = 0; s <= SAMPLES_X; s++) {
        xCoords[s] = frame.innerX + (s / SAMPLES_X) * frame.innerW;
      }

      const aspect = frame.innerW / Math.max(1, frame.innerH);
      const emitters = liveEmitters(t);
      const baseSpacing = frame.innerH / rows;
      const stepPx = frame.innerW / SAMPLES_X;

      ctx.save();
      ctx.beginPath();
      ctx.rect(frame.innerX, frame.innerY, frame.innerW, frame.innerH);
      ctx.clip();

      // Subtle monochrome vignette depth inside the print window
      const ambient = ctx.createRadialGradient(
        frame.innerX + frame.innerW * 0.5,
        frame.innerY + frame.innerH * 0.48,
        0,
        frame.innerX + frame.innerW * 0.5,
        frame.innerY + frame.innerH * 0.5,
        Math.max(frame.innerW, frame.innerH) * 0.68,
      );
      ambient.addColorStop(0, rgbaOf(palette.primary, isLightMode ? 0.025 : 0.045));
      ambient.addColorStop(1, rgbaOf(palette.paper, 0));
      ctx.fillStyle = ambient;
      ctx.fillRect(frame.innerX, frame.innerY, frame.innerW, frame.innerH);

      const masterAlpha = clamp(introFade, 0, 1);

      // Pass 1 & 2: Phase-shifted monochrome micro-moiré weave (creates woven silk interference)
      drawMoireEchoPass(
        t,
        aspect,
        emitters,
        composition.echoShiftB,
        0.95,
        palette.trough,
        (isLightMode ? 0.52 : 0.46) * masterAlpha,
        0.65,
      );
      drawMoireEchoPass(
        t,
        aspect,
        emitters,
        composition.echoShiftA,
        -0.85,
        palette.secondary,
        (isLightMode ? 0.44 : 0.42) * masterAlpha,
        0.8,
      );

      // Compute primary sculptural wave surface into yGrid
      for (let r = 0; r < rows; r++) {
        const v = (r + 0.5) / rows;
        const rowOff = r * cols;
        for (let s = 0; s <= SAMPLES_X; s++) {
          const u = s / SAMPLES_X;
          const disp = evalDisplacement(u, v, t, aspect, emitters, 0);
          yGrid[rowOff + s] = frame.innerY + (v + disp) * frame.innerH;
        }
      }

      // Pass 3: Caustic-compression shaded primary silk ribbons (9 seamless monochrome tiers)
      // Where ribbons bunch together or fold steeply, luminance glides smoothly into platinum/carbon crests.
      const tierColors: RgbColor[] = [];
      const tierAlphas: number[] = [];
      const tierWidths: number[] = [];
      for (let b = 0; b < TONAL_BUCKETS; b++) {
        const k = b / (TONAL_BUCKETS - 1);
        const col =
          k < 0.35
            ? mixRgb(palette.trough, palette.secondary, k / 0.35)
            : k < 0.72
              ? mixRgb(palette.secondary, palette.primary, (k - 0.35) / 0.37)
              : mixRgb(palette.primary, palette.crest, (k - 0.72) / 0.28);
        tierColors.push(col);
        tierAlphas.push((isLightMode ? 0.38 : 0.36) + Math.pow(k, 1.15) * (isLightMode ? 0.6 : 0.62));
        tierWidths.push(0.68 + Math.pow(k, 1.35) * 0.74);
      }

      const bucketPaths: Path2D[] = [];
      for (let b = 0; b < TONAL_BUCKETS; b++) {
        bucketPaths.push(new Path2D());
      }

      const invTwoSpacing = 1 / Math.max(0.5, 2 * baseSpacing);
      const invTwoStep = 1 / Math.max(0.5, 2 * stepPx);

      for (let r = 0; r < rows; r++) {
        const rPrev = Math.max(0, r - 1);
        const rNext = Math.min(rows - 1, r + 1);
        const off = r * cols;
        const offPrev = rPrev * cols;
        const offNext = rNext * cols;

        for (let s = 0; s < SAMPLES_X; s++) {
          const y0 = yGrid[off + s];
          const y1 = yGrid[off + s + 1];

          // Local vertical spacing ratio (< 1 means silk lines are folding / compressing into a caustic)
          const dyNeighbors = Math.abs(yGrid[offNext + s] - yGrid[offPrev + s]) * invTwoSpacing;
          const compression = clamp(1.16 - dyNeighbors, 0, 1);

          // Local ribbon slope adds crisp specular rim sheen along steep ridges
          const sPrev = Math.max(0, s - 1);
          const sNext = Math.min(SAMPLES_X, s + 1);
          const slope = Math.abs(yGrid[off + sNext] - yGrid[off + sPrev]) * invTwoStep;
          const sheen = clamp(slope * 0.62, 0, 1);

          const intensity = clamp(0.06 + compression * 0.76 + sheen * 0.44, 0, 0.999);
          const bucket = Math.min(TONAL_BUCKETS - 1, Math.floor(intensity * TONAL_BUCKETS));

          const path = bucketPaths[bucket];
          path.moveTo(xCoords[s], y0);
          path.lineTo(xCoords[s + 1], y1);
        }
      }

      ctx.save();
      ctx.lineCap = 'round';
      for (let b = 0; b < TONAL_BUCKETS; b++) {
        ctx.strokeStyle = rgbaOf(tierColors[b], tierAlphas[b] * masterAlpha);
        ctx.lineWidth = tierWidths[b];
        ctx.stroke(bucketPaths[b]);
      }

      // Soft luminous caustic bloom along the tightest fold peaks (darkroom silver glow)
      if (!isLightMode) {
        ctx.globalCompositeOperation = 'screen';
        ctx.strokeStyle = rgbaOf(palette.crest, 0.14 * masterAlpha);
        ctx.lineWidth = 2.2;
        ctx.stroke(bucketPaths[TONAL_BUCKETS - 2]);
        ctx.strokeStyle = rgbaOf(palette.crest, 0.28 * masterAlpha);
        ctx.lineWidth = 2.8;
        ctx.stroke(bucketPaths[TONAL_BUCKETS - 1]);
      }
      ctx.restore();

      ctx.restore();

      // Subtle archival tooth
      if (grainPattern) {
        ctx.fillStyle = grainPattern;
        ctx.fillRect(frame.x, frame.y, frame.w, frame.h);
      }

      // Whisper-thin museum sheet border
      ctx.strokeStyle = rgbaOf(palette.frame, isLightMode ? 0.92 : 0.88);
      ctx.lineWidth = 1;
      ctx.strokeRect(frame.x + 0.5, frame.y + 0.5, frame.w - 1, frame.h - 1);
    }

    let rafId = 0;
    let lastTime = performance.now();

    function frameStep(now: number): void {
      const dt = Math.min(0.05, Math.max(0, (now - lastTime) / 1000));
      lastTime = now;

      const reduced = prefersReducedMotion();
      if (!reduced) {
        elapsed += dt;
        introFade = Math.min(1, introFade + dt * 2.2);
        nodeX = lerp(nodeX, targetNodeX, Math.min(1, dt * 8));
        nodeY = lerp(nodeY, targetNodeY, Math.min(1, dt * 8));
        pointerStrength = lerp(pointerStrength, pointerInside ? 1 : 0, Math.min(1, dt * 4.5));

        for (let i = pulses.length - 1; i >= 0; i--) {
          pulses[i].age += dt;
          if (pulses[i].age >= pulses[i].maxAge) {
            pulses.splice(i, 1);
          }
        }
      }

      draw();

      if (reduced) {
        rafId = 0;
        return;
      }
      rafId = window.requestAnimationFrame(frameStep);
    }

    function ensureLoop(): void {
      if (rafId === 0) {
        lastTime = performance.now();
        rafId = window.requestAnimationFrame(frameStep);
      }
    }

    function regenerate(): void {
      editionCounter++;
      composition = generatePhaseComposition(randomSeed(), editionCounter % TOPOLOGIES.length);
      pinnedNode = null;
      pulses.length = 0;
      elapsed = 0;
      introFade = prefersReducedMotion() ? 1 : 0.15;
      draw();
      ensureLoop();
    }

    function toNorm(event: PointerEvent): { nx: number; ny: number; inside: boolean } {
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const nx = (x - frame.innerX) / Math.max(1, frame.innerW);
      const ny = (y - frame.innerY) / Math.max(1, frame.innerH);
      return { nx, ny, inside: nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1 };
    }

    const onPointerMove = (event: PointerEvent): void => {
      const pos = toNorm(event);
      pointerInside = pos.inside;
      if (pos.inside) {
        targetNodeX = pos.nx;
        targetNodeY = pos.ny;
        if (pointerDown) {
          pinnedNode = { x: pos.nx, y: pos.ny };
        }
        canvas.setAttribute('data-cursor', pointerDown ? 'grabbing' : 'pointer');
      } else {
        canvas.removeAttribute('data-cursor');
      }
    };

    const onPointerDown = (event: PointerEvent): void => {
      const pos = toNorm(event);
      if (!pos.inside) return;
      pointerDown = true;
      pinnedNode = { x: pos.nx, y: pos.ny };
      targetNodeX = pos.nx;
      targetNodeY = pos.ny;
      nodeX = pos.nx;
      nodeY = pos.ny;
      pointerInside = true;
      pointerStrength = 1;
      canvas.setAttribute('data-cursor', 'grabbing');

      if (!prefersReducedMotion()) {
        pulses.push({ x: pos.nx, y: pos.ny, age: 0, maxAge: 2.2, strength: 1 });
        if (pulses.length > 5) pulses.shift();
        ensureLoop();
      } else {
        draw();
      }
    };

    const onPointerUp = (): void => {
      pointerDown = false;
      canvas.setAttribute('data-cursor', pointerInside ? 'pointer' : '');
    };

    const onPointerLeave = (): void => {
      pointerDown = false;
      pointerInside = false;
      canvas.removeAttribute('data-cursor');
    };

    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointerleave', onPointerLeave);

    const resizeObserver = new ResizeObserver(() => {
      syncSizes();
      draw();
      ensureLoop();
    });
    resizeObserver.observe(stage);

    syncSizes();
    ensureLoop();

    return {
      reset() {
        regenerate();
      },
      onThemeChange(_theme: PieceTheme) {
        isLightMode = document.documentElement.dataset.theme !== 'dark';
        palette = readPhasePalette();
        grainPattern = buildArchivalGrain(ctx, palette.crest, palette.paper, isLightMode ? 10 : 13);
        draw();
      },
      exportImage() {
        return exportFramePng(
          canvas,
          frame,
          dpr,
          palette.groundCss,
          `gen-phase-${formatSeed(composition.seed)}.png`,
        );
      },
      destroy() {
        window.cancelAnimationFrame(rafId);
        resizeObserver.disconnect();
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerdown', onPointerDown);
        window.removeEventListener('pointerup', onPointerUp);
        canvas.removeEventListener('pointerleave', onPointerLeave);
        canvas.remove();
      },
    };
  },
};
