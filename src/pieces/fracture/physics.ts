import {
  createRng,
  generateSpecimenPlate,
  pointInPolygon,
  splitPolygonJagged,
  type RockPolygonData,
  type Vec2,
} from './geometry.ts';

export interface FracturePalette {
  ground: [number, number, number];
  highlight: [number, number, number];
  light: [number, number, number];
  mid: [number, number, number];
  shadow: [number, number, number];
  crevice: [number, number, number];
  dust: [number, number, number];
}

export interface RockBody {
  id: number;
  x: number;
  y: number;
  angle: number;
  vx: number;
  vy: number;
  omega: number;
  mass: number;
  invMass: number;
  inertia: number;
  invInertia: number;
  area: number;
  radius: number;
  visualVerts: Vec2[];
  physicsVerts: Vec2[];
  /** Cached world-space vertices of physicsVerts updated during substeps */
  worldVerts: Vec2[];
  /** Persistent geological texture properties (preserved across splits for seamless grain!) */
  geoSeed: number;
  grainAngle: number;
  foliation: number;
  facetScale: number;
  albedoTone: number;
  ridgeBiasX: number;
  ridgeBiasY: number;
  geoOffsetX: number;
  geoOffsetY: number;
  geoScale: number;
  /** Visual lift 0..1 when held by user's hand */
  lift: number;
  /** Seconds before this rock can fracture again */
  fractureCooldown: number;
  heldByPointer: number | null;
  grabLocalX: number;
  grabLocalY: number;
  grabTargetX: number;
  grabTargetY: number;
  /** Signals GPU renderer to bake procedural height/normal/material textures */
  dirtyTexture: boolean;
  textureSlot: number;
}

export interface RockChip {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  angle: number;
  omega: number;
  size: number;
  aspect: number;
  shade: number;
  seed: number;
  life: number;
  maxLife: number;
}

export interface DustPuff {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  growRate: number;
  alpha: number;
  shade: number;
  life: number;
  maxLife: number;
}

interface ContactPoint {
  x: number;
  y: number;
  depth: number;
}

interface ContactManifold {
  a: RockBody;
  b: RockBody;
  nx: number;
  ny: number;
  points: ContactPoint[];
}

interface PendingFracture {
  rock: RockBody;
  worldX: number;
  worldY: number;
  dirX: number;
  dirY: number;
  energy: number;
}

function parseCssColorToRgb01(value: string): [number, number, number] {
  const s = value.trim();
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16) / 255;
      const g = parseInt(hex[1] + hex[1], 16) / 255;
      const b = parseInt(hex[2] + hex[2], 16) / 255;
      return [r, g, b];
    }
    if (hex.length >= 6) {
      const r = parseInt(hex.slice(0, 2), 16) / 255;
      const g = parseInt(hex.slice(2, 4), 16) / 255;
      const b = parseInt(hex.slice(4, 6), 16) / 255;
      return [r, g, b];
    }
  }
  const m = s.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/);
  if (m) {
    return [Number(m[1]) / 255, Number(m[2]) / 255, Number(m[3]) / 255];
  }
  return [0.5, 0.5, 0.5];
}

export function readFracturePalette(): FracturePalette {
  const s = getComputedStyle(document.documentElement);
  const read = (name: string) => parseCssColorToRgb01(s.getPropertyValue(name));
  return {
    ground: read('--fracture-ground'),
    highlight: read('--fracture-highlight'),
    light: read('--fracture-light'),
    mid: read('--fracture-mid'),
    shadow: read('--fracture-shadow'),
    crevice: read('--fracture-crevice'),
    dust: read('--fracture-dust'),
  };
}

const SEEDS = [0x3b71c49d, 0x82e5a13f, 0x5c19d82b, 0xa463f071];
const MAX_ROCKS = 36;
const MAX_CHIPS = 240;
const MAX_DUST = 160;
const MIN_FRACTURE_AREA = 2100;

export class FracturePhysics {
  width = 1280;
  height = 800;
  topInset = 56;
  reducedMotion = false;

  rocks: RockBody[] = [];
  chips: RockChip[] = [];
  dust: DustPuff[] = [];
  palette: FracturePalette;
  modified = false;

  /** Active empty-space gather point when user holds on background */
  gatherPoint: Vec2 | null = null;
  /** Callback fired when a rock splits from a heavy impact */
  onImpactFracture: (() => void) | null = null;

  private nextId = 1;
  private seedIndex = 0;
  private rng = createRng(SEEDS[0]);
  private awakeTimer = 0;

  constructor(width: number, height: number, topInset: number, reducedMotion: boolean) {
    this.width = Math.max(320, width);
    this.height = Math.max(240, height);
    this.topInset = topInset;
    this.reducedMotion = reducedMotion;
    this.palette = readFracturePalette();
    this.buildInitial(SEEDS[0]);
  }

  refreshPalette(): void {
    this.palette = readFracturePalette();
  }

  resize(width: number, height: number, topInset: number): void {
    const prevCx = this.width * 0.5;
    const prevCy = this.topInset + (this.height - this.topInset) * 0.5;

    this.width = Math.max(280, width);
    this.height = Math.max(240, height);
    this.topInset = topInset;

    if (!this.modified) {
      // Rebuild pristine specimen plate proportionally if user hasn't disturbed the rocks yet
      this.buildInitial(SEEDS[this.seedIndex]);
      return;
    }

    const nextCx = this.width * 0.5;
    const nextCy = this.topInset + (this.height - this.topInset) * 0.5;
    const dx = nextCx - prevCx;
    const dy = nextCy - prevCy;

    for (const r of this.rocks) {
      r.x += dx;
      r.y += dy;
      this.clampRockInsideBounds(r);
    }
    this.wake(0.5);
  }

