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

interface OrderWorldPalette {
  colors: RgbColor[];
}

interface OrderSurfacePalette {
  ground: RgbColor;
  groundCss: string;
  paper: RgbColor;
  ink: RgbColor;
  inkMuted: RgbColor;
  frame: RgbColor;
  worlds: OrderWorldPalette[];
}

type OrderGrammar = 'des-ordres' | 'subdivision' | 'interruptions';

interface QuadVertex {
  dx: number;
  dy: number;
}

interface MolnarCell {
  cx: number;
  cy: number;
  w: number;
  h: number;
  entropy: number;
  rings: Array<{
    scale: number;
    angle: number;
    verts: [QuadVertex, QuadVertex, QuadVertex, QuadVertex];
    colorIdx: number;
    filled: boolean;
    fillAlpha: number;
    strokeWeight: number;
  }>;
  orderIndex: number;
}

interface SubChamber {
  x: number;
  y: number;
  w: number;
  h: number;
  kind: 'empty' | 'hatch' | 'monolith' | 'arc' | 'ladder';
  colorIdx: number;
  secondaryIdx: number;
  hatchAngle: number;
  hatchCount: number;
  arcCorner: number;
  ladderBiasX: number;
  ladderBiasY: number;
  orderIndex: number;
}

interface InterruptionStroke {
  cx: number;
  cy: number;
  len: number;
  baseAngle: number;
  colorIdx: number;
  weight: number;
  orderIndex: number;
}

interface OverprintPlane {
  x: number;
  y: number;
  w: number;
  h: number;
  colorIdx: number;
  alpha: number;
  bordered: boolean;
}

interface OrderComposition {
  seed: number;
  worldIndex: number;
  grammar: OrderGrammar;
  cells: MolnarCell[];
  chambers: SubChamber[];
  strokes: InterruptionStroke[];
  planes: OverprintPlane[];
  totalElements: number;
}

interface RipplePulse {
  nx: number;
  ny: number;
  age: number;
  maxAge: number;
}

const WORLD_COUNT = 5;
const GRAMMARS: readonly OrderGrammar[] = ['des-ordres', 'subdivision', 'interruptions'];

function readOrderPalette(): OrderSurfacePalette {
  const groundCss = readCssToken('--order-ground');
  const worlds: OrderWorldPalette[] = [];
  for (let w = 0; w < WORLD_COUNT; w++) {
    const colors: RgbColor[] = [];
    for (let c = 0; c < 5; c++) {
      colors.push(parseCssColor(readCssToken(`--order-p${w}-c${c}`)));
    }
    worlds.push({ colors });
  }
  return {
    ground: parseCssColor(groundCss),
    groundCss,
    paper: parseCssColor(readCssToken('--order-paper')),
    ink: parseCssColor(readCssToken('--order-ink')),
    inkMuted: parseCssColor(readCssToken('--order-ink-muted')),
    frame: parseCssColor(readCssToken('--order-frame')),
    worlds,
  };
}

