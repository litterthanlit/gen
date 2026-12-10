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
  parseCssColor,
  randInt,
  randRange,
  randomSeed,
  readCssToken,
  rgbaOf,
  type RgbColor,
} from '../art-utils.ts';

interface PhaseWorldPalette {
  colors: RgbColor[];
}

interface PhaseSurfacePalette {
  ground: RgbColor;
  groundCss: string;
  paper: RgbColor;
  ink: RgbColor;
  frame: RgbColor;
  worlds: PhaseWorldPalette[];
}

type PhaseSystem = 'chromatic-moire' | 'nodal-rings' | 'chladni-contours';

interface WaveEmitter {
  x: number;
  y: number;
  freq: number;
  amp: number;
  speed: number;
  phase: number;
  orbitR: number;
  orbitSpeed: number;
}

interface PhaseComposition {
  seed: number;
  worldIndex: number;
  system: PhaseSystem;
  emitters: WaveEmitter[];
  ribbonCount: number;
  tiltAngle: number;
  chladniN: number;
  chladniM: number;
  chladniMix: number;
  ringSpacing: number;
}

const WORLD_COUNT = 5;
const SYSTEMS: readonly PhaseSystem[] = ['chromatic-moire', 'nodal-rings', 'chladni-contours'];

function readPhasePalette(): PhaseSurfacePalette {
  const groundCss = readCssToken('--phase-ground');
  const worlds: PhaseWorldPalette[] = [];
  for (let w = 0; w < WORLD_COUNT; w++) {
    const colors: RgbColor[] = [];
    for (let c = 0; c < 4; c++) {
      colors.push(parseCssColor(readCssToken(`--phase-p${w}-c${c}`)));
    }
    worlds.push({ colors });
  }
  return {
    ground: parseCssColor(groundCss),
    groundCss,
    paper: parseCssColor(readCssToken('--phase-paper')),
    ink: parseCssColor(readCssToken('--phase-ink')),
    frame: parseCssColor(readCssToken('--phase-frame')),
    worlds,
  };
}

function generatePhaseComposition(
  seed: number,
  forcedWorld?: number,
  forcedSystem?: number,
): PhaseComposition {
  const rng = createPrng(seed);
  const worldIndex = forcedWorld !== undefined ? forcedWorld % WORLD_COUNT : randInt(rng, 0, WORLD_COUNT - 1);
  const system =
    forcedSystem !== undefined
      ? SYSTEMS[forcedSystem % SYSTEMS.length]
      : SYSTEMS[randInt(rng, 0, SYSTEMS.length - 1)];

  const emitterCount = system === 'nodal-rings' ? randInt(rng, 2, 3) : randInt(rng, 3, 4);
  const emitters: WaveEmitter[] = [];
  for (let i = 0; i < emitterCount; i++) {
    emitters.push({
      x: randRange(rng, 0.22, 0.78),
      y: randRange(rng, 0.22, 0.78),
      freq: randRange(rng, 16, 30),
      amp: randRange(rng, 0.016, 0.032),
      speed: randRange(rng, 0.55, 1.15) * (i % 2 === 0 ? 1 : -1),
      phase: randRange(rng, 0, Math.PI * 2),
      orbitR: randRange(rng, 0.04, 0.11),
      orbitSpeed: randRange(rng, 0.14, 0.28) * (i % 2 === 0 ? 1 : -1),
    });
  }

  // Distinct integer resonant mode pairs (n != m) for rich Chladni symmetry
  const n = randInt(rng, 2, 6);
  let m = randInt(rng, 3, 8);
  if (m === n) m = n + 2;

  return {
    seed,
    worldIndex,
    system,
    emitters,
    ribbonCount: randInt(rng, 52, 68),
    tiltAngle: randRange(rng, -0.22, 0.22),
    chladniN: n,
    chladniM: m,
    chladniMix: randRange(rng, 0.45, 0.85) * (rng() > 0.5 ? 1 : -1),
    ringSpacing: randRange(rng, 0.014, 0.021),
  };
}