  reset(): void {
    if (!this.modified) {
      this.seedIndex = (this.seedIndex + 1) % SEEDS.length;
    }
    this.refreshPalette();
    this.buildInitial(SEEDS[this.seedIndex]);
  }

  wake(duration = 1.4): void {
    this.awakeTimer = Math.max(this.awakeTimer, duration);
  }

  isAwake(): boolean {
    if (this.awakeTimer > 0.001 || this.gatherPoint !== null) return true;
    if (this.chips.length > 0 || this.dust.length > 0) return true;
    for (const r of this.rocks) {
      if (
        r.heldByPointer !== null ||
        Math.abs(r.vx) > 0.35 ||
        Math.abs(r.vy) > 0.35 ||
        Math.abs(r.omega) > 0.008 ||
        r.lift > 0.004 ||
        r.dirtyTexture
      ) {
        return true;
      }
    }
    return false;
  }

  private buildInitial(seed: number): void {
    this.rng = createRng(seed ^ 0x51a7b3);
    this.rocks = [];
    this.chips = [];
    this.dust = [];
    this.gatherPoint = null;
    this.nextId = 1;
    this.modified = false;
    this.awakeTimer = 0;

    const platePolys = generateSpecimenPlate(this.width, this.height, this.topInset, seed);

    for (let i = 0; i < platePolys.length; i++) {
      const poly = platePolys[i];
      const rock = this.createRockFromPoly(poly, {
        geoSeed: this.rng() * 997 + 13.7,
        // Diverse geological orientations: vertical slate, diagonal schist, blocky basalt
        grainAngle: (this.rng() - 0.5) * Math.PI,
        foliation: 0.30 + this.rng() * 0.65,
        facetScale: 0.85 + this.rng() * 0.55,
        albedoTone: 0.44 + this.rng() * 0.16,
        // Offset crown ridges slightly so each stone catches bold raking light and drops into shadow
        ridgeBiasX: (this.rng() - 0.58) * 0.46,
        ridgeBiasY: (this.rng() - 0.58) * 0.46,
        geoOffsetX: (this.rng() - 0.5) * 4.0,
        geoOffsetY: (this.rng() - 0.5) * 4.0,
        geoScale: Math.max(55, poly.radius),
      });
      this.rocks.push(rock);
    }

    for (const r of this.rocks) {
      this.updateWorldVerts(r);
    }
  }

  private createRockFromPoly(
    poly: RockPolygonData,
    geo: {
      geoSeed: number;
      grainAngle: number;
      foliation: number;
      facetScale: number;
      albedoTone: number;
      ridgeBiasX: number;
      ridgeBiasY: number;
      geoOffsetX: number;
      geoOffsetY: number;
      geoScale: number;
    },
  ): RockBody {
    // Density calibrated so area maps cleanly to heavy stone mass
    const mass = Math.max(1.2, poly.area * 0.0012);
    const inertia = Math.max(320, poly.inertiaUnit * 0.0012);
    return {
      id: this.nextId++,
      x: poly.x,
      y: poly.y,
      angle: 0,
      vx: 0,
      vy: 0,
      omega: 0,
      mass,
      invMass: 1 / mass,
      inertia,
      invInertia: 1 / inertia,
      area: poly.area,
      radius: poly.radius,
      visualVerts: poly.visualVerts,
      physicsVerts: poly.physicsVerts,
      worldVerts: poly.physicsVerts.map((v) => ({ x: poly.x + v.x, y: poly.y + v.y })),
      geoSeed: geo.geoSeed,
      grainAngle: geo.grainAngle,
      foliation: geo.foliation,
      facetScale: geo.facetScale,
      albedoTone: geo.albedoTone,
      ridgeBiasX: geo.ridgeBiasX,
      ridgeBiasY: geo.ridgeBiasY,
      geoOffsetX: geo.geoOffsetX,
      geoOffsetY: geo.geoOffsetY,
      geoScale: geo.geoScale,
      lift: 0,
      fractureCooldown: 0,
      heldByPointer: null,
      grabLocalX: 0,
      grabLocalY: 0,
      grabTargetX: poly.x,
      grabTargetY: poly.y,
      dirtyTexture: true,
      textureSlot: -1,
    };
  }

  updateWorldVerts(r: RockBody): void {
    const cos = Math.cos(r.angle);
    const sin = Math.sin(r.angle);
    const src = r.physicsVerts;
    const dst = r.worldVerts;
    for (let i = 0; i < src.length; i++) {
      const lx = src[i].x;
      const ly = src[i].y;
      dst[i].x = r.x + lx * cos - ly * sin;
      dst[i].y = r.y + lx * sin + ly * cos;
    }
  }

  worldToLocal(r: RockBody, wx: number, wy: number): Vec2 {
    const dx = wx - r.x;
    const dy = wy - r.y;
    const cos = Math.cos(-r.angle);
    const sin = Math.sin(-r.angle);
    return {
      x: dx * cos - dy * sin,
      y: dx * sin + dy * cos,
    };
  }

  localToWorld(r: RockBody, lx: number, ly: number): Vec2 {
    const cos = Math.cos(r.angle);
    const sin = Math.sin(r.angle);
    return {
      x: r.x + lx * cos - ly * sin,
      y: r.y + lx * sin + ly * cos,
    };
  }