function generateDesOrdres(
  rng: () => number,
  noise: Noise2D,
): { cells: MolnarCell[]; planes: OverprintPlane[]; total: number } {
  const cols = randInt(rng, 5, 8);
  const rows = randInt(rng, 4, 6);
  const gapX = 0.018;
  const gapY = 0.02;
  const cellW = (1 - gapX * (cols - 1)) / cols;
  const cellH = (1 - gapY * (rows - 1)) / rows;

  // Spatial axis of increasing disorder (classic Molnar gradient)
  const gradAngle = randRange(rng, 0, Math.PI * 2);
  const gx = Math.cos(gradAngle);
  const gy = Math.sin(gradAngle);

  const cells: MolnarCell[] = [];
  let idx = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cx = c * (cellW + gapX) + cellW * 0.5;
      const cy = r * (cellH + gapY) + cellH * 0.5;

      // Occasional deliberate silence cell (~9%)
      if (rng() < 0.09) continue;

      const dirProj = ((cx - 0.5) * gx + (cy - 0.5) * gy + 0.65) * 0.8;
      const nVal = noise.fbm(cx * 2.4, cy * 2.4, 2) * 0.5 + 0.5;
      const entropy = clamp(dirProj * 0.65 + nVal * 0.45, 0.05, 1);

      const ringCount = randInt(rng, 4, 7);
      const hasColorPlane = rng() < 0.34;
      const planeRing = randInt(rng, 1, Math.max(1, ringCount - 2));
      const focalColor = rng() < 0.48 ? 1 : rng() < 0.8 ? 2 : 3;

      const rings: MolnarCell['rings'] = [];
      for (let k = 0; k < ringCount; k++) {
        const frac = 1 - k / (ringCount + 0.6);
        const jitter = entropy * 0.14 * (0.45 + 0.55 * (1 - frac));
        const verts: [QuadVertex, QuadVertex, QuadVertex, QuadVertex] = [
          { dx: randRange(rng, -jitter, jitter), dy: randRange(rng, -jitter, jitter) },
          { dx: randRange(rng, -jitter, jitter), dy: randRange(rng, -jitter, jitter) },
          { dx: randRange(rng, -jitter, jitter), dy: randRange(rng, -jitter, jitter) },
          { dx: randRange(rng, -jitter, jitter), dy: randRange(rng, -jitter, jitter) },
        ];
        const filled = hasColorPlane && k === planeRing;
        rings.push({
          scale: frac,
          angle: randRange(rng, -1, 1) * entropy * 0.14,
          verts,
          colorIdx: filled ? focalColor : k === 0 && rng() < 0.25 ? focalColor : 0,
          filled,
          fillAlpha: filled ? randRange(rng, 0.72, 0.9) : 0,
          strokeWeight: k === 0 ? 1.35 : randRange(rng, 0.75, 1.15),
        });
      }

      cells.push({
        cx,
        cy,
        w: cellW * 0.94,
        h: cellH * 0.94,
        entropy,
        rings,
        orderIndex: idx++,
      });
    }
  }

  // 1 or 2 translucent Albers architectural planes anchoring the sheet
  const planes: OverprintPlane[] = [];
  const planeCount = randInt(rng, 1, 2);
  for (let i = 0; i < planeCount; i++) {
    const pw = randRange(rng, 0.16, 0.36);
    const ph = randRange(rng, 0.18, 0.42);
    planes.push({
      x: randRange(rng, 0.04, 0.96 - pw),
      y: randRange(rng, 0.04, 0.96 - ph),
      w: pw,
      h: ph,
      colorIdx: i === 0 ? 1 : 2,
      alpha: 0.14,
      bordered: false,
    });
  }

  return { cells, planes, total: Math.max(1, idx) };
}

function generateSubdivision(
  rng: () => number,
): { chambers: SubChamber[]; total: number } {
  interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
    depth: number;
  }

  const queue: Rect[] = [{ x: 0, y: 0, w: 1, h: 1, depth: 0 }];
  const leaves: Rect[] = [];
  const targetDepth = randInt(rng, 4, 5);
  const gap = 0.012;

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const minSide = Math.min(cur.w, cur.h);
    const canSplit = cur.depth < targetDepth && minSide > 0.14 && leaves.length + queue.length < 28;
    const stopEarly = cur.depth >= 2 && rng() < 0.28;

    if (!canSplit || stopEarly) {
      leaves.push(cur);
      continue;
    }

    const splitVert = cur.w > cur.h * 1.12 ? true : cur.h > cur.w * 1.12 ? false : rng() > 0.5;
    // Golden & Swiss modular split ratios
    const ratios = [0.34, 0.382, 0.5, 0.618, 0.66];
    const ratio = ratios[randInt(rng, 0, ratios.length - 1)];

    if (splitVert) {
      const w1 = (cur.w - gap) * ratio;
      const w2 = cur.w - gap - w1;
      queue.push(
        { x: cur.x, y: cur.y, w: w1, h: cur.h, depth: cur.depth + 1 },
        { x: cur.x + w1 + gap, y: cur.y, w: w2, h: cur.h, depth: cur.depth + 1 },
      );
    } else {
      const h1 = (cur.h - gap) * ratio;
      const h2 = cur.h - gap - h1;
      queue.push(
        { x: cur.x, y: cur.y, w: cur.w, h: h1, depth: cur.depth + 1 },
        { x: cur.x, y: cur.y + h1 + gap, w: cur.w, h: h2, depth: cur.depth + 1 },
      );
    }
  }

  const chambers: SubChamber[] = [];
  const hatchAngles = [0, Math.PI * 0.25, Math.PI * 0.5, -Math.PI * 0.25];
  leaves.forEach((rect, i) => {
    const r = rng();
    const kind: SubChamber['kind'] =
      r < 0.18
        ? 'empty'
        : r < 0.44
          ? 'hatch'
          : r < 0.66
            ? 'monolith'
            : r < 0.84
              ? 'ladder'
              : 'arc';
    chambers.push({
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
      kind,
      colorIdx: rng() < 0.36 ? 1 : rng() < 0.64 ? 2 : rng() < 0.84 ? 3 : 0,
      secondaryIdx: rng() < 0.5 ? 0 : 4,
      hatchAngle: hatchAngles[randInt(rng, 0, hatchAngles.length - 1)],
      hatchCount: randInt(rng, 7, 18),
      arcCorner: randInt(rng, 0, 3),
      ladderBiasX: randRange(rng, -0.35, 0.35),
      ladderBiasY: randRange(rng, -0.35, 0.35),
      orderIndex: i,
    });
  });

  return { chambers, total: Math.max(1, chambers.length) };
}

