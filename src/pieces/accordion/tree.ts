export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PleatMaterial {
  ridge: string;
  valley: string;
}

export interface AccordionWorld {
  materials: PleatMaterial[];
}

export interface AccordionPalette {
  ground: string;
  rim: string;
  seam: string;
  shadow: string;
  worlds: AccordionWorld[];
}

export interface SplitNode {
  kind: 'split';
  id: number;
  axis: 'x' | 'y';
  ratio: number;
  restRatio: number;
  homeRatio: number;
  velocity: number;
  minRatio: number;
  maxRatio: number;
  heldCount: number;
  left: AccordionNode;
  right: AccordionNode;
  bounds: Rect;
  seamPos: number;
}

export interface LeafNode {
  kind: 'leaf';
  id: number;
  toneIndex: number;
  pleatAxis: 'x' | 'y';
  pleatCount: number;
  restSpan: number;
  name: string;
  bounds: Rect;
  press: number;
  pressVel: number;
  glow: number;
}

export type AccordionNode = SplitNode | LeafNode;

export interface SeamHit {
  splitX: SplitNode | null;
  splitY: SplitNode | null;
}

export const ACCORDION_WORLD_COUNT = 5;

const TONE_NAMES = [
  'ivory-pleat',
  'signal-pleat',
  'cobalt-pleat',
  'amber-pleat',
  'mineral-pleat',
] as const;

export function readAccordionPalette(): AccordionPalette {
  const s = getComputedStyle(document.documentElement);
  const token = (name: string) => s.getPropertyValue(name).trim();
  const worlds: AccordionWorld[] = [];
  for (let i = 0; i < ACCORDION_WORLD_COUNT; i++) {
    const materials: PleatMaterial[] = [];
    for (let m = 0; m < 5; m++) {
      materials.push({
        ridge: token(`--acc-w${i}-m${m}-r`),
        valley: token(`--acc-w${i}-m${m}-v`),
      });
    }
    worlds.push({ materials });
  }
  return {
    ground: token('--accordion-ground'),
    rim: token('--accordion-rim'),
    seam: token('--accordion-seam'),
    shadow: token('--accordion-shadow'),
    worlds,
  };
}

type Blueprint =
  | { tone: number; pleat: 'x' | 'y' }
  | { axis: 'x' | 'y'; ratio: number; a: Blueprint; b: Blueprint };