  findRockAt(wx: number, wy: number, pad = 0): RockBody | null {
    for (let i = this.rocks.length - 1; i >= 0; i--) {
      const r = this.rocks[i];
      const dx = wx - r.x;
      const dy = wy - r.y;
      if (dx * dx + dy * dy > (r.radius + pad + 4) * (r.radius + pad + 4)) {
        continue;
      }
      const local = this.worldToLocal(r, wx, wy);
      if (pointInPolygon(local.x, local.y, r.physicsVerts)) {
        return r;
      }
      if (pad > 0) {
        // Generous touch hit-test against polygon edges
        const verts = r.physicsVerts;
        for (let k = 0; k < verts.length; k++) {
          const a = verts[k];
          const b = verts[(k + 1) % verts.length];
          const ex = b.x - a.x;
          const ey = b.y - a.y;
          const lenSq = ex * ex + ey * ey;
          const t =
            lenSq > 1e-4
              ? Math.max(0, Math.min(1, ((local.x - a.x) * ex + (local.y - a.y) * ey) / lenSq))
              : 0;
          const px = a.x + ex * t;
          const py = a.y + ey * t;
          if (Math.hypot(local.x - px, local.y - py) <= pad) {
            return r;
          }
        }
      }
    }
    return null;
  }

  /** Chisel-crack a rock directly (from user tap or heavy collision) */
  crackRock(
    rock: RockBody,
    worldX: number,
    worldY: number,
    worldDirX: number,
    worldDirY: number,
    impactEnergy = 1.0,
  ): [RockBody, RockBody] | null {
    const idx = this.rocks.indexOf(rock);
    if (idx === -1) return null;

    if (
      rock.area < MIN_FRACTURE_AREA ||
      this.rocks.length >= MAX_ROCKS ||
      rock.fractureCooldown > 0
    ) {
      // Too small to split further: chip off fine mineral grit & flick sharply
      this.spawnImpactDebris(worldX, worldY, -worldDirY, worldDirX, Math.min(1.4, impactEnergy), 4);
      if (!this.reducedMotion) {
        rock.vx += worldDirX * 140;
        rock.vy += worldDirY * 140;
        rock.omega += (this.rng() - 0.5) * 6;
      }
      this.wake(0.8);
      return null;
    }

    const localPt = this.worldToLocal(rock, worldX, worldY);
    const cosInv = Math.cos(-rock.angle);
    const sinInv = Math.sin(-rock.angle);

    // Slight geological jitter around impact direction (biased subtly toward foliation plane!)
    let ldx = worldDirX * cosInv - worldDirY * sinInv;
    let ldy = worldDirX * sinInv + worldDirY * cosInv;
    const len = Math.hypot(ldx, ldy);
    if (len < 1e-4) {
      const a = rock.grainAngle + (this.rng() - 0.5) * 0.85;
      ldx = Math.cos(a);
      ldy = Math.sin(a);
    } else {
      const jitter = (this.rng() - 0.5) * 0.44;
      const cj = Math.cos(jitter);
      const sj = Math.sin(jitter);
      const rx = (ldx / len) * cj - (ldy / len) * sj;
      const ry = (ldx / len) * sj + (ldy / len) * cj;
      ldx = rx;
      ldy = ry;
    }

    const split = splitPolygonJagged(rock.visualVerts, localPt, { x: ldx, y: ldy }, this.rng);
    if (!split) return null;

    this.modified = true;
    this.rocks.splice(idx, 1);

    const worldPosA = this.localToWorld(rock, split.localOffsetA.x, split.localOffsetA.y);
    const worldPosB = this.localToWorld(rock, split.localOffsetB.x, split.localOffsetB.y);

    const cos = Math.cos(rock.angle);
    const sin = Math.sin(rock.angle);
    const splitWorldNx = split.splitNormal.x * cos - split.splitNormal.y * sin;
    const splitWorldNy = split.splitNormal.x * sin + split.splitNormal.y * cos;

    const makeDaughter = (poly: RockPolygonData, worldPos: Vec2, localOffset: Vec2, sign: number) => {
      const daughter = this.createRockFromPoly(
        { ...poly, x: worldPos.x, y: worldPos.y },
        {
          geoSeed: rock.geoSeed,
          grainAngle: rock.grainAngle,
          foliation: rock.foliation,
          facetScale: rock.facetScale,
          albedoTone: Math.max(0.36, Math.min(0.66, rock.albedoTone + (this.rng() - 0.5) * 0.04)),
          ridgeBiasX: rock.ridgeBiasX * 0.65 + (this.rng() - 0.5) * 0.16,
          ridgeBiasY: rock.ridgeBiasY * 0.65 + (this.rng() - 0.5) * 0.16,
          // Shift geological texture origin so mineral strata continue seamlessly across the fresh crack!
          geoOffsetX: rock.geoOffsetX + localOffset.x / rock.geoScale,
          geoOffsetY: rock.geoOffsetY + localOffset.y / rock.geoScale,
          geoScale: rock.geoScale,
        },
      );
      daughter.angle = rock.angle;
      daughter.fractureCooldown = 0.44;

      const kick = this.reducedMotion ? 16 : (95 + Math.min(180, impactEnergy * 95));
      const relVx = -rock.omega * (worldPos.y - rock.y);
      const relVy = rock.omega * (worldPos.x - rock.x);

      daughter.vx = rock.vx + relVx + splitWorldNx * kick * sign;
      daughter.vy = rock.vy + relVy + splitWorldNy * kick * sign;
      daughter.omega =
        rock.omega + (this.reducedMotion ? 0 : sign * (1.1 + this.rng() * 2.2) * Math.min(1.6, impactEnergy));

      this.updateWorldVerts(daughter);
      return daughter;
    };

    const rockA = makeDaughter(split.polyA, worldPosA, split.localOffsetA, -1);
    const rockB = makeDaughter(split.polyB, worldPosB, split.localOffsetB, 1);

    this.rocks.push(rockA, rockB);

    // Burst angular basalt splinters & dry mineral powder along the fracture seam!
    const seamWorldX = (worldPosA.x + worldPosB.x) * 0.5;
    const seamWorldY = (worldPosA.y + worldPosB.y) * 0.5;
    const chipCount = this.reducedMotion ? 3 : Math.round(9 + Math.min(10, impactEnergy * 6));
    this.spawnImpactDebris(seamWorldX, seamWorldY, splitWorldNx, splitWorldNy, impactEnergy * 1.25, chipCount);
    this.spawnImpactDebris(worldX, worldY, splitWorldNx, splitWorldNy, impactEnergy * 0.9, Math.max(3, Math.floor(chipCount * 0.5)));

    this.wake(this.reducedMotion ? 0.3 : 2.2);
    return [rockA, rockB];
  }

