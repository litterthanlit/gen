/**
 * Serene, tactile wooden-marimba & drafting-block Web Audio acoustics for Fuse.
 * Soft Japanese pentatonic intervals respond to brushing the elastic floor,
 * stacking modernist volumes, extruding multi-tile wings, crowning columns,
 * and carving tiles. Muted cleanly under prefers-reduced-motion.
 */

// Calm D major pentatonic spread across two warm octaves
const SCALE = [
  146.83, 164.81, 185.0, 220.0, 246.94,
  293.66, 329.63, 369.99, 440.0, 493.88, 587.33,
];

export class FuseSound {
  muted = false;

  private ctx: AudioContext | null = null;
  private bus: GainNode | null = null;
  private lastRippleAt = 0;

  unlock(): void {
    if (this.muted || typeof window === 'undefined') return;
    const ctx = this.ensureContext();
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.muted || typeof window === 'undefined') return null;
    if (this.ctx) return this.ctx;

    const AudioCtor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return null;

    try {
      const ctx = new AudioCtor();

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 1950;
      lp.Q.value = 0.5;

      const master = ctx.createGain();
      master.gain.value = 0.3;

      const input = ctx.createGain();
      input.gain.value = 1;
      input.connect(lp);
      lp.connect(master);

      // Gentle drafting-room wood tail
      const delayA = ctx.createDelay(0.5);
      delayA.delayTime.value = 0.14;
      const damp = ctx.createBiquadFilter();
      damp.type = 'lowpass';
      damp.frequency.value = 1150;
      const wet = ctx.createGain();
      wet.gain.value = 0.22;
      const fb = ctx.createGain();
      fb.gain.value = 0.18;

      input.connect(delayA);
      delayA.connect(damp);
      damp.connect(wet);
      wet.connect(master);
      damp.connect(fb);
      fb.connect(delayA);

      master.connect(ctx.destination);

      this.ctx = ctx;
      this.bus = input;
      return ctx;
    } catch {
      return null;
    }
  }

  private tone(
    freq: number,
    dur: number,
    peak: number,
    normX: number,
    type: OscillatorType = 'triangle',
    delaySec = 0,
    slide = 1,
  ): void {
    if (this.muted) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.bus) return;

    const start = ctx.currentTime + delaySec;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq * slide, start);
    if (slide !== 1) {
      osc.frequency.exponentialRampToValueAtTime(freq, start + Math.min(0.05, dur * 0.35));
    }

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(peak, start + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0001, start + dur);

    osc.connect(env);
    if (typeof ctx.createStereoPanner === 'function') {
      const pan = ctx.createStereoPanner();
      pan.pan.setValueAtTime((Math.max(0, Math.min(1, normX)) - 0.5) * 0.9, start);
      env.connect(pan);
      pan.connect(this.bus);
    } else {
      env.connect(this.bus);
    }

    osc.start(start);
    osc.stop(start + dur + 0.04);
  }

  playRipple(normX: number, normY: number): void {
    const now = performance.now();
    if (now - this.lastRippleAt < 95) return;
    this.lastRippleAt = now;
    const idx = Math.min(
      SCALE.length - 1,
      Math.max(0, Math.round(((normX + (1 - normY)) * 0.5) * (SCALE.length - 1))),
    );
    this.tone(SCALE[idx], 0.14, 0.032, normX, 'sine', 0, 0.96);
  }

  playBuild(level: number, normX: number): void {
    const idx = Math.min(SCALE.length - 1, Math.max(0, level * 2));
    this.tone(SCALE[idx], 0.24, 0.11, normX, 'triangle', 0, 1.08);
    this.tone(SCALE[Math.min(SCALE.length - 1, idx + 2)], 0.28, 0.045, normX, 'sine', 0.025, 1);
  }

  playExtrude(tileCount: number, normX: number): void {
    const notes = Math.min(4, Math.max(2, Math.ceil(tileCount * 0.6)));
    for (let i = 0; i < notes; i++) {
      const idx = Math.min(SCALE.length - 1, 2 + i * 2);
      this.tone(SCALE[idx], 0.36, 0.085, normX, 'triangle', i * 0.042, 0.94);
    }
  }

  playCrown(normX: number): void {
    this.tone(SCALE[6], 0.32, 0.095, normX, 'sine', 0, 0.92);
    this.tone(SCALE[9], 0.42, 0.075, normX, 'sine', 0.045, 0.98);
  }

  playCarve(normX: number): void {
    this.tone(SCALE[4], 0.16, 0.075, normX, 'triangle', 0, 1.14);
    this.tone(SCALE[1], 0.2, 0.06, normX, 'sine', 0.03, 1.05);
  }

  destroy(): void {
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
      this.bus = null;
    }
  }
}
