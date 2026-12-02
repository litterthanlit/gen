/**
 * Synthesized material acoustics for Cleave (matte stone, warm wood, and ceramic tiles).
 * Lazy-initialized on the first user gesture; zero audio assets or chrome.
 */

// Warm pentatonic frequencies (D major pentatonic across 3 octaves) for pleasing collision chords
const PENTATONIC_HZ = [
  146.83, 164.81, 185.0, 220.0, 246.94,
  293.66, 329.63, 369.99, 440.0, 493.88,
  587.33, 659.25, 739.99, 880.0, 987.77,
];

function areaToPitchHz(area: number): number {
  // Large monoliths (~180k px²) -> deep wooden thock; small tiles (~900 px²) -> bright ceramic tick
  const logMin = Math.log(900);
  const logMax = Math.log(180000);
  const t = 1 - Math.max(0, Math.min(1, (Math.log(Math.max(900, area)) - logMin) / (logMax - logMin)));
  const idx = Math.round(t * (PENTATONIC_HZ.length - 1));
  return PENTATONIC_HZ[idx];
}

export class CleaveSound {
  private ctx: AudioContext | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private lastClackAt = 0;
  private lastCleaveAt = 0;
  muted = false;

  unlock(): void {
    if (this.muted || typeof window === 'undefined') return;
    if (!this.ctx) {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      try {
        this.ctx = new AudioCtor();
        this.noiseBuf = this.buildNoiseBuffer(this.ctx);
      } catch {
        this.ctx = null;
        return;
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  private buildNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 0.06);
    const buf = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (length * 0.28));
    }
    return buf;
  }

  /** Dry wooden/ceramic clack scaled by block mass and impact velocity */
  playClack(area: number, impactSpeed: number): void {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (now - this.lastClackAt < 0.028) return;
    this.lastClackAt = now;

    const intensity = Math.max(0.08, Math.min(1, (impactSpeed - 90) / 900));
    const baseHz = areaToPitchHz(area) * (0.985 + Math.random() * 0.03);
    const gainPeak = 0.025 + intensity * 0.11;

    // Resonant wood/ceramic body tone
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(baseHz * 1.18, now);
    osc.frequency.exponentialRampToValueAtTime(baseHz, now + 0.022);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainPeak, now + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.075 + (1 - Math.min(1, baseHz / 900)) * 0.055);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.14);

    // Crisp dry contact transient
    if (this.noiseBuf && intensity > 0.2) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(Math.min(3400, baseHz * 3.8), now);
      filter.Q.setValueAtTime(2.2, now);

      const nGain = this.ctx.createGain();
      nGain.gain.setValueAtTime(gainPeak * 0.35, now);
      nGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.022);

      src.connect(filter);
      filter.connect(nGain);
      nGain.connect(this.ctx.destination);
      src.start(now);
      src.stop(now + 0.028);
    }
  }

  /** Crisp shear/snap + staggered harmonic pair when slicing or slam-breaking a slab */
  playCleave(area: number, fromSlam = false): void {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (now - this.lastCleaveAt < 0.024) return;
    this.lastCleaveAt = now;

    const baseHz = areaToPitchHz(area * 0.55);
    const secondHz = baseHz * 1.25; // Clean major third / architectural interval
    const peak = fromSlam ? 0.13 : 0.095;

    // Paper/stone shear transient
    if (this.noiseBuf) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(fromSlam ? 1500 : 2400, now);
      filter.Q.setValueAtTime(1.6, now);

      const nGain = this.ctx.createGain();
      nGain.gain.setValueAtTime(peak * 0.65, now);
      nGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.032);

      src.connect(filter);
      filter.connect(nGain);
      nGain.connect(this.ctx.destination);
      src.start(now);
      src.stop(now + 0.04);
    }

    // Two staggered notes for the freshly parted halves
    const freqs = [baseHz, secondHz];
    for (let i = 0; i < 2; i++) {
      const t0 = now + i * 0.022;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freqs[i] * 1.06, t0);
      osc.frequency.exponentialRampToValueAtTime(freqs[i], t0 + 0.02);

      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(peak * (i === 0 ? 0.8 : 0.6), t0 + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.14);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.15);
    }
  }

  /** Warm low magnetic thud when two slabs weld together */
  playFuse(area: number): void {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const baseHz = Math.max(110, areaToPitchHz(area) * 0.85);

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(baseHz * 0.82, now);
    osc.frequency.exponentialRampToValueAtTime(baseHz, now + 0.065);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.11, now + 0.014);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.2);
  }

  destroy(): void {
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.noiseBuf = null;
  }
}
