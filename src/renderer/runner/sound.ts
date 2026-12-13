import type { Cue } from './run';

// Short, locally synthesised cues. No sound files, background music or input devices.
export function runSounds(enabled: boolean) {
  let audio: AudioContext | undefined;
  let master: GainNode | undefined;
  const melody = [523, 587, 659, 784, 880, 1047];
  const notes: Partial<Record<Cue, number[]>> = {
    ready: [659, 880, 1319], flight: [392, 523, 784, 1047], shield: [784, 988, 1175],
    save: [784, 523], finish: [523, 659, 784, 1047, 1568],
    jump: [294], slide: [185], crash: [220, 165, 110],
  };
  function play(cue: Cue, streak = 1, hits = 0) {
    if (!enabled || typeof AudioContext === 'undefined') return;
    try {
      audio ??= new AudioContext();
      const ctx = audio;
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
      if (!master) {
        master = ctx.createGain();
        master.connect(ctx.destination);
      }
      const bus = master;
      const rise = melody[Math.min(5, Math.max(0, hits - 1))];
      const chord = cue === 'ring' ? [rise, rise * 1.5] : notes[cue] ?? [melody[(Math.max(1, streak) - 1) % melody.length]];
      chord.forEach((hz, i) => {
        const t = ctx.currentTime + i * (cue === 'finish' ? 0.095 : 0.066);
        const decay = cue === 'finish' && i === chord.length - 1 ? 0.72 : 0.26;
        const wave = ctx.createOscillator();
        const gain = ctx.createGain();
        wave.type = cue === 'crash' || cue === 'slide' ? 'triangle' : 'sine';
        wave.frequency.setValueAtTime(hz, t);
        if (cue === 'jump' || cue === 'slide') wave.frequency.exponentialRampToValueAtTime(cue === 'jump' ? 660 : 72, t + 0.15);
        gain.gain.setValueAtTime(0, t);
        gain.gain.linearRampToValueAtTime(cue === 'gem' ? 0.033 : 0.056, t + 0.009);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + decay);
        wave.connect(gain).connect(bus);
        wave.start(t);
        wave.stop(t + decay + 0.01);
      });
    } catch { enabled = false; }
  }
  return {
    play,
    enable(value: boolean) {
      enabled = value;
      if (audio && master) master.gain.setTargetAtTime(value ? 1 : 0, audio.currentTime, 0.008);
      if (value) play('gem');
    },
    dispose() { void audio?.close().catch(() => {}); },
  };
}