const DESKTOP_BLUEPRINTS: readonly Blueprint[] = [
  // Composition 1 (10 sculptural pleated panels): Alternating vertical & horizontal bellows ribs
  {
    axis: 'x',
    ratio: 0.56,
    a: {
      axis: 'y',
      ratio: 0.58,
      a: {
        axis: 'x',
        ratio: 0.34,
        a: { tone: 2, pleat: 'y' },
        b: { tone: 1, pleat: 'x' },
      },
      b: {
        axis: 'x',
        ratio: 0.62,
        a: { tone: 0, pleat: 'x' },
        b: {
          axis: 'y',
          ratio: 0.48,
          a: { tone: 3, pleat: 'y' },
          b: { tone: 4, pleat: 'x' },
        },
      },
    },
    b: {
      axis: 'y',
      ratio: 0.44,
      a: {
        axis: 'x',
        ratio: 0.54,
        a: { tone: 0, pleat: 'y' },
        b: { tone: 4, pleat: 'x' },
      },
      b: {
        axis: 'x',
        ratio: 0.38,
        a: { tone: 3, pleat: 'y' },
        b: {
          axis: 'y',
          ratio: 0.58,
          a: { tone: 2, pleat: 'x' },
          b: { tone: 1, pleat: 'y' },
        },
      },
    },
  },
  // Composition 2 (9 pleated panels): Tall architectural bellows flanking luminous horizontal fans
  {
    axis: 'y',
    ratio: 0.54,
    a: {
      axis: 'x',
      ratio: 0.36,
      a: {
        axis: 'y',
        ratio: 0.44,
        a: { tone: 3, pleat: 'x' },
        b: { tone: 2, pleat: 'y' },
      },
      b: {
        axis: 'x',
        ratio: 0.62,
        a: { tone: 0, pleat: 'x' },
        b: {
          axis: 'y',
          ratio: 0.52,
          a: { tone: 1, pleat: 'y' },
          b: { tone: 4, pleat: 'x' },
        },
      },
    },
    b: {
      axis: 'x',
      ratio: 0.48,
      a: {
        axis: 'x',
        ratio: 0.58,
        a: { tone: 4, pleat: 'y' },
        b: { tone: 1, pleat: 'x' },
      },
      b: {
        axis: 'y',
        ratio: 0.48,
        a: { tone: 2, pleat: 'x' },
        b: { tone: 0, pleat: 'y' },
      },
    },
  },
  // Composition 3 (11 pleated panels): Stepped sculptural acoustic pavilion
  {
    axis: 'x',
    ratio: 0.32,
    a: {
      axis: 'y',
      ratio: 0.38,
      a: { tone: 0, pleat: 'x' },
      b: {
        axis: 'y',
        ratio: 0.62,
        a: { tone: 2, pleat: 'y' },
        b: { tone: 3, pleat: 'x' },
      },
    },
    b: {
      axis: 'y',
      ratio: 0.6,
      a: {
        axis: 'x',
        ratio: 0.66,
        a: { tone: 1, pleat: 'x' },
        b: {
          axis: 'y',
          ratio: 0.46,
          a: { tone: 4, pleat: 'y' },
          b: { tone: 0, pleat: 'x' },
        },
      },
      b: {
        axis: 'x',
        ratio: 0.44,
        a: {
          axis: 'x',
          ratio: 0.52,
          a: { tone: 3, pleat: 'y' },
          b: { tone: 2, pleat: 'x' },
        },
        b: {
          axis: 'x',
          ratio: 0.6,
          a: { tone: 0, pleat: 'x' },
          b: { tone: 4, pleat: 'y' },
        },
      },
    },
  },
];

function transposeBlueprint(bp: Blueprint): Blueprint {
  if ('tone' in bp) {
    return { tone: bp.tone, pleat: bp.pleat === 'x' ? 'y' : 'x' };
  }
  return {
    axis: bp.axis === 'x' ? 'y' : 'x',
    ratio: bp.ratio,
    a: transposeBlueprint(bp.a),
    b: transposeBlueprint(bp.b),
  };
}

export class AccordionWall {
  width = 1280;
  height = 800;
  topInset = 52;
  gap = 6;
  pad = 16;
  minLeaf = 24;
  reducedMotion = false;

  palette: AccordionPalette;
  root!: AccordionNode;
  leaves: LeafNode[] = [];
  splits: SplitNode[] = [];
  modified = false;

  worldIndex = 0;
  prevWorldIndex = 0;
  worldBlend = 1;
  elapsed = 0;
  opticalEnergy = 0;
  focusX = 0;
  focusY = 0;
  targetFocusX = 0;
  targetFocusY = 0;
  onWorldShift?: (worldIndex: number) => void;

  private nextId = 1;
  private blueprintIndex = 0;
  private worldShiftCooldown = 0;

  constructor(width: number, height: number, topInset: number, reducedMotion: boolean) {
    this.width = Math.max(280, width);
    this.height = Math.max(240, height);
    this.topInset = topInset;
    this.reducedMotion = reducedMotion;
    this.palette = readAccordionPalette();
    this.updateMetrics();
    this.buildTree();
  }

  private updateMetrics(): void {
    const narrow = this.width < 520;
    this.gap = narrow ? 5 : 6;
    this.pad = narrow ? 12 : 20;
    this.minLeaf = narrow ? 18 : 26;
  }

  refreshPalette(): void {
    this.palette = readAccordionPalette();
  }