  /** Sweep empty space with hand to shove & collide nearby rocks together */
  plow(wx: number, wy: number, vx: number, vy: number): void {
    this.modified = true;
    const reach = Math.min(this.width, this.height) * 0.11 + 36;
    for (const r of this.rocks) {
      if (r.heldByPointer !== null) continue;
      const dx = r.x - wx;
      const dy = r.y - wy;
      const d = Math.hypot(dx, dy);
      const maxD = reach + r.radius * 0.85;
      if (d < maxD && d > 0.1) {
        const falloff = (maxD - d) / maxD;
        const invM = Math.min(1.8, 12 / Math.max(4, r.mass));
        r.vx += ((dx / d) * 165 * falloff + vx * 0.38 * falloff) * invM;
        r.vy += ((dy / d) * 165 * falloff + vy * 0.38 * falloff) * invM;
        r.omega += ((dx * vy - dy * vx) * 0.00018 * falloff) * invM;
      }
    }
    this.wake(1.6);
  }

  spawnImpactDebris(
    x: number,
    y: number,
    nx: number,
    ny: number,
    intensity: number,
    chipCount: number,
  ): void {
    const clamped = Math.max(0.3, Math.min(2.4, intensity));
    const tx = -ny;
    const ty = nx;

    // Angular flying basalt chips with 3D vertical arc + bounces
    for (let i = 0; i < chipCount; i++) {
      if (this.chips.length >= MAX_CHIPS) {
        this.chips.shift();
      }
      const spread = (this.rng() - 0.5) * Math.PI * 1.65;
      const speed = (65 + this.rng() * 290) * clamped;
      const baseAngle = Math.atan2(ty, tx) + (this.rng() < 0.5 ? 0 : Math.PI) + spread * 0.55;
      const vx = Math.cos(baseAngle) * speed;
      const vy = Math.sin(baseAngle) * speed;
      const maxLife = 1.3 + this.rng() * 1.9;
      this.chips.push({
        x: x + (this.rng() - 0.5) * 8,
        y: y + (this.rng() - 0.5) * 8,
        z: 1.5 + this.rng() * 6,
        vx,
        vy,
        vz: (70 + this.rng() * 160) * Math.min(1.6, clamped),
        angle: this.rng() * Math.PI * 2,
        omega: (this.rng() - 0.5) * 26,
        size: 2.0 + Math.pow(this.rng(), 1.9) * 6.8,
        aspect: 0.42 + this.rng() * 0.52,
        shade: 0.06 + this.rng() * 0.24,
        seed: this.rng() * 100,
        life: maxLife,
        maxLife,
      });
    }

    // Dry pulverized mineral stone dust puffs ejecting along collision tangent
    const dustCount = Math.min(10, Math.max(2, Math.round(chipCount * 0.65)));
    for (let i = 0; i < dustCount; i++) {
      if (this.dust.length >= MAX_DUST) {
        this.dust.shift();
      }
      const side = this.rng() < 0.5 ? 1 : -1;
      const speed = (28 + this.rng() * 115) * clamped;
      const jitter = (this.rng() - 0.5) * 0.9;
      const dirX = tx * side + nx * jitter;
      const dirY = ty * side + ny * jitter;
      const dLen = Math.hypot(dirX, dirY) || 1;
      const maxLife = 0.48 + this.rng() * 0.68;
      this.dust.push({
        x: x + (this.rng() - 0.5) * 10,
        y: y + (this.rng() - 0.5) * 10,
        vx: (dirX / dLen) * speed,
        vy: (dirY / dLen) * speed,
        radius: 4 + this.rng() * 7,
        growRate: 18 + this.rng() * 28,
        alpha: Math.min(0.28, (0.11 + this.rng() * 0.14) * clamped),
        shade: 0.32 + this.rng() * 0.34,
        life: maxLife,
        maxLife,
      });
    }
  }

