import type {
  PieceDefinition,
  PieceMountContext,
  PiecePreviewOptions,
} from '../../gallery/types.ts';
import {
  FUSE_MAX_BODIES,
  FusePhysics,
  evalBodySdf,
  readFusePalette,
  sminPoly,
  type FuseBody,
} from './physics.ts';
import { FuseSound } from './sound.ts';

interface PointerSession {
  pointerId: number;
  body: FuseBody | null;
  offsetX: number;
  offsetY: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  vx: number;
  vy: number;
  travel: number;
  downTime: number;
  lastMoveTime: number;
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
  return { r: 20, g: 18, b: 16 };
}

function mixRgb(a: RgbColor, b: RgbColor, t: number): RgbColor {
  const k = Math.max(0, Math.min(1, t));
  return {
    r: a.r + (b.r - a.r) * k,
    g: a.g + (b.g - a.g) * k,
    b: a.b + (b.b - a.b) * k,
  };
}

function easeInOutQuad(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

// ============================================================================
// Razor-sharp WebGL1 2D SDF smooth-min renderer (analytical 1px AA + micro-grain)
// ============================================================================

const VERT_SRC = `
attribute vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision highp float;

uniform vec2 u_res;
uniform float u_dpr;
uniform vec3 u_ground;
uniform vec3 u_ink;
uniform float u_blend;
uniform int u_count;
// Each body packed into two vec4s:
// u_a[i] = (x, y, rx, ry)
// u_b[i] = (angle, corner, kind, scale)
uniform vec4 u_a[${FUSE_MAX_BODIES}];
uniform vec4 u_b[${FUSE_MAX_BODIES}];

float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / max(0.0001, k);
  return min(a, b) - h * h * k * 0.25;
}

float sdBody(vec2 p, vec4 a, vec4 b) {
  float sc = max(0.25, b.w);
  vec2 d = (p - a.xy) / sc;
  float kind = b.z;

  if (kind < 0.5) {
    return (length(d) - a.z) * sc;
  }

  float c = cos(-b.x);
  float s = sin(-b.x);
  vec2 lp = vec2(d.x * c - d.y * s, d.x * s + d.y * c);

  if (kind < 1.5) {
    float halfSeg = max(0.0, a.z - a.w);
    float cx = clamp(lp.x, -halfSeg, halfSeg);
    return (length(lp - vec2(cx, 0.0)) - a.w) * sc;
  }

  float r = min(b.y, min(a.z, a.w));
  vec2 q = abs(lp) - (a.zw - vec2(r));
  float outD = length(max(q, 0.0));
  float inD = min(max(q.x, q.y), 0.0);
  return (outD + inD - r) * sc;
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  // CSS-pixel coordinate with top-left origin matching pointer & physics coordinates
  vec2 p = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y) / u_dpr;

  float d = 1e5;
  for (int i = 0; i < ${FUSE_MAX_BODIES}; i++) {
    if (i >= u_count) break;
    float di = sdBody(p, u_a[i], u_b[i]);
    d = (i == 0) ? di : smin(d, di, u_blend);
  }

  // Razor-sharp 1-physical-pixel analytical anti-aliasing
  float aa = 0.85 / max(1.0, u_dpr);
  float mask = smoothstep(aa, -aa, d);

  vec3 col = mix(u_ground, u_ink, mask);
  // Subtle ceramic / screenprint paper grain
  float grain = (hash12(gl_FragCoord.xy) - 0.5) * 0.022;
  col = clamp(col + vec3(grain), 0.0, 1.0);

  gl_FragColor = vec4(col, 1.0);
}
`;

interface GlRenderer {
  gl: WebGLRenderingContext;
  uRes: WebGLUniformLocation | null;
  uDpr: WebGLUniformLocation | null;
  uGround: WebGLUniformLocation | null;
  uInk: WebGLUniformLocation | null;
  uBlend: WebGLUniformLocation | null;
  uCount: WebGLUniformLocation | null;
  uA: WebGLUniformLocation | null;
  uB: WebGLUniformLocation | null;
  dataA: Float32Array;
  dataB: Float32Array;
  destroy(): void;
}

function createGlRenderer(canvas: HTMLCanvasElement): GlRenderer | null {
  const gl = canvas.getContext('webgl', {
    antialias: false,
    alpha: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
  });
  if (!gl) return null;

  const compile = (type: number, src: string): WebGLShader | null => {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  };

  const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
  const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
  if (!vs || !fs) return null;

  const prog = gl.createProgram();
  if (!prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }

  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
    gl.STATIC_DRAW,
  );
  const aPos = gl.getAttribLocation(prog, 'a_pos');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  return {
    gl,
    uRes: gl.getUniformLocation(prog, 'u_res'),
    uDpr: gl.getUniformLocation(prog, 'u_dpr'),
    uGround: gl.getUniformLocation(prog, 'u_ground'),
    uInk: gl.getUniformLocation(prog, 'u_ink'),
    uBlend: gl.getUniformLocation(prog, 'u_blend'),
    uCount: gl.getUniformLocation(prog, 'u_count'),
    uA: gl.getUniformLocation(prog, 'u_a'),
    uB: gl.getUniformLocation(prog, 'u_b'),
    dataA: new Float32Array(FUSE_MAX_BODIES * 4),
    dataB: new Float32Array(FUSE_MAX_BODIES * 4),
    destroy() {
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    },
  };
}

