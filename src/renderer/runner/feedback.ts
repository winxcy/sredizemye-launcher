import { checkpoints, regions } from './route';
import { capacity, dailyLength, type Run } from './run';

export const points = (value: number) => value.toLocaleString('ru-RU');

// Checkpoint scores are deliberately local and tied to the day's best completed run.
export function readSplits(raw: string | null, day: string, best: number) {
  const [key, ...data] = (raw ?? '').split('/');
  const scores = data.map(Number);
  if (key !== day || scores.length !== regions.length || scores.at(-1) !== best
    || scores.some((v, i) => !Number.isSafeInteger(v) || v <= (scores[i - 1] ?? 0))) return [];
  return scores;
}

export function warning(run: Run): 'left' | 'right' | 'jump' | 'slide' | 'either' | 'farLeft' | 'farRight' | undefined {
  if (run.flying || run.crash || run.finished) return;
  const obstacle = run.items.find(it => it.kind !== 'gem' && !it.resolved && it.lane === run.lane
    && it.at >= run.distance && it.at - run.distance < run.speed * (it.kind === 'crate' ? 0.86 : 0.56));
  if (!obstacle || obstacle.at - run.distance < run.graceLeft) return;
  if (obstacle.kind === 'fence') return run.height < 0.1 ? 'jump' : undefined;
  if (obstacle.kind === 'arch') return run.crouch < 0.1 ? 'slide' : undefined;
  const blocked = (lane: number) => run.items.some(it =>
    it.kind !== 'gem' && it.at === obstacle.at && it.lane === lane);
  if (run.lane === -1) return blocked(0) ? 'farRight' : 'right';
  if (run.lane === 1) return blocked(0) ? 'farLeft' : 'left';
  return blocked(-1) ? 'right' : blocked(1) ? 'left' : 'either';
}

export type Flash = { text: string; tone: 'gold' | 'mint' | 'blue'; at: number };

// Keep a single message above the horizon. Priority goes to protection and
// flight feedback when a pickup and a checkpoint fall on the same frame.
export function announcements(best: number, splits: number[]) {
  let count = 0, tier = 1, rings = 0, previous = 0, ready = false;
  let savedAt = -Infinity;
  let flash: Flash | undefined;
  return (run: Run) => {
    const show = (text: string, tone: Flash['tone']) => { flash = { text, tone, at: run.time }; };
    if (flash && run.time - flash.at > 1.04) flash = undefined;
    const charged = run.charge === capacity;
    if (run.savedAt > savedAt) show('Защита сработала', 'blue');
    else if (run.ringsHit > rings) {
      const bonus = '+' + run.flightHits * 100;
      show(run.flightHits === 3 ? 'Щит получен  ' + bonus
        : run.flightHits === 5 ? 'Все кольца!  ' + bonus : bonus, 'gold');
    } else if (charged && !ready) show('Крылья готовы', 'mint');
    else if (best > 0 && previous <= best && run.score > best && !run.day) show('Личный рекорд!', 'gold');
    else if (run.splits.length > count && splits[count] !== undefined && !run.finished) {
      const delta = run.splits[count] - splits[count];
      show(delta === 0 ? 'Вровень с рекордом' :
        (delta > 0 ? '+' : '−') + points(Math.abs(delta)) + ' оч. к рекорду', delta > 0 ? 'mint' : 'blue');
    } else if (run.multiplier > tier && !flash) show('Серия ' + run.streak + '  ×' + run.multiplier, 'gold');
    savedAt = run.savedAt;
    tier = run.multiplier;
    count = run.splits.length;
    rings = run.ringsHit;
    ready = charged;
    previous = run.score;
    return flash;
  };
}

export function splitSummary(splits: number[], reference: number[]) {
  return splits.map((score, i) => ({
    name: regions[i].name,
    end: checkpoints[i] ?? dailyLength,
    gain: score - (splits[i - 1] ?? 0),
    delta: reference[i] === undefined ? undefined : score - reference[i],
  }));
}
