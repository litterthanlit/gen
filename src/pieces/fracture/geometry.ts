export interface Vec2 {
  x: number;
  y: number;
}

export interface RockPolygonData {
  /** World-space center of mass */
  x: number;
  y: number;
  /** Visual silhouette vertices in local space (centered at 0,0; up to 16 verts, may have subtle concave fracture chips) */
  visualVerts: Vec2[];
  /** Strict convex hull in local space for airtight SAT rigid-body collision */
  physicsVerts: Vec2[];
  /** Polygon area in px^2 (proportional to mass) */
  area: number;
  /** Exact moment of inertia around local centroid (unit density) */
  inertiaUnit: number;
  /** Maximum vertex radius from centroid */
  radius: number;
}

export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Signed area in screen Y-down coordinates.
 * Positive winding means clockwise visually on screen, where outward edge normal is (dy, -dx).
 */
export function signedPolygonArea(verts: readonly Vec2[]): number {
  const n = verts.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % n];
    sum += a.x * b.y - a.y * b.x;
  }
  return sum * 0.5;
}

export function ensurePositiveWinding(verts: Vec2[]): Vec2[] {
  if (signedPolygonArea(verts) < 0) {
    return [...verts].reverse();
  }
  return verts;
}

export function polygonCentroid(verts: readonly Vec2[]): Vec2 {
  const n = verts.length;
  if (n === 0) return { x: 0, y: 0 };
  let areaSum = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % n];
    const cross = a.x * b.y - b.x * a.y;
    areaSum += cross;
    cx += (a.x + b.x) * cross;
    cy += (a.y + b.y) * cross;
  }
  if (Math.abs(areaSum) < 1e-5) {
    let sx = 0;
    let sy = 0;
    for (const v of verts) {
      sx += v.x;
      sy += v.y;
    }
    return { x: sx / n, y: sy / n };
  }
  const inv = 1 / (3 * areaSum);
  return { x: cx * inv, y: cy * inv };
}

/** Exact moment of inertia around origin for unit-density polygon (already centered at centroid) */
export function polygonInertiaUnit(verts: readonly Vec2[]): number {
  const n = verts.length;
  if (n < 3) return 100;
  let numer = 0;
  for (let i = 0; i < n; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % n];
    const cross = Math.abs(a.x * b.y - b.x * a.y);
    const term =
      a.x * a.x + a.x * b.x + b.x * b.x + (a.y * a.y + a.y * b.y + b.y * b.y);
    numer += cross * term;
  }
  return Math.max(80, numer / 12);
}

export function maxVertexRadius(verts: readonly Vec2[]): number {
  let maxR = 0;
  for (const v of verts) {
    const r = Math.hypot(v.x, v.y);
    if (r > maxR) maxR = r;
  }
  return maxR;
}

/** Andrew's monotone chain convex hull, returning positive-winding vertices in screen Y-down space */
export function convexHull(points: readonly Vec2[]): Vec2[] {
  if (points.length <= 3) {
    return ensurePositiveWinding(points.map((p) => ({ x: p.x, y: p.y })));
  }

  const pts = [...points].sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));

  const cross = (o: Vec2, a: Vec2, b: Vec2) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Vec2[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push({ x: p.x, y: p.y });
  }

  const upper: Vec2[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push({ x: p.x, y: p.y });
  }

  upper.pop();
  lower.pop();
  return ensurePositiveWinding(lower.concat(upper));
}

/**
 * Clips a polygon against half-plane: dot(p - origin, normal) <= 0.
 * Keeps the inside side opposite to outward `normal`.
 */
