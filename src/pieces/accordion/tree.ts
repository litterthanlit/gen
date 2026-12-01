export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AccordionPalette {
  ground: string;
  tones: string[];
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
  name: string;
  bounds: Rect;
  press: number;
  pressVel: number;
}

export type AccordionNode = SplitNode | LeafNode;

export interface SeamHit {
  splitX: SplitNode | null;
  splitY: SplitNode | null;
}

const TONE_NAMES = [
  'obsidian',
  'umber',
  'vermilion',
  'amber',
  'cobalt',
  'jade',
  'bone',
] as const;

export function readAccordionPalette(): AccordionPalette {
  const s = getComputedStyle(document.documentElement);
  const token = (name: string) => s.getPropertyValue(name).trim();
  return {
    ground: token('--accordion-ground'),
    tones: [
      token('--accordion-obsidian'),
      token('--accordion-umber'),
      token('--accordion-vermilion'),
      token('--accordion-amber'),
      token('--accordion-cobalt'),
      token('--accordion-jade'),
      token('--accordion-bone'),
    ],
  };
}

type Blueprint =
  | { tone: number }
  | { axis: 'x' | 'y'; ratio: number; a: Blueprint; b: Blueprint };

const DESKTOP_BLUEPRINTS: readonly Blueprint[] = [
  // Composition 1: Commanding vermilion & bone slabs balanced against tight multi-scale chips
  {
    axis: 'y',
    ratio: 0.56,
    a: {
      axis: 'x',
      ratio: 0.62,
      a: {
        axis: 'x',
        ratio: 0.27,
        a: {
          axis: 'y',
          ratio: 0.68,
          a: { tone: 0 },
          b: {
            axis: 'x',
            ratio: 0.42,
            a: { tone: 3 },
            b: { tone: 1 },
          },
        },
        b: {
          axis: 'y',
          ratio: 0.78,
          a: { tone: 2 },
          b: {
            axis: 'x',
            ratio: 0.66,
            a: { tone: 1 },
            b: { tone: 6 },
          },
        },
      },
      b: {
        axis: 'y',
        ratio: 0.36,
        a: {
          axis: 'x',
          ratio: 0.34,
          a: { tone: 6 },
          b: { tone: 0 },
        },
        b: {
          axis: 'x',
          ratio: 0.72,
          a: { tone: 1 },
          b: {
            axis: 'y',
            ratio: 0.46,
            a: { tone: 4 },
            b: { tone: 0 },
          },
        },
      },
    },
    b: {
      axis: 'x',
      ratio: 0.41,
      a: {
        axis: 'x',
        ratio: 0.58,
        a: {
          axis: 'y',
          ratio: 0.62,
          a: { tone: 5 },
          b: { tone: 0 },
        },
        b: {
          axis: 'y',
          ratio: 0.38,
          a: {
            axis: 'x',
            ratio: 0.48,
            a: { tone: 3 },
            b: { tone: 0 },
          },
          b: { tone: 1 },
        },
      },
      b: {
        axis: 'x',
        ratio: 0.74,
        a: {
          axis: 'y',
          ratio: 0.72,
          a: { tone: 0 },
          b: {
            axis: 'x',
            ratio: 0.28,
            a: { tone: 2 },
            b: { tone: 1 },
          },
        },
        b: {
          axis: 'y',
          ratio: 0.54,
          a: { tone: 4 },
          b: { tone: 5 },
        },
      },
    },
  },
  // Composition 2: Tall architectural columns flanking stepped horizontal beams
  {
    axis: 'x',
    ratio: 0.34,
    a: {
      axis: 'y',
      ratio: 0.28,
      a: {
        axis: 'x',
        ratio: 0.64,
        a: { tone: 0 },
        b: { tone: 3 },
      },
      b: {
        axis: 'y',
        ratio: 0.68,
        a: { tone: 4 },
        b: {
          axis: 'x',
          ratio: 0.38,
          a: { tone: 6 },
          b: { tone: 1 },
        },
      },
    },
    b: {
      axis: 'y',
      ratio: 0.62,
      a: {
        axis: 'x',
        ratio: 0.72,
        a: { tone: 0 },
        b: {
          axis: 'y',
          ratio: 0.42,
          a: { tone: 2 },
          b: {
            axis: 'x',
            ratio: 0.5,
            a: { tone: 1 },
            b: { tone: 5 },
          },
        },
      },
      b: {
        axis: 'x',
        ratio: 0.46,
        a: {
          axis: 'y',
          ratio: 0.44,
          a: { tone: 1 },
          b: { tone: 2 },
        },
        b: {
          axis: 'x',
          ratio: 0.68,
          a: { tone: 6 },
          b: {
            axis: 'y',
            ratio: 0.52,
            a: { tone: 3 },
            b: { tone: 0 },
          },
        },
      },
    },
  },
];

