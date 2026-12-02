/**
 * Calm, world-matched ambient Web Audio synthesizer for Cleave.
 * Each visual light world carries its own warm low-register scale and soft timbre
 * (warm felt synth, muted glacier glass, or soft wooden marimba) routed through
 * a velvet low-passed room delay bus with density throttling so fast breaks stay serene.
 */

type TimbreKind = 'felt' | 'glass' | 'wood';

interface WorldVoice {
  timbre: TimbreKind;
  /** Warm mid-low frequency table (deep monolith -> gentle small tile) */
  scale: readonly number[];
  /** Unhurried 3-note ambient chord strummed softly when a wall hit shifts into this world */
  chord: readonly [number, number, number];
}

// 8 musical worlds matching the 8 curated light moods in tokens.css
const WORLD_VOICES: readonly WorldVoice[] = [
  // 0 · Liquid Prism — warm Lydian felt synth (Fmaj9)
  {
    timbre: 'felt',
    scale: [130.81, 146.83, 174.61, 196.0, 220.0, 261.63, 293.66, 329.63, 392.0, 440.0],
    chord: [130.81, 196.0, 261.63],
  },
  // 1 · Aurora Portal — dreamy synth bell-felt (Ebmaj9)
  {
    timbre: 'felt',
    scale: [116.54, 130.81, 155.56, 174.61, 196.0, 233.08, 261.63, 311.13, 349.23, 392.0],
    chord: [155.56, 233.08, 311.13],
  },
  // 2 · Glacier Glass — soft muted glass harmonica (D Dorian / pentatonic)
  {
    timbre: 'glass',
    scale: [146.83, 164.81, 196.0, 220.0, 261.63, 293.66, 329.63, 392.0, 440.0, 493.88],
    chord: [146.83, 220.0, 329.63],
  },
  // 3 · KLEUR Spectrum — warm chromatic felt pluck (Cmaj9)
  {
    timbre: 'felt',
    scale: [130.81, 146.83, 164.81, 196.0, 220.0, 246.94, 293.66, 329.63, 392.0, 440.0],
    chord: [130.81, 196.0, 293.66],
  },
  // 4 · Klein Void — deep resonant glass bowls (Bb Lydian)
  {
    timbre: 'glass',
    scale: [116.54, 146.83, 174.61, 196.0, 220.0, 233.08, 293.66, 349.23, 392.0, 440.0],
    chord: [116.54, 174.61, 293.66],
  },
  // 5 · Meadow Drift — earthy soft wooden marimba (G major pentatonic)
  {
    timbre: 'wood',
    scale: [146.83, 164.81, 196.0, 220.0, 246.94, 293.66, 329.63, 392.0, 440.0, 493.88],
    chord: [146.83, 196.0, 293.66],
  },
  // 6 · Golden Ridge — warm acoustic wooden tones (D major pentatonic)
  {
    timbre: 'wood',
    scale: [110.0, 146.83, 164.81, 185.0, 220.0, 246.94, 293.66, 329.63, 369.99, 440.0],
    chord: [146.83, 220.0, 277.18],
  },
  // 7 · Turrell Ganzfeld — serene pure glass-felt resonance (A major 9)
  {
    timbre: 'glass',
    scale: [110.0, 138.59, 164.81, 185.0, 220.0, 246.94, 277.18, 329.63, 369.99, 440.0],
    chord: [164.81, 220.0, 329.63],
  },
];

function areaToScaleHz(area: number, scale: readonly number[]): number {
  const logMin = Math.log(2200);
  const logMax = Math.log(95000);
  const t = 1 - Math.max(0, Math.min(1, (Math.log(Math.max(2200, area)) - logMin) / (logMax - logMin)));
  const idx = Math.round(t * (scale.length - 1));
  return scale[idx];
}

export class CleaveSound {
  private ctx: AudioContext | null = null;
  private dryBus: GainNode | null = null;
  private wetSend: GainNode | null = null;
  private lastTapAt = 0;
  private lastWallAt = 0;
  private lastGrabAt = 0;
  private recentEnergy = 0;
  private lastEnergyAt = 0;
  muted = false;