// Cached preview offscreen buffer for crisp CPU SDF evaluation on the index preview stage
const PREVIEW_W = 240;
const PREVIEW_H = 150;
let previewCanvas: HTMLCanvasElement | null = null;
let previewCtx: CanvasRenderingContext2D | null = null;
let previewImg: ImageData | null = null;

function ensurePreviewBuffer(): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  img: ImageData;
} | null {
  if (previewCanvas && previewCtx && previewImg) {
    return { canvas: previewCanvas, ctx: previewCtx, img: previewImg };
  }
  const c = document.createElement('canvas');
  c.width = PREVIEW_W;
  c.height = PREVIEW_H;
  const c2d = c.getContext('2d');
  if (!c2d) return null;
  previewCanvas = c;
  previewCtx = c2d;
  previewImg = c2d.createImageData(PREVIEW_W, PREVIEW_H);
  return { canvas: c, ctx: c2d, img: previewImg };
}

function renderSdfToImageData(
  img: ImageData,
  bufW: number,
  bufH: number,
  worldW: number,
  worldH: number,
  bodies: readonly FuseBody[],
  blendR: number,
  ground: RgbColor,
  ink: RgbColor,
): void {
  const data = img.data;
  const scaleX = worldW / bufW;
  const scaleY = worldH / bufH;
  const aa = Math.max(scaleX, scaleY) * 0.9;
  const inv2Aa = 1 / (2 * aa);

  let ptr = 0;
  for (let py = 0; py < bufH; py++) {
    const wy = (py + 0.5) * scaleY;
    for (let px = 0; px < bufW; px++) {
      const wx = (px + 0.5) * scaleX;
      let d = 1e5;
      for (let i = 0; i < bodies.length; i++) {
        const di = evalBodySdf(bodies[i], wx, wy);
        d = i === 0 ? di : sminPoly(d, di, blendR);
      }

      const t = Math.max(0, Math.min(1, (aa - d) * inv2Aa));
      const mask = t * t * (3 - 2 * t);
      data[ptr++] = ground.r + (ink.r - ground.r) * mask;
      data[ptr++] = ground.g + (ink.g - ground.g) * mask;
      data[ptr++] = ground.b + (ink.b - ground.b) * mask;
      data[ptr++] = 255;
    }
  }
}