  step(rawDt: number): void {
    const dt = Math.min(0.032, Math.max(0.002, rawDt));
    const anyHeld = this.rocks.some((r) => r.heldByPointer !== null);
    if (anyHeld || this.gatherPoint !== null) {
      this.awakeTimer = Math.max(this.awakeTimer, 1.2);
    } else {
      this.awakeTimer = Math.max(0, this.awakeTimer - dt);
    }

    // Update cooldowns and visual lift springs
    for (const r of this.rocks) {
      if (r.fractureCooldown > 0) {
        r.fractureCooldown = Math.max(0, r.fractureCooldown - dt);
      }
      const targetLift = r.heldByPointer !== null && !this.reducedMotion ? 1 : 0;
      r.lift += (targetLift - r.lift) * Math.min(1, dt * 18);
      if (Math.abs(r.lift - targetLift) < 0.002) r.lift = targetLift;
    }

    // 4 substeps per frame for crisp high-speed stone impacts without tunneling
    const subSteps = 4;
    const subDt = dt / subSteps;
    const pendingFractures: PendingFracture[] = [];

    for (let s = 0; s < subSteps; s++) {
      this.integrateSubstep(subDt);
      this.solveCollisionsSubstep(pendingFractures);
      this.solveWallBounds();
    }

    // Process high-energy smash fractures after substeps finish cleanly
    if (pendingFractures.length > 0) {
      // Highest energy smash first, cap to 1 decisive cleave per frame so smashing feels weighty & deliberate
      pendingFractures.sort((a, b) => b.energy - a.energy);
      const fracturedIds = new Set<number>();
      let splitsThisFrame = 0;
      for (const f of pendingFractures) {
        if (splitsThisFrame >= 1) break;
        if (fracturedIds.has(f.rock.id)) continue;
        const result = this.crackRock(f.rock, f.worldX, f.worldY, f.dirX, f.dirY, f.energy);
        if (result) {
          fracturedIds.add(f.rock.id);
          splitsThisFrame++;
          this.onImpactFracture?.();
        }
      }
    }

    this.stepDebris(dt);

    // Clean velocity lock when rocks grind to a dead stop on the studio table
    if (!anyHeld && this.gatherPoint === null) {
      for (const r of this.rocks) {
        if (Math.hypot(r.vx, r.vy) < 1.4 && Math.abs(r.omega) < 0.018) {
          r.vx = 0;
          r.vy = 0;
          r.omega = 0;
        }
      }
    }
  }

  private integrateSubstep(dt: number): void {
    const gather = this.gatherPoint;

    for (const r of this.rocks) {
      if (r.heldByPointer !== null) {
        // High-authority tactile spring connects user's hand directly to the grabbed point on the rock!
        const grabWorld = this.localToWorld(r, r.grabLocalX, r.grabLocalY);
        const ex = r.grabTargetX - grabWorld.x;
        const ey = r.grabTargetY - grabWorld.y;

        const rx = grabWorld.x - r.x;
        const ry = grabWorld.y - r.y;

        const velAtGrabX = r.vx - r.omega * ry;
        const velAtGrabY = r.vy + r.omega * rx;

        const stiffness = 620;
        const damping = 36;
        const fx = ex * stiffness - velAtGrabX * damping;
        const fy = ey * stiffness - velAtGrabY * damping;

        r.vx += fx * dt;
        r.vy += fy * dt;
        // Realistic off-center hand torque when dragging a rock by its edge
        const torque = rx * fy - ry * fx;
        r.omega += (torque / Math.max(400, r.inertia * 0.32)) * dt;
        r.omega *= Math.pow(0.03, dt);

        // Clamp speed so flung stones feel devastating yet controlled
        const speed = Math.hypot(r.vx, r.vy);
        if (speed > 2100) {
          const scale = 2100 / speed;
          r.vx *= scale;
          r.vy *= scale;
        }

        r.x += r.vx * dt;
        r.y += r.vy * dt;
        r.angle += r.omega * dt;
        this.updateWorldVerts(r);
        continue;
      }

      // Optional empty-space hold gather pull (draws stones into a smashing cluster)
      if (gather) {
        const dx = gather.x - r.x;
        const dy = gather.y - r.y;
        const d = Math.hypot(dx, dy);
        if (d > 14) {
          const pull = Math.min(720, 220 + d * 1.45);
          r.vx += (dx / d) * pull * dt;
          r.vy += (dy / d) * pull * dt;
        }
      }

      // Dry Coulomb table friction: heavy stones slide sharply then grind to a crisp dead stop
      const speed = Math.hypot(r.vx, r.vy);
      if (speed > 0.001) {
        const viscous = Math.pow(0.28, dt);
        const coulombDecel = 310 * dt;
        const nextSpeed = Math.max(0, speed * viscous - coulombDecel);
        const ratio = nextSpeed / speed;
        r.vx *= ratio;
        r.vy *= ratio;
      }

      const absOmega = Math.abs(r.omega);
      if (absOmega > 0.0001) {
        const nextOmega = Math.max(0, absOmega * Math.pow(0.16, dt) - 3.8 * dt);
        r.omega = Math.sign(r.omega) * nextOmega;
      }

      r.x += r.vx * dt;
      r.y += r.vy * dt;
      r.angle += r.omega * dt;
      this.updateWorldVerts(r);
    }
  }

  private solveCollisionsSubstep(pendingFractures: PendingFracture[]): void {
    const n = this.rocks.length;
    for (let i = 0; i < n; i++) {
      const a = this.rocks[i];
      for (let j = i + 1; j < n; j++) {
        const b = this.rocks[j];

        // Fast broadphase bounding circle check
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const sumR = a.radius + b.radius + 2;
        if (dx * dx + dy * dy > sumR * sumR) continue;

        const manifold = this.detectSatCollision(a, b);
        if (!manifold) continue;

        this.resolveManifold(manifold, pendingFractures);
      }
    }
  }