function generateInterruptions(
  rng: () => number,
  noise: Noise2D,
): { strokes: InterruptionStroke[]; planes: OverprintPlane[]; total: number } {
  const cols = randInt(rng, 28, 36);
  const rows = randInt(rng, 20, 26);

  // 2–3 algorithmic silence voids
  const voids: Array<{ x: number; y: number; r: number }> = [];
  const voidCount = randInt(rng, 2, 3);
  for (let i = 0; i < voidCount; i++) {
    voids.push({
      x: randRange(rng, 0.18, 0.82),
      y: randRange(rng, 0.18, 0.82),
      r: randRange(rng, 0.09, 0.15),
    });
  }

  // 2–3 translucent Swiss monolith planes
  const planes: OverprintPlane[] = [];
  const planeCount = randInt(rng, 2, 3);
  for (let i = 0; i < planeCount; i++) {
    const pw = randRange(rng, 0.16, 0.36);
    const ph = randRange(rng, 0.22, 0.52);
    planes.push({
      x: randRange(rng, 0.06, 0.94 - pw),
      y: randRange(rng, 0.06, 0.94 - ph),
      w: pw,
      h: ph,
      colorIdx: (i % 3) + 1,
      alpha: randRange(rng, 0.2, 0.34),
      bordered: i === 0,
    });
  }

  const strokes: InterruptionStroke[] = [];
  const cellW = 1 / cols;
  const cellH = 1 / rows;
  const baseLen = Math.min(cellW, cellH) * 1.18;
  let idx = 0;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cx = (c + 0.5) * cellW;
      const cy = (r + 0.5) * cellH;

      let suppressed = false;
      for (const v of voids) {
        if (Math.hypot(cx - v.x, cy - v.y) < v.r) {
          suppressed = true;
          break;
        }
      }
      if (suppressed && rng() < 0.92) continue;

      const fieldAngle = noise.fbm(cx * 1.85, cy * 1.85, 2) * Math.PI * 1.5;
      const quantizeMix = rng() < 0.14 ? (Math.round(fieldAngle / (Math.PI * 0.25)) * Math.PI * 0.25) : fieldAngle;
      const accent = rng() < 0.15 ? 1 : rng() < 0.26 ? 2 : 0;

      strokes.push({
        cx,
        cy,
        len: baseLen * randRange(rng, 0.84, 1.24),
        baseAngle: quantizeMix,
        colorIdx: accent,
        weight: accent === 0 ? randRange(rng, 0.9, 1.35) : randRange(rng, 1.35, 1.95),
        orderIndex: idx++,
      });
    }
  }

  return { strokes, planes, total: Math.max(1, idx) };
}

function generateOrderComposition(seed: number, forcedWorld?: number, forcedGrammar?: number): OrderComposition {
  const rng = createPrng(seed);
  const noise = new Noise2D(seed ^ 0x9e3779b9);
  const worldIndex = forcedWorld !== undefined ? forcedWorld % WORLD_COUNT : randInt(rng, 0, WORLD_COUNT - 1);
  const grammar =
    forcedGrammar !== undefined
      ? GRAMMARS[forcedGrammar % GRAMMARS.length]
      : GRAMMARS[randInt(rng, 0, GRAMMARS.length - 1)];

  if (grammar === 'des-ordres') {
    const res = generateDesOrdres(rng, noise);
    return {
      seed,
      worldIndex,
      grammar,
      cells: res.cells,
      chambers: [],
      strokes: [],
      planes: res.planes,
      totalElements: res.total,
    };
  }
  if (grammar === 'subdivision') {
    const res = generateSubdivision(rng);
    return {
      seed,
      worldIndex,
      grammar,
      cells: [],
      chambers: res.chambers,
      strokes: [],
      planes: [],
      totalElements: res.total,
    };
  }
  const res = generateInterruptions(rng, noise);
  return {
    seed,
    worldIndex,
    grammar,
    cells: [],
    chambers: [],
    strokes: res.strokes,
    planes: res.planes,
    totalElements: res.total,
  };
}

