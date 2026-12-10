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

interface DriftWorldPalette {
  colors: RgbColor[];
}

interface DriftSurfacePalette {
  ground: RgbColor;
  groundCss: string;
  paper: RgbColor;
  ink: RgbColor;
  frame: RgbColor;
  worlds: DriftWorldPalette[];
}

interface WashBlob {
  nx: number;
  ny: number;
  nr: number;
  colorIdx: number;
  alpha: number;
}

interface RibbonStroke {
  /** Points in normalized [0, 1] x [0, 1] inner print coordinates */
  points: Array<{ x: number; y: number }>;
  /** Relative width as fraction of min(innerW, innerH) */
  widthFrac: number;
  colorIdx: number;
  accentMix: number;
  alpha: number;
  tier: 'broad' | 'medium' | 'hairline';
  /** Staggered reveal start [0..0.75] and duration */
  revealStart: number;
  revealDur: number;
  /** Subtle bristle sub-strand count for painterly broad strokes */
  bristles: number;
  seedOffset: number;
}

interface LiveFilament {
  points: Array<{ x: number; y: number }>;
  widthFrac: number;
  colorIdx: number;
  alpha: number;
  life: number;
  maxLife: number;
}

interface VortexPole {
  x: number;
  y: number;
  strength: number;
  radius: number;
}

type FlowTopology = 'laminar' | 'twin-vortex' | 'strata' | 'radial-basin';

interface DriftComposition {
  seed: number;
  worldIndex: number;
  topology: FlowTopology;
  noise: Noise2D;
  baseAngle: number;
  noiseScale: number;
  warpAmp: number;
  poles: VortexPole[];
  washes: WashBlob[];
  ribbons: RibbonStroke[];
}

const WORLD_COUNT = 6;
const TOPOLOGIES: readonly FlowTopology[] = ['laminar', 'twin-vortex', 'strata', 'radial-basin'];

function readDriftPalette(): DriftSurfacePalette {
  const groundCss = readCssToken('--drift-ground');
  const worlds: DriftWorldPalette[] = [];
  for (let w = 0; w < WORLD_COUNT; w++) {
    const colors: RgbColor[] = [];
    for (let c = 0; c < 5; c++) {
      colors.push(parseCssColor(readCssToken(`--drift-p${w}-c${c}`)));
    }
    worlds.push({ colors });
  }
  return {
    ground: parseCssColor(groundCss),
    groundCss,
    paper: parseCssColor(readCssToken('--drift-paper')),
    ink: parseCssColor(readCssToken('--drift-ink')),
    frame: parseCssColor(readCssToken('--drift-frame')),
    worlds,
  };
}

function sampleField(
  comp: {
    topology: FlowTopology;
    noise: Noise2D;
    baseAngle: number;
    noiseScale: number;
    warpAmp: number;
    poles: VortexPole[];
  },
  nx: number,
  ny: number,
  pointerInfluence?: { x: number; y: number; vx: number; vy: number; energy: number },
): { vx: number; vy: number } {
  const sx = nx * comp.noiseScale;
  const sy = ny * comp.noiseScale;

  // Gentle 2-octave domain warp (zero high-frequency jitter)
  const wx = comp.noise.fbm(sx + 4.3, sy + 1.7, 2, 1.9, 0.38) * comp.warpAmp;
  const wy = comp.noise.fbm(sx - 2.9, sy + 5.1, 2, 1.9, 0.38) * comp.warpAmp;

  // Singularity-free smooth angle field (never flips across saddle points)
  const nAngle = comp.noise.fbm(sx + wx, sy + wy, 2, 1.85, 0.35);
  const smoothAngle = comp.baseAngle + nAngle * Math.PI * 1.45;
  let vx = Math.cos(smoothAngle);
  let vy = Math.sin(smoothAngle);

  if (comp.topology === 'laminar') {
    const bx = Math.cos(comp.baseAngle);
    const by = Math.sin(comp.baseAngle);
    vx = bx * 0.72 + vx * 0.62;
    vy = by * 0.72 + vy * 0.62;
  } else if (comp.topology === 'strata') {
    const bx = Math.cos(comp.baseAngle);
    const by = Math.sin(comp.baseAngle);
    const cross = nx * -by + ny * bx;
    const wave = Math.sin(cross * Math.PI * 3.6 + nAngle * 2.2) * 0.52;
    vx = bx * 0.88 - by * wave + vx * 0.28;
    vy = by * 0.88 + bx * wave + vy * 0.28;
  } else if (comp.topology === 'twin-vortex' || comp.topology === 'radial-basin') {
    let px = 0;
    let py = 0;
    for (const pole of comp.poles) {
      const dx = nx - pole.x;
      const dy = ny - pole.y;
      const distSq = dx * dx + dy * dy + 0.025;
      const falloff = Math.exp(-distSq / (pole.radius * pole.radius));
      const invD = 1 / Math.sqrt(distSq);
      const tx = -dy * invD;
      const ty = dx * invD;
      const spiral = comp.topology === 'radial-basin' ? 0.22 : 0.08;
      px += (tx + dx * invD * spiral) * pole.strength * falloff;
      py += (ty + dy * invD * spiral) * pole.strength * falloff;
    }
    vx = vx * 0.45 + px;
    vy = vy * 0.45 + py;
  }

  if (pointerInfluence && pointerInfluence.energy > 0.01) {
    const dx = nx - pointerInfluence.x;
    const dy = ny - pointerInfluence.y;
    const distSq = dx * dx + dy * dy;
    const r2 = 0.055;
    if (distSq < r2 * 4) {
      const w = Math.exp(-distSq / r2) * pointerInfluence.energy;
      vx += pointerInfluence.vx * w * 1.5;
      vy += pointerInfluence.vy * w * 1.5;
    }
  }

  const len = Math.hypot(vx, vy) || 1;
  return { vx: vx / len, vy: vy / len };
}

