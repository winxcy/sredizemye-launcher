import type { Cue } from './run';

// Short, locally synthesised cues. No sound files, background music or input devices.
export function runSounds(enabled: boolean) {
  let audio: AudioContext | undefined;
  const melody = [523, 587, 659, 784, 880, 1047];
  const notes: Partial<Record<Cue, number[]>> = {
    ready: [659, 880, 1319], flight: [392, 523, 784, 1047], shield: [784, 988, 1175],
    ring: [880, 1319], save: [784, 523], finish: [523, 659, 784, 1047, 1568],
    jump: [294], slide: [185], crash: [220, 165, 110],
  };
  function play(cue: Cue, streak = 1) {
    if (!enabled || typeof AudioContext === 'undefined') return;
    try {
      audio ??= new AudioContext();
      const ctx = audio;
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
      const chord = notes[cue] ?? [melody[(Math.max(1, streak) - 1) % melody.length]];
      chord.forEach((hz, i) => {
        const t = ctx.currentTime + i * 0.066;
        const wave = ctx.createOscillator();
        const gain = ctx.createGain();
        wave.type = cue === 'crash' || cue === 'slide' ? 'triangle' : 'sine';
        wave.frequency.setValueAtTime(hz, t);
        if (cue === 'jump' || cue === 'slide') wave.frequency.exponentialRampToValueAtTime(cue === 'jump' ? 660 : 72, t + 0.15);
        gain.gain.setValueAtTime(0, t);
        gain.gain.linearRampToValueAtTime(cue === 'gem' ? 0.033 : 0.056, t + 0.009);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.26);
        wave.connect(gain).connect(ctx.destination);
        wave.start(t);
        wave.stop(t + 0.27);
      });
    } catch { enabled = false; }
  }
  return {
    play,
    enable(value: boolean) {
      enabled = value;
      if (value) play('gem');
    },
    dispose() { void audio?.close().catch(() => {}); },
  };
}