export const fusePiece: PieceDefinition = {
  id: 'fuse',
  title: 'Fuse',
  year: '2026',
  medium: '2D gooey union',
  hint: 'Drag shapes together to merge · tap to split · tap space to add',
  theme: 'light',

  renderPreview(ctx: CanvasRenderingContext2D, options: PiecePreviewOptions): void {
    const { width, height, hoverX, hoverY, hoverAmount, time } = options;
    const palette = readFusePalette();
    const ground = parseCssColor(palette.ground);
    const ink = parseCssColor(palette.worlds[0]);

    const buf = ensurePreviewBuffer();
    if (!buf) {
      ctx.fillStyle = palette.ground;
      ctx.fillRect(0, 0, width, height);
      return;
    }

    const pullX = (hoverX - 0.5) * PREVIEW_W * 0.16 * hoverAmount;
    const pullY = (hoverY - 0.5) * PREVIEW_H * 0.16 * hoverAmount;
    const breathe = Math.sin(time * 1.4) * 3.5 * hoverAmount;

    const previewBodies: FuseBody[] = [
      {
        id: 1,
        kind: 2,
        x: PREVIEW_W * 0.3 - pullX * 0.35,
        y: PREVIEW_H * 0.44 - pullY * 0.25,
        vx: 0,
        vy: 0,
        angle: 0,
        vAngle: 0,
        rx: 28,
        ry: 24,
        corner: 9,
        pop: 1,
        popVel: 0,
        heldByPointer: null,
        splitCooldown: 0,
      },
      {
        id: 2,
        kind: 0,
        x: PREVIEW_W * 0.56 + pullX * 0.55 + breathe,
        y: PREVIEW_H * 0.38 + pullY * 0.45,
        vx: 0,
        vy: 0,
        angle: 0,
        vAngle: 0,
        rx: 22,
        ry: 22,
        corner: 22,
        pop: 1,
        popVel: 0,
        heldByPointer: null,
        splitCooldown: 0,
      },
      {
        id: 3,
        kind: 1,
        x: PREVIEW_W * 0.68 + pullX * 0.25,
        y: PREVIEW_H * 0.68 - pullY * 0.3,
        vx: 0,
        vy: 0,
        angle: -0.18 + hoverAmount * 0.15,
        vAngle: 0,
        rx: 28,
        ry: 12,
        corner: 12,
        pop: 1,
        popVel: 0,
        heldByPointer: null,
        splitCooldown: 0,
      },
      {
        id: 4,
        kind: 0,
        x: PREVIEW_W * 0.22 + pullX * 0.2,
        y: PREVIEW_H * 0.74 + pullY * 0.3,
        vx: 0,
        vy: 0,
        angle: 0,
        vAngle: 0,
        rx: 13,
        ry: 13,
        corner: 13,
        pop: 1,
        popVel: 0,
        heldByPointer: null,
        splitCooldown: 0,
      },
      {
        id: 5,
        kind: 0,
        x: PREVIEW_W * 0.78 - pullX * 0.4,
        y: PREVIEW_H * 0.26 + pullY * 0.35,
        vx: 0,
        vy: 0,
        angle: 0,
        vAngle: 0,
        rx: 12,
        ry: 12,
        corner: 12,
        pop: 1,
        popVel: 0,
        heldByPointer: null,
        splitCooldown: 0,
      },
    ];

    renderSdfToImageData(
      buf.img,
      PREVIEW_W,
      PREVIEW_H,
      PREVIEW_W,
      PREVIEW_H,
      previewBodies,
      16,
      ground,
      ink,
    );
    buf.ctx.putImageData(buf.img, 0, 0);

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(buf.canvas, 0, 0, width, height);
  },

  mount(context: PieceMountContext) {
    const { stage, getTopInset, announce, prefersReducedMotion } = context;

    const canvas = document.createElement('canvas');
    canvas.className = 'stage-canvas';
    canvas.id = 'fuse-canvas';
    canvas.setAttribute('aria-label', 'Fuse interactive 2D object merging canvas');

    const anchorLayer = document.createElement('div');
    anchorLayer.className = 'anchor-layer';

    stage.append(canvas, anchorLayer);

    const glRenderer = createGlRenderer(canvas);
    const fallbackCtx = glRenderer ? null : canvas.getContext('2d');
    if (!glRenderer && !fallbackCtx) {
      throw new Error('Canvas rendering context unavailable.');
    }

    // Fallback offscreen buffer when WebGL is unavailable
    const fbCanvas = !glRenderer ? document.createElement('canvas') : null;
    const fbCtx = fbCanvas ? fbCanvas.getContext('2d') : null;
    let fbImg: ImageData | null = null;

    const getBounds = () => stage.getBoundingClientRect();
    const getDpr = () => Math.min(2, Math.max(1, window.devicePixelRatio || 1));

    const initRect = getBounds();
    const initW = Math.max(320, initRect.width || window.innerWidth);
    const initH = Math.max(240, initRect.height || window.innerHeight);

    const physics = new FusePhysics(initW, initH, getTopInset(), prefersReducedMotion());
    const sound = new FuseSound();
    sound.muted = prefersReducedMotion();
    physics.audioHooks = {
      onBridge: (normX, worldIdx) => sound.playBridge(normX, worldIdx),
      onMerge: (sizeNorm, normX, worldIdx) => sound.playMerge(sizeNorm, normX, worldIdx),
      onSplit: (sizeNorm, normX, worldIdx) => sound.playSplit(sizeNorm, normX, worldIdx),
      onSpawn: (normX, worldIdx) => sound.playSpawn(normX, worldIdx),
    };

    let groundRgb = parseCssColor(physics.palette.ground);
    let worldRgbs = physics.palette.worlds.map(parseCssColor);

    function syncPaletteRgb(): void {
      groundRgb = parseCssColor(physics.palette.ground);
      worldRgbs = physics.palette.worlds.map(parseCssColor);
    }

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
      if (glRenderer) {
        glRenderer.gl.viewport(0, 0, canvas.width, canvas.height);
      } else if (fbCanvas && fbCtx) {
        const bw = Math.max(160, Math.min(360, Math.round(w * 0.42)));
        const bh = Math.max(120, Math.min(280, Math.round(h * 0.42)));
        fbCanvas.width = bw;
        fbCanvas.height = bh;
        fbImg = fbCtx.createImageData(bw, bh);
      }
    }

    function draw(): void {
      if (worldRgbs.length === 0) return;

      const prevInk = worldRgbs[physics.prevWorldIndex % worldRgbs.length];
      const nextInk = worldRgbs[physics.worldIndex % worldRgbs.length];
      const inkRgb = mixRgb(prevInk, nextInk, easeInOutQuad(physics.worldBlend));
      const blendR = physics.getBlendRadius();

      if (glRenderer) {
        const { gl, dataA, dataB } = glRenderer;
        const count = Math.min(FUSE_MAX_BODIES, physics.bodies.length);
        for (let i = 0; i < count; i++) {
          const b = physics.bodies[i];
          const o = i * 4;
          dataA[o] = b.x;
          dataA[o + 1] = b.y;
          dataA[o + 2] = b.rx;
          dataA[o + 3] = b.ry;
          dataB[o] = b.angle;
          dataB[o + 1] = b.corner;
          dataB[o + 2] = b.kind;
          dataB[o + 3] = b.pop;
        }

        gl.uniform2f(glRenderer.uRes, canvas.width, canvas.height);
        gl.uniform1f(glRenderer.uDpr, dpr);
        gl.uniform3f(glRenderer.uGround, groundRgb.r / 255, groundRgb.g / 255, groundRgb.b / 255);
        gl.uniform3f(glRenderer.uInk, inkRgb.r / 255, inkRgb.g / 255, inkRgb.b / 255);
        gl.uniform1f(glRenderer.uBlend, blendR);
        gl.uniform1i(glRenderer.uCount, count);
        gl.uniform4fv(glRenderer.uA, dataA);
        gl.uniform4fv(glRenderer.uB, dataB);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        return;
      }

      if (fallbackCtx && fbCanvas && fbCtx && fbImg) {
        renderSdfToImageData(
          fbImg,
          fbCanvas.width,
          fbCanvas.height,
          physics.width,
          physics.height,
          physics.bodies,
          blendR,
          groundRgb,
          inkRgb,
        );
        fbCtx.putImageData(fbImg, 0, 0);
        fallbackCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        fallbackCtx.imageSmoothingEnabled = true;
        fallbackCtx.imageSmoothingQuality = 'high';
        fallbackCtx.drawImage(fbCanvas, 0, 0, physics.width, physics.height);
      }
    }

    function syncHandles(): void {
      const activeIds = new Set<number>();
      const ordered = [...physics.bodies].sort((a, b) =>
        Math.abs(a.y - b.y) > 28 ? a.y - b.y : a.x - b.x,
      );

      for (let i = 0; i < ordered.length; i++) {
        const b = ordered[i];
        activeIds.add(b.id);

        let btn = handleButtons.get(b.id);
        if (!btn) {
          btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'anchor-handle';
          btn.dataset.bodyId = String(b.id);

          btn.addEventListener('keydown', (event: KeyboardEvent) => {
            sound.unlock();
            const target = physics.bodies.find((item) => item.id === b.id);
            if (!target) return;

            if (event.key === 'Enter' || event.code === 'Space') {
              event.preventDefault();
              const split = physics.splitBody(target, target.x, target.y);
              if (split) announce('Split shape');
              draw();
              syncHandles();
              ensureRunning();
              return;
            }

            const step = event.shiftKey ? 82 : 42;
            let moved = false;
            if (event.key === 'ArrowLeft') {
              target.vx -= step * 11;
              moved = true;
            } else if (event.key === 'ArrowRight') {
              target.vx += step * 11;
              moved = true;
            } else if (event.key === 'ArrowUp') {
              target.vy -= step * 11;
              moved = true;
            } else if (event.key === 'ArrowDown') {
              target.vy += step * 11;
              moved = true;
            }

            if (moved) {
              event.preventDefault();
              physics.modified = true;
              physics.wake(2.2);
              ensureRunning();
            }
          });

          handleButtons.set(b.id, btn);
          anchorLayer.appendChild(btn);
        }

        if (!anchorLayer.contains(document.activeElement)) {
          anchorLayer.appendChild(btn);
        }

        const kindName = b.kind === 0 ? 'Circle' : b.kind === 1 ? 'Capsule' : 'Block';
        const label = `${kindName} ${i + 1} of ${ordered.length}`;
        if (btn.getAttribute('aria-label') !== label) {
          btn.setAttribute('aria-label', label);
        }
        const bw = Math.max(24, Math.round(b.rx * 2));
        const bh = Math.max(24, Math.round(b.ry * 2));
        btn.style.width = `${bw}px`;
        btn.style.height = `${bh}px`;
        btn.style.transform = `translate3d(${Math.round(b.x - bw * 0.5)}px, ${Math.round(b.y - bh * 0.5)}px, 0)`;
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
      physics.reducedMotion = reduced;
      sound.muted = reduced;

      const remapped = physics.step(dt);
      if (remapped.size > 0) {
        for (const s of sessions.values()) {
          if (s.body && remapped.has(s.body.id)) {
            const nextBody = remapped.get(s.body.id)!;
            s.body = nextBody;
            s.offsetX = nextBody.x - s.lastX;
            s.offsetY = nextBody.y - s.lastY;
          }
        }
      }

      draw();
      syncHandles();

      if (physics.isAwake() || sessions.size > 0) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        running = false;
      }
    }

    function updateCursor(clientX?: number, clientY?: number): void {
      for (const s of sessions.values()) {
        if (s.body) {
          canvas.dataset.cursor = 'grabbing';
          return;
        }
      }
      if (clientX !== undefined && clientY !== undefined) {
        const bounds = getBounds();
        const hit = physics.findBodyAt(clientX - bounds.left, clientY - bounds.top, 6);
        if (hit) {
          canvas.dataset.cursor = 'grab';
          return;
        }
      }
      delete canvas.dataset.cursor;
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

      const hit = physics.findBodyAt(px, py, event.pointerType === 'touch' ? 12 : 6);
      const session: PointerSession = {
        pointerId: event.pointerId,
        body: null,
        offsetX: 0,
        offsetY: 0,
        startX: px,
        startY: py,
        lastX: px,
        lastY: py,
        vx: 0,
        vy: 0,
        travel: 0,
        downTime: now,
        lastMoveTime: now,
      };

      if (hit && hit.heldByPointer === null) {
        physics.grabBody(hit, event.pointerId);
        session.body = hit;
        session.offsetX = hit.x - px;
        session.offsetY = hit.y - py;
      }

      sessions.set(event.pointerId, session);
      updateCursor(event.clientX, event.clientY);
      ensureRunning();
    }

    function onPointerMove(event: PointerEvent): void {
      const bounds = getBounds();
      const px = event.clientX - bounds.left;
      const py = event.clientY - bounds.top;

      const session = sessions.get(event.pointerId);
      if (!session) {
        updateCursor(event.clientX, event.clientY);
        return;
      }

      const now = performance.now();
      const dtSec = Math.max(0.004, (now - session.lastMoveTime) / 1000);
      const dx = px - session.lastX;
      const dy = py - session.lastY;
      session.travel += Math.hypot(dx, dy);

      session.vx = session.vx * 0.35 + (dx / dtSec) * 0.65;
      session.vy = session.vy * 0.35 + (dy / dtSec) * 0.65;

      if (session.body) {
        physics.dragBody(
          session.body,
          px + session.offsetX,
          py + session.offsetY,
          session.vx,
          session.vy,
        );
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
      const idleMs = now - session.lastMoveTime;

      if (session.body) {
        const body = session.body;
        if (isTap) {
          body.heldByPointer = null;
          physics.splitBody(body, session.startX, session.startY);
        } else if (cancelled || idleMs > 110) {
          physics.releaseBody(body, 0, 0);
        } else {
          physics.releaseBody(body, session.vx * 0.92, session.vy * 0.92);
        }
      } else if (isTap) {
        physics.spawnAt(session.startX, session.startY);
      }

      draw();
      syncHandles();
      ensureRunning();
      updateCursor(event.clientX, event.clientY);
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
      physics.resize(w, h, getTopInset());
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
        physics.reducedMotion = prefersReducedMotion();
        sound.muted = physics.reducedMotion;
        physics.reset();
        syncPaletteRgb();
        draw();
        syncHandles();
        ensureRunning();
      },

      onThemeChange() {
        physics.refreshPalette();
        syncPaletteRgb();
        draw();
      },

      destroy() {
        window.cancelAnimationFrame(rafId);
        resizeObserver.disconnect();
        glRenderer?.destroy();
        sound.destroy();
        canvas.remove();
        anchorLayer.remove();
      },
    };
  },
};
