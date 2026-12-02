/**
 * Tactile bellows & Rhodes-like harmonic acoustics for Accordion.
 * Each of the 5 architectural colour worlds carries its own warm scale and reed swell,
 * routed through a low-passed room delay bus. Zero external audio assets; muted under
 * prefers-reduced-motion.
 */

interface AccordionVoice {
  scale: readonly number[];
  shiftChord: readonly number[];
  brightness: number;
}

const ACCORDION_VOICES: readonly AccordionVoice[] = [
  // 0 · Aurora Portal — lush Eb Lydian reed swell
  {
    scale: [155.56, 174.61, 233.08, 261.63, 311.13, 349.23, 392.0, 466.16],
    shiftChord: [155.56, 233.08, 349.23, 392.0],
    brightness: 0.96,
  },
  // 1 · KLEUR Prism — crisp C major 9th Rhodes
  {
    scale: [130.81, 164.81, 196.0, 246.94, 261.63, 293.66, 329.63, 392.0],
    shiftChord: [130.81, 196.0, 293.66, 329.63],
    brightness: 1.0,
  },
  // 2 · Glacier Glass — soft A minor 11th harmonium
  {
    scale: [146.83, 174.61, 220.0, 261.63, 293.66, 329.63, 392.0, 440.0],
    shiftChord: [174.61, 220.0, 329.63, 392.0],
    brightness: 1.06,
  },
  // 3 · Liquid Prism — warm F major 9th felt reed
  {
    scale: [130.81, 146.83, 174.61, 196.0, 220.0, 261.63, 329.63, 392.0],
    shiftChord: [130.81, 174.61, 261.63, 329.63],
    brightness: 0.94,
  },
  // 4 · Meadow Light — warm G pentatonic reed
  {
    scale: [146.83, 164.81, 196.0, 220.0, 246.94, 293.66, 329.63, 392.0],
    shiftChord: [146.83, 196.0, 293.66, 369.99],
    brightness: 0.92,
  },
  // 5 · Velvet Horizon — serene D major 9th twilight reed
  {
    scale: [146.83, 185.0, 220.0, 246.94, 293.66, 329.63, 369.99, 440.0],
    shiftChord: [146.83, 220.0, 329.63, 369.99],
    brightness: 0.96,
  },
];

export class AccordionSound {
  muted = false;

  private ctx: AudioContext | null = null;
  private busNode: AudioNode | null = null;
  private lastGlideTime = 0;
  private lastUnfurlTime = 0;
  private lastShiftTime = 0;

