/**
 * Calm, tactile Web Audio acoustics for Fuse.
 * World-matched liquid wood & resonant glass intervals respond to fillet bridge contact,
 * true object merges, tap splits, and spawns. Muted cleanly under prefers-reduced-motion.
 */

interface FuseVoice {
  scale: readonly number[];
  mergePair: readonly [number, number];
}

const FUSE_VOICES: readonly FuseVoice[] = [
  // 0 · Monograph — warm neutral Cmaj9 felt-wood
  {
    scale: [130.81, 146.83, 164.81, 196.0, 220.0, 261.63, 293.66, 329.63, 392.0],
    mergePair: [130.81, 196.0],
  },
  // 1 · Vermilion — bright F Lydian warm pluck
  {
    scale: [174.61, 196.0, 220.0, 246.94, 261.63, 329.63, 349.23, 392.0, 440.0],
    mergePair: [174.61, 261.63],
  },
  // 2 · Klein — deep resonant D Dorian glass
  {
    scale: [146.83, 164.81, 196.0, 220.0, 261.63, 293.66, 329.63, 392.0, 440.0],
    mergePair: [146.83, 220.0],
  },
  // 3 · Ochre — warm G pentatonic marimba
  {
    scale: [146.83, 164.81, 196.0, 220.0, 246.94, 293.66, 329.63, 392.0, 440.0],
    mergePair: [196.0, 293.66],
  },
  // 4 · Pine — serene Eb major 9th felt
  {
    scale: [116.54, 130.81, 155.56, 174.61, 196.0, 233.08, 261.63, 311.13, 349.23],
    mergePair: [155.56, 233.08],
  },
];

export class FuseSound {
  muted = false;

  private ctx: AudioContext | null = null;
  private bus: GainNode | null = null;
  private lastBridgeAt = 0;
  private lastMergeAt = 0;
  private lastSplitAt = 0;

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
      master.gain.value = 0.34;

      const input = ctx.createGain();
      input.gain.value = 1;
      input.connect(lp);
      lp.connect(master);

      const delay = ctx.createDelay(0.6);
      delay.delayTime.value = 0.16;
      const damp = ctx.createBiquadFilter();
      damp.type = 'lowpass';
      damp.frequency.value = 1200;
      const wet = ctx.createGain();
      wet.gain.value = 0.26;
      const fb = ctx.createGain();
      fb.gain.value = 0.22;

      input.connect(delay);
      delay.connect(damp);
      damp.connect(wet);
      wet.connect(master);
      damp.connect(fb);
      fb.connect(delay);

      master.connect(ctx.destination);

      this.ctx = ctx;
      this.bus = input;
      return ctx;
    } catch {
      return null;
    }
  }

  private voiceOf(worldIndex: number): FuseVoice {
    return FUSE_VOICES[((worldIndex % FUSE_VOICES.length) + FUSE_VOICES.length) % FUSE_VOICES.length];
  }

  private connectPanned(node: AudioNode, normX: number): void {
    if (!this.ctx || !this.bus) return;
    if (typeof this.ctx.createStereoPanner === 'function') {
      const pan = this.ctx.createStereoPanner();
      pan.pan.setValueAtTime((Math.max(0, Math.min(1, normX)) - 0.5) * 0.9, this.ctx.currentTime);
      node.connect(pan);
      pan.connect(this.bus);
    } else {
      node.connect(this.bus);
    }
  }

  playBridge(normX: number, worldIndex: number): void {
    if (this.muted) return;
    const nowMs = performance.now();
    if (nowMs - this.lastBridgeAt < 140) return;
    this.lastBridgeAt = nowMs;

    const ctx = this.ensureContext();
    if (!ctx || !this.bus) return;

    const voice = this.voiceOf(worldIndex);
    const freq = voice.scale[3];
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq * 0.92, now);
    osc.frequency.exponentialRampToValueAtTime(freq, now + 0.045);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.045, now + 0.01);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);

    osc.connect(env);
    this.connectPanned(env, normX);
    osc.start(now);
    osc.stop(now + 0.2);
  }

  playMerge(sizeNorm: number, normX: number, worldIndex: number): void {
    if (this.muted) return;
    const nowMs = performance.now();
    if (nowMs - this.lastMergeAt < 90) return;
    this.lastMergeAt = nowMs;

    const ctx = this.ensureContext();
    if (!ctx || !this.bus) return;

    const voice = this.voiceOf(worldIndex);
    const now = ctx.currentTime;
    const pitchScale = 1.15 - Math.max(0, Math.min(1, sizeNorm)) * 0.25;

    voice.mergePair.forEach((baseHz, i) => {
      const start = now + i * 0.045;
      const freq = baseHz * pitchScale;

      const osc = ctx.createOscillator();
      osc.type = i === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq * 0.86, start);
      osc.frequency.exponentialRampToValueAtTime(freq, start + 0.09);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, start);
      env.gain.linearRampToValueAtTime(i === 0 ? 0.14 : 0.1, start + 0.025);
      env.gain.exponentialRampToValueAtTime(0.0001, start + 0.85);

      osc.connect(env);
      this.connectPanned(env, normX);
      osc.start(start);
      osc.stop(start + 0.92);
    });
  }

  playSplit(sizeNorm: number, normX: number, worldIndex: number): void {
    if (this.muted) return;
    const nowMs = performance.now();
    if (nowMs - this.lastSplitAt < 80) return;
    this.lastSplitAt = nowMs;

    const ctx = this.ensureContext();
    if (!ctx || !this.bus) return;

    const voice = this.voiceOf(worldIndex);
    const now = ctx.currentTime;
    const idx = Math.min(voice.scale.length - 2, Math.max(2, Math.round((1 - sizeNorm) * 6)));

    [voice.scale[idx], voice.scale[idx + 1]].forEach((freq, i) => {
      const start = now + i * 0.032;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq * 1.12, start);
      osc.frequency.exponentialRampToValueAtTime(freq, start + 0.04);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, start);
      env.gain.linearRampToValueAtTime(0.095, start + 0.008);
      env.gain.exponentialRampToValueAtTime(0.0001, start + 0.34);

      osc.connect(env);
      this.connectPanned(env, normX);
      osc.start(start);
      osc.stop(start + 0.38);
    });
  }

  playSpawn(normX: number, worldIndex: number): void {
    if (this.muted) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.bus) return;

    const voice = this.voiceOf(worldIndex);
    const freq = voice.scale[5];
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq * 0.82, now);
    osc.frequency.exponentialRampToValueAtTime(freq, now + 0.055);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.08, now + 0.01);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);

    osc.connect(env);
    this.connectPanned(env, normX);
    osc.start(now);
    osc.stop(now + 0.32);
  }

  destroy(): void {
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
      this.bus = null;
    }
  }
}