  setLightFocus(px: number, py: number, energyBoost = 0): void {
    this.targetFocusX = Math.max(-0.85, Math.min(0.85, (px / Math.max(1, this.width)) * 2 - 1));
    this.targetFocusY = Math.max(-0.85, Math.min(0.85, (py / Math.max(1, this.height)) * 2 - 1));
    if (energyBoost > 0) {
      this.opticalEnergy = Math.min(1, this.opticalEnergy + energyBoost);
    }
  }

  advanceWorld(): void {
    if (this.worldShiftCooldown > 0) return;
    this.prevWorldIndex = this.worldIndex;
    this.worldIndex = (this.worldIndex + 1) % ACCORDION_WORLD_COUNT;
    this.worldBlend = this.reducedMotion ? 1 : 0;
    this.worldShiftCooldown = 0.55;
    this.opticalEnergy = Math.min(1, this.opticalEnergy + 0.65);
    this.onWorldShift?.(this.worldIndex);
  }

  resize(width: number, height: number, topInset: number): void {
    const wasPortrait = this.height > this.width * 1.08;
    this.width = Math.max(280, width);
    this.height = Math.max(240, height);
    this.topInset = topInset;
    this.updateMetrics();

    const isPortrait = this.height > this.width * 1.08;
    if (wasPortrait !== isPortrait && !this.modified) {
      this.buildTree();
    } else {
      this.layout();
    }
  }

  reset(): void {
    if (!this.modified) {
      this.blueprintIndex = (this.blueprintIndex + 1) % DESKTOP_BLUEPRINTS.length;
      this.prevWorldIndex = this.worldIndex;
      this.worldIndex = (this.worldIndex + 1) % ACCORDION_WORLD_COUNT;
      this.worldBlend = this.reducedMotion ? 1 : 0;
    }
    this.worldShiftCooldown = 0;
    this.refreshPalette();
    this.buildTree();
  }

  private buildTree(): void {
    this.nextId = 1;
    this.leaves = [];
    this.splits = [];
    this.modified = false;

    const base = DESKTOP_BLUEPRINTS[this.blueprintIndex];
    const isPortrait = this.height > this.width * 1.08;
    const spec = isPortrait ? transposeBlueprint(base) : base;

    const instantiate = (bp: Blueprint): AccordionNode => {
      if ('tone' in bp) {
        const leaf: LeafNode = {
          kind: 'leaf',
          id: this.nextId++,
          toneIndex: bp.tone,
          pleatAxis: bp.pleat,
          pleatCount: 6,
          restSpan: 120,
          name: TONE_NAMES[bp.tone % TONE_NAMES.length],
          bounds: { x: 0, y: 0, w: 0, h: 0 },
          press: 1,
          pressVel: 0,
          glow: 0,
        };
        this.leaves.push(leaf);
        return leaf;
      }

      const left = instantiate(bp.a);
      const right = instantiate(bp.b);
      const split: SplitNode = {
        kind: 'split',
        id: this.nextId++,
        axis: bp.axis,
        ratio: bp.ratio,
        restRatio: bp.ratio,
        homeRatio: bp.ratio,
        velocity: 0,
        minRatio: 0.1,
        maxRatio: 0.9,
        heldCount: 0,
        left,
        right,
        bounds: { x: 0, y: 0, w: 0, h: 0 },
        seamPos: 0,
      };
      this.splits.push(split);
      return split;
    };

    this.root = instantiate(spec);
    this.layout();

    // Lock each panel's initial concertina fold count (3-7 sculptural folds) so stretching unfolds them
    const idealPitch = this.width < 520 ? 38 : 68;
    for (const leaf of this.leaves) {
      const span = leaf.pleatAxis === 'x' ? leaf.bounds.w : leaf.bounds.h;
      leaf.restSpan = Math.max(24, span);
      leaf.pleatCount = Math.max(3, Math.min(7, Math.round(span / idealPitch)));
    }
  }

