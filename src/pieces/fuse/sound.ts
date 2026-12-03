/**
 * Minimalist tactile drafting-block & wood-marimba Web Audio acoustics for Fuse.
 * Crisp, quiet mechanical clicks and warm low-register intervals for lift, drop,
 * merge-weld, cleave-split, transform, and spawn. Muted under prefers-reduced-motion.
 */

const SCALE = [196.0, 220.0, 261.63, 293.66, 329.63, 392.0, 440.0, 523.25];

export class FuseSound {
  muted = false;

  private ctx: AudioContext | null = null;
  private bus: GainNode | null = null;
  private lastTickAt = 0;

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
      lp.frequency.value = 2200;
      lp.Q.value = 0.5;

      const master = ctx.createGain();
      master.gain.value = 0.28;

      const input = ctx.createGain();
      input.gain.value = 1;
      input.connect(lp);
      lp.connect(master);

      const delay = ctx.createDelay(0.4);
      delay.delayTime.value = 0.11;
      const damp = ctx.createBiquadFilter();
      damp.type = 'lowpass';
      damp.frequency.value = 1200;
      const wet = ctx.createGain();
      wet.gain.value = 0.16;

      input.connect(delay);
      delay.connect(damp);
      damp.connect(wet);
      wet.connect(master);

      master.connect(ctx.destination);
      this.ctx = ctx;
      this.bus = input;
      return ctx;
    } catch {
      return null;
    }
  }

  private playTone(
    freq: number,
    duration: number,
    gainPeak: number,
    normX: number,
    type: OscillatorType = 'triangle',
    delaySec = 0,
    pitchSlide = 1,
  ): void {
    if (this.muted) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.bus) return;

    const start = ctx.currentTime + delaySec;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq * pitchSlide, start);
    if (pitchSlide !== 1) {
      osc.frequency.exponentialRampToValueAtTime(freq, start + Math.min(0.055, duration * 0.4));
    }

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(gainPeak, start + 0.006);
    env.gain.exponentialRampToValueAtTime(0.0001, start + duration);

    osc.connect(env);
    if (typeof ctx.createStereoPanner === 'function') {
      const pan = ctx.createStereoPanner();
      pan.pan.setValueAtTime((Math.max(0, Math.min(1, normX)) - 0.5) * 0.85, start);
      env.connect(pan);
      pan.connect(this.bus);
    } else {
      env.connect(this.bus);
    }

    osc.start(start);
    osc.stop(start + duration + 0.03);
  }

  playLift(normX: number): void {
    const now = performance.now();
    if (now - this.lastTickAt < 40) return;
    this.lastTickAt = now;
    this.playTone(329.63, 0.075, 0.075, normX, 'sine', 0, 0.88);
  }

  playDrop(height: number, normX: number): void {
    const idx = Math.min(SCALE.length - 1, Math.max(0, Math.round(height)));
    this.playTone(SCALE[idx], 0.14, 0.11, normX, 'triangle', 0, 1.12);
  }

  playFuse(cellCount: number, normX: number): void {
    const root = SCALE[Math.min(4, Math.max(0, cellCount - 2))];
    this.playTone(root, 0.24, 0.12, normX, 'triangle', 0, 0.92);
    this.playTone(root * 1.5, 0.28, 0.095, normX, 'sine', 0.038, 0.96);
  }

  playSplit(normX: number): void {
    this.playTone(392.0, 0.12, 0.09, normX, 'sine', 0, 1.14);
    this.playTone(523.25, 0.16, 0.075, normX, 'sine', 0.032, 1.06);
  }

  playTransform(normX: number): void {
    this.playTone(440.0, 0.095, 0.085, normX, 'triangle', 0, 0.9);
  }

  playSpawn(normX: number): void {
    this.playTone(293.66, 0.13, 0.09, normX, 'sine', 0, 0.85);
  }

  destroy(): void {
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
      this.bus = null;
    }
  }
}