export const orderPiece: PieceDefinition = {
  id: 'order',
  title: 'Order',
  hint: 'Hover to bend · tap to ripple',
  theme: 'light',
  resetLabel: 'New',

  mount(context: PieceMountContext) {
    const { stage, getTopInset, prefersReducedMotion } = context;

    const canvas = document.createElement('canvas');
    canvas.className = 'stage-canvas';
    canvas.id = 'order-canvas';
    canvas.setAttribute('aria-label', 'Order algorithmic modernist geometric plotter artwork');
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
    let palette = readOrderPalette();
    let grainPattern = buildArchivalGrain(ctx, palette.ink, palette.paper, isLightMode ? 12 : 16);

    let editionCounter = 0;
    let composition = generateOrderComposition(randomSeed(), 0, 0);
    let revealTime = prefersReducedMotion() ? 10 : 0;
    let elapsed = 0;

    // Smooth damped pointer lens
    let targetPtrX = 0.5;
    let targetPtrY = 0.5;
    let smoothPtrX = 0.5;
    let smoothPtrY = 0.5;
    let pointerInfluence = 0;
    let pointerInside = false;
    const ripples: RipplePulse[] = [];

    function syncSizes(): void {
      const rect = getBounds();
      width = Math.max(320, rect.width || window.innerWidth);
      height = Math.max(240, rect.height || window.innerHeight);
      dpr = getDpr();
      frame = computeArtFrame(width, height, getTopInset());
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
    }

    function resolveColor(colorIdx: number): RgbColor {
      if (colorIdx === 0) return palette.ink;
      const world = palette.worlds[composition.worldIndex % palette.worlds.length];
      let c = world.colors[colorIdx % world.colors.length];
      if (!isLightMode) {
        const luma = c.r * 0.299 + c.g * 0.587 + c.b * 0.114;
        if (luma < 64) {
          c = mixRgb(c, palette.ink, 0.34);
        }
      }
      return c;
    }

    function lensEffectAt(nx: number, ny: number): { twist: number; lift: number; dx: number; dy: number } {
      let twist = 0;
      let lift = 0;
      let pushX = 0;
      let pushY = 0;

      if (pointerInfluence > 0.005) {
        const dx = nx - smoothPtrX;
        const dy = ny - smoothPtrY;
        const dist = Math.hypot(dx, dy);
        const radius = 0.26;
        if (dist < radius) {
          const k = Math.pow(1 - dist / radius, 2) * pointerInfluence;
          twist += k * 0.32 * (dx >= 0 ? 1 : -1);
          lift += k;
          const inv = 1 / Math.max(0.03, dist);
          pushX += dx * inv * k * 0.012;
          pushY += dy * inv * k * 0.012;
        }
      }

      for (const rip of ripples) {
        const d = Math.hypot(nx - rip.nx, ny - rip.ny);
        const waveR = rip.age * 0.62;
        const band = Math.exp(-Math.pow((d - waveR) / 0.09, 2));
        const fade = clamp(1 - rip.age / rip.maxAge, 0, 1);
        twist += band * fade * 0.34;
        lift += band * fade * 0.6;
      }

      return { twist, lift, dx: pushX, dy: pushY };
    }

    function draw(): void {
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Gallery mat ground
      ctx.fillStyle = palette.groundCss;
      ctx.fillRect(0, 0, width, height);

      // Archival print sheet
      ctx.fillStyle = rgbaOf(palette.paper, 1);
      ctx.fillRect(frame.x, frame.y, frame.w, frame.h);

      const reduced = prefersReducedMotion();
      const revealFrac = reduced ? 1 : clamp(revealTime / 1.45, 0, 1);
      const breathe = reduced ? 0 : Math.sin(elapsed * 0.65) * 0.018;

      ctx.save();
      ctx.beginPath();
      ctx.rect(frame.innerX, frame.innerY, frame.innerW, frame.innerH);
      ctx.clip();

      // Background translucent overprint planes (for des-ordres & interruptions)
      for (const plane of composition.planes) {
        const planeReveal = clamp((revealFrac - 0.15) / 0.45, 0, 1);
        if (planeReveal <= 0) continue;
        const col = resolveColor(plane.colorIdx);
        const px = frame.innerX + plane.x * frame.innerW;
        const py = frame.innerY + plane.y * frame.innerH;
        const pw = plane.w * frame.innerW;
        const ph = plane.h * frame.innerH;
        const eff = lensEffectAt(plane.x + plane.w * 0.5, plane.y + plane.h * 0.5);

        ctx.save();
        ctx.translate(px + eff.dx * frame.innerW, py + eff.dy * frame.innerH);
        ctx.fillStyle = rgbaOf(col, plane.alpha * planeReveal * (isLightMode ? 1 : 1.25));
        ctx.fillRect(0, 0, pw, ph);
        if (plane.bordered) {
          ctx.strokeStyle = rgbaOf(col, 0.55 * planeReveal);
          ctx.lineWidth = 1;
          ctx.strokeRect(0.5, 0.5, pw - 1, ph - 1);
        }
        ctx.restore();
      }

      if (composition.grammar === 'des-ordres') {
        for (const cell of composition.cells) {
          const itemStart = (cell.orderIndex / composition.totalElements) * 0.72;
          const itemP = clamp((revealFrac - itemStart) / 0.28, 0, 1);
          if (itemP <= 0) continue;
          const easeP = 1 - Math.pow(1 - itemP, 3);

          const eff = lensEffectAt(cell.cx, cell.cy);
          const cx = frame.innerX + (cell.cx + eff.dx) * frame.innerW;
          const cy = frame.innerY + (cell.cy + eff.dy) * frame.innerH;
          const cw = cell.w * frame.innerW * (0.94 + easeP * 0.06);
          const ch = cell.h * frame.innerH * (0.94 + easeP * 0.06);

          for (let rIdx = 0; rIdx < cell.rings.length; rIdx++) {
            const ring = cell.rings[rIdx];
            const ringP = clamp((easeP - rIdx * 0.06) / 0.65, 0, 1);
            if (ringP <= 0) continue;

            const hw = cw * 0.5 * ring.scale * (1 + eff.lift * 0.045 * (rIdx % 2 === 0 ? 1 : -0.6));
            const hh = ch * 0.5 * ring.scale * (1 + eff.lift * 0.045 * (rIdx % 2 === 0 ? 1 : -0.6));
            const rot =
              ring.angle +
              eff.twist * (0.45 + rIdx * 0.14) +
              breathe * cell.entropy * (rIdx % 2 === 0 ? 1 : -1);

            ctx.save();
            ctx.translate(cx, cy);
            ctx.rotate(rot);

            const corners: Array<[number, number]> = [
              [-hw + ring.verts[0].dx * cw, -hh + ring.verts[0].dy * ch],
              [hw + ring.verts[1].dx * cw, -hh + ring.verts[1].dy * ch],
              [hw + ring.verts[2].dx * cw, hh + ring.verts[2].dy * ch],
              [-hw + ring.verts[3].dx * cw, hh + ring.verts[3].dy * ch],
            ];

            ctx.beginPath();
            ctx.moveTo(corners[0][0], corners[0][1]);
            ctx.lineTo(corners[1][0], corners[1][1]);
            ctx.lineTo(corners[2][0], corners[2][1]);
            ctx.lineTo(corners[3][0], corners[3][1]);
            ctx.closePath();

            const col = resolveColor(ring.colorIdx);
            if (ring.filled) {
              ctx.fillStyle = rgbaOf(col, ring.fillAlpha * ringP);
              ctx.fill();
            } else {
              const strokeCol = ring.colorIdx === 0 ? palette.ink : col;
              ctx.strokeStyle = rgbaOf(strokeCol, (ring.colorIdx === 0 ? 0.78 : 0.9) * ringP);
              ctx.lineWidth = ring.strokeWeight;
              ctx.stroke();
            }
            ctx.restore();
          }
        }
      } else if (composition.grammar === 'subdivision') {
        for (const ch of composition.chambers) {
          const itemStart = (ch.orderIndex / composition.totalElements) * 0.68;
          const itemP = clamp((revealFrac - itemStart) / 0.32, 0, 1);
          if (itemP <= 0) continue;
          const easeP = 1 - Math.pow(1 - itemP, 3);

          const cx = ch.x + ch.w * 0.5;
          const cy = ch.y + ch.h * 0.5;
          const eff = lensEffectAt(cx, cy);

          const x = frame.innerX + (ch.x + eff.dx * 0.5) * frame.innerW;
          const y = frame.innerY + (ch.y + eff.dy * 0.5) * frame.innerH;
          const w = ch.w * frame.innerW;
          const h = ch.h * frame.innerH;

          ctx.save();
          // Crisp architectural chamber hairline
          ctx.strokeStyle = rgbaOf(palette.inkMuted, 0.28 * easeP);
          ctx.lineWidth = 0.85;
          ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, w - 1), Math.max(1, h - 1));

          const col = resolveColor(ch.colorIdx);

          if (ch.kind === 'monolith') {
            const pad = Math.min(w, h) * 0.1;
            ctx.fillStyle = rgbaOf(col, (isLightMode ? 0.86 : 0.82) * easeP);
            ctx.fillRect(
              x + pad,
              y + pad,
              Math.max(2, (w - pad * 2) * easeP),
              Math.max(2, h - pad * 2),
            );
            // Offset secondary architectural frame
            ctx.strokeStyle = rgbaOf(palette.ink, 0.65 * easeP);
            ctx.lineWidth = 1;
            const shift = 4 + eff.lift * 5;
            ctx.strokeRect(x + pad + shift, y + pad - shift * 0.5, Math.max(2, w - pad * 2), Math.max(2, h - pad * 2));
          } else if (ch.kind === 'hatch') {
            ctx.beginPath();
            ctx.rect(x + 2, y + 2, Math.max(1, w - 4), Math.max(1, h - 4));
            ctx.clip();

            const angle = ch.hatchAngle + eff.twist * 0.45 + breathe * 1.4;
            const diag = Math.hypot(w, h);
            const count = ch.hatchCount;
            const spacing = diag / Math.max(3, count);
            ctx.translate(x + w * 0.5, y + h * 0.5);
            ctx.rotate(angle);
            ctx.strokeStyle = rgbaOf(ch.colorIdx === 0 ? palette.ink : col, 0.72 * easeP);
            ctx.lineWidth = 1.05;
            ctx.beginPath();
            const drawnLines = Math.max(1, Math.ceil(count * easeP));
            for (let i = 0; i < drawnLines; i++) {
              const offset = (i - (count - 1) * 0.5) * spacing;
              ctx.moveTo(-diag * 0.6, offset);
              ctx.lineTo(diag * 0.6, offset);
            }
            ctx.stroke();
          } else if (ch.kind === 'ladder') {
            const steps = 5;
            for (let s = 0; s < steps; s++) {
              const frac = 1 - s / (steps + 0.6);
              const lw = w * frac * 0.86;
              const lh = h * frac * 0.86;
              const bx = x + (w - lw) * (0.5 + ch.ladderBiasX * (1 - frac) + eff.twist * 0.25);
              const by = y + (h - lh) * (0.5 + ch.ladderBiasY * (1 - frac) + eff.twist * 0.2);
              if (s === steps - 1) {
                ctx.fillStyle = rgbaOf(col, 0.82 * easeP);
                ctx.fillRect(bx, by, lw, lh);
              } else {
                ctx.strokeStyle = rgbaOf(s === 0 ? col : palette.ink, (s === 0 ? 0.85 : 0.58) * easeP);
                ctx.lineWidth = s === 0 ? 1.3 : 0.9;
                ctx.strokeRect(bx, by, lw, lh);
              }
            }
          } else if (ch.kind === 'arc') {
            ctx.beginPath();
            ctx.rect(x + 1, y + 1, Math.max(1, w - 2), Math.max(1, h - 2));
            ctx.clip();

            const cornerX = ch.arcCorner === 0 || ch.arcCorner === 3 ? x : x + w;
            const cornerY = ch.arcCorner === 0 || ch.arcCorner === 1 ? y : y + h;
            const maxR = Math.min(w, h) * 0.92 * easeP;

            ctx.fillStyle = rgbaOf(col, 0.24 * easeP);
            ctx.beginPath();
            ctx.moveTo(cornerX, cornerY);
            ctx.arc(cornerX, cornerY, maxR, 0, Math.PI * 2);
            ctx.fill();

            ctx.strokeStyle = rgbaOf(col, 0.86 * easeP);
            ctx.lineWidth = 1.25;
            for (let a = 1; a <= 3; a++) {
              ctx.beginPath();
              ctx.arc(cornerX, cornerY, maxR * (a / 3) * (1 + eff.lift * 0.06), 0, Math.PI * 2);
              ctx.stroke();
            }
          }
          ctx.restore();
        }
      } else {
        // Interruptions: rhythmic tilted plotter field
        ctx.lineCap = 'round';
        const minDim = Math.min(frame.innerW, frame.innerH);
        for (const st of composition.strokes) {
          const itemStart = (st.orderIndex / composition.totalElements) * 0.75;
          const itemP = clamp((revealFrac - itemStart) / 0.25, 0, 1);
          if (itemP <= 0) continue;

          const eff = lensEffectAt(st.cx, st.cy);
          const x = frame.innerX + st.cx * frame.innerW;
          const y = frame.innerY + st.cy * frame.innerH;
          const halfLen = st.len * minDim * 0.5 * itemP * (1 + eff.lift * 0.22);
          const angle = st.baseAngle + eff.twist * 1.4 + breathe * 1.8;

          const dx = Math.cos(angle) * halfLen;
          const dy = Math.sin(angle) * halfLen;

          const col = resolveColor(st.colorIdx);
          ctx.strokeStyle = rgbaOf(st.colorIdx === 0 ? palette.ink : col, st.colorIdx === 0 ? 0.78 : 0.92);
          ctx.lineWidth = st.weight;
          ctx.beginPath();
          ctx.moveTo(x - dx, y - dy);
          ctx.lineTo(x + dx, y + dy);
          ctx.stroke();
        }
      }

      ctx.restore();

      // Subtle archival paper grain
      if (grainPattern) {
        ctx.fillStyle = grainPattern;
        ctx.fillRect(frame.x, frame.y, frame.w, frame.h);
      }

      // Crisp museum sheet hairline
      ctx.strokeStyle = rgbaOf(palette.frame, isLightMode ? 0.92 : 0.85);
      ctx.lineWidth = 1;
      ctx.strokeRect(frame.x + 0.5, frame.y + 0.5, frame.w - 1, frame.h - 1);
    }

    let rafId = 0;
    let lastTime = performance.now();

    function frameStep(now: number): void {
      const dt = Math.min(0.05, Math.max(0, (now - lastTime) / 1000));
      lastTime = now;
      elapsed += dt;

      const reduced = prefersReducedMotion();
      if (!reduced) {
        revealTime = Math.min(10, revealTime + dt);
        smoothPtrX = lerp(smoothPtrX, targetPtrX, Math.min(1, dt * 8));
        smoothPtrY = lerp(smoothPtrY, targetPtrY, Math.min(1, dt * 8));
        pointerInfluence = lerp(pointerInfluence, pointerInside ? 1 : 0, Math.min(1, dt * 5.5));

        for (let i = ripples.length - 1; i >= 0; i--) {
          ripples[i].age += dt;
          if (ripples[i].age >= ripples[i].maxAge) {
            ripples.splice(i, 1);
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
      composition = generateOrderComposition(
        randomSeed(),
        editionCounter % WORLD_COUNT,
        editionCounter % GRAMMARS.length,
      );
      ripples.length = 0;
      revealTime = prefersReducedMotion() ? 10 : 0;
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
        targetPtrX = pos.nx;
        targetPtrY = pos.ny;
        canvas.setAttribute('data-cursor', 'pointer');
      } else {
        canvas.removeAttribute('data-cursor');
      }
    };

    const onPointerDown = (event: PointerEvent): void => {
      const pos = toNorm(event);
      if (!pos.inside) return;
      targetPtrX = pos.nx;
      targetPtrY = pos.ny;
      pointerInside = true;
      if (!prefersReducedMotion()) {
        ripples.push({ nx: pos.nx, ny: pos.ny, age: 0, maxAge: 1.8 });
        if (ripples.length > 6) ripples.shift();
        ensureLoop();
      }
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
        palette = readOrderPalette();
        grainPattern = buildArchivalGrain(ctx, palette.ink, palette.paper, isLightMode ? 12 : 16);
        draw();
      },
      exportImage() {
        return exportFramePng(
          canvas,
          frame,
          dpr,
          palette.groundCss,
          `gen-order-${formatSeed(composition.seed)}.png`,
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