  private detectSatCollision(a: RockBody, b: RockBody): ContactManifold | null {
    const bestA = this.findAxisOfLeastPenetration(a.worldVerts, b.worldVerts);
    if (bestA.separation >= 0) return null;

    const bestB = this.findAxisOfLeastPenetration(b.worldVerts, a.worldVerts);
    if (bestB.separation >= 0) return null;

    let refPoly: Vec2[];
    let incPoly: Vec2[];
    let refIndex: number;
    let flip = false;

    // Slight bias avoids reference edge oscillation
    if (bestA.separation >= bestB.separation - 0.05) {
      refPoly = a.worldVerts;
      incPoly = b.worldVerts;
      refIndex = bestA.edgeIndex;
    } else {
      refPoly = b.worldVerts;
      incPoly = a.worldVerts;
      refIndex = bestB.edgeIndex;
      flip = true;
    }

    const r1 = refPoly[refIndex];
    const r2 = refPoly[(refIndex + 1) % refPoly.length];
    const edgeDx = r2.x - r1.x;
    const edgeDy = r2.y - r1.y;
    const edgeLen = Math.hypot(edgeDx, edgeDy);
    if (edgeLen < 1e-5) return null;

    const tangentX = edgeDx / edgeLen;
    const tangentY = edgeDy / edgeLen;
    // Outward normal for positive-winding polygon in Y-down space
    const refNx = tangentY;
    const refNy = -tangentX;

    // Find most anti-parallel incident edge on incPoly
    let incIndex = 0;
    let minDot = Infinity;
    for (let i = 0; i < incPoly.length; i++) {
      const p1 = incPoly[i];
      const p2 = incPoly[(i + 1) % incPoly.length];
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const l = Math.hypot(dx, dy);
      if (l < 1e-5) continue;
      const enx = dy / l;
      const eny = -dx / l;
      const d = enx * refNx + eny * refNy;
      if (d < minDot) {
        minDot = d;
        incIndex = i;
      }
    }

    let clipped: Vec2[] = [
      { ...incPoly[incIndex] },
      { ...incPoly[(incIndex + 1) % incPoly.length] },
    ];

    // Clip incident segment against both side planes of reference face
    const clipSegment = (seg: Vec2[], nx: number, ny: number, offset: number): Vec2[] => {
      if (seg.length < 2) return [];
      const out: Vec2[] = [];
      const d0 = seg[0].x * nx + seg[0].y * ny - offset;
      const d1 = seg[1].x * nx + seg[1].y * ny - offset;
      if (d0 <= 0) out.push(seg[0]);
      if (d1 <= 0) out.push(seg[1]);
      if (d0 * d1 < 0) {
        const t = d0 / (d0 - d1);
        out.push({
          x: seg[0].x + (seg[1].x - seg[0].x) * t,
          y: seg[0].y + (seg[1].y - seg[0].y) * t,
        });
      }
      return out;
    };

    const side1 = r1.x * -tangentX + r1.y * -tangentY;
    clipped = clipSegment(clipped, -tangentX, -tangentY, side1);
    if (clipped.length < 2) return null;

    const side2 = r2.x * tangentX + r2.y * tangentY;
    clipped = clipSegment(clipped, tangentX, tangentY, side2);
    if (clipped.length < 2) return null;

    const refOffset = r1.x * refNx + r1.y * refNy;
    const points: ContactPoint[] = [];
    for (const pt of clipped) {
      const sep = pt.x * refNx + pt.y * refNy - refOffset;
      if (sep <= 0.5) {
        points.push({ x: pt.x, y: pt.y, depth: Math.max(0, -sep) });
      }
    }

    if (points.length === 0) return null;

    // Normal always points from A toward B
    const nx = flip ? -refNx : refNx;
    const ny = flip ? -refNy : refNy;

    return { a, b, nx, ny, points };
  }

  private findAxisOfLeastPenetration(
    vertsA: readonly Vec2[],
    vertsB: readonly Vec2[],
  ): { separation: number; edgeIndex: number } {
    let bestSep = -Infinity;
    let bestIndex = 0;

    for (let i = 0; i < vertsA.length; i++) {
      const p1 = vertsA[i];
      const p2 = vertsA[(i + 1) % vertsA.length];
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const len = Math.hypot(dx, dy);
      if (len < 1e-5) continue;

      const nx = dy / len;
      const ny = -dx / len;

      // Support point of B along -normal
      let minProj = Infinity;
      for (let j = 0; j < vertsB.length; j++) {
        const proj = (vertsB[j].x - p1.x) * nx + (vertsB[j].y - p1.y) * ny;
        if (proj < minProj) minProj = proj;
      }

      if (minProj > bestSep) {
        bestSep = minProj;
        bestIndex = i;
      }
      if (bestSep >= 0) {
        return { separation: bestSep, edgeIndex: bestIndex };
      }
    }

    return { separation: bestSep, edgeIndex: bestIndex };
  }