  private minSpanFor(node: AccordionNode, axis: 'x' | 'y'): number {
    if (node.kind === 'leaf') {
      return this.minLeaf;
    }
    const leftMin = this.minSpanFor(node.left, axis);
    const rightMin = this.minSpanFor(node.right, axis);
    if (node.axis === axis) {
      return leftMin + this.gap + rightMin;
    }
    return Math.max(leftMin, rightMin);
  }

  layout(): void {
    const stageRect: Rect = {
      x: this.pad,
      y: this.topInset + 4,
      w: Math.max(120, this.width - this.pad * 2),
      h: Math.max(120, this.height - this.topInset - this.pad - 4),
    };

    const assign = (node: AccordionNode, rect: Rect): void => {
      node.bounds.x = rect.x;
      node.bounds.y = rect.y;
      node.bounds.w = rect.w;
      node.bounds.h = rect.h;

      if (node.kind === 'leaf') {
        return;
      }

      const span = node.axis === 'x' ? rect.w : rect.h;
      const avail = Math.max(2, span - this.gap);
      const minLeft = this.minSpanFor(node.left, node.axis);
      const minRight = this.minSpanFor(node.right, node.axis);

      node.minRatio = Math.min(0.46, minLeft / avail);
      node.maxRatio = Math.max(0.54, 1 - minRight / avail);
      node.ratio = Math.max(node.minRatio, Math.min(node.maxRatio, node.ratio));
      node.restRatio = Math.max(node.minRatio, Math.min(node.maxRatio, node.restRatio));

      const firstSpan = avail * node.ratio;
      const secondSpan = Math.max(1, avail - firstSpan);

      if (node.axis === 'x') {
        node.seamPos = rect.x + firstSpan + this.gap * 0.5;
        assign(node.left, { x: rect.x, y: rect.y, w: firstSpan, h: rect.h });
        assign(node.right, {
          x: rect.x + firstSpan + this.gap,
          y: rect.y,
          w: secondSpan,
          h: rect.h,
        });
      } else {
        node.seamPos = rect.y + firstSpan + this.gap * 0.5;
        assign(node.left, { x: rect.x, y: rect.y, w: rect.w, h: firstSpan });
        assign(node.right, {
          x: rect.x,
          y: rect.y + firstSpan + this.gap,
          w: rect.w,
          h: secondSpan,
        });
      }
    };

    assign(this.root, stageRect);
  }

  findSeamsNear(px: number, py: number, hitRadius: number): SeamHit {
    let bestX: SplitNode | null = null;
    let bestDistX = hitRadius;
    let bestY: SplitNode | null = null;
    let bestDistY = hitRadius;

    for (const s of this.splits) {
      const b = s.bounds;
      if (
        px < b.x - hitRadius ||
        px > b.x + b.w + hitRadius ||
        py < b.y - hitRadius ||
        py > b.y + b.h + hitRadius
      ) {
        continue;
      }

      if (s.axis === 'x') {
        const d = Math.abs(px - s.seamPos);
        if (d <= bestDistX) {
          bestDistX = d;
          bestX = s;
        }
      } else {
        const d = Math.abs(py - s.seamPos);
        if (d <= bestDistY) {
          bestDistY = d;
          bestY = s;
        }
      }
    }

    return { splitX: bestX, splitY: bestY };
  }

  findLeafAt(px: number, py: number): LeafNode | null {
    for (const leaf of this.leaves) {
      const b = leaf.bounds;
      if (px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) {
        return leaf;
      }
    }
    return null;
  }

  findAncestorsOf(target: AccordionNode): Array<{ split: SplitNode; side: 'left' | 'right' }> {
    const chain: Array<{ split: SplitNode; side: 'left' | 'right' }> = [];

    const visit = (node: AccordionNode): boolean => {
      if (node === target) {
        return true;
      }
      if (node.kind === 'leaf') {
        return false;
      }
      if (visit(node.left)) {
        chain.push({ split: node, side: 'left' });
        return true;
      }
      if (visit(node.right)) {
        chain.push({ split: node, side: 'right' });
        return true;
      }
      return false;
    };

    visit(this.root);
    return chain;
  }

