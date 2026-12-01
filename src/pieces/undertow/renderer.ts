import { linearChannelToByte } from './palette.ts';
import { FILAMENT_COUNT, type UndertowPhysics } from './physics.ts';
import {
  COMPOSITE_FRAG,
  DECAY_FRAG,
  FILAMENT_FRAG,
  FILAMENT_VERT,
  FULLSCREEN_VERT,
} from './shaders.ts';

export interface UndertowRenderer {
  readonly isSoftware: boolean;
  resize(width: number, height: number, dpr: number): void;
  clearExposure(physics: UndertowPhysics): void;
  accumulateStep(physics: UndertowPhysics, dt: number, filamentLimit?: number): void;
  present(physics: UndertowPhysics): void;
  destroy(): void;
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error('Failed to allocate shader.');
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'Unknown shader error';
    gl.deleteShader(shader);
    throw new Error(log);
  }
  return shader;
}

function createProgram(
  gl: WebGL2RenderingContext,
  vertSource: string,
  fragSource: string,
): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSource);
  const prog = gl.createProgram();
  if (!prog) {
    throw new Error('Failed to allocate program.');
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) ?? 'Unknown link error';
    gl.deleteProgram(prog);
    throw new Error(log);
  }
  return prog;
}

export class WebGL2UndertowRendererImpl implements UndertowRenderer {
  readonly isSoftware: boolean;
  private readonly gl: WebGL2RenderingContext;
  private readonly decayProg: WebGLProgram;
  private readonly filamentProg: WebGLProgram;
  private readonly compositeProg: WebGLProgram;

  private readonly emptyVao: WebGLVertexArrayObject;
  private readonly filamentVao: WebGLVertexArrayObject;
  private readonly instanceBuffer: WebGLBuffer;

  private texA: WebGLTexture | null = null;
  private texB: WebGLTexture | null = null;
  private fboA: WebGLFramebuffer | null = null;
  private fboB: WebGLFramebuffer | null = null;

  private pixelWidth = 1;
  private pixelHeight = 1;
  private dpr = 1;
  private useFloatFbo = false;
  private frameCounter = 0;

  private readonly eddyUniformData = new Float32Array(8 * 4);
  private readonly pulseUniformData = new Float32Array(8 * 2);

  // Cached uniform locations
  private readonly uDecayPrev: WebGLUniformLocation | null;
  private readonly uDecayFactor: WebGLUniformLocation | null;
  private readonly uDecayDither: WebGLUniformLocation | null;
  private readonly uDecayFrame: WebGLUniformLocation | null;

  private readonly uFilRes: WebGLUniformLocation | null;
  private readonly uFilRadScale: WebGLUniformLocation | null;