export function clipPolygonByHalfPlane(
  verts: readonly Vec2[],
  origin: Vec2,
  normal: Vec2,
): Vec2[] {
  const n = verts.length;
  if (n < 3) return [];

  const out: Vec2[] = [];
  const dist = (p: Vec2) => (p.x - origin.x) * normal.x + (p.y - origin.y) * normal.y;

  let prev = verts[n - 1];
  let prevD = dist(prev);

  for (let i = 0; i < n; i++) {
    const curr = verts[i];
    const currD = dist(curr);
    const prevIn = prevD <= 1e-4;
    const currIn = currD <= 1e-4;

    if (prevIn && currIn) {
      out.push({ x: curr.x, y: curr.y });
    } else if (prevIn && !currIn) {
      const denom = prevD - currD;
      const t = Math.abs(denom) > 1e-6 ? prevD / denom : 0;
      out.push({
        x: prev.x + (curr.x - prev.x) * t,
        y: prev.y + (curr.y - prev.y) * t,
      });
    } else if (!prevIn && currIn) {
      const denom = prevD - currD;
      const t = Math.abs(denom) > 1e-6 ? prevD / denom : 0;
      out.push({
        x: prev.x + (curr.x - prev.x) * t,
        y: prev.y + (curr.y - prev.y) * t,
      });
      out.push({ x: curr.x, y: curr.y });
    }

    prev = curr;
    prevD = currD;
  }

  return dedupeCloseVertices(out, 1.2);
}

/** Shifts every edge of a convex positive-winding polygon inward by `inset` pixels */
export function insetConvexPolygon(verts: readonly Vec2[], inset: number): Vec2[] {
  let poly: Vec2[] = verts.map((v) => ({ x: v.x, y: v.y }));
  const n = verts.length;
  for (let i = 0; i < n; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % n];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) continue;
    // Outward normal for positive-winding polygon in Y-down space
    const nx = dy / len;
    const ny = -dx / len;
    const origin = { x: a.x - nx * inset, y: a.y - ny * inset };
    poly = clipPolygonByHalfPlane(poly, origin, { x: nx, y: ny });
    if (poly.length < 3) return [];
  }
  return poly;
}

export function dedupeCloseVertices(verts: readonly Vec2[], minDist = 2.0): Vec2[] {
  if (verts.length <= 3) return verts.map((v) => ({ x: v.x, y: v.y }));
  const out: Vec2[] = [];
  for (let i = 0; i < verts.length; i++) {
    const curr = verts[i];
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(curr.x - prev.x, curr.y - prev.y) >= minDist) {
      out.push({ x: curr.x, y: curr.y });
    }
  }
  while (
    out.length > 3 &&
    Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) < minDist
  ) {
    out.pop();
  }
  return out;
}

/** Reduces a polygon to at most `maxVerts` by removing vertices with smallest triangular deviation */
export function limitVertices(verts: readonly Vec2[], maxVerts: number): Vec2[] {
  const out = verts.map((v) => ({ x: v.x, y: v.y }));
  while (out.length > maxVerts && out.length > 3) {
    let bestIdx = 0;
    let bestScore = Infinity;
    for (let i = 0; i < out.length; i++) {
      const prev = out[(i - 1 + out.length) % out.length];
      const curr = out[i];
      const next = out[(i + 1) % out.length];
      const area = Math.abs(
        (curr.x - prev.x) * (next.y - prev.y) - (curr.y - prev.y) * (next.x - prev.x),
      );
      if (area < bestScore) {
        bestScore = area;
        bestIdx = i;
      }
    }
    out.splice(bestIdx, 1);
  }
  return out;
}

/**
 * Adds authentic angular rock-chipping bevels & subtle fractured breaks to a base Voronoi cell,
 * producing an organically rugged stone contour capped to <= 14 vertices for crisp GPU SDF baking.
 */