  private resolveManifold(
    manifold: ContactManifold,
    pendingFractures: PendingFracture[],
  ): void {
    const { a, b, nx, ny, points } = manifold;
    const invMassA = a.heldByPointer !== null ? a.invMass * 0.15 : a.invMass;
    const invMassB = b.heldByPointer !== null ? b.invMass * 0.15 : b.invMass;
    const invInertiaA = a.heldByPointer !== null ? a.invInertia * 0.25 : a.invInertia;
    const invInertiaB = b.heldByPointer !== null ? b.invInertia * 0.25 : b.invInertia;
    const invMassSum = invMassA + invMassB;
    if (invMassSum <= 0) return;

    // Positional separation (prevents heavy rocks from sinking into each other)
    let maxDepth = 0;
    for (const p of points) {
      if (p.depth > maxDepth) maxDepth = p.depth;
    }
    const slop = 0.35;
    const corrMag = (Math.max(0, maxDepth - slop) * 0.52) / invMassSum;
    a.x -= nx * corrMag * invMassA;
    a.y -= ny * corrMag * invMassA;
    b.x += nx * corrMag * invMassB;
    b.y += ny * corrMag * invMassB;

    let strongestImpactSpeed = 0;
    let strongestPoint = points[0];

    const count = points.length;
    for (const cp of points) {
      const rAx = cp.x - a.x;
      const rAy = cp.y - a.y;
      const rBx = cp.x - b.x;
      const rBy = cp.y - b.y;

      const vAx = a.vx - a.omega * rAy;
      const vAy = a.vy + a.omega * rAx;
      const vBx = b.vx - b.omega * rBy;
      const vBy = b.vy + b.omega * rBx;

      const rvx = vBx - vAx;
      const rvy = vBy - vAy;
      const velAlongNormal = rvx * nx + rvy * ny;

      if (velAlongNormal > 0) continue;

      const impactSpeed = -velAlongNormal;
      if (impactSpeed > strongestImpactSpeed) {
        strongestImpactSpeed = impactSpeed;
        strongestPoint = cp;
      }

      // Stone-on-stone crisp restitution (zero below settling threshold to eliminate micro-jitter)
      const restitution = impactSpeed > 44 ? 0.27 : 0;

      const rACrossN = rAx * ny - rAy * nx;
      const rBCrossN = rBx * ny - rBy * nx;
      const denom =
        invMassSum +
        rACrossN * rACrossN * invInertiaA +
        rBCrossN * rBCrossN * invInertiaB;

      const jNormal = (-(1 + restitution) * velAlongNormal) / (denom * count);
      const impX = jNormal * nx;
      const impY = jNormal * ny;

      a.vx -= impX * invMassA;
      a.vy -= impY * invMassA;
      a.omega -= (rAx * impY - rAy * impX) * invInertiaA;

      b.vx += impX * invMassB;
      b.vy += impY * invMassB;
      b.omega += (rBx * impY - rBy * impX) * invInertiaB;

      // Dry stone-on-stone Coulomb tangential friction (adds realistic grinding spin!)
      const vAx2 = a.vx - a.omega * rAy;
      const vAy2 = a.vy + a.omega * rAx;
      const vBx2 = b.vx - b.omega * rBy;
      const vBy2 = b.vy + b.omega * rBx;
      const rvx2 = vBx2 - vAx2;
      const rvy2 = vBy2 - vAy2;

      const vn2 = rvx2 * nx + rvy2 * ny;
      let tx = rvx2 - vn2 * nx;
      let ty = rvy2 - vn2 * ny;
      const tLen = Math.hypot(tx, ty);
      if (tLen > 1e-4) {
        tx /= tLen;
        ty /= tLen;

        const rACrossT = rAx * ty - rAy * tx;
        const rBCrossT = rBx * ty - rBy * tx;
        const tDenom =
          invMassSum +
          rACrossT * rACrossT * invInertiaA +
          rBCrossT * rBCrossT * invInertiaB;

        let jt = -(rvx2 * tx + rvy2 * ty) / (tDenom * count);
        const mu = 0.56;
        const maxJt = jNormal * mu;
        jt = Math.max(-maxJt, Math.min(maxJt, jt));

        const fImpX = jt * tx;
        const fImpY = jt * ty;

        a.vx -= fImpX * invMassA;
        a.vy -= fImpY * invMassA;
        a.omega -= (rAx * fImpY - rAy * fImpX) * invInertiaA;

        b.vx += fImpX * invMassB;
        b.vy += fImpY * invMassB;
        b.omega += (rBx * fImpY - rBy * fImpX) * invInertiaB;
      }
    }

    // Impact chipping & fracturing on solid stone collisions!
    if (strongestImpactSpeed > 115 && !this.reducedMotion) {
      const reducedMass = (a.mass * b.mass) / (a.mass + b.mass);
      const impactIntensity = Math.min(2.2, (strongestImpactSpeed / 320) * Math.sqrt(Math.max(0.5, reducedMass * 0.14)));

      if (strongestImpactSpeed > 125) {
        const chipCount = Math.min(9, Math.max(2, Math.floor(strongestImpactSpeed / 95)));
        this.spawnImpactDebris(
          strongestPoint.x,
          strongestPoint.y,
          nx,
          ny,
          impactIntensity,
          chipCount,
        );
      }

      // Heavy smash cleaves the struck stone right along the line of force!
      const fractureThreshold = 460;
      if (strongestImpactSpeed > fractureThreshold && this.rocks.length < MAX_ROCKS) {
        // Prefer fracturing the non-held or more vulnerable stone (or the larger stone if neither held)
        let target: RockBody | null = null;
        if (a.heldByPointer !== null && b.heldByPointer === null && b.area >= MIN_FRACTURE_AREA) {
          target = b;
        } else if (b.heldByPointer !== null && a.heldByPointer === null && a.area >= MIN_FRACTURE_AREA) {
          target = a;
        } else {
          const canA = a.area >= MIN_FRACTURE_AREA && a.fractureCooldown <= 0;
          const canB = b.area >= MIN_FRACTURE_AREA && b.fractureCooldown <= 0;
          if (canA && canB) {
            target = a.area >= b.area ? a : b;
          } else if (canA) {
            target = a;
          } else if (canB) {
            target = b;
          }
        }

        if (target && target.fractureCooldown <= 0) {
          pendingFractures.push({
            rock: target,
            worldX: strongestPoint.x,
            worldY: strongestPoint.y,
            dirX: nx,
            dirY: ny,
            energy: Math.min(2.0, strongestImpactSpeed / fractureThreshold),
          });
        }
      }
    }
  }

