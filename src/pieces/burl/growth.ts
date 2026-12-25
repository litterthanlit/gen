import { clamp, createPrng, Noise2D, randRange, smoothstep } from '../art-utils.ts';

/** One ring is one second, so a finished trunk is a minute. */
export const RINGS = 60;
export const ANGLES = 1024;

const TAU = Math.PI * 2;
const ARC = TAU / ANGLES;
const MAX_STEP = 1 / 120;
/** Young wood grows fast and old wood slowly: radius follows age to this power. */
const TAPER = 0.65;
const SPROUT = 0.3;
const SEED_RADIUS = 0.012;
const FULL_RADIUS = 0.94;

/** A hand in trunk space, where 1 is roughly the radius of an undisturbed trunk. */
export interface Hand {
  angle: number;
  radius: number;
  /** 0 = lifted, 1 = pressed */
  grip: number;
}

export function wrapIndex(i: number): number {
  return ((i % ANGLES) + ANGLES) % ANGLES;
}

/** Width an undisturbed ring would have, used to tell crowded wood from wide wood. */
export function plainRingWidth(ring: number): number {
  const reach = (age: number) => Math.pow(age + SPROUT, TAPER);
  return (FULL_RADIUS * (reach(ring + 1) - reach(ring))) / (reach(RINGS) - reach(0));
}

/**
 * The living edge of a trunk, and every edge it has left behind.
 * `rings` holds one row per second; only the newest row ever changes.
 */
export class Growth {
  readonly rings = new Float32Array(ANGLES * RINGS);
  seed = 0;
  age = 0;

  private edge = new Float32Array(ANGLES);
  private next = new Float32Array(ANGLES);
  private readonly climate = new Float32Array(RINGS);
  private noise = new Noise2D(1);

  reseed(seed: number): void {
    this.seed = seed;
    this.age = 0;
    this.noise = new Noise2D(seed);
    const rng = createPrng(seed);
    for (let k = 0; k < RINGS; k++) this.climate[k] = randRange(rng, 0.68, 1.32);
    this.edge.fill(SEED_RADIUS);
    this.rings.fill(SEED_RADIUS);
  }

  get done(): boolean {
    return this.age >= RINGS;
  }

  /** Whole seconds lived; the nudge absorbs rounding from adding up many small steps. */
  get seconds(): number {
    return Math.floor(this.age + 1e-6);
  }

  /** Index of the ring that is growing now, or the last one once the trunk is finished. */
  get liveRing(): number {
    return Math.min(RINGS - 1, Math.floor(this.age));
  }

  edgeAt(angle: number): number {
    return this.edge[wrapIndex(Math.round(angle / ARC))];
  }

  /** The second in which the wood at this point grew, or -1 outside the trunk. */
  ringAt(angle: number, radius: number): number {
    const i = wrapIndex(Math.round(angle / ARC));
    for (let k = 0; k <= this.liveRing; k++) {
      if (radius < this.rings[k * ANGLES + i]) return k;
    }
    return -1;
  }

  /** `limit` is the room left on the sheet, as a radius per angle. */
  step(dt: number, hand: Hand, limit: Float32Array): void {
    const steps = Math.ceil(dt / MAX_STEP);
    for (let s = 0; s < steps && !this.done; s++) this.advance(dt / steps, hand, limit);
  }

  private advance(h: number, hand: Hand, limit: Float32Array): void {
    const { edge, next, noise, age } = this;
    const ring = this.liveRing;
    const pace =
      (FULL_RADIUS * TAPER * Math.pow(age + SPROUT, TAPER - 1) * this.climate[ring]) /
      (Math.pow(RINGS + SPROUT, TAPER) - Math.pow(SPROUT, TAPER));

    const handEdge = this.edgeAt(hand.angle);
    const gap = hand.radius - handEdge;
    // Outside, the edge reaches for the hand. Inside, it stops at the hand.
    const pull = hand.grip * (gap > 0 ? 6 * clamp(gap / 0.1, 0, 1) : -clamp(-gap / 0.035, 0, 1));
    const reach = 0.085 + 0.05 * handEdge;

    for (let i = 0; i < ANGLES; i++) {
      const r = edge[i];
      const a = i * ARC;
      const left = edge[wrapIndex(i - 1)];
      const right = edge[wrapIndex(i + 1)];

      const cx = Math.cos(a);
      const cy = Math.sin(a);
      const lean = noise.sample(cx * 0.9 + 7.3, cy * 0.9 + age * 0.012);
      const flute = noise.sample(cx * 3.4 + age * 0.02, cy * 3.4 - 4.1);
      let speed = pace * (1 + 0.62 * lean + 0.34 * flute * smoothstep(0.1, 0.5, r));

      if (pull !== 0) {
        let away = Math.abs(a - hand.angle) % TAU;
        if (away > Math.PI) away = TAU - away;
        const arc = (away * Math.max(handEdge, 0.12)) / reach;
        speed *= Math.max(0.015, 1 + pull * Math.exp(-0.5 * arc * arc));
      }
      speed *= 1 - Math.exp(-Math.max(0, limit[i] - r) / 0.05);

      // Wood grows square to its own edge, so the sides of a notch lean in and close over it
      const ahead = Math.max(left, right, r);
      const slope = Math.min(3, (ahead - r) / (ARC * r));
      const grown = Math.min(r + speed * h * Math.sqrt(1 + slope * slope), ahead + speed * h);

      const spread = Math.min(0.2, (0.00016 * h) / (ARC * r * (ARC * r)));
      next[i] = Math.max(r, grown + spread * (left + right - 2 * r));
    }

    this.edge = next;
    this.next = edge;
    this.rings.set(next, ring * ANGLES);
    this.age = Math.min(RINGS, age + h);
    // A new second starts from the edge the last one left
    if (this.liveRing !== ring) this.rings.set(next, this.liveRing * ANGLES);
  }
}