function chiselRockContour(
  basePoly: readonly Vec2[],
  plateBounds: { left: number; top: number; right: number; bottom: number },
  rng: () => number,
): Vec2[] {
  let poly = ensurePositiveWinding(basePoly.map((v) => ({ x: v.x, y: v.y })));
  if (poly.length < 3) return poly;

  // Knock off straight ruler-like edges touching the outer plate frame with angled quarry cuts
  const centroid = polygonCentroid(poly);
  const eps = 16;
  const n0 = poly.length;
  for (let i = 0; i < n0; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n0];
    const touchesBorder =
      (Math.abs(a.x - plateBounds.left) < eps && Math.abs(b.x - plateBounds.left) < eps) ||
      (Math.abs(a.x - plateBounds.right) < eps && Math.abs(b.x - plateBounds.right) < eps) ||
      (Math.abs(a.y - plateBounds.top) < eps && Math.abs(b.y - plateBounds.top) < eps) ||
      (Math.abs(a.y - plateBounds.bottom) < eps && Math.abs(b.y - plateBounds.bottom) < eps);

    if (touchesBorder) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len > 28) {
        // Angle the outer stone face slightly so no two rocks form a ruler-straight box frame
        const nx = dy / len;
        const ny = -dx / len;
        const tilt = (rng() - 0.5) * 0.42;
        const c = Math.cos(tilt);
        const s = Math.sin(tilt);
        const rnx = nx * c - ny * s;
        const rny = nx * s + ny * c;
        const mid = {
          x: (a.x + b.x) * 0.5 - nx * (4 + rng() * 10),
          y: (a.y + b.y) * 0.5 - ny * (4 + rng() * 10),
        };
        const clipped = clipPolygonByHalfPlane(poly, mid, { x: rnx, y: rny });
        if (clipped.length >= 3 && Math.abs(signedPolygonArea(clipped)) > 1100) {
          poly = clipped;
        }
      }
    }
  }

  const n = poly.length;
  const out: Vec2[] = [];

  for (let i = 0; i < n; i++) {
    const prev = poly[(i - 1 + n) % n];
    const curr = poly[i];
    const next = poly[(i + 1) % n];

    const e1x = curr.x - prev.x;
    const e1y = curr.y - prev.y;
    const e2x = next.x - curr.x;
    const e2y = next.y - curr.y;
    const len1 = Math.hypot(e1x, e1y);
    const len2 = Math.hypot(e2x, e2y);

    // Knock off geometric Voronoi corners into natural fractured boulder shoulders
    const dot =
      len1 > 1e-4 && len2 > 1e-4 ? (-e1x * e2x - e1y * e2y) / (len1 * len2) : 0;
    if (dot > -0.15 && len1 > 18 && len2 > 18 && rng() < 0.90) {
      const cutA = Math.min(len1 * 0.30, 12 + rng() * 16);
      const cutB = Math.min(len2 * 0.30, 12 + rng() * 16);
      out.push({
        x: curr.x - (e1x / len1) * cutA,
        y: curr.y - (e1y / len1) * cutA,
      });
      out.push({
        x: curr.x + (e2x / len2) * cutB,
        y: curr.y + (e2y / len2) * cutB,
      });
    } else {
      out.push({ x: curr.x, y: curr.y });
    }

    // Subdivide longer cleavage faces with a subtle jagged rock step
    if (len2 > 48) {
      const t = 0.34 + rng() * 0.32;
      const mx = curr.x + e2x * t;
      const my = curr.y + e2y * t;
      const nx = e2y / len2;
      const ny = -e2x / len2;
      const toCenter = Math.hypot(mx - centroid.x, my - centroid.y);
      const chipAmp = Math.min(toCenter * 0.16, len2 * 0.13);
      const signedShift = (rng() - 0.65) * chipAmp;
      out.push({
        x: mx + nx * signedShift,
        y: my + ny * signedShift,
      });
    }
  }

  // Apply subtle independent stone tilt (+/- 5 deg) around centroid to break jigsaw-edge parallelism
  const microRot = (rng() - 0.5) * 0.17;
  const cr = Math.cos(microRot);
  const sr = Math.sin(microRot);
  const rotated = out.map((p) => {
    const dx = p.x - centroid.x;
    const dy = p.y - centroid.y;
    return {
      x: centroid.x + dx * cr - dy * sr,
      y: centroid.y + dx * sr + dy * cr,
    };
  });

  return limitVertices(dedupeCloseVertices(rotated, 5.5), 14);
}