function generateComposition(seed: number, forcedWorld?: number): DriftComposition {
  const rng = createPrng(seed);
  const worldIndex = forcedWorld !== undefined ? forcedWorld % WORLD_COUNT : randInt(rng, 0, WORLD_COUNT - 1);
  const topology = TOPOLOGIES[randInt(rng, 0, TOPOLOGIES.length - 1)];
  const noise = new Noise2D(seed ^ 0x517cc1b7);

  const baseAngle = randRange(rng, -0.52, 0.52) + (rng() > 0.5 ? 0 : Math.PI * 0.5);
  const noiseScale =
    topology === 'strata'
      ? randRange(rng, 0.72, 1.15)
      : topology === 'laminar'
        ? randRange(rng, 0.68, 1.18)
        : randRange(rng, 0.85, 1.35);
  const warpAmp = randRange(rng, 0.22, 0.48);

  const poles: VortexPole[] = [];
  if (topology === 'twin-vortex') {
    const x1 = randRange(rng, 0.24, 0.42);
    const y1 = randRange(rng, 0.26, 0.46);
    const x2 = randRange(rng, 0.58, 0.78);
    const y2 = randRange(rng, 0.54, 0.76);
    const sign = rng() > 0.5 ? 1 : -1;
    poles.push(
      { x: x1, y: y1, strength: sign * 1.4, radius: randRange(rng, 0.36, 0.5) },
      { x: x2, y: y2, strength: -sign * 1.3, radius: randRange(rng, 0.36, 0.5) },
    );
  } else if (topology === 'radial-basin') {
    poles.push({
      x: randRange(rng, 0.32, 0.68),
      y: randRange(rng, 0.32, 0.68),
      strength: (rng() > 0.5 ? 1 : -1) * 1.55,
      radius: randRange(rng, 0.52, 0.72),
    });
  }

  // Quiet breathing negative-space pocket
  const voidX = randRange(rng, 0.18, 0.82);
  const voidY = randRange(rng, 0.18, 0.82);
  const voidR = randRange(rng, 0.1, 0.17);

  // 3 soft atmospheric pigment washes
  const washes: WashBlob[] = [
    {
      nx: randRange(rng, 0.15, 0.42),
      ny: randRange(rng, 0.18, 0.48),
      nr: randRange(rng, 0.48, 0.72),
      colorIdx: 1,
      alpha: 0.15,
    },
    {
      nx: randRange(rng, 0.58, 0.86),
      ny: randRange(rng, 0.52, 0.84),
      nr: randRange(rng, 0.45, 0.68),
      colorIdx: 2,
      alpha: 0.14,
    },
    {
      nx: randRange(rng, 0.3, 0.7),
      ny: randRange(rng, 0.25, 0.75),
      nr: randRange(rng, 0.38, 0.56),
      colorIdx: 3,
      alpha: 0.11,
    },
  ];

  // Occupancy grid for harmonious collision-aware ribbon marquetry
  const gridCols = 160;
  const gridRows = 160;
  const occ = new Uint8Array(gridCols * gridRows);

  const isOccupied = (nx: number, ny: number, radiusCells: number): boolean => {
    const cx = Math.floor(nx * gridCols);
    const cy = Math.floor(ny * gridRows);
    const r = Math.max(0, Math.round(radiusCells));
    for (let dy = -r; dy <= r; dy++) {
      const gy = cy + dy;
      if (gy < 0 || gy >= gridRows) continue;
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r + 1) continue;
        const gx = cx + dx;
        if (gx < 0 || gx >= gridCols) continue;
        if (occ[gy * gridCols + gx] !== 0) return true;
      }
    }
    return false;
  };

  const markOccupied = (points: Array<{ x: number; y: number }>, radiusCells: number): void => {
    const r = Math.max(0, Math.round(radiusCells));
    for (const pt of points) {
      const cx = Math.floor(pt.x * gridCols);
      const cy = Math.floor(pt.y * gridRows);
      for (let dy = -r; dy <= r; dy++) {
        const gy = cy + dy;
        if (gy < 0 || gy >= gridRows) continue;
        for (let dx = -r; dx <= r; dx++) {
          if (dx * dx + dy * dy > r * r + 1) continue;
          const gx = cx + dx;
          if (gx < 0 || gx >= gridCols) continue;
          occ[gy * gridCols + gx] = 1;
        }
      }
    }
  };

  const fieldSpec = { topology, noise, baseAngle, noiseScale, warpAmp, poles };
  const ribbons: RibbonStroke[] = [];

  const traceRibbon = (
    startX: number,
    startY: number,
    maxSteps: number,
    stepLen: number,
    clearanceCells: number,
    respectVoid: boolean,
    respectOcc: boolean,
  ): Array<{ x: number; y: number }> => {
    const pts: Array<{ x: number; y: number }> = [];
    const traceDir = (dir: 1 | -1): Array<{ x: number; y: number }> => {
      const seg: Array<{ x: number; y: number }> = [];
      let x = startX;
      let y = startY;
      for (let s = 0; s < maxSteps; s++) {
        // RK2 midpoint integration for silky laminar trajectories
        const v1 = sampleField(fieldSpec, x, y);
        const mx = x + v1.vx * stepLen * 0.5 * dir;
        const my = y + v1.vy * stepLen * 0.5 * dir;
        const v2 = sampleField(fieldSpec, mx, my);
        x += v2.vx * stepLen * dir;
        y += v2.vy * stepLen * dir;

        if (x < -0.02 || x > 1.02 || y < -0.02 || y > 1.02) break;
        if (respectVoid && Math.hypot(x - voidX, y - voidY) < voidR) break;
        if (respectOcc && s > 2 && isOccupied(x, y, clearanceCells)) break;
        seg.push({ x, y });
      }
      return seg;
    };

    const back = traceDir(-1);
    const fwd = traceDir(1);
    for (let i = back.length - 1; i >= 0; i--) pts.push(back[i]);
    pts.push({ x: startX, y: startY });
    for (const p of fwd) pts.push(p);
    return pts;
  };

  // Spatially coherent color zones so pigments compose warm/cool chromatic rivers
  const pickColor = (nx: number, ny: number, tier: RibbonStroke['tier']): number => {
    const zone = noise.fbm(nx * 1.45 + 11.2, ny * 1.45 - 4.7, 2);
    const r = rng();
    if (tier === 'broad') {
      if (zone > 0.14) return r < 0.52 ? 1 : r < 0.78 ? 0 : 3;
      if (zone < -0.14) return r < 0.52 ? 2 : r < 0.78 ? 3 : 0;
      return r < 0.3 ? 0 : r < 0.58 ? 1 : r < 0.82 ? 2 : 4;
    }
    if (tier === 'medium') {
      if (r < 0.22) return 0;
      if (r < 0.46) return 1;
      if (r < 0.68) return 2;
      if (r < 0.88) return 3;
      return 4;
    }
    return r < 0.42 ? 0 : r < 0.72 ? 3 : r < 0.88 ? 2 : 4;
  };

  // Tier 1: Monumental broad painterly bands (Fidenza-inspired clean marquetry)
  const broadAttempts = 280;
  for (let i = 0; i < broadAttempts; i++) {
    const sx = randRange(rng, 0.02, 0.98);
    const sy = randRange(rng, 0.02, 0.98);
    if (Math.hypot(sx - voidX, sy - voidY) < voidR * 1.04) continue;
    const widthFrac = randRange(rng, 0.022, 0.048);
    const clearance = widthFrac * gridCols * 0.68;
    if (isOccupied(sx, sy, clearance)) continue;

    const pts = traceRibbon(sx, sy, randInt(rng, 28, 66), 0.008, clearance, true, true);
    if (pts.length < 11) continue;

    markOccupied(pts, widthFrac * gridCols * 0.58);
    ribbons.push({
      points: pts,
      widthFrac,
      colorIdx: pickColor(sx, sy, 'broad'),
      accentMix: randRange(rng, 0, 0.3),
      alpha: randRange(rng, 0.84, 0.96),
      tier: 'broad',
      revealStart: randRange(rng, 0, 0.34),
      revealDur: randRange(rng, 0.42, 0.64),
      bristles: randInt(rng, 4, 6),
      seedOffset: rng() * 100,
    });
  }

  // Tier 2: Medium calligraphic ribbons weaving into the valleys
  const medAttempts = 420;
  for (let i = 0; i < medAttempts; i++) {
    const sx = randRange(rng, 0.02, 0.98);
    const sy = randRange(rng, 0.02, 0.98);
    const inVoid = Math.hypot(sx - voidX, sy - voidY) < voidR;
    if (inVoid && rng() < 0.82) continue;
    const widthFrac = randRange(rng, 0.0085, 0.018);
    const clearance = widthFrac * gridCols * 0.58;
    if (isOccupied(sx, sy, clearance)) continue;

    const pts = traceRibbon(sx, sy, randInt(rng, 26, 56), 0.0078, clearance, false, true);
    if (pts.length < 10) continue;

    markOccupied(pts, widthFrac * gridCols * 0.5);
    ribbons.push({
      points: pts,
      widthFrac,
      colorIdx: pickColor(sx, sy, 'medium'),
      accentMix: randRange(rng, 0, 0.38),
      alpha: randRange(rng, 0.78, 0.94),
      tier: 'medium',
      revealStart: randRange(rng, 0.16, 0.55),
      revealDur: randRange(rng, 0.34, 0.52),
      bristles: 2,
      seedOffset: rng() * 100,
    });
  }

  // Tier 3: Fine ink & highlight contour hairlines flowing cleanly across ridges
  const hairlineCount = 96;
  for (let i = 0; i < hairlineCount; i++) {
    const sx = randRange(rng, 0.02, 0.98);
    const sy = randRange(rng, 0.02, 0.98);
    const pts = traceRibbon(sx, sy, randInt(rng, 32, 74), 0.0072, 0, false, false);
    if (pts.length < 12) continue;
    ribbons.push({
      points: pts,
      widthFrac: randRange(rng, 0.0016, 0.0034),
      colorIdx: pickColor(sx, sy, 'hairline'),
      accentMix: randRange(rng, 0, 0.25),
      alpha: randRange(rng, 0.38, 0.72),
      tier: 'hairline',
      revealStart: randRange(rng, 0.36, 0.76),
      revealDur: randRange(rng, 0.28, 0.44),
      bristles: 1,
      seedOffset: rng() * 100,
    });
  }

  return {
    seed,
    worldIndex,
    topology,
    noise,
    baseAngle,
    noiseScale,
    warpAmp,
    poles,
    washes,
    ribbons,
  };
}

