/**
 * 100% Procedural Web Audio API Thunder & Wind Ambience Synthesizer.
 * Zero external audio assets or network requests.
 */
export class ProceduralStormAudio {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private enabled = false;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    if (!this.noiseBuffer && this.ctx) {
      const length = this.ctx.sampleRate * 3;
      const buf = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      let last = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        // Warm brown-pink filtered noise
        last = (last + 0.04 * white) / 1.04;
        data[i] = last * 3.2;
      }
      this.noiseBuffer = buf;
    }
    return this.ctx;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled) {
      const ctx = this.ensureContext();
      if (!ctx || !this.noiseBuffer) return;
      if (!this.windGain) {
        const src = ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        src.loop = true;

        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.value = 340;
        filter.Q.value = 1.4;

        const gain = ctx.createGain();
        gain.gain.value = 0.04;

        src.connect(filter);
        filter.connect(gain);
        gain.connect(ctx.destination);
        src.start();

        this.windFilter = filter;
        this.windGain = gain;
      }
      this.windGain.gain.setTargetAtTime(0.045, ctx.currentTime, 0.25);
    } else if (this.windGain && this.ctx) {
      this.windGain.gain.setTargetAtTime(0.0, this.ctx.currentTime, 0.2);
    }
  }

  public updateWind(windStrength: number): void {
    if (!this.enabled || !this.ctx || !this.windGain || !this.windFilter) return;
    const now = this.ctx.currentTime;
    this.windFilter.frequency.setTargetAtTime(240 + windStrength * 520, now, 0.3);
    this.windGain.gain.setTargetAtTime(0.025 + windStrength * 0.06, now, 0.3);
  }

  public playThunderClap(): void {
    if (!this.enabled) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.noiseBuffer) return;
    const now = ctx.currentTime;

    // 1. Sharp electric crackle burst
    const crackSrc = ctx.createBufferSource();
    crackSrc.buffer = this.noiseBuffer;
    const crackFilter = ctx.createBiquadFilter();
    crackFilter.type = 'highpass';
    crackFilter.frequency.value = 750;
    const crackGain = ctx.createGain();
    crackGain.gain.setValueAtTime(0.001, now);
    crackGain.gain.exponentialRampToValueAtTime(0.32, now + 0.02);
    crackGain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    crackSrc.connect(crackFilter);
    crackFilter.connect(crackGain);
    crackGain.connect(ctx.destination);
    crackSrc.start(now);
    crackSrc.stop(now + 0.32);

    // 2. Deep rolling sub-bass thunder boom with slight atmospheric echo delay
    const rumbleSrc = ctx.createBufferSource();
    rumbleSrc.buffer = this.noiseBuffer;
    const rumbleFilter = ctx.createBiquadFilter();
    rumbleFilter.type = 'lowpass';
    rumbleFilter.frequency.setValueAtTime(240, now + 0.08);
    rumbleFilter.frequency.exponentialRampToValueAtTime(62, now + 2.6);

    const rumbleGain = ctx.createGain();
    rumbleGain.gain.setValueAtTime(0.001, now + 0.06);
    rumbleGain.gain.exponentialRampToValueAtTime(0.45, now + 0.22);
    rumbleGain.gain.exponentialRampToValueAtTime(0.18, now + 0.95);
    rumbleGain.gain.exponentialRampToValueAtTime(0.001, now + 2.8);

    rumbleSrc.connect(rumbleFilter);
    rumbleFilter.connect(rumbleGain);
    rumbleGain.connect(ctx.destination);
    rumbleSrc.start(now + 0.05);
    rumbleSrc.stop(now + 2.9);
  }

  public dispose(): void {
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.windGain = null;
    this.windFilter = null;
    this.noiseBuffer = null;
  }
}