export function buildRockPolygonData(worldVisualVerts: readonly Vec2[]): RockPolygonData | null {
  const cleaned = limitVertices(
    dedupeCloseVertices(ensurePositiveWinding(worldVisualVerts.map((v) => ({ ...v }))), 3.0),
    15,
  );
  if (cleaned.length < 3) return null;

  const hullWorld = convexHull(cleaned);
  if (hullWorld.length < 3) return null;

  const area = Math.abs(signedPolygonArea(hullWorld));
  if (area < 320) return null;

  const centroid = polygonCentroid(hullWorld);
  const visualVerts = cleaned.map((v) => ({ x: v.x - centroid.x, y: v.y - centroid.y }));
  const physicsVerts = hullWorld.map((v) => ({ x: v.x - centroid.x, y: v.y - centroid.y }));
  const inertiaUnit = polygonInertiaUnit(physicsVerts);
  const radius = Math.max(maxVertexRadius(visualVerts), maxVertexRadius(physicsVerts));

  return {
    x: centroid.x,
    y: centroid.y,
    visualVerts,
    physicsVerts,
    area,
    inertiaUnit,
    radius,
  };
}

/**
 * Generates an editorial specimen plate of tightly tessellated fractured stones
 * inspired by macro monochrome lithology plates (narrow crisp white crevices,
 * varied tall slabs, jagged wedges, and chunky basalt fragments).
 */
export function generateSpecimenPlate(
  stageW: number,
  stageH: number,
  topInset: number,
  seed: number,
): RockPolygonData[] {
  const rng = createRng(seed);
  const isNarrow = stageW < 620;

  const marginX = isNarrow ? Math.max(16, stageW * 0.055) : Math.max(56, stageW * 0.115);
  const marginTop = topInset + (isNarrow ? 14 : 22);
  const marginBottom = isNarrow ? 22 : 34;

  const plateW = Math.max(240, stageW - marginX * 2);
  const plateH = Math.max(200, stageH - marginTop - marginBottom);

  const maxPlateW = Math.min(plateW, plateH * 1.44);
  const maxPlateH = Math.min(plateH, maxPlateW * 1.62);
  const left = (stageW - maxPlateW) * 0.5;
  const top = marginTop + (plateH - maxPlateH) * 0.5;
  const width = maxPlateW;
  const height = maxPlateH;

  let cols: number;
  let rows: number;
  if (width / height > 1.15) {
    cols = 5;
    rows = 3;
  } else if (width / height < 0.82) {
    cols = 3;
    rows = 5;
  } else {
    cols = 4;
    rows = 4;
  }

  const cellW = width / cols;
  const cellH = height / rows;

  const sites: Vec2[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const stagger = (r % 2 === 1 ? 0.14 : -0.14) * cellW;
      const jx = (rng() - 0.5) * cellW * 0.62;
      const jy = (rng() - 0.5) * cellH * 0.62;
      const sx = Math.max(left + cellW * 0.18, Math.min(left + width - cellW * 0.18, left + (c + 0.5) * cellW + stagger + jx));
      const sy = Math.max(top + cellH * 0.18, Math.min(top + height - cellH * 0.18, top + (r + 0.5) * cellH + jy));
      sites.push({ x: sx, y: sy });
    }
  }

  const extraCount = isNarrow ? 1 : 2;
  for (let k = 0; k < extraCount; k++) {
    sites.push({
      x: left + width * (0.24 + rng() * 0.52),
      y: top + height * (0.24 + rng() * 0.52),
    });
  }

  const plateRect: Vec2[] = [
    { x: left, y: top },
    { x: left + width, y: top },
    { x: left + width, y: top + height },
    { x: left, y: top + height },
  ];

  const computeCells = (pts: readonly Vec2[]): Vec2[][] => {
    const cells: Vec2[][] = [];
    for (let i = 0; i < pts.length; i++) {
      let poly = plateRect.map((p) => ({ ...p }));
      const a = pts[i];
      for (let j = 0; j < pts.length; j++) {
        if (i === j) continue;
        const b = pts[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy);
        if (d < 1e-4) continue;
        const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
        const norm = { x: dx / d, y: dy / d };
        poly = clipPolygonByHalfPlane(poly, mid, norm);
        if (poly.length < 3) break;
      }
      cells.push(poly);
    }
    return cells;
  };

  let cells = computeCells(sites);
  for (let i = 0; i < sites.length; i++) {
    if (cells[i].length >= 3) {
      const c = polygonCentroid(cells[i]);
      sites[i] = {
        x: sites[i].x * 0.55 + c.x * 0.45,
        y: sites[i].y * 0.55 + c.y * 0.45,
      };
    }
  }
  cells = computeCells(sites);

  // Generous crisp white museum-plate breathing gaps (~18-22px on desktop)
  const halfGap = isNarrow ? 6.8 : 9.6;
  const plateBounds = { left, top, right: left + width, bottom: top + height };
  const rocks: RockPolygonData[] = [];

  for (const cell of cells) {
    if (cell.length < 3) continue;
    const inset = insetConvexPolygon(cell, halfGap);
    if (inset.length < 3) continue;
    const chiseled = chiselRockContour(inset, plateBounds, rng);
    const data = buildRockPolygonData(chiseled);
    if (data && data.area >= 1200) {
      rocks.push(data);
    }
  }

  return rocks;
}