  /** Unfurls a tapped block across all its ancestor splits, or relaxes back if already wide open */
  toggleFocusLeaf(leaf: LeafNode): boolean {
    const chain = this.findAncestorsOf(leaf);
    if (chain.length === 0) {
      return false;
    }

    this.modified = true;

    let alreadyExpanded = true;
    for (const { split, side } of chain) {
      const want = side === 'left' ? 0.67 : 0.33;
      const clampedWant = Math.max(split.minRatio, Math.min(split.maxRatio, want));
      if (side === 'left' && split.restRatio < clampedWant - 0.06) {
        alreadyExpanded = false;
      } else if (side === 'right' && split.restRatio > clampedWant + 0.06) {
        alreadyExpanded = false;
      }
    }

    for (let i = 0; i < chain.length; i++) {
      const { split, side } = chain[i];
      if (alreadyExpanded) {
        const target = Math.max(split.minRatio, Math.min(split.maxRatio, split.homeRatio));
        if (this.reducedMotion) {
          split.ratio = target;
          split.restRatio = target;
          split.velocity = 0;
        } else {
          split.velocity += (target - split.ratio) * 4.5;
          split.restRatio = target;
        }
      } else {
        const strength = i === 0 ? 0.72 : 0.65;
        const rawTarget = side === 'left' ? strength : 1 - strength;
        const target = Math.max(split.minRatio, Math.min(split.maxRatio, rawTarget));
        if (this.reducedMotion) {
          split.ratio = target;
          split.restRatio = target;
          split.velocity = 0;
        } else {
          split.velocity += (target - split.ratio) * 5.2;
          split.restRatio = target;
        }
      }
    }

    if (!this.reducedMotion) {
      leaf.press = 0.96;
      leaf.pressVel = 0.8;
    }
    leaf.glow = 1;
    this.layout();
    return !alreadyExpanded;
  }

  /** Shoves splits directly from dragging across a block's face (accordion wave + 1:1 sculpt) */
  shoveAt(px: number, py: number, dx: number, dy: number, vx: number, vy: number): void {
    const leaf = this.findLeafAt(px, py);
    if (!leaf) return;

    leaf.glow = Math.max(leaf.glow, 0.72);
    this.modified = true;
    const chain = this.findAncestorsOf(leaf);

    let handledX = false;
    let handledY = false;

    for (const { split } of chain) {
      if (split.axis === 'x' && !handledX) {
        const span = Math.max(40, split.bounds.w - this.gap);
        const delta = dx / span;
        split.ratio = Math.max(split.minRatio, Math.min(split.maxRatio, split.ratio + delta * 0.92));
        split.restRatio = split.ratio;
        if (!this.reducedMotion) {
          split.velocity = (vx / span) * 0.55;
          this.propagateChildRipple(split, split.velocity);
        }
        handledX = true;
      } else if (split.axis === 'y' && !handledY) {
        const span = Math.max(40, split.bounds.h - this.gap);
        const delta = dy / span;
        split.ratio = Math.max(split.minRatio, Math.min(split.maxRatio, split.ratio + delta * 0.92));
        split.restRatio = split.ratio;
        if (!this.reducedMotion) {
          split.velocity = (vy / span) * 0.55;
          this.propagateChildRipple(split, split.velocity);
        }
        handledY = true;
      }
    }

    this.layout();
  }

