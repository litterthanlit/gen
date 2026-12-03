/**
 * Calm, world-matched Web Audio harp & bowed-glass acoustics for Strata.
 * Each horizon ribbon maps to a harmonic note in the active colour world's scale,
 * with gentle stereo panning across the horizontal strum position and a velvet
 * low-passed room delay bus. Zero external assets; muted under prefers-reduced-motion.
 */

interface StrataVoice {
  scale: readonly number[];
  shiftChord: readonly number[];
  warmthHz: number;
}

const STRATA_VOICES: readonly StrataVoice[] = [
  // 0 · Solstice Horizon — warm F Lydian harp
  {
    scale: [130.81, 146.83, 174.61, 196.0, 220.0, 261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33],
    shiftChord: [130.81, 196.0, 261.63, 329.63],
    warmthHz: 1900,
  },
  // 1 · Alpine Mist — crystalline D Dorian glass-harp
  {
    scale: [146.83, 164.81, 196.0, 220.0, 261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25],
    shiftChord: [146.83, 220.0, 293.66, 392.0],
    warmthHz: 2250,
  },
  // 2 · Dusk Veil — lush Eb major 9th harmonics
  {
    scale: [116.54, 130.81, 155.56, 174.61, 196.0, 233.08, 261.63, 311.13, 349.23, 392.0, 466.16, 523.25],
    shiftChord: [155.56, 233.08, 311.13, 392.0],
    warmthHz: 1750,
  },
  // 3 · Cedar & Sky — warm G pentatonic plucked harp
  {
    scale: [146.83, 164.81, 196.0, 220.0, 246.94, 293.66, 329.63, 392.0, 440.0, 493.88, 587.33, 659.25],
    shiftChord: [196.0, 293.66, 392.0, 493.88],
    warmthHz: 1850,
  },
  // 4 · Klein Aperture — deep A minor 11th resonance
  {
    scale: [110.0, 130.81, 146.83, 164.81, 196.0, 220.0, 261.63, 293.66, 329.63, 392.0, 440.0, 523.25],
    shiftChord: [110.0, 164.81, 220.0, 329.63],
    warmthHz: 2050,
  },
];

export class StrataSound {
  muted = false;

  private ctx: AudioContext | null = null;
  private inputBus: GainNode | null = null;
  private lastPluckAt = 0;
  private lastShiftAt = 0;
  private recentEnergy = 0;
  private lastEnergyAt = 0;

  unlock(): void {
    if (this.muted || typeof window === 'undefined') return;
    const ctx = this.ensureContext();
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {
        // Autoplay restriction before user gesture
      });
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

      const masterLp = ctx.createBiquadFilter();
      masterLp.type = 'lowpass';
      masterLp.frequency.value = 2100;
      masterLp.Q.value = 0.5;

      const masterGain = ctx.createGain();
      masterGain.gain.value = 0.3;

      const input = ctx.createGain();
      input.gain.value = 1;
      input.connect(masterLp);
      masterLp.connect(masterGain);

      // Soft atmospheric room tail
      const delayA = ctx.createDelay(0.8);
      delayA.delayTime.value = 0.175;
      const delayB = ctx.createDelay(0.8);
      delayB.delayTime.value = 0.285;

      const damp = ctx.createBiquadFilter();
      damp.type = 'lowpass';
      damp.frequency.value = 1350;

      const wet = ctx.createGain();
      wet.gain.value = 0.3;
      const fb = ctx.createGain();
      fb.gain.value = 0.28;

      input.connect(delayA);
      delayA.connect(damp);
      damp.connect(wet);
      wet.connect(masterGain);

      damp.connect(delayB);
      delayB.connect(fb);
      fb.connect(delayA);
      delayB.connect(wet);

      masterGain.connect(ctx.destination);

      this.ctx = ctx;
      this.inputBus = input;
      return ctx;
    } catch {
      return null;
    }
  }

  playPluck(bandNorm: number, normX: number, strength: number, worldIndex: number): void {
    if (this.muted) return;
    const nowMs = performance.now();
    if (nowMs - this.lastPluckAt < 26) return;
    this.lastPluckAt = nowMs;

    const ctx = this.ensureContext();
    if (!ctx || !this.inputBus) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    // Soft density governor so fast sweeping strums stay luminous and unclipped
    const elapsedSec = Math.max(0, (nowMs - this.lastEnergyAt) / 1000);
    this.recentEnergy = Math.max(0, this.recentEnergy * Math.exp(-elapsedSec * 2.8)) + strength;
    this.lastEnergyAt = nowMs;
    const densityAtten = 1 / (1 + Math.max(0, this.recentEnergy - 1.4) * 0.45);

    const voice = STRATA_VOICES[((worldIndex % STRATA_VOICES.length) + STRATA_VOICES.length) % STRATA_VOICES.length];
    const clampedNorm = Math.max(0, Math.min(1, bandNorm));
    const idx = Math.round(clampedNorm * (voice.scale.length - 1));
    const freq = voice.scale[idx];

    const now = ctx.currentTime;
    const peak = Math.min(0.24, (0.075 + strength * 0.13) * densityAtten);
    const decay = 0.95 + (1 - clampedNorm) * 0.85;

    // Warm fundamental + gentle octave harmonic
    const osc1 = ctx.createOscillator();
    osc1.type = 'triangle';
    osc1.frequency.setValueAtTime(freq, now);

    const osc2 = ctx.createOscillator();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(freq * 2, now);

    const harmonicGain = ctx.createGain();
    harmonicGain.gain.setValueAtTime(0.18 + strength * 0.14, now);
    harmonicGain.gain.exponentialRampToValueAtTime(0.001, now + decay * 0.52);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(voice.warmthHz * (0.7 + strength * 0.55), now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(320, freq * 2.1), now + decay);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peak, now + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0001, now + decay);

    osc1.connect(filter);
    osc2.connect(harmonicGain);
    harmonicGain.connect(filter);
    filter.connect(env);

    if (typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime((Math.max(0, Math.min(1, normX)) - 0.5) * 1.1, now);
      env.connect(panner);
      panner.connect(this.inputBus);
    } else {
      env.connect(this.inputBus);
    }

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + decay + 0.05);
    osc2.stop(now + decay + 0.05);
  }

  playWorldShift(worldIndex: number): void {
    if (this.muted) return;
    const nowMs = performance.now();
    if (nowMs - this.lastShiftAt < 650) return;
    this.lastShiftAt = nowMs;

    const ctx = this.ensureContext();
    if (!ctx || !this.inputBus) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    const voice = STRATA_VOICES[((worldIndex % STRATA_VOICES.length) + STRATA_VOICES.length) % STRATA_VOICES.length];
    const now = ctx.currentTime;

    voice.shiftChord.forEach((freq, i) => {
      const start = now + i * 0.075;
      const dur = 1.65;

      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, start);
      env.gain.linearRampToValueAtTime(0.055, start + 0.14);
      env.gain.exponentialRampToValueAtTime(0.0001, start + dur);

      osc.connect(env);
      env.connect(this.inputBus!);
      osc.start(start);
      osc.stop(start + dur + 0.06);
    });
  }

  destroy(): void {
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
      this.inputBus = null;
    }
  }
}
