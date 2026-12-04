// AudioWorkletProcessor: captures mic audio, resamples to 48 kHz mono,
// applies lightweight RMS VAD with 250ms hangover, and emits 20ms (960-sample) Int16 LE frames.
class SredizemyeVoiceProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.muted = false;
    this.targetRate = 48000;
    this.frameSize = 960;
    this.ring = new Int16Array(this.frameSize);
    this.ringLen = 0;
    this.srcFrac = 0;
    this.prevSample = 0;
    this.hangoverFrames = 0;
    this.wasSpeaking = false;

    this.port.onmessage = (ev) => {
      if (ev.data && typeof ev.data.muted === 'boolean') {
        this.muted = ev.data.muted;
        if (this.muted && this.wasSpeaking) {
          this.wasSpeaking = false;
          this.hangoverFrames = 0;
          this.ringLen = 0;
          this.port.postMessage({ type: 'flush' });
        }
      }
    };
  }

  pushSample(sampleFloat) {
    const clamped = Math.max(-1, Math.min(1, sampleFloat));
    this.ring[this.ringLen++] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    if (this.ringLen >= this.frameSize) {
      let sumSq = 0;
      for (let i = 0; i < this.frameSize; i++) {
        const s = this.ring[i] / 32768;
        sumSq += s * s;
      }
      const rms = Math.sqrt(sumSq / this.frameSize);
      const activeNow = rms >= 0.012;
      if (activeNow) {
        this.hangoverFrames = 13; // ~260ms
      } else if (this.hangoverFrames > 0) {
        this.hangoverFrames--;
      }

      if (activeNow || this.hangoverFrames > 0) {
        this.wasSpeaking = true;
        const copy = new Int16Array(this.ring);
        this.port.postMessage({ type: 'frame', pcmBuffer: copy.buffer, speaking: true }, [copy.buffer]);
      } else if (this.wasSpeaking) {
        this.wasSpeaking = false;
        this.port.postMessage({ type: 'flush', speaking: false });
      }
      this.ringLen = 0;
    }
  }

  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input || input.length === 0) return true;
    if (this.muted) {
      this.prevSample = input[input.length - 1];
      return true;
    }

    if (sampleRate === this.targetRate) {
      for (let i = 0; i < input.length; i++) {
        this.pushSample(input[i]);
      }
      this.prevSample = input[input.length - 1];
      return true;
    }

    const step = sampleRate / this.targetRate;
    while (this.srcFrac < input.length) {
      const idx = Math.floor(this.srcFrac);
      const frac = this.srcFrac - idx;
      const s0 = idx === 0 ? this.prevSample : input[idx - 1];
      const s1 = input[idx];
      this.pushSample(s0 + (s1 - s0) * frac);
      this.srcFrac += step;
    }
    this.srcFrac -= input.length;
    this.prevSample = input[input.length - 1];
    return true;
  }
}

registerProcessor('sredizemye-voice-processor', SredizemyeVoiceProcessor);