  private readonly uCompAccum: WebGLUniformLocation | null;
  private readonly uCompRes: WebGLUniformLocation | null;
  private readonly uCompDpr: WebGLUniformLocation | null;
  private readonly uCompInvRadScale: WebGLUniformLocation | null;
  private readonly uCompGround: WebGLUniformLocation | null;
  private readonly uCompWarmCore: WebGLUniformLocation | null;
  private readonly uCompWarmLight: WebGLUniformLocation | null;
  private readonly uCompCoolCore: WebGLUniformLocation | null;
  private readonly uCompCoolLight: WebGLUniformLocation | null;
  private readonly uCompEddyCount: WebGLUniformLocation | null;
  private readonly uCompEddies: WebGLUniformLocation | null;
  private readonly uCompPulses: WebGLUniformLocation | null;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererName = dbg
      ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) ?? '')
      : String(gl.getParameter(gl.RENDERER) ?? '');
    this.isSoftware = /swiftshader|llvmpipe|software|basic render/i.test(rendererName);

    gl.getExtension('EXT_color_buffer_float');
    gl.getExtension('EXT_color_buffer_half_float');

    this.decayProg = createProgram(gl, FULLSCREEN_VERT, DECAY_FRAG);
    this.filamentProg = createProgram(gl, FILAMENT_VERT, FILAMENT_FRAG);
    this.compositeProg = createProgram(gl, FULLSCREEN_VERT, COMPOSITE_FRAG);

    const emptyVao = gl.createVertexArray();
    const filamentVao = gl.createVertexArray();
    const instanceBuffer = gl.createBuffer();
    if (!emptyVao || !filamentVao || !instanceBuffer) {
      throw new Error('Failed to allocate WebGL2 buffers.');
    }
    this.emptyVao = emptyVao;
    this.filamentVao = filamentVao;
    this.instanceBuffer = instanceBuffer;

    gl.bindVertexArray(this.filamentVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, FILAMENT_COUNT * 8 * 4, gl.DYNAMIC_DRAW);

    const stride = 8 * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, stride, 0);
    gl.vertexAttribDivisor(0, 1);

    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 4 * 4);
    gl.vertexAttribDivisor(1, 1);

    gl.bindVertexArray(null);

    this.uDecayPrev = gl.getUniformLocation(this.decayProg, 'u_prev');
    this.uDecayFactor = gl.getUniformLocation(this.decayProg, 'u_decay');
    this.uDecayDither = gl.getUniformLocation(this.decayProg, 'u_dither');
    this.uDecayFrame = gl.getUniformLocation(this.decayProg, 'u_frame');

    this.uFilRes = gl.getUniformLocation(this.filamentProg, 'u_resolution');
    this.uFilRadScale = gl.getUniformLocation(this.filamentProg, 'u_radianceScale');

    this.uCompAccum = gl.getUniformLocation(this.compositeProg, 'u_accum');
    this.uCompRes = gl.getUniformLocation(this.compositeProg, 'u_resolution');
    this.uCompDpr = gl.getUniformLocation(this.compositeProg, 'u_dpr');
    this.uCompInvRadScale = gl.getUniformLocation(this.compositeProg, 'u_invRadianceScale');
    this.uCompGround = gl.getUniformLocation(this.compositeProg, 'u_ground');
    this.uCompWarmCore = gl.getUniformLocation(this.compositeProg, 'u_warmCore');
    this.uCompWarmLight = gl.getUniformLocation(this.compositeProg, 'u_warmLight');
    this.uCompCoolCore = gl.getUniformLocation(this.compositeProg, 'u_coolCore');
    this.uCompCoolLight = gl.getUniformLocation(this.compositeProg, 'u_coolLight');
    this.uCompEddyCount = gl.getUniformLocation(this.compositeProg, 'u_eddyCount');
    this.uCompEddies = gl.getUniformLocation(this.compositeProg, 'u_eddies');
    this.uCompPulses = gl.getUniformLocation(this.compositeProg, 'u_pulses');

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
  }

  private allocateTargets(w: number, h: number): void {
    const gl = this.gl;
    this.releaseTargets();

    const tryCreatePair = (useFloat: boolean): boolean => {
      const internalFormat = useFloat ? gl.RGBA16F : gl.RGBA8;
      const type = useFloat ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;

      const makeTarget = (): [WebGLTexture, WebGLFramebuffer] | null => {
        const tex = gl.createTexture();
        const fbo = gl.createFramebuffer();
        if (!tex || !fbo) {
          return null;
        }
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, w, h, 0, gl.RGBA, type, null);

        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        if (status !== gl.FRAMEBUFFER_COMPLETE) {
          gl.deleteFramebuffer(fbo);
          gl.deleteTexture(tex);
          return null;
        }
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        return [tex, fbo];
      };

      const a = makeTarget();
      const b = makeTarget();
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      if (!a || !b) {
        if (a) {
          gl.deleteFramebuffer(a[1]);
          gl.deleteTexture(a[0]);
        }
        if (b) {
          gl.deleteFramebuffer(b[1]);
          gl.deleteTexture(b[0]);
        }
        return false;
      }

      this.texA = a[0];
      this.fboA = a[1];
      this.texB = b[0];
      this.fboB = b[1];
      this.useFloatFbo = useFloat;
      return true;
    };

    if (!tryCreatePair(true)) {
      if (!tryCreatePair(false)) {
        throw new Error('Failed to create accumulation framebuffers.');
      }
    }
  }

  private releaseTargets(): void {
    const gl = this.gl;
    if (this.fboA) gl.deleteFramebuffer(this.fboA);
    if (this.fboB) gl.deleteFramebuffer(this.fboB);
    if (this.texA) gl.deleteTexture(this.texA);
    if (this.texB) gl.deleteTexture(this.texB);
    this.fboA = null;
    this.fboB = null;
    this.texA = null;
    this.texB = null;
  }

  resize(width: number, height: number, dpr: number): void {
    this.dpr = Math.max(1, Math.min(2.5, dpr));
    const pw = Math.max(1, Math.round(width * this.dpr));
    const ph = Math.max(1, Math.round(height * this.dpr));
    if (pw === this.pixelWidth && ph === this.pixelHeight && this.fboA && this.fboB) {
      return;
    }
    this.pixelWidth = pw;
    this.pixelHeight = ph;
    this.gl.canvas.width = pw;
    this.gl.canvas.height = ph;
    this.allocateTargets(pw, ph);
  }

  clearExposure(): void {
    const gl = this.gl;
    for (const fbo of [this.fboA, this.fboB]) {
      if (fbo) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.viewport(0, 0, this.pixelWidth, this.pixelHeight);
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  accumulateStep(physics: UndertowPhysics, dt: number, filamentLimit?: number): void {
    const gl = this.gl;
    if (!this.fboA || !this.fboB || !this.texA || !this.texB) {
      return;
    }

    const drawCount = Math.min(
      FILAMENT_COUNT,
      Math.max(512, filamentLimit ?? (this.isSoftware ? 3400 : FILAMENT_COUNT)),
    );
    const densityComp = FILAMENT_COUNT / drawCount;

    this.frameCounter = (this.frameCounter + 1) % 4096;
    const tau = 1.42;
    const decay = Math.exp(-Math.min(0.05, Math.max(0.001, dt)) / tau);
    const radianceScale = (this.useFloatFbo ? 1.0 : 0.125) * densityComp;

    // 1. Exponential darkroom decay: texA -> fboB
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboB);
    gl.viewport(0, 0, this.pixelWidth, this.pixelHeight);
    gl.disable(gl.BLEND);

    gl.useProgram(this.decayProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texA);
    gl.uniform1i(this.uDecayPrev, 0);
    gl.uniform1f(this.uDecayFactor, decay);
    gl.uniform1f(this.uDecayDither, this.useFloatFbo ? 0.0 : 1.0 / 255.0);
    gl.uniform1f(this.uDecayFrame, this.frameCounter);

    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 2. Additive linear-light silk filament capsules into fboB
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);

    gl.useProgram(this.filamentProg);
    gl.uniform2f(this.uFilRes, this.pixelWidth, this.pixelHeight);
    gl.uniform1f(this.uFilRadScale, radianceScale);

    gl.bindVertexArray(this.filamentVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, physics.instanceData.subarray(0, drawCount * 8));
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, drawCount);

    gl.disable(gl.BLEND);

    // Swap ping-pong targets so texA always holds the latest exposure
    const swapTex = this.texA;
    this.texA = this.texB;
    this.texB = swapTex;

    const swapFbo = this.fboA;
    this.fboA = this.fboB;
    this.fboB = swapFbo;
  }

  present(physics: UndertowPhysics): void {
    const gl = this.gl;
    if (!this.texA) {
      return;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.pixelWidth, this.pixelHeight);
    gl.disable(gl.BLEND);

    gl.useProgram(this.compositeProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texA);
    gl.uniform1i(this.uCompAccum, 0);
    gl.uniform2f(this.uCompRes, this.pixelWidth, this.pixelHeight);
    gl.uniform1f(this.uCompDpr, this.dpr);
    gl.uniform1f(this.uCompInvRadScale, this.useFloatFbo ? 1.0 : 8.0);

    const p = physics.palette;
    gl.uniform3f(this.uCompGround, p.ground[0], p.ground[1], p.ground[2]);
    gl.uniform3f(this.uCompWarmCore, p.warmBright[0], p.warmBright[1], p.warmBright[2]);
    gl.uniform3f(this.uCompWarmLight, p.warmLight[0], p.warmLight[1], p.warmLight[2]);
    gl.uniform3f(this.uCompCoolCore, p.coolBright[0], p.coolBright[1], p.coolBright[2]);
    gl.uniform3f(this.uCompCoolLight, p.coolLight[0], p.coolLight[1], p.coolLight[2]);

    const count = Math.min(8, physics.eddies.length);
    const minDim = Math.min(physics.width, physics.height);
    this.eddyUniformData.fill(0);
    this.pulseUniformData.fill(0);

    for (let i = 0; i < count; i++) {
      const eddy = physics.eddies[i];
      const presence =
        1 +
        (eddy.heldByPointer !== null ? 0.85 : 0) +
        eddy.hover * 0.45 +
        (eddy.focused ? 0.55 : 0);
      this.eddyUniformData[i * 4] = eddy.x * this.dpr;
      this.eddyUniformData[i * 4 + 1] = eddy.y * this.dpr;
      this.eddyUniformData[i * 4 + 2] = eddy.spin;
      this.eddyUniformData[i * 4 + 3] = presence;

      this.pulseUniformData[i * 2] = eddy.pulse;
      this.pulseUniformData[i * 2 + 1] = eddy.pulseAge * minDim * 0.55 * this.dpr;
    }

    gl.uniform1i(this.uCompEddyCount, count);
    gl.uniform4fv(this.uCompEddies, this.eddyUniformData);
    gl.uniform2fv(this.uCompPulses, this.pulseUniformData);

    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  destroy(): void {
    const gl = this.gl;
    this.releaseTargets();
    gl.deleteBuffer(this.instanceBuffer);
    gl.deleteVertexArray(this.filamentVao);
    gl.deleteVertexArray(this.emptyVao);
    gl.deleteProgram(this.decayProg);
    gl.deleteProgram(this.filamentProg);
    gl.deleteProgram(this.compositeProg);
  }
}