  propagateChildRipple(parent: SplitNode, parentVel: number, depth = 0): void {
    if (this.reducedMotion || depth > 1) return;
    const factor = depth === 0 ? 0.3 : 0.16;
    for (const child of [parent.left, parent.right]) {
      if (child.kind === 'split' && child.heldCount === 0) {
        if (child.axis === parent.axis) {
          child.velocity -= parentVel * factor;
        }
        this.propagateChildRipple(child, -parentVel * factor, depth + 1);
      }
    }
  }

  isAwake(): boolean {
    if (this.worldBlend < 0.999) {
      return true;
    }
    for (const s of this.splits) {
      if (
        s.heldCount > 0 ||
        Math.abs(s.velocity) > 0.002 ||
        Math.abs(s.restRatio - s.ratio) > 0.0008
      ) {
        return true;
      }
    }
    for (const l of this.leaves) {
      if (
        Math.abs(l.press - 1) > 0.001 ||
        Math.abs(l.pressVel) > 0.002 ||
        l.glow > 0.005
      ) {
        return true;
      }
    }
    return false;
  }

  step(rawDt: number): void {
    const dt = Math.min(0.032, Math.max(0.002, rawDt));

    if (!this.reducedMotion) {
      this.elapsed += dt;
      this.opticalEnergy = Math.max(0, this.opticalEnergy - dt * 0.85);
      // Gently relax focus toward center when idle so the optical wall breathes organically
      const relax = 1 - Math.exp(-dt * 0.55);
      this.targetFocusX += (0 - this.targetFocusX) * relax;
      this.targetFocusY += (0 - this.targetFocusY) * relax;
      const follow = 1 - Math.exp(-dt * 4.2);
      this.focusX += (this.targetFocusX - this.focusX) * follow;
      this.focusY += (this.targetFocusY - this.focusY) * follow;
    }

    if (this.worldShiftCooldown > 0) {
      this.worldShiftCooldown = Math.max(0, this.worldShiftCooldown - dt);
    }
    if (this.worldBlend < 1) {
      this.worldBlend = this.reducedMotion ? 1 : Math.min(1, this.worldBlend + dt / 0.56);
    }

    for (const s of this.splits) {
      if (s.heldCount > 0) {
        continue;
      }

      if (this.reducedMotion) {
        s.ratio = s.restRatio;
        s.velocity = 0;
        continue;
      }

      // Underdamped harmonic spring for tactile accordion pleat bounce
      const stiffness = 156;
      const damping = 12.0;
      const acc = (s.restRatio - s.ratio) * stiffness - s.velocity * damping;
      s.velocity += acc * dt;
      s.ratio += s.velocity * dt;

      if (s.ratio < s.minRatio) {
        const hitSpeed = Math.abs(s.velocity);
        s.ratio = s.minRatio;
        s.velocity = hitSpeed * 0.38;
        if (hitSpeed > 1.35) {
          this.advanceWorld();
        }
      } else if (s.ratio > s.maxRatio) {
        const hitSpeed = Math.abs(s.velocity);
        s.ratio = s.maxRatio;
        s.velocity = -hitSpeed * 0.38;
        if (hitSpeed > 1.35) {
          this.advanceWorld();
        }
      }

      if (Math.abs(s.velocity) < 0.0015 && Math.abs(s.restRatio - s.ratio) < 0.0006) {
        s.ratio = s.restRatio;
        s.velocity = 0;
      }
    }

    for (const leaf of this.leaves) {
      if (this.reducedMotion) {
        leaf.press = 1;
        leaf.pressVel = 0;
        leaf.glow = 0;
      } else {
        const acc = (1 - leaf.press) * 220 - leaf.pressVel * 19;
        leaf.pressVel += acc * dt;
        leaf.press += leaf.pressVel * dt;
        if (Math.abs(leaf.press - 1) < 0.0008 && Math.abs(leaf.pressVel) < 0.002) {
          leaf.press = 1;
          leaf.pressVel = 0;
        }
        if (leaf.glow > 0) {
          leaf.glow = Math.max(0, leaf.glow - dt * 2.1);
        }
      }
    }

    this.layout();
  }
}
