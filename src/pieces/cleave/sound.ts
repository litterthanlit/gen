/**
 * Synthesized glassy-marimba & resonant harmonic acoustics for Cleave.
 * Lazy-initialized on first user gesture; zero audio assets or UI chrome.
 */

// Lydian / major-9th pentatonic pitches for luminous, non-dissonant glass resonances
const SCALE_HZ = [
  174.61, 196.0, 220.0, 261.63, 293.66,
  349.23, 392.0, 440.0, 523.25, 587.33,
  698.46, 783.99, 880.0, 1046.5,
];

function areaToPitchHz(area: number): number {
  const logMin = Math.log(2200);
  const logMax = Math.log(95000);
  const t = 1 - Math.max(0, Math.min(1, (Math.log(Math.max(2200, area)) - logMin) / (logMax - logMin)));
  const idx = Math.round(t * (SCALE_HZ.length - 1));
  return SCALE_HZ[idx];
}

export class CleaveSound {
  private ctx: AudioContext | null = null;
  private lastTapAt = 0;
  private lastWallAt = 0;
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
      } catch {
        this.ctx = null;
        return;
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  /** Crisp glassy-marimba tap scaled by slab mass and collision speed */
  playBlockTap(area: number, impactSpeed: number): void {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (now - this.lastTapAt < 0.032) return;
    this.lastTapAt = now;

    const intensity = Math.max(0.08, Math.min(1, (impactSpeed - 110) / 1000));
    const baseHz = areaToPitchHz(area) * (0.992 + Math.random() * 0.016);
    const peak = 0.018 + intensity * 0.085;

    // Pure glass body fundamental
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(baseHz * 1.03, now);
    osc.frequency.exponentialRampToValueAtTime(baseHz, now + 0.018);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peak, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16 + (1 - Math.min(1, baseHz / 1050)) * 0.12);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.3);

    // Subtle crystalline overtone chime on brisker hits
    if (intensity > 0.22) {
      const over = this.ctx.createOscillator();
      const oGain = this.ctx.createGain();
      over.type = 'sine';
      over.frequency.setValueAtTime(baseHz * 2.0, now);

      oGain.gain.setValueAtTime(0.0001, now);
      oGain.gain.linearRampToValueAtTime(peak * 0.24, now + 0.003);
      oGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);

      over.connect(oGain);
      oGain.connect(this.ctx.destination);
      over.start(now);
      over.stop(now + 0.1);
    }
  }

  /** Warm harmonic chime swell when a slab banks off a wall and shifts the fluid light mood */
  playWallWave(moodIndex: number, impactSpeed: number): void {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (now - this.lastWallAt < 0.12) return;
    this.lastWallAt = now;

    const intensity = Math.max(0.25, Math.min(1, impactSpeed / 950));
    const rootIdx = (moodIndex * 2 + 2) % 7;
    const rootHz = SCALE_HZ[rootIdx];
    const fifthHz = rootHz * 1.5;
    const peak = 0.032 + intensity * 0.055;

    const notes = [rootHz, fifthHz];
    for (let i = 0; i < notes.length; i++) {
      const t0 = now + i * 0.025;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(notes[i], t0);

      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(peak * (i === 0 ? 0.9 : 0.55), t0 + 0.014);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.44);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.46);
    }
  }

  destroy(): void {
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