class Canvas2DUndertowRenderer implements UndertowRenderer {
  readonly isSoftware = true;
  private readonly ctx: CanvasRenderingContext2D;
  private dpr = 1;

  constructor(ctx: CanvasRenderingContext2D) {
    this.ctx = ctx;
  }

  resize(width: number, height: number, dpr: number): void {
    this.dpr = Math.max(1, Math.min(2, dpr));
    this.ctx.canvas.width = Math.max(1, Math.round(width * this.dpr));
    this.ctx.canvas.height = Math.max(1, Math.round(height * this.dpr));
  }

  clearExposure(physics: UndertowPhysics): void {
    const g = physics.palette.ground;
    this.ctx.globalCompositeOperation = 'source-over';
    this.ctx.fillStyle = `rgb(${linearChannelToByte(g[0])}, ${linearChannelToByte(g[1])}, ${linearChannelToByte(g[2])})`;
    this.ctx.fillRect(0, 0, this.ctx.canvas.width, this.ctx.canvas.height);
  }

  accumulateStep(physics: UndertowPhysics, dt: number): void {
    const ctx = this.ctx;
    const g = physics.palette.ground;
    const alpha = 1 - Math.exp(-dt / 1.1);
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = `rgba(${linearChannelToByte(g[0])}, ${linearChannelToByte(g[1])}, ${linearChannelToByte(g[2])}, ${alpha.toFixed(3)})`;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);

