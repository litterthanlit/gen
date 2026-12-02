/**
 * World-matched ambient Web Audio synthesizer for Cleave.
 * Each visual light world carries its own musical scale and tactile instrument timbre
 * (warm felt synth, crystalline glacier glass, or organic wooden marimba) routed through
 * a soft low-passed room delay bus. Zero audio assets or UI chrome.
 */

type TimbreKind = 'felt' | 'glass' | 'wood';

interface WorldVoice {
  timbre: TimbreKind;
  /** Frequency table (low monolith -> bright small tile) */
  scale: readonly number[];
  /** Warm 3-note ambient chord strummed when a wall hit shifts into this world */
  chord: readonly [number, number, number];
}

// 8 musical worlds matching the 8 curated light moods in tokens.css
const WORLD_VOICES: readonly WorldVoice[] = [
  // 0 · Liquid Prism — warm Lydian felt synth (Fmaj9)
  {
    timbre: 'felt',
    scale: [174.61, 196.0, 220.0, 261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 659.25],
    chord: [174.61, 261.63, 329.63],
  },
  // 1 · Aurora Portal — dreamy synth bell-felt (Ebmaj9)
  {
    timbre: 'felt',
    scale: [155.56, 174.61, 196.0, 233.08, 261.63, 311.13, 349.23, 392.0, 466.16, 587.33],
    chord: [155.56, 233.08, 349.23],
  },
  // 2 · Glacier Glass — cool crystalline glass harmonica (D Dorian / pentatonic)
  {
    timbre: 'glass',
    scale: [196.0, 220.0, 261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 783.99],
    chord: [220.0, 329.63, 493.88],
  },
  // 3 · KLEUR Spectrum — luminous chromatic felt pluck (Cmaj9)
  {
    timbre: 'felt',
    scale: [164.81, 196.0, 220.0, 246.94, 293.66, 329.63, 392.0, 493.88, 587.33, 659.25],
    chord: [196.0, 293.66, 392.0],
  },
  // 4 · Klein Void — deep resonant glass chimes (Bb Lydian)
  {
    timbre: 'glass',
    scale: [146.83, 174.61, 220.0, 233.08, 293.66, 349.23, 440.0, 523.25, 587.33, 698.46],
    chord: [146.83, 220.0, 349.23],
  },
  // 5 · Meadow Drift — earthy wooden marimba / kalimba (G major pentatonic)
  {
    timbre: 'wood',
    scale: [196.0, 220.0, 246.94, 293.66, 329.63, 392.0, 440.0, 493.88, 587.33, 659.25],
    chord: [196.0, 293.66, 369.99],
  },
  // 6 · Golden Ridge — warm acoustic wooden tones (D major pentatonic)
  {
    timbre: 'wood',
    scale: [146.83, 164.81, 185.0, 220.0, 246.94, 293.66, 329.63, 369.99, 440.0, 587.33],
    chord: [146.83, 220.0, 277.18],
  },
  // 7 · Turrell Ganzfeld — luminous pure glass-felt resonance (A major 9)
  {
    timbre: 'glass',
    scale: [164.81, 185.0, 220.0, 246.94, 277.18, 329.63, 440.0, 493.88, 554.37, 659.25],
    chord: [220.0, 329.63, 493.88],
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

        // Warm master low-pass to keep all harmonics silky and non-fatiguing
        const masterLp = ctx.createBiquadFilter();
        masterLp.type = 'lowpass';
        masterLp.frequency.value = 3400;
        masterLp.Q.value = 0.5;

        const masterGain = ctx.createGain();
        masterGain.gain.value = 0.9;

        masterLp.connect(masterGain);
        masterGain.connect(ctx.destination);

        // Dry path
        const dry = ctx.createGain();
        dry.gain.value = 0.85;
        dry.connect(masterLp);
        this.dryBus = dry;

        // Gentle dual-tap ambient room shimmer (145ms + 225ms damped feedback)
        const wetSend = ctx.createGain();
        wetSend.gain.value = 0.34;
        this.wetSend = wetSend;

        const d1 = ctx.createDelay(0.5);
        d1.delayTime.value = 0.145;
        const d2 = ctx.createDelay(0.5);
        d2.delayTime.value = 0.225;

        const dampLp = ctx.createBiquadFilter();
        dampLp.type = 'lowpass';
        dampLp.frequency.value = 1650;

        const fb1 = ctx.createGain();
        fb1.gain.value = 0.22;
        const fb2 = ctx.createGain();
        fb2.gain.value = 0.18;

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

  /** Whisper-soft tactile pickup pulse when lifting a slab */
  playGrab(area: number, moodIndex: number): void {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (now - this.lastGrabAt < 0.08) return;
    this.lastGrabAt = now;

    const voice = this.getVoice(moodIndex);
    const hz = areaToScaleHz(area, voice.scale) * 0.5;

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(hz * 0.92, now);
    osc.frequency.exponentialRampToValueAtTime(hz, now + 0.035);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.024, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);

    osc.connect(gain);
    this.connectVoice(gain, 0.2);
    osc.start(now);
    osc.stop(now + 0.11);
  }

  /** World-matched tactile tap when two slabs collide */
  playBlockTap(area: number, impactSpeed: number, moodIndex: number): void {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (now - this.lastTapAt < 0.034) return;
    this.lastTapAt = now;

    const voice = this.getVoice(moodIndex);
    const intensity = Math.max(0.08, Math.min(1, (impactSpeed - 110) / 1000));
    const baseHz = areaToScaleHz(area, voice.scale) * (0.994 + Math.random() * 0.012);
    const peak = 0.02 + intensity * 0.082;

    if (voice.timbre === 'wood') {
      // Organic warm marimba / kalimba resonance + crisp short mallet harmonic
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(baseHz * 1.06, now);
      osc.frequency.exponentialRampToValueAtTime(baseHz, now + 0.014);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(peak, now + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14 + (1 - Math.min(1, baseHz / 700)) * 0.09);

      osc.connect(gain);
      this.connectVoice(gain, 0.35);
      osc.start(now);
      osc.stop(now + 0.25);

      // Short wooden 4th-harmonic mallet click
      const click = this.ctx.createOscillator();
      const cGain = this.ctx.createGain();
      click.type = 'sine';
      click.frequency.setValueAtTime(baseHz * 3.98, now);
      cGain.gain.setValueAtTime(0.0001, now);
      cGain.gain.linearRampToValueAtTime(peak * 0.26, now + 0.002);
      cGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.018);

      click.connect(cGain);
      this.connectVoice(cGain, 0.1);
      click.start(now);
      click.stop(now + 0.024);
    } else if (voice.timbre === 'glass') {
      // Crystalline glass harmonica / water-bell overtones
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(baseHz, now);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(peak * 0.9, now + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);

      osc.connect(gain);
      this.connectVoice(gain, 0.72);
      osc.start(now);
      osc.stop(now + 0.3);

      const shimmer = this.ctx.createOscillator();
      const sGain = this.ctx.createGain();
      shimmer.type = 'sine';
      shimmer.frequency.setValueAtTime(baseHz * 2.0, now);
      sGain.gain.setValueAtTime(0.0001, now);
      sGain.gain.linearRampToValueAtTime(peak * 0.22 * intensity, now + 0.004);
      sGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);

      shimmer.connect(sGain);
      this.connectVoice(sGain, 0.8);
      shimmer.start(now);
      shimmer.stop(now + 0.15);
    } else {
      // Warm felt synth pluck (subtle chorus detune between two soft oscillators)
      const detunes = [-0.0025, 0.0025];
      for (const det of detunes) {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = det < 0 ? 'triangle' : 'sine';
        osc.frequency.setValueAtTime(baseHz * (1 + det), now);

        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(peak * 0.52, now + 0.007);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);

        osc.connect(gain);
        this.connectVoice(gain, 0.58);
        osc.start(now);
        osc.stop(now + 0.26);
      }
    }
  }

  /** Lush 3-note strummed ambient chord matched to the newly entered visual mood */
  playWallWave(moodIndex: number, impactSpeed: number): void {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (now - this.lastWallAt < 0.14) return;
    this.lastWallAt = now;

    const voice = this.getVoice(moodIndex);
    const intensity = Math.max(0.28, Math.min(1, impactSpeed / 950));
    const basePeak = 0.026 + intensity * 0.044;

    const chord = voice.chord;
    const waveType: OscillatorType =
      voice.timbre === 'wood' ? 'triangle' : voice.timbre === 'glass' ? 'sine' : 'triangle';
    const decay = voice.timbre === 'wood' ? 0.36 : voice.timbre === 'glass' ? 0.62 : 0.54;
    const wet = voice.timbre === 'wood' ? 0.45 : 0.85;

    for (let i = 0; i < chord.length; i++) {
      const t0 = now + i * 0.032;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = i === 2 ? 'sine' : waveType;
      osc.frequency.setValueAtTime(chord[i], t0);

      const notePeak = basePeak * (i === 0 ? 0.9 : i === 1 ? 0.62 : 0.46);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(notePeak, t0 + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + decay);

      osc.connect(gain);
      this.connectVoice(gain, wet);
      osc.start(t0);
      osc.stop(t0 + decay + 0.04);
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