  unlock(): void {
    if (this.muted || typeof window === 'undefined') return;
    if (!this.ctx) {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      try {
        const ctx = new AudioCtor();
        this.ctx = ctx;

        // Deep warm master low-pass so every note stays pillowy and calm
        const masterLp = ctx.createBiquadFilter();
        masterLp.type = 'lowpass';
        masterLp.frequency.value = 1850;
        masterLp.Q.value = 0.45;

        const masterGain = ctx.createGain();
        masterGain.gain.value = 0.68;

        masterLp.connect(masterGain);
        masterGain.connect(ctx.destination);

        // Dry path
        const dry = ctx.createGain();
        dry.gain.value = 0.78;
        dry.connect(masterLp);
        this.dryBus = dry;

        // Soft, spacious room tail (180ms + 290ms warm damped feedback)
        const wetSend = ctx.createGain();
        wetSend.gain.value = 0.36;
        this.wetSend = wetSend;

        const d1 = ctx.createDelay(0.6);
        d1.delayTime.value = 0.18;
        const d2 = ctx.createDelay(0.6);
        d2.delayTime.value = 0.29;

        const dampLp = ctx.createBiquadFilter();
        dampLp.type = 'lowpass';
        dampLp.frequency.value = 1150;

        const fb1 = ctx.createGain();
        fb1.gain.value = 0.24;
        const fb2 = ctx.createGain();
        fb2.gain.value = 0.2;

        wetSend.connect(d1);
        wetSend.connect(d2);
        d1.connect(dampLp);
        d2.connect(dampLp);
        dampLp.connect(masterLp);

        d1.connect(fb1);
        fb1.connect(d2);
        d2.connect(fb2);
        fb2.connect(d1);
      } catch {
        this.ctx = null;
        return;
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  private getVoice(moodIndex: number): WorldVoice {
    return WORLD_VOICES[Math.abs(moodIndex) % WORLD_VOICES.length];
  }

  private connectVoice(node: AudioNode, wetAmount: number): void {
    if (!this.dryBus || !this.wetSend || !this.ctx) return;
    node.connect(this.dryBus);
    if (wetAmount > 0.01) {
      const send = this.ctx.createGain();
      send.gain.value = wetAmount;
      node.connect(send);
      send.connect(this.wetSend);
    }
  }

  /** Hushed sub-warmth when lifting a slab */
  playGrab(area: number, moodIndex: number): void {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (now - this.lastGrabAt < 0.24) return;
    this.lastGrabAt = now;

    const voice = this.getVoice(moodIndex);
    const hz = areaToScaleHz(area, voice.scale) * 0.5;

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(hz * 0.94, now);
    osc.frequency.exponentialRampToValueAtTime(hz, now + 0.055);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.016, now + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);

    osc.connect(gain);
    this.connectVoice(gain, 0.25);
    osc.start(now);
    osc.stop(now + 0.16);
  }

  /** Calm, spacious tone on meaningful slab collisions (density-throttled so cluster breaks stay unhurried) */
  playBlockTap(area: number, impactSpeed: number, moodIndex: number): void {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    // Ignore gentle settling nudges so blocks never chatter
    if (impactSpeed < 195) return;

    const now = this.ctx.currentTime;
    const dt = Math.max(0, now - this.lastEnergyAt);
    this.recentEnergy = Math.max(0, this.recentEnergy * Math.exp(-dt * 2.2));
    this.lastEnergyAt = now;

    // Adaptive spacing: calm 150ms minimum gap, widening up to 310ms during busy multi-slab breaks
    const minGap = 0.15 + Math.min(0.16, this.recentEnergy * 0.055);
    if (now - this.lastTapAt < minGap) return;
    this.lastTapAt = now;
    this.recentEnergy = Math.min(3.5, this.recentEnergy + 1);

    const voice = this.getVoice(moodIndex);
    const intensity = Math.max(0.12, Math.min(1, (impactSpeed - 195) / 950));
    const baseHz = areaToScaleHz(area, voice.scale) * (0.996 + Math.random() * 0.008);
    const densityDuck = 1 / (1 + this.recentEnergy * 0.18);
    const peak = (0.018 + intensity * 0.052) * densityDuck;

    if (voice.timbre === 'wood') {
      // Soft rounded wooden marimba resonance (pillowy felt mallet attack)
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(baseHz * 1.025, now);
      osc.frequency.exponentialRampToValueAtTime(baseHz, now + 0.022);

      const dur = 0.28 + (1 - Math.min(1, baseHz / 500)) * 0.14;
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(peak, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

      osc.connect(gain);
      this.connectVoice(gain, 0.42);
      osc.start(now);
      osc.stop(now + dur + 0.03);
    } else if (voice.timbre === 'glass') {
      // Warm singing-bowl glass resonance with gentle soft bloom
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(baseHz, now);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(peak * 0.85, now + 0.022);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.52);

      osc.connect(gain);
      this.connectVoice(gain, 0.72);
      osc.start(now);
      osc.stop(now + 0.56);
    } else {
      // Soft felt synth bloom (gently detuned pair, mellow attack)
      const detunes = [-0.0022, 0.0022];
      for (const det of detunes) {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(baseHz * (1 + det), now);

        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(peak * 0.5, now + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.44);

        osc.connect(gain);
        this.connectVoice(gain, 0.62);
        osc.start(now);
        osc.stop(now + 0.48);
      }
    }
  }

  /** Unhurried, warm 3-note ambient swell when a wall hit shifts into a new colour world */
  playWallWave(moodIndex: number, impactSpeed: number): void {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (now - this.lastWallAt < 0.48) return;
    this.lastWallAt = now;

    const voice = this.getVoice(moodIndex);
    const intensity = Math.max(0.25, Math.min(1, impactSpeed / 1000));
    const basePeak = 0.02 + intensity * 0.032;

    const chord = voice.chord;
    const decay = voice.timbre === 'wood' ? 0.62 : 0.96;
    const wet = voice.timbre === 'wood' ? 0.52 : 0.82;

    for (let i = 0; i < chord.length; i++) {
      const t0 = now + i * 0.068;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = i === 0 && voice.timbre === 'felt' ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(chord[i], t0);

      const notePeak = basePeak * (i === 0 ? 0.88 : i === 1 ? 0.6 : 0.44);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(notePeak, t0 + 0.045);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + decay);

      osc.connect(gain);
      this.connectVoice(gain, wet);
      osc.start(t0);
      osc.stop(t0 + decay + 0.06);
    }
  }

  destroy(): void {
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.dryBus = null;
    this.wetSend = null;
  }
}
