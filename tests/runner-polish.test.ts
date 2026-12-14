import { describe, expect, it } from 'vitest';
import { announcements, readSplits, splitSummary, warning } from '../src/renderer/runner/feedback';
import { searchStandings, standings } from '../src/renderer/runner/Standings';
import { capacity, dailyLength, dailyRun, Run, type Action } from '../src/renderer/runner/run';
import { checkpoints } from '../src/renderer/runner/route';

describe('Responsive controls', () => {
  it.each([30, 60, 120])('records a buffered jump only at landing at %i fps', fps => {
    const run = new Run(undefined, undefined, 1234);
    run.request('jump');
    run.step(0.75);
    run.request('jump');
    for (let frame = 0; frame < fps; frame++) run.step(1 / fps);
    run.step(6);
    const replay = run.replay()!;
    expect(replay.split('|')[5]).toBe('2,802');
    const direct = new Run(undefined, undefined, 1234);
    direct.input('jump');
    direct.step(100 / 120);
    direct.input('jump');
    direct.step(6);
    expect(direct.replay()).toBe(replay);
  });

  it('expires early taps and preserves a queued slide across a lane switch', () => {
    const run = new Run();
    run.request('jump');
    run.step(0.5);
    run.request('jump');
    run.step(0.5);
    expect(run.height).toBe(0);
    run.request('slide');
    run.step(0.66);
    run.request('slide');
    run.request('right');
    run.step(0.2);
    expect(run.crouch).toBe(1);
    expect(run.x).toBe(1);
  });

  it('accepts flight just before collecting the last gem, once', () => {
    const run = new Run();
    run.charge = capacity - 1;
    run.items = [{ at: 1.2, lane: 0, kind: 'gem' }];
    run.request('fly');
    expect(run.flying).toBe(false);
    run.step(0.15);
    expect(run.flying).toBe(true);
    expect(run.charge).toBe(0);
    expect(run.rings).toHaveLength(5);
  });
});

describe('Route hints', () => {
  it.each([0, 600])('gives enough warning to clear a barrier at %i m', distance => {
    for (const kind of ['fence', 'arch'] as const) {
      const run = new Run();
      run.distance = distance;
      const at = distance + run.speed * 0.55;
      run.items = [{ at, lane: 0, kind }];
      const action = warning(run)!;
      expect(action).toBe(kind === 'fence' ? 'jump' : 'slide');
      run.request(action as Action);
      run.step(0.67);
      expect(run.distance).toBeGreaterThan(at);
      expect(run.crash).toBeNull();
    }
  });

  it('warns when the open lane is two moves away', () => {
    const run = new Run();
    run.request('right');
    run.items = [{ at: 4, lane: 1, kind: 'crate' }, { at: 4, lane: 0, kind: 'crate' }];
    expect(warning(run)).toBe('farLeft');
    run.request('left');
    expect(warning(run)).toBe('left');
    run.request('left');
    expect(warning(run)).toBeUndefined();
    run.step(0.8);
    expect(run.crash).toBeNull();
  });

  it('points away from adjacent blocked lanes and hides advice during protection', () => {
    const run = new Run();
    run.items = [{ at: 3, lane: 0, kind: 'crate' }, { at: 3, lane: 1, kind: 'fence' }];
    expect(warning(run)).toBe('left');
    run.request('left');
    expect(warning(run)).toBeUndefined();
    run.request('right');
    run.shield = true;
    run.step(0.4);
    run.items.push({ at: 5, lane: 0, kind: 'arch' });
    expect(warning(run)).toBeUndefined();
    const flash = announcements(0, []);
    expect(flash(run)?.text).toBe('Защита сработала');
    run.step(1.2);
    expect(flash(run)).toBeUndefined();
  });
});

describe('Personal bests and ranking', () => {
  it('compares only completed segments of the matching daily record', () => {
    const run = dailyRun(new Date('2026-12-13T10:00:00Z'));
    const scores = [120, 200, 350, 550, 700, 800, 900, 1080];
    const stored = [run.day, ...scores].join('/');
    expect(readSplits(stored, run.day!, 1080)).toEqual(scores);
    expect(readSplits(stored, '2026-12-14', 1080)).toEqual([]);
    expect(readSplits(stored, run.day!, 1120)).toEqual([]);
    expect(readSplits(stored.replace('700', 'x'), run.day!, 1080)).toEqual([]);
    expect(splitSummary([110, 250], scores)).toMatchObject([
      { gain: 110, delta: -10, end: 48 }, { gain: 140, delta: 50, end: 96 },
    ]);
    for (const end of [...checkpoints, dailyLength]) {
      run.items = [];
      run.distance = end - 0.02;
      run.step(1 / 120);
      expect(run.splits.at(-1)).toBe(run.score);
    }
    expect(run.splits).toHaveLength(8);
    expect(run.splits.at(-1)).toBe(run.score);
  });

  it('shows the cumulative lead once, then clears it after one second of play', () => {
    const run = dailyRun();
    run.distance = 47.99;
    run.items = [];
    const flash = announcements(800, [60, 100]);
    run.step(1 / 120);
    expect(flash(run)).toMatchObject({ text: '−12 оч. к рекорду', tone: 'blue' });
    run.step(1.1);
    expect(flash(run)).toBeUndefined();
    // The first step extends the daily route. Keep its gems out of the second score check too.
    run.items = [];
    run.distance = 95.99;
    run.bonus = 50;
    run.step(1 / 120);
    expect(flash(run)).toMatchObject({ text: '+46 оч. к рекорду', tone: 'mint' });
  });

  it('keeps original ranks for nickname matches, including ties', () => {
    const rows = standings(['Bear', 'Daylight', 'Daybreak', 'Ranger'].map((name, i) => ({
      name, daily: false, score: [70, 50, 50, 10][i], metres: 10, friend: false, self: i === 3, stars: 0,
    })), false, false);
    expect(searchStandings(rows, 'dAy ').map(r => r.rank)).toEqual([2, 2]);
    expect(searchStandings(rows, 'RANGER')[0].rank).toBe(4);
    expect(searchStandings(rows, '  ')).toBe(rows);
  });
});