    ctx.globalCompositeOperation = 'lighter';
    const data = physics.instanceData;
    for (let i = 0; i < FILAMENT_COUNT; i += 2) {
      const base = i * 8;
      const r = linearChannelToByte(data[base + 4] * 1.4);
      const gr = linearChannelToByte(data[base + 5] * 1.4);
      const b = linearChannelToByte(data[base + 6] * 1.4);
      ctx.strokeStyle = `rgb(${r}, ${gr}, ${b})`;
      ctx.lineWidth = Math.max(1, data[base + 7] * 1.6);
      ctx.beginPath();
      ctx.moveTo(data[base], data[base + 1]);
      ctx.lineTo(data[base + 2], data[base + 3]);
      ctx.stroke();
    }
  }

  present(physics: UndertowPhysics): void {
    const ctx = this.ctx;
    ctx.globalCompositeOperation = 'lighter';
    for (const eddy of physics.eddies) {
      const light = eddy.spin > 0 ? physics.palette.warmLight : physics.palette.coolLight;
      ctx.fillStyle = `rgb(${linearChannelToByte(light[0])}, ${linearChannelToByte(light[1])}, ${linearChannelToByte(light[2])})`;
      ctx.beginPath();
      ctx.arc(eddy.x * this.dpr, eddy.y * this.dpr, 2.4 * this.dpr, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  destroy(): void {}
}

export function createUndertowRenderer(canvas: HTMLCanvasElement): UndertowRenderer {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    preserveDrawingBuffer: false,
  });

  if (gl) {
    try {
      return new WebGL2UndertowRendererImpl(gl);
    } catch {
      // Fall back cleanly if shader/FBO initialization fails on restricted drivers
    }
  }

  const ctx2d = canvas.getContext('2d');
  if (!ctx2d) {
    throw new Error('Canvas rendering context unavailable.');
  }
  return new Canvas2DUndertowRenderer(ctx2d);
}