export interface SplitRockResult {
  polyA: RockPolygonData;
  polyB: RockPolygonData;
  /** Local-space displacement of each daughter centroid from parent centroid */
  localOffsetA: Vec2;
  localOffsetB: Vec2;
  /** Unit normal pointing from A toward B in local space */
  splitNormal: Vec2;
}

/** Measures minimum projected breadth of a polygon along its principal axes */
function polygonMinBreadth(verts: readonly Vec2[]): number {
  let minBreadth = Infinity;
  for (let i = 0; i < verts.length; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % verts.length];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const len = Math.hypot(ex, ey);
    if (len < 1e-4) continue;
    const nx = ey / len;
    const ny = -ex / len;
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of verts) {
      const p = v.x * nx + v.y * ny;
      if (p < lo) lo = p;
      if (p > hi) hi = p;
    }
    const span = hi - lo;
    if (span < minBreadth) minBreadth = span;
  }
  return minBreadth;
}

/**
 * Splits a rock polygon along a realistic jagged fracture line passing near `localPoint`,
 * favoring realistic brittle breaks across elongated slabs so fragments stay chunky and sculptural.
 */
export function splitPolygonJagged(
  localVisualVerts: readonly Vec2[],
  localPoint: Vec2,
  localDir: Vec2,
  rng: () => number,
): SplitRockResult | null {
  // Compute polygon's long principal axis via covariance so elongated rocks snap across their narrow neck
  let cxx = 0;
  let cyy = 0;
  let cxy = 0;
  for (const v of localVisualVerts) {
    cxx += v.x * v.x;
    cyy += v.y * v.y;
    cxy += v.x * v.y;
  }
  const trace = cxx + cyy;
  const diff = cxx - cyy;
  const disc = Math.sqrt(diff * diff + 4 * cxy * cxy);
  const elongation = trace > 1e-4 ? (trace + disc) / Math.max(1e-4, trace - disc) : 1;

  let dx: number;
  let dy: number;
  if (elongation > 2.2) {
    // Elongated slab: cleave roughly perpendicular to its long axis with organic jitter
    const longAngle = 0.5 * Math.atan2(2 * cxy, diff);
    const crossAngle = longAngle + Math.PI * 0.5 + (rng() - 0.5) * 0.42;
    dx = Math.cos(crossAngle);
    dy = Math.sin(crossAngle);
  } else {
    const dirLen = Math.hypot(localDir.x, localDir.y);
    dx = dirLen > 1e-4 ? localDir.x / dirLen : 1;
    dy = dirLen > 1e-4 ? localDir.y / dirLen : 0;
  }

  // Normal perpendicular to cut line
  const nx = -dy;
  const ny = dx;

  // Bias cut origin toward centroid so edge impacts cleave chunky interlocking halves
  const origin = {
    x: localPoint.x * 0.34,
    y: localPoint.y * 0.34,
  };

  const rawA = clipPolygonByHalfPlane(localVisualVerts, origin, { x: nx, y: ny });
  const rawB = clipPolygonByHalfPlane(localVisualVerts, origin, { x: -nx, y: -ny });

  if (rawA.length < 3 || rawB.length < 3) return null;

  let minT = Infinity;
  let maxT = -Infinity;
  for (const v of rawA) {
    const dLine = Math.abs((v.x - origin.x) * nx + (v.y - origin.y) * ny);
    if (dLine < 2.2) {
      const t = (v.x - origin.x) * dx + (v.y - origin.y) * dy;
      if (t < minT) minT = t;
      if (t > maxT) maxT = t;
    }
  }
  const seamLen = maxT - minT;
  if (!Number.isFinite(seamLen) || seamLen < 20) return null;

  const kinkAmp = Math.min(seamLen * 0.085, 9);
  const k1T = minT + seamLen * (0.32 + rng() * 0.12);
  const k2T = minT + seamLen * (0.58 + rng() * 0.12);
  const k1Off = (rng() - 0.5) * 2 * kinkAmp;
  const k2Off = (rng() - 0.5) * 2 * kinkAmp;

  const kink1: Vec2 = {
    x: origin.x + dx * k1T + nx * k1Off,
    y: origin.y + dy * k1T + ny * k1Off,
  };
  const kink2: Vec2 = {
    x: origin.x + dx * k2T + nx * k2Off,
    y: origin.y + dy * k2T + ny * k2Off,
  };

  const injectSeamKinks = (poly: Vec2[], reverseKinks: boolean): Vec2[] => {
    const out: Vec2[] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      out.push(a);
      const da = Math.abs((a.x - origin.x) * nx + (a.y - origin.y) * ny);
      const db = Math.abs((b.x - origin.x) * nx + (b.y - origin.y) * ny);
      if (da < 2.2 && db < 2.2 && Math.hypot(b.x - a.x, b.y - a.y) > seamLen * 0.55) {
        const ta = (a.x - origin.x) * dx + (a.y - origin.y) * dy;
        const tb = (b.x - origin.x) * dx + (b.y - origin.y) * dy;
        const forward = tb >= ta;
        const first = forward !== reverseKinks ? kink1 : kink2;
        const second = forward !== reverseKinks ? kink2 : kink1;
        out.push({ ...first }, { ...second });
      }
    }
    return out;
  };

  const jaggedA = injectSeamKinks(rawA, false);
  const jaggedB = injectSeamKinks(rawB, false);

  const sep = 1.8;
  const shiftedA = jaggedA.map((v) => ({ x: v.x - nx * sep, y: v.y - ny * sep }));
  const shiftedB = jaggedB.map((v) => ({ x: v.x + nx * sep, y: v.y + ny * sep }));

  const polyA = buildRockPolygonData(shiftedA);
  const polyB = buildRockPolygonData(shiftedB);

  if (
    !polyA ||
    !polyB ||
    polyA.area < 900 ||
    polyB.area < 900 ||
    polygonMinBreadth(polyA.physicsVerts) < 24 ||
    polygonMinBreadth(polyB.physicsVerts) < 24
  ) {
    return null;
  }

  return {
    polyA,
    polyB,
    localOffsetA: { x: polyA.x, y: polyA.y },
    localOffsetB: { x: polyB.x, y: polyB.y },
    splitNormal: { x: nx, y: ny },
  };
}

/** Point-in-polygon raycast test in local space */
export function pointInPolygon(px: number, py: number, verts: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = verts.length - 1; i < verts.length; j = i++) {
    const xi = verts[i].x;
    const yi = verts[i].y;
    const xj = verts[j].x;
    const yj = verts[j].y;
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}