  unlock(): void {
    if (this.muted) return;
    const ctx = this.ensureContext();
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {
        // Autoplay restriction before user gesture
      });
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.muted) return null;
    if (this.ctx) return this.ctx;
    const AudioCtor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return null;

    try {
      const ctx = new AudioCtor();
      const master = ctx.createGain();
      master.gain.value = 0.2;

      const warmth = ctx.createBiquadFilter();
      warmth.type = 'lowpass';
      warmth.frequency.value = 2100;
      warmth.Q.value = 0.5;

      // Soft ambient room echo bus
      const delayA = ctx.createDelay(0.6);
      delayA.delayTime.value = 0.135;
      const delayB = ctx.createDelay(0.6);
      delayB.delayTime.value = 0.215;

      const damp = ctx.createBiquadFilter();
      damp.type = 'lowpass';
      damp.frequency.value = 1450;

      const wetGain = ctx.createGain();
      wetGain.gain.value = 0.22;
      const fbGain = ctx.createGain();
      fbGain.gain.value = 0.24;

      const inputBus = ctx.createGain();
      inputBus.gain.value = 1;

      inputBus.connect(warmth);
      warmth.connect(master);

      inputBus.connect(delayA);
      delayA.connect(damp);
      damp.connect(wetGain);
      wetGain.connect(master);

      damp.connect(delayB);
      delayB.connect(fbGain);
      fbGain.connect(delayA);
      delayB.connect(wetGain);

      master.connect(ctx.destination);

      this.ctx = ctx;
      this.busNode = inputBus;
      return ctx;
    } catch {
      return null;
    }
  }

  private voiceFor(worldIndex: number): AccordionVoice {
    return ACCORDION_VOICES[((worldIndex % ACCORDION_VOICES.length) + ACCORDION_VOICES.length) % ACCORDION_VOICES.length];
  }

  /** Warm Rhodes / harmonium note with gentle reed body */
  private triggerReedNote(
    ctx: AudioContext,
    dest: AudioNode,
    freq: number,
    startTime: number,
    duration: number,
    peakGain: number,
    brightness: number,
  ): void {
    const oscA = ctx.createOscillator();
    const oscB = ctx.createOscillator();
    oscA.type = 'triangle';
    oscB.type = 'sine';
    oscA.frequency.setValueAtTime(freq, startTime);
    oscB.frequency.setValueAtTime(freq * 2, startTime);
    oscB.detune.setValueAtTime(3.5, startTime);

    const toneFilter = ctx.createBiquadFilter();
    toneFilter.type = 'lowpass';
    toneFilter.frequency.setValueAtTime(Math.min(2600, freq * 3.4 * brightness), startTime);
    toneFilter.frequency.exponentialRampToValueAtTime(
      Math.max(280, freq * 1.35),
      startTime + duration * 0.88,
    );
    toneFilter.Q.value = 0.7;

    const overtoneGain = ctx.createGain();
    overtoneGain.gain.value = 0.22;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(peakGain, startTime + 0.018);
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    oscA.connect(toneFilter);
    oscB.connect(overtoneGain);
    overtoneGain.connect(toneFilter);
    toneFilter.connect(env);
    env.connect(dest);

    oscA.start(startTime);
    oscB.start(startTime);
    oscA.stop(startTime + duration + 0.03);
    oscB.stop(startTime + duration + 0.03);
  }

  /** Soft wooden pleat tick + muted breath while dragging a seam */
  playSeamGlide(ratio: number, speed: number, worldIndex: number): void {
    if (this.muted) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.busNode || ctx.state !== 'running') return;

    const now = ctx.currentTime;
    if (now - this.lastGlideTime < 0.085) return;
    this.lastGlideTime = now;

    const voice = this.voiceFor(worldIndex);
    const clampedRatio = Math.max(0, Math.min(0.999, ratio));
    const idx = Math.min(voice.scale.length - 1, Math.floor(clampedRatio * voice.scale.length));
    const freq = voice.scale[idx];
    const intensity = Math.min(1, Math.max(0.18, speed * 0.45));

    this.triggerReedNote(
      ctx,
      this.busNode,
      freq,
      now,
      0.14 + intensity * 0.09,
      0.035 + intensity * 0.055,
      voice.brightness * 0.85,
    );
  }

  /** Velvety rising or settling 2-note swell when tapping a block to open / restore */
  playUnfurl(areaFraction: number, opening: boolean, worldIndex: number): void {
    if (this.muted) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.busNode || ctx.state !== 'running') return;

    const now = ctx.currentTime;
    if (now - this.lastUnfurlTime < 0.06) return;
    this.lastUnfurlTime = now;

    const voice = this.voiceFor(worldIndex);
    const norm = Math.max(0, Math.min(1, 1 - Math.sqrt(Math.max(0.01, areaFraction)) * 1.4));
    const baseIdx = Math.min(voice.scale.length - 3, Math.max(0, Math.round(norm * (voice.scale.length - 3))));

    const notes = opening
      ? [voice.scale[baseIdx], voice.scale[baseIdx + 2]]
      : [voice.scale[baseIdx + 2], voice.scale[baseIdx]];

    for (let i = 0; i < notes.length; i++) {
      this.triggerReedNote(
        ctx,
        this.busNode,
        notes[i],
        now + i * 0.042,
        opening ? 0.52 : 0.36,
        opening ? 0.11 : 0.08,
        voice.brightness,
      );
    }
  }

  /** Lush 4-note bellows chord when snapping a seam into a new palette world */
  playWorldShift(worldIndex: number): void {
    if (this.muted) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.busNode || ctx.state !== 'running') return;

    const now = ctx.currentTime;
    if (now - this.lastShiftTime < 0.35) return;
    this.lastShiftTime = now;

    const voice = this.voiceFor(worldIndex);
    for (let i = 0; i < voice.shiftChord.length; i++) {
      this.triggerReedNote(
        ctx,
        this.busNode,
        voice.shiftChord[i],
        now + i * 0.048,
        0.92,
        0.095 - i * 0.01,
        voice.brightness * 1.05,
      );
    }
  }

  destroy(): void {
    if (this.ctx) {
      this.ctx.close().catch(() => {
        // Ignore close errors
      });
      this.ctx = null;
      this.busNode = null;
    }
  }
}