  private clampRockInsideBounds(r: RockBody): void {
    const pad = 12;
    const minX = pad;
    const maxX = this.width - pad;
    const minY = this.topInset + 8;
    const maxY = this.height - pad;

    this.updateWorldVerts(r);
    let leftMost = Infinity;
    let rightMost = -Infinity;
    let topMost = Infinity;
    let bottomMost = -Infinity;
    for (const v of r.worldVerts) {
      if (v.x < leftMost) leftMost = v.x;
      if (v.x > rightMost) rightMost = v.x;
      if (v.y < topMost) topMost = v.y;
      if (v.y > bottomMost) bottomMost = v.y;
    }

    if (leftMost < minX) r.x += minX - leftMost;
    else if (rightMost > maxX) r.x -= rightMost - maxX;

    if (topMost < minY) r.y += minY - topMost;
    else if (bottomMost > maxY) r.y -= bottomMost - maxY;

    this.updateWorldVerts(r);
  }

  private solveWallBounds(): void {
    const pad = 10;
    const minX = pad;
    const maxX = this.width - pad;
    const minY = this.topInset + 6;
    const maxY = this.height - pad;
    const wallRestitution = 0.34;

    for (const r of this.rocks) {
      this.updateWorldVerts(r);
      let leftMost = Infinity;
      let rightMost = -Infinity;
      let topMost = Infinity;
      let bottomMost = -Infinity;
      let leftV = r.worldVerts[0];
      let rightV = r.worldVerts[0];
      let topV = r.worldVerts[0];
      let bottomV = r.worldVerts[0];

      for (const v of r.worldVerts) {
        if (v.x < leftMost) {
          leftMost = v.x;
          leftV = v;
        }
        if (v.x > rightMost) {
          rightMost = v.x;
          rightV = v;
        }
        if (v.y < topMost) {
          topMost = v.y;
          topV = v;
        }
        if (v.y > bottomMost) {
          bottomMost = v.y;
          bottomV = v;
        }
      }

      let hitWall = false;
      if (leftMost < minX) {
        r.x += minX - leftMost;
        if (r.vx < 0) {
          const speed = -r.vx;
          r.vx = speed * wallRestitution;
          r.omega += ((leftV.y - r.y) * speed * 0.00018);
          if (speed > 240 && !this.reducedMotion) {
            this.spawnImpactDebris(minX, leftV.y, 1, 0, speed / 420, 3);
          }
        }
        hitWall = true;
      } else if (rightMost > maxX) {
        r.x -= rightMost - maxX;
        if (r.vx > 0) {
          const speed = r.vx;
          r.vx = -speed * wallRestitution;
          r.omega -= ((rightV.y - r.y) * speed * 0.00018);
          if (speed > 240 && !this.reducedMotion) {
            this.spawnImpactDebris(maxX, rightV.y, -1, 0, speed / 420, 3);
          }
        }
        hitWall = true;
      }

      if (topMost < minY) {
        r.y += minY - topMost;
        if (r.vy < 0) {
          const speed = -r.vy;
          r.vy = speed * wallRestitution;
          r.omega -= ((topV.x - r.x) * speed * 0.00018);
          if (speed > 240 && !this.reducedMotion) {
            this.spawnImpactDebris(topV.x, minY, 0, 1, speed / 420, 3);
          }
        }
        hitWall = true;
      } else if (bottomMost > maxY) {
        r.y -= bottomMost - maxY;
        if (r.vy > 0) {
          const speed = r.vy;
          r.vy = -speed * wallRestitution;
          r.omega += ((bottomV.x - r.x) * speed * 0.00018);
          if (speed > 240 && !this.reducedMotion) {
            this.spawnImpactDebris(bottomV.x, maxY, 0, -1, speed / 420, 3);
          }
        }
        hitWall = true;
      }

      if (hitWall) {
        this.updateWorldVerts(r);
      }
    }
  }

  private stepDebris(dt: number): void {
    // 3D-arcing rock chips that bounce on the studio table and grind to a halt
    const gravity = 820;
    for (let i = this.chips.length - 1; i >= 0; i--) {
      const c = this.chips[i];
      c.life -= dt;
      if (c.life <= 0) {
        this.chips.splice(i, 1);
        continue;
      }

      c.vz -= gravity * dt;
      c.z += c.vz * dt;
      if (c.z <= 0) {
        c.z = 0;
        if (Math.abs(c.vz) > 28) {
          c.vz = -c.vz * 0.36;
          c.vx *= 0.68;
          c.vy *= 0.68;
          c.omega *= 0.62;
        } else {
          c.vz = 0;
          const drag = Math.pow(0.015, dt);
          c.vx *= drag;
          c.vy *= drag;
          c.omega *= drag;
        }
      } else {
        const air = Math.pow(0.55, dt);
        c.vx *= air;
        c.vy *= air;
      }

      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.angle += c.omega * dt;
    }

    // Dry mineral powder clouds that expand rapidly and dissipate cleanly
    for (let i = this.dust.length - 1; i >= 0; i--) {
      const d = this.dust[i];
      d.life -= dt;
      if (d.life <= 0) {
        this.dust.splice(i, 1);
        continue;
      }
      const air = Math.pow(0.025, dt);
      d.vx *= air;
      d.vy *= air;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.radius += d.growRate * dt;
      d.growRate *= Math.pow(0.18, dt);
    }
  }
}