export const driftPiece: PieceDefinition = {
  id: 'drift',
  title: 'Drift',
  hint: 'Move or drag to steer the current',
  theme: 'light',
  resetLabel: 'New',

  mount(context: PieceMountContext) {
    const { stage, getTopInset, prefersReducedMotion } = context;

    const canvas = document.createElement('canvas');
    canvas.className = 'stage-canvas';
    canvas.id = 'drift-canvas';
    canvas.setAttribute('aria-label', 'Drift algorithmic flow-field artwork');
    stage.appendChild(canvas);

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D canvas context unavailable.');
    }

    // Offscreen backing buffer for completed base print so idle/interactive frames stay buttery 60fps
    const printBuffer = document.createElement('canvas');
    const printCtx = printBuffer.getContext('2d');
    if (!printCtx) {
      throw new Error('Offscreen 2D context unavailable.');
    }

    const getBounds = () => stage.getBoundingClientRect();
    const getDpr = () => Math.min(2, Math.max(1, window.devicePixelRatio || 1));

    let width = Math.max(320, getBounds().width || window.innerWidth);
    let height = Math.max(240, getBounds().height || window.innerHeight);
    let dpr = getDpr();
    let frame: ArtFrame = computeArtFrame(width, height, getTopInset());

    let isLightMode = document.documentElement.dataset.theme !== 'dark';
    let palette = readDriftPalette();
    let grainPattern = buildArchivalGrain(ctx, palette.ink, palette.paper, isLightMode ? 15 : 18);

    let editionIndex = 0;
    let composition = generateComposition(randomSeed(), editionIndex);
    let revealTime = prefersReducedMotion() ? 10 : 0;
    let baseBaked = false;
    let elapsed = 0;

    // Tactile pointer field + hand-steered live filaments
    let pointerActive = false;
    let pointerDown = false;
    let ptrNx = 0.5;
    let ptrNy = 0.5;
    let ptrVx = 0;
    let ptrVy = 0;
    let ptrEnergy = 0;
    let lastSpawnTime = 0;
    const liveFilaments: LiveFilament[] = [];

    function syncSizes(): void {
      const rect = getBounds();
      width = Math.max(320, rect.width || window.innerWidth);
      height = Math.max(240, rect.height || window.innerHeight);
      dpr = getDpr();
      frame = computeArtFrame(width, height, getTopInset());

      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      printBuffer.width = canvas.width;
      printBuffer.height = canvas.height;
      baseBaked = false;
    }

    function resolveRibbonColor(colorIdx: number, accentMix: number): RgbColor {
      const world = palette.worlds[composition.worldIndex % palette.worlds.length];
      const base = world.colors[colorIdx % world.colors.length];
      const next = world.colors[(colorIdx + 1) % world.colors.length];
      let c = mixRgb(base, next, accentMix);
      if (!isLightMode) {
        // Lift dark anchors slightly on obsidian darkroom ground so pigment stays luminous
        const luma = c.r * 0.299 + c.g * 0.587 + c.b * 0.114;
        if (luma < 56) {
          c = mixRgb(c, palette.ink, 0.24);
        }
      }
      return c;
    }

    function drawRibbonOn(
      target: CanvasRenderingContext2D,
      ribbon: RibbonStroke,
      progress: number,
    ): void {
      if (progress <= 0.005) return;
      const pts = ribbon.points;
      const total = pts.length;
      if (total < 2) return;

      const count = Math.max(2, Math.min(total, Math.ceil(total * progress)));
      const minDim = Math.min(frame.innerW, frame.innerH);
      const baseW = Math.max(0.85, ribbon.widthFrac * minDim);
      const col = resolveRibbonColor(ribbon.colorIdx, ribbon.accentMix);

      const toX = (nx: number) => frame.innerX + nx * frame.innerW;
      const toY = (ny: number) => frame.innerY + ny * frame.innerH;

      target.save();
      target.lineCap = ribbon.tier === 'broad' ? 'butt' : 'round';
      target.lineJoin = 'round';

      // Quadratic midpoint spline path for silky curvature
      const buildSmoothPath = (offsetPx: number) => {
        const coords: Array<{ x: number; y: number }> = [];
        for (let i = 0; i < count; i++) {
          const p = pts[i];
          let px = toX(p.x);
          let py = toY(p.y);
          if (offsetPx !== 0) {
            const pNext = pts[Math.min(count - 1, i + 1)];
            const pPrev = pts[Math.max(0, i - 1)];
            const dx = (pNext.x - pPrev.x) * frame.innerW;
            const dy = (pNext.y - pPrev.y) * frame.innerH;
            const len = Math.hypot(dx, dy) || 1;
            px += (-dy / len) * offsetPx;
            py += (dx / len) * offsetPx;
          }
          coords.push({ x: px, y: py });
        }

        target.beginPath();
        target.moveTo(coords[0].x, coords[0].y);
        if (coords.length === 2) {
          target.lineTo(coords[1].x, coords[1].y);
          return;
        }
        for (let i = 1; i < coords.length - 1; i++) {
          const midX = (coords[i].x + coords[i + 1].x) * 0.5;
          const midY = (coords[i].y + coords[i + 1].y) * 0.5;
          target.quadraticCurveTo(coords[i].x, coords[i].y, midX, midY);
        }
        const last = coords[coords.length - 1];
        target.lineTo(last.x, last.y);
      };

      if (ribbon.tier === 'broad') {
        // Subtle crisp outline / architectural shadow edge
        buildSmoothPath(0);
        target.strokeStyle = rgbaOf(mixRgb(col, palette.ink, 0.35), ribbon.alpha * 0.22);
        target.lineWidth = baseW + 1.8;
        target.stroke();

        // Main architectural gouache band
        buildSmoothPath(0);
        target.strokeStyle = rgbaOf(col, ribbon.alpha);
        target.lineWidth = baseW;
        target.stroke();

        // Painterly multi-bristle tonal striations along the ribbon
        const toneTarget = isLightMode ? palette.paper : palette.ink;
        const grooves = ribbon.bristles;
        for (let b = 0; b < grooves; b++) {
          const frac = (b + 0.5) / grooves - 0.5;
          const off = frac * baseW * 0.72;
          buildSmoothPath(off);
          const highlight = b % 2 === 0;
          const strandColor = mixRgb(col, highlight ? toneTarget : palette.ground, highlight ? 0.28 : 0.18);
          target.strokeStyle = rgbaOf(strandColor, ribbon.alpha * (highlight ? 0.32 : 0.24));
          target.lineWidth = Math.max(0.8, baseW * 0.11);
          target.stroke();
        }
      } else if (ribbon.tier === 'medium') {
        buildSmoothPath(0);
        target.strokeStyle = rgbaOf(col, ribbon.alpha);
        target.lineWidth = baseW;
        target.stroke();

        buildSmoothPath(baseW * 0.22);
        const edgeCol = mixRgb(col, isLightMode ? palette.paper : palette.ink, 0.26);
        target.strokeStyle = rgbaOf(edgeCol, ribbon.alpha * 0.34);
        target.lineWidth = Math.max(0.7, baseW * 0.2);
        target.stroke();
      } else {
        buildSmoothPath(0);
        const inkCol =
          ribbon.colorIdx === 0
            ? mixRgb(col, palette.ink, isLightMode ? 0.45 : 0.35)
            : col;
        target.strokeStyle = rgbaOf(inkCol, ribbon.alpha);
        target.lineWidth = baseW;
        target.stroke();
      }

      target.restore();
    }

    function renderBaseComposition(target: CanvasRenderingContext2D, timeSec: number): void {
      target.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Gallery mat ground
      target.fillStyle = palette.groundCss;
      target.fillRect(0, 0, width, height);

      // Framed archival print sheet
      target.save();
      target.fillStyle = rgbaOf(palette.paper, 1);
      target.fillRect(frame.x, frame.y, frame.w, frame.h);

      // Clip artwork cleanly to inner print window
      target.save();
      target.beginPath();
      target.rect(frame.innerX, frame.innerY, frame.innerW, frame.innerH);
      target.clip();

      // Atmospheric pigment washes
      const world = palette.worlds[composition.worldIndex % palette.worlds.length];
      const washScale = Math.min(1, timeSec / 0.55);
      for (const wash of composition.washes) {
        const cx = frame.innerX + wash.nx * frame.innerW;
        const cy = frame.innerY + wash.ny * frame.innerH;
        const r = wash.nr * Math.max(frame.innerW, frame.innerH);
        const c = world.colors[wash.colorIdx % world.colors.length];
        const grad = target.createRadialGradient(cx, cy, 0, cx, cy, r);
        const a = wash.alpha * washScale * (isLightMode ? 1 : 1.35);
        grad.addColorStop(0, rgbaOf(c, a));
        grad.addColorStop(0.58, rgbaOf(c, a * 0.38));
        grad.addColorStop(1, rgbaOf(c, 0));
        target.fillStyle = grad;
        target.fillRect(frame.innerX, frame.innerY, frame.innerW, frame.innerH);
      }

      // Layered flow ribbons
      const totalDur = 1.95;
      const normT = clamp(timeSec / totalDur, 0, 2);
      for (const ribbon of composition.ribbons) {
        const localP = clamp((normT - ribbon.revealStart) / ribbon.revealDur, 0, 1);
        if (localP > 0) {
          // Smooth ease-out cubic for calligraphic deceleration
          const eased = 1 - Math.pow(1 - localP, 3);
          drawRibbonOn(target, ribbon, eased);
        }
      }

      target.restore();

      // Subtle archival tooth across the print sheet
      if (grainPattern) {
        target.fillStyle = grainPattern;
        target.fillRect(frame.x, frame.y, frame.w, frame.h);
      }

      // Whisper-thin museum hairline border
      target.strokeStyle = rgbaOf(palette.frame, isLightMode ? 0.9 : 0.85);
      target.lineWidth = 1;
      target.strokeRect(frame.x + 0.5, frame.y + 0.5, frame.w - 1, frame.h - 1);

      target.restore();
    }

    function spawnHandFilament(nx: number, ny: number, strong: boolean): void {
      const pts: Array<{ x: number; y: number }> = [{ x: nx, y: ny }];
      let x = nx;
      let y = ny;
      const steps = strong ? 34 : 24;
      const stepLen = 0.0085;
      const influence = { x: ptrNx, y: ptrNy, vx: ptrVx, vy: ptrVy, energy: clamp(ptrEnergy, 0.25, 1.4) };

      for (let i = 0; i < steps; i++) {
        const v = sampleField(composition, x, y, influence);
        x += v.vx * stepLen;
        y += v.vy * stepLen;
        if (x < 0 || x > 1 || y < 0 || y > 1) break;
        pts.push({ x, y });
      }
      if (pts.length < 5) return;

      const minDim = Math.min(frame.innerW, frame.innerH);
      const colorIdx = (Math.floor(elapsed * 2.3 + liveFilaments.length) % 4) + 1;
      liveFilaments.push({
        points: pts,
        widthFrac: strong ? 0.0085 : 0.0036,
        colorIdx,
        alpha: strong ? 0.72 : 0.48,
        life: 0,
        maxLife: strong ? 4.2 : 2.8,
      });

      // Keep active overlays crisp and light
      if (liveFilaments.length > 36) {
        liveFilaments.shift();
      }
      void minDim;
    }

    function drawLiveOverlay(dt: number): void {
      if (!ctx) return;

      // Copy baked base print in one fast blit
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(printBuffer, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Clip living filaments to inner artwork window
      ctx.save();
      ctx.beginPath();
      ctx.rect(frame.innerX, frame.innerY, frame.innerW, frame.innerH);
      ctx.clip();

      const minDim = Math.min(frame.innerW, frame.innerH);

      // Gentle ambient breathing silk currents when idle (very subtle)
      if (!prefersReducedMotion() && revealTime > 2.0) {
        const world = palette.worlds[composition.worldIndex % palette.worlds.length];
        const ambientCount = 6;
        ctx.lineCap = 'round';
        for (let i = 0; i < ambientCount; i++) {
          const phase = elapsed * 0.08 + i * 1.37;
          const sx = 0.14 + ((Math.sin(phase * 0.7 + i) * 0.5 + 0.5) * 0.72);
          const sy = 0.14 + ((Math.cos(phase * 0.55 + i * 2.1) * 0.5 + 0.5) * 0.72);
          let x = sx;
          let y = sy;
          ctx.beginPath();
          ctx.moveTo(frame.innerX + x * frame.innerW, frame.innerY + y * frame.innerH);
          for (let s = 0; s < 26; s++) {
            const v = sampleField(composition, x, y, pointerActive ? {
              x: ptrNx,
              y: ptrNy,
              vx: ptrVx,
              vy: ptrVy,
              energy: ptrEnergy,
            } : undefined);
            x += v.vx * 0.007;
            y += v.vy * 0.007;
            ctx.lineTo(frame.innerX + x * frame.innerW, frame.innerY + y * frame.innerH);
          }
          const shimmer = Math.sin(elapsed * 0.75 + i * 1.9) * 0.5 + 0.5;
          const c = mixRgb(world.colors[(i % 3) + 1], isLightMode ? palette.ink : palette.paper, 0.15);
          ctx.strokeStyle = rgbaOf(c, 0.09 + shimmer * 0.08);
          ctx.lineWidth = Math.max(1, minDim * 0.0022);
          ctx.stroke();
        }
      }

      // Draw interactive hand-steered filaments
      for (let i = liveFilaments.length - 1; i >= 0; i--) {
        const fil = liveFilaments[i];
        fil.life += dt;
        if (fil.life >= fil.maxLife) {
          liveFilaments.splice(i, 1);
          continue;
        }
        const grow = clamp(fil.life / 0.28, 0, 1);
        const fade = clamp(1 - (fil.life - fil.maxLife * 0.45) / (fil.maxLife * 0.55), 0, 1);
        const pts = fil.points;
        const count = Math.max(2, Math.ceil(pts.length * grow));
        const col = resolveRibbonColor(fil.colorIdx, 0.2);

        ctx.beginPath();
        for (let p = 0; p < count; p++) {
          const px = frame.innerX + pts[p].x * frame.innerW;
          const py = frame.innerY + pts[p].y * frame.innerH;
          if (p === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.strokeStyle = rgbaOf(col, fil.alpha * fade);
        ctx.lineWidth = Math.max(1, fil.widthFrac * minDim);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke();
      }

      ctx.restore();
    }

    let rafId = 0;
    let lastTime = performance.now();

    function frameStep(now: number): void {
      const dt = Math.min(0.05, Math.max(0, (now - lastTime) / 1000));
      lastTime = now;
      elapsed += dt;

      ptrEnergy = Math.max(0, ptrEnergy - dt * (pointerDown ? 0.8 : 1.9));

      const reduced = prefersReducedMotion();
      if (reduced) {
        if (!baseBaked && printCtx) {
          renderBaseComposition(printCtx, 10);
          baseBaked = true;
        }
        drawLiveOverlay(0);
        rafId = 0;
        return;
      }

      const revealDoneTime = 2.45;
      if (revealTime < revealDoneTime) {
        revealTime += dt;
        if (printCtx) {
          renderBaseComposition(printCtx, revealTime);
        }
        if (revealTime >= revealDoneTime) {
          baseBaked = true;
        }
      } else if (!baseBaked && printCtx) {
        renderBaseComposition(printCtx, 10);
        baseBaked = true;
      }

      drawLiveOverlay(dt);
      rafId = window.requestAnimationFrame(frameStep);
    }

    function ensureLoop(): void {
      if (rafId === 0) {
        lastTime = performance.now();
        rafId = window.requestAnimationFrame(frameStep);
      }
    }

    function regenerate(): void {
      editionIndex = (editionIndex + 1) % WORLD_COUNT;
      composition = generateComposition(randomSeed(), editionIndex);
      liveFilaments.length = 0;
      revealTime = prefersReducedMotion() ? 10 : 0;
      baseBaked = false;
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

    const onPointerDown = (event: PointerEvent): void => {
      const pos = toNorm(event);
      if (!pos.inside) return;
      pointerDown = true;
      pointerActive = true;
      ptrNx = pos.nx;
      ptrNy = pos.ny;
      ptrEnergy = 1.25;
      canvas.setAttribute('data-cursor', 'grabbing');
      if (!prefersReducedMotion()) {
        spawnHandFilament(pos.nx, pos.ny, true);
        ensureLoop();
      }
    };

    const onPointerMove = (event: PointerEvent): void => {
      const pos = toNorm(event);
      if (!pos.inside) {
        pointerActive = false;
        canvas.removeAttribute('data-cursor');
        return;
      }
      canvas.setAttribute('data-cursor', pointerDown ? 'grabbing' : 'pointer');
      const dx = pos.nx - ptrNx;
      const dy = pos.ny - ptrNy;
      const dist = Math.hypot(dx, dy);
      if (dist > 0.002) {
        ptrVx = lerp(ptrVx, dx / Math.max(0.008, dist), 0.45);
        ptrVy = lerp(ptrVy, dy / Math.max(0.008, dist), 0.45);
        ptrEnergy = clamp(ptrEnergy + dist * (pointerDown ? 9 : 4.5), 0, 1.4);
      }
      ptrNx = pos.nx;
      ptrNy = pos.ny;
      pointerActive = true;

      if (!prefersReducedMotion() && elapsed - lastSpawnTime > (pointerDown ? 0.032 : 0.075) && dist > 0.004) {
        lastSpawnTime = elapsed;
        spawnHandFilament(pos.nx, pos.ny, pointerDown);
        ensureLoop();
      }
    };

    const onPointerUp = (): void => {
      pointerDown = false;
      canvas.setAttribute('data-cursor', pointerActive ? 'pointer' : '');
    };

    const onPointerLeave = (): void => {
      pointerDown = false;
      pointerActive = false;
      canvas.removeAttribute('data-cursor');
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointerleave', onPointerLeave);

    const resizeObserver = new ResizeObserver(() => {
      syncSizes();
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
        palette = readDriftPalette();
        grainPattern = buildArchivalGrain(ctx, palette.ink, palette.paper, isLightMode ? 15 : 18);
        baseBaked = false;
        ensureLoop();
      },
      exportImage() {
        return exportFramePng(
          canvas,
          frame,
          dpr,
          palette.groundCss,
          `gen-drift-${formatSeed(composition.seed)}.png`,
        );
      },
      destroy() {
        window.cancelAnimationFrame(rafId);
        resizeObserver.disconnect();
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        canvas.removeEventListener('pointerleave', onPointerLeave);
        canvas.remove();
      },
    };
  },
};