function transposeBlueprint(bp: Blueprint): Blueprint {
  if ('tone' in bp) {
    return bp;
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

  private nextId = 1;
  private blueprintIndex = 0;
  private autoCooldown = 0.9;
  private autoStep = 0;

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
    }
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
          name: TONE_NAMES[bp.tone % TONE_NAMES.length],
          bounds: { x: 0, y: 0, w: 0, h: 0 },
          press: 1,
          pressVel: 0,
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
    this.layout();
    return !alreadyExpanded;
  }

  /** Shoves splits directly from dragging across a block's face (accordion wave + 1:1 sculpt) */
  shoveAt(px: number, py: number, dx: number, dy: number, vx: number, vy: number): void {
    const leaf = this.findLeafAt(px, py);
    if (!leaf) return;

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

  propagateChildRipple(parent: SplitNode, parentVel: number): void {
    if (this.reducedMotion) return;
    for (const child of [parent.left, parent.right]) {
      if (child.kind === 'split' && child.axis === parent.axis && child.heldCount === 0) {
        child.velocity -= parentVel * 0.28;
      }
    }
  }

  cancelAutoForHand(): void {
    this.autoCooldown = 1.6;
    // Catch current positions cleanly so any grabbed or untouched split stops fighting the hand
    for (const s of this.splits) {
      if (s.heldCount > 0) {
        s.restRatio = s.ratio;
        s.velocity = 0;
      }
    }
  }

  stepAutoPlay(dt: number): void {
    if (this.reducedMotion || this.leaves.length === 0 || this.splits.length === 0) {
      return;
    }

    this.autoCooldown -= dt;
    if (this.autoCooldown > 0) {
      return;
    }

    this.autoStep++;

    if (this.autoStep % 5 === 0) {
      // Gently rebalance splits toward home rhythm so the wall never stays cramped
      for (const s of this.splits) {
        if (s.heldCount === 0) {
          const target = Math.max(s.minRatio, Math.min(s.maxRatio, s.homeRatio));
          s.velocity += (target - s.ratio) * 3.8;
          s.restRatio = target;
        }
      }
      this.autoCooldown = 2.1;
      return;
    }

    if (this.autoStep % 2 === 1) {
      // Unfurl a pigment or bone block so chambers breathe across scales
      const accents = this.leaves.filter((l) => l.toneIndex >= 2);
      const pool = accents.length > 0 ? accents : this.leaves;
      const pick = pool[(this.autoStep * 3) % pool.length];
      if (pick) {
        this.toggleFocusLeaf(pick);
        this.autoCooldown = 1.75;
        return;
      }
    }

    // Glide a structural split seam with coupled child pleat ripple
    const majorSplits = this.splits.slice(-Math.min(6, this.splits.length));
    const split = majorSplits[(this.autoStep * 5) % majorSplits.length];
    if (split && split.heldCount === 0) {
      const swing = (this.autoStep % 4 < 2 ? 1 : -1) * 0.18;
      const next = Math.max(
        split.minRatio + 0.04,
        Math.min(split.maxRatio - 0.04, split.homeRatio + swing),
      );
      const vel = (next - split.ratio) * 4.6;
      split.restRatio = next;
      split.velocity += vel;
      this.propagateChildRipple(split, vel);
      this.modified = true;
    }
    this.autoCooldown = 1.55;
  }

  isAwake(): boolean {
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
      if (Math.abs(l.press - 1) > 0.001 || Math.abs(l.pressVel) > 0.002) {
        return true;
      }
    }
    return false;
  }

  step(rawDt: number): void {
    const dt = Math.min(0.032, Math.max(0.002, rawDt));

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
      const stiffness = 152;
      const damping = 12.4;
      const acc = (s.restRatio - s.ratio) * stiffness - s.velocity * damping;
      s.velocity += acc * dt;
      s.ratio += s.velocity * dt;

      if (s.ratio < s.minRatio) {
        s.ratio = s.minRatio;
        s.velocity = Math.abs(s.velocity) * 0.35;
      } else if (s.ratio > s.maxRatio) {
        s.ratio = s.maxRatio;
        s.velocity = -Math.abs(s.velocity) * 0.35;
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
      } else {
        const acc = (1 - leaf.press) * 220 - leaf.pressVel * 19;
        leaf.pressVel += acc * dt;
        leaf.press += leaf.pressVel * dt;
        if (Math.abs(leaf.press - 1) < 0.0008 && Math.abs(leaf.pressVel) < 0.002) {
          leaf.press = 1;
          leaf.pressVel = 0;
        }
      }
    }

    this.layout();
  }
}