export const phasePiece: PieceDefinition = {
  id: 'phase',
  title: 'Phase',
  hint: 'Move to shift the wave · tap to pin',
  theme: 'dark',
  resetLabel: 'New',

  mount(context: PieceMountContext) {
    const { stage, getTopInset, prefersReducedMotion } = context;

    const canvas = document.createElement('canvas');
    canvas.className = 'stage-canvas';
    canvas.id = 'phase-canvas';
    canvas.setAttribute('aria-label', 'Phase algorithmic wave interference and moiré artwork');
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
    let grainPattern = buildArchivalGrain(ctx, palette.ink, palette.paper, isLightMode ? 11 : 14);

    let editionCounter = 0;
    let composition = generatePhaseComposition(randomSeed(), 0, 0);
    let elapsed = 0;

    // Tactile harmonic pointer node (can also be pinned on click/tap)
    let targetNodeX = 0.5;
    let targetNodeY = 0.5;
    let nodeX = 0.5;
    let nodeY = 0.5;
    let pointerInside = false;
    let pointerStrength = 0;
    let pinnedNode: { x: number; y: number } | null = null;

    // Reusable scalar field grid for high-resolution marching-squares Chladni contours
    const GRID_W = 118;
    const GRID_H = 92;
    const scalarField = new Float32Array((GRID_W + 1) * (GRID_H + 1));

    function syncSizes(): void {
      const rect = getBounds();
      width = Math.max(320, rect.width || window.innerWidth);
      height = Math.max(240, rect.height || window.innerHeight);
      dpr = getDpr();
      frame = computeArtFrame(width, height, getTopInset());
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
    }

    function worldColors(): RgbColor[] {
      const base = palette.worlds[composition.worldIndex % palette.worlds.length].colors;
      if (isLightMode) return base;
      // Gently brighten deep ink channels in darkroom mode so fine lines sing cleanly
      return base.map((c) => {
        const luma = c.r * 0.299 + c.g * 0.587 + c.b * 0.114;
        return luma < 72 ? mixRgb(c, palette.ink, 0.32) : c;
      });
    }

    function liveEmitterPositions(t: number): Array<{ x: number; y: number; freq: number; amp: number; speed: number; phase: number }> {
      return composition.emitters.map((em, idx) => {
        let ex = em.x + Math.cos(t * em.orbitSpeed + em.phase) * em.orbitR;
        let ey = em.y + Math.sin(t * em.orbitSpeed * 0.85 + em.phase) * em.orbitR;
        if (idx === 0 && (pointerStrength > 0.01 || pinnedNode)) {
          const tx = pointerInside ? nodeX : (pinnedNode?.x ?? ex);
          const ty = pointerInside ? nodeY : (pinnedNode?.y ?? ey);
          const mix = pointerInside ? clamp(pointerStrength, 0, 1) * 0.82 : 0.78;
          ex = lerp(ex, tx, mix);
          ey = lerp(ey, ty, mix);
        }
        return { x: ex, y: ey, freq: em.freq, amp: em.amp, speed: em.speed, phase: em.phase };
      });
    }

    function drawChromaticMoire(t: number, cols: RgbColor[]): void {
      if (!ctx) return;
      const emitters = liveEmitterPositions(t);
      const lineCount = composition.ribbonCount;
      const steps = 110;
      const aspect = frame.innerW / Math.max(1, frame.innerH);

      // Three spectral phase-shifted passes (Cruz-Diez optical beating)
      const passes = [
        { color: cols[0], phaseOff: 0, yOff: -1.1, alpha: isLightMode ? 0.68 : 0.78, lw: 1.15 },
        { color: cols[1], phaseOff: 0.72, yOff: 0, alpha: isLightMode ? 0.62 : 0.74, lw: 1.15 },
        { color: cols[2], phaseOff: 1.44, yOff: 1.1, alpha: isLightMode ? 0.56 : 0.68, lw: 1.05 },
      ];

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (!isLightMode) {
        ctx.globalCompositeOperation = 'screen';
      }

      for (const pass of passes) {
        ctx.strokeStyle = rgbaOf(pass.color, pass.alpha);
        ctx.lineWidth = pass.lw;
        ctx.beginPath();

        for (let r = 0; r < lineCount; r++) {
          const baseV = (r + 0.5) / lineCount;
          for (let s = 0; s <= steps; s++) {
            const u = s / steps;
            let disp = 0;
            for (const em of emitters) {
              const dx = (u - em.x) * aspect;
              const dy = baseV - em.y;
              const dist = Math.hypot(dx, dy);
              const env = Math.exp(-dist * 1.15);
              disp += Math.sin(dist * em.freq - t * em.speed + em.phase + pass.phaseOff) * em.amp * (0.45 + 0.55 * env);
            }

            // Subtle oblique plane wave interference
            disp += Math.sin((u * 14 + baseV * 9) + t * 0.45 + pass.phaseOff) * 0.008;

            const px = frame.innerX + u * frame.innerW;
            const py =
              frame.innerY +
              (baseV + disp + (u - 0.5) * composition.tiltAngle * 0.25) * frame.innerH +
              pass.yOff;

            if (s === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    function drawNodalRings(t: number, cols: RgbColor[]): void {
      if (!ctx) return;
      const emitters = liveEmitterPositions(t);
      const maxDim = Math.hypot(frame.innerW, frame.innerH);
      const spacingPx = clamp(composition.ringSpacing * Math.min(frame.innerW, frame.innerH), 6.5, 13.5);
      const ringCount = Math.ceil((maxDim * 0.78) / spacingPx);

      ctx.save();
      if (!isLightMode) {
        ctx.globalCompositeOperation = 'screen';
      }

      emitters.forEach((em, idx) => {
        const cx = frame.innerX + em.x * frame.innerW;
        const cy = frame.innerY + em.y * frame.innerH;
        const col = cols[idx % cols.length];
        const phaseShift = ((t * em.speed * 0.45) % 1 + 1) % 1;

        ctx.strokeStyle = rgbaOf(col, isLightMode ? 0.64 : 0.72);
        ctx.lineWidth = idx === 0 ? 1.15 : 1.0;

        for (let k = 0; k < ringCount; k++) {
          const radius = (k + phaseShift) * spacingPx;
          if (radius < 2) continue;

          // Gentle harmonic eccentricity creates organic optical moiré petals
          const segs = 96;
          const modAmp = Math.min(4.5, radius * 0.018);
          const harmonic = 3 + (idx % 3);

          ctx.beginPath();
          for (let s = 0; s <= segs; s++) {
            const ang = (s / segs) * Math.PI * 2;
            const rMod = radius + Math.sin(ang * harmonic + t * 0.35 + em.phase) * modAmp;
            const px = cx + Math.cos(ang) * rMod;
            const py = cy + Math.sin(ang) * rMod;
            if (s === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
        }
      });

      // Quiet luminous anchor points at the harmonic emitters
      ctx.globalCompositeOperation = 'source-over';
      for (let idx = 0; idx < emitters.length; idx++) {
        const em = emitters[idx];
        const cx = frame.innerX + em.x * frame.innerW;
        const cy = frame.innerY + em.y * frame.innerH;
        ctx.fillStyle = rgbaOf(cols[idx % cols.length], isLightMode ? 0.85 : 0.95);
        ctx.beginPath();
        ctx.arc(cx, cy, idx === 0 ? 3.2 : 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    function drawChladniContours(t: number, cols: RgbColor[]): void {
      if (!ctx) return;
      const n = composition.chladniN;
      const m = composition.chladniM;
      const mixBase = composition.chladniMix;
      const drift = Math.sin(t * 0.28) * 0.26;
      const ptrMix = pointerInside ? pointerStrength * 0.45 : pinnedNode ? 0.35 : 0;
      const pxNode = pointerInside ? nodeX : (pinnedNode?.x ?? 0.5);
      const pyNode = pointerInside ? nodeY : (pinnedNode?.y ?? 0.5);

      const stride = GRID_W + 1;
      for (let gy = 0; gy <= GRID_H; gy++) {
        const y = gy / GRID_H;
        const ny = y * 2 - 1;
        for (let gx = 0; gx <= GRID_W; gx++) {
          const x = gx / GRID_W;
          const nx = x * 2 - 1;

          // Classic 2D Chladni standing-wave superposition + smooth harmonic drift
          const term1 = Math.cos(n * Math.PI * nx * 0.5) * Math.cos(m * Math.PI * ny * 0.5);
          const term2 = Math.cos(m * Math.PI * nx * 0.5) * Math.cos(n * Math.PI * ny * 0.5);
          let val = term1 + (mixBase + drift) * term2;

          // Subtle rotating diagonal overtone for architectural asymmetry
          const diag = Math.sin((nx * 0.72 + ny * 0.68) * Math.PI * 2.2 + t * 0.22);
          val = val * 0.82 + diag * 0.28;

          // Tactile local harmonic perturbation from pointer/pinned node
          if (ptrMix > 0.01) {
            const dx = x - pxNode;
            const dy = y - pyNode;
            const d = Math.hypot(dx, dy);
            val += Math.cos(d * 18 - t * 1.1) * Math.exp(-d * 2.6) * ptrMix * 1.15;
          }

          scalarField[gy * stride + gx] = val;
        }
      }

      // Extract crisp marching-squares iso-contours across 9 balanced harmonic levels
      const levels = [-0.95, -0.68, -0.42, -0.18, 0.0, 0.18, 0.42, 0.68, 0.95];
      const cellW = frame.innerW / GRID_W;
      const cellH = frame.innerH / GRID_H;

      ctx.save();
      ctx.lineCap = 'round';
      if (!isLightMode) {
        ctx.globalCompositeOperation = 'screen';
      }

      const interp = (a: number, b: number, level: number): number => {
        const denom = b - a;
        if (Math.abs(denom) < 1e-6) return 0.5;
        return clamp((level - a) / denom, 0, 1);
      };

      levels.forEach((level, lIdx) => {
        const isNodal = lIdx === 4;
        const col = isNodal
          ? (isLightMode ? palette.ink : cols[3])
          : cols[lIdx % cols.length];
        ctx.strokeStyle = rgbaOf(col, isNodal ? 0.88 : isLightMode ? 0.66 : 0.74);
        ctx.lineWidth = isNodal ? 1.8 : lIdx % 2 === 0 ? 1.25 : 0.95;

        ctx.beginPath();
        for (let gy = 0; gy < GRID_H; gy++) {
          const row0 = gy * stride;
          const row1 = (gy + 1) * stride;
          const y0 = frame.innerY + gy * cellH;
          const y1 = y0 + cellH;

          for (let gx = 0; gx < GRID_W; gx++) {
            const v0 = scalarField[row0 + gx];
            const v1 = scalarField[row0 + gx + 1];
            const v2 = scalarField[row1 + gx + 1];
            const v3 = scalarField[row1 + gx];

            let mask = 0;
            if (v0 >= level) mask |= 1;
            if (v1 >= level) mask |= 2;
            if (v2 >= level) mask |= 4;
            if (v3 >= level) mask |= 8;
            if (mask === 0 || mask === 15) continue;

            const x0 = frame.innerX + gx * cellW;
            const x1 = x0 + cellW;

            // Edge intersection points: top(0), right(1), bottom(2), left(3)
            const pts: Array<[number, number]> = [];
            if ((mask & 1) !== ((mask & 2) >> 1)) {
              pts.push([x0 + interp(v0, v1, level) * cellW, y0]);
            }
            if (((mask & 2) >> 1) !== ((mask & 4) >> 2)) {
              pts.push([x1, y0 + interp(v1, v2, level) * cellH]);
            }
            if (((mask & 4) >> 2) !== ((mask & 8) >> 3)) {
              pts.push([x0 + interp(v3, v2, level) * cellW, y1]);
            }
            if (((mask & 8) >> 3) !== (mask & 1)) {
              pts.push([x0, y0 + interp(v0, v3, level) * cellH]);
            }

            if (pts.length === 2) {
              ctx.moveTo(pts[0][0], pts[0][1]);
              ctx.lineTo(pts[1][0], pts[1][1]);
            } else if (pts.length === 4) {
              // Saddle disambiguation
              ctx.moveTo(pts[0][0], pts[0][1]);
              ctx.lineTo(pts[1][0], pts[1][1]);
              ctx.moveTo(pts[2][0], pts[2][1]);
              ctx.lineTo(pts[3][0], pts[3][1]);
            }
          }
        }
        ctx.stroke();
      });

      ctx.restore();
    }

    function draw(): void {
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Gallery ground
      ctx.fillStyle = palette.groundCss;
      ctx.fillRect(0, 0, width, height);

      // Archival print sheet
      ctx.fillStyle = rgbaOf(palette.paper, 1);
      ctx.fillRect(frame.x, frame.y, frame.w, frame.h);

      const cols = worldColors();
      const t = prefersReducedMotion() ? 0 : elapsed;

      ctx.save();
      ctx.beginPath();
      ctx.rect(frame.innerX, frame.innerY, frame.innerW, frame.innerH);
      ctx.clip();

      // Subtle atmospheric glow behind the optical lines
      const glow = ctx.createRadialGradient(
        frame.innerX + frame.innerW * 0.5,
        frame.innerY + frame.innerH * 0.48,
        0,
        frame.innerX + frame.innerW * 0.5,
        frame.innerY + frame.innerH * 0.5,
        Math.max(frame.innerW, frame.innerH) * 0.65,
      );
      glow.addColorStop(0, rgbaOf(cols[0], isLightMode ? 0.05 : 0.14));
      glow.addColorStop(0.6, rgbaOf(cols[1], isLightMode ? 0.03 : 0.06));
      glow.addColorStop(1, rgbaOf(cols[2], 0));
      ctx.fillStyle = glow;
      ctx.fillRect(frame.innerX, frame.innerY, frame.innerW, frame.innerH);

      if (composition.system === 'chromatic-moire') {
        drawChromaticMoire(t, cols);
      } else if (composition.system === 'nodal-rings') {
        drawNodalRings(t, cols);
      } else {
        drawChladniContours(t, cols);
      }

      ctx.restore();

      // Subtle archival tooth
      if (grainPattern) {
        ctx.fillStyle = grainPattern;
        ctx.fillRect(frame.x, frame.y, frame.w, frame.h);
      }

      // Crisp hairline museum sheet border
      ctx.strokeStyle = rgbaOf(palette.frame, isLightMode ? 0.92 : 0.85);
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
        nodeX = lerp(nodeX, targetNodeX, Math.min(1, dt * 7));
        nodeY = lerp(nodeY, targetNodeY, Math.min(1, dt * 7));
        pointerStrength = lerp(pointerStrength, pointerInside ? 1 : 0, Math.min(1, dt * 4));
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
      composition = generatePhaseComposition(
        randomSeed(),
        editionCounter % WORLD_COUNT,
        editionCounter % SYSTEMS.length,
      );
      pinnedNode = null;
      elapsed = 0;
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
        canvas.setAttribute('data-cursor', 'pointer');
      } else {
        canvas.removeAttribute('data-cursor');
      }
    };

    const onPointerDown = (event: PointerEvent): void => {
      const pos = toNorm(event);
      if (!pos.inside) return;
      pinnedNode = { x: pos.nx, y: pos.ny };
      targetNodeX = pos.nx;
      targetNodeY = pos.ny;
      nodeX = pos.nx;
      nodeY = pos.ny;
      pointerInside = true;
      pointerStrength = 1;
      draw();
    };

    const onPointerLeave = (): void => {
      pointerInside = false;
      canvas.removeAttribute('data-cursor');
    };

    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerdown', onPointerDown);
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
        grainPattern = buildArchivalGrain(ctx, palette.ink, palette.paper, isLightMode ? 11 : 14);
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
        canvas.removeEventListener('pointerleave', onPointerLeave);
        canvas.remove();
      },
    };
  },
};
