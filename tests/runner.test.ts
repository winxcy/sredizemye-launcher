import { describe, expect, it, vi } from 'vitest';
import { PlayerObject } from 'skinview3d';
import { Box3, PerspectiveCamera, Vector3 } from 'three';
import { attachHomeAvatar } from '../src/renderer/utils/home-avatar';
import { AvatarMotion } from '../src/renderer/utils/avatar-motion';
import { floor, laneWidth, runnerPose } from '../src/renderer/runner/pose';
import { actionForKey, dailyRun, Run, type Obstacle } from '../src/renderer/runner/run';

function approach(kind: Obstacle) {
  const run = new Run(() => 0.5);
  run.items = [{ at: 3, lane: 0, kind }];
  return run;
}

describe('Winter bridge', () => {
  it.each([30, 60, 120])('plays consistently at %i fps and freezes on impact', fps => {
    const run = new Run();
    for (let i = 0; i < 5 * fps; i++) run.step(1 / fps);
    expect(run.crash).toBe('fence');
    expect(run.distance).toBeCloseTo(35.65, 1);
    const { distance, gems } = run;
    run.input('right');
    run.step(2);
    expect(run).toMatchObject({ distance, gems, lane: 0 });
  });

  it('uses physical key codes and respects lane boundaries and time to cross', () => {
    expect(['KeyA', 'ArrowLeft', 'KeyD', 'KeyW', 'Space', 'ArrowDown', 'KeyS', 'Tab'].map(actionForKey))
      .toEqual(['left', 'left', 'right', 'jump', 'jump', 'slide', 'slide', undefined]);
    const run = approach('crate');
    run.input('right');
    run.input('right');
    run.step(0.08);
    expect(run.x).toBeGreaterThan(0);
    expect(run.x).toBeLessThan(0.5);
    run.step(0.4);
    expect(run.x).toBe(1);
    expect(run.crash).toBeNull();
    run.input('left');
    run.input('left');
    run.input('left');
    run.step(0.4);
    expect(run.x).toBe(-1);
  });

  it.each([
    ['fence', 'jump', null],
    ['fence', 'slide', 'fence'],
    ['arch', 'slide', null],
    ['arch', 'jump', 'arch'],
    ['crate', 'jump', 'crate'],
    ['crate', 'slide', 'crate'],
    ['crate', 'left', null],
  ] as const)('handles %s with %s', (obstacle, action, result) => {
    const run = approach(obstacle);
    run.input(action);
    run.step(1);
    expect(run.crash).toBe(result);
  });

  it('only collects reachable gems once, including during a jump', () => {
    const run = new Run();
    run.items = [
      { at: 1, lane: 0, kind: 'gem' }, { at: 1, lane: 1, kind: 'gem' },
      { at: 5, lane: 0, kind: 'gem', height: 2.5 }, { at: 5, lane: 0, kind: 'gem' },
    ];
    run.step(0.245);
    expect(run.gems).toBe(1);
    run.input('jump');
    run.step(0.6);
    expect(run.gems).toBe(2);
    expect(run.items.filter(i => i.at <= 5).map(i => Boolean(i.pickedAt))).toEqual([true, false, true, false]);
  });

  it('always leaves an open lane, even at top speed, and recycles passed items', () => {
    let seed = 117;
    const run = new Run(() => (seed = seed * 16807 % 2147483647) / 2147483647);
    for (let i = 0; i < 110; i++) {
      const next = run.items.find(item => item.kind !== 'gem' && item.at > run.distance)!;
      const blocked = run.items.filter(item => item.at === next.at && item.kind !== 'gem').map(item => item.lane);
      const lane = [0, -1, 1].find(n => !blocked.includes(n))!;
      expect(lane).toBeDefined();
      while (run.lane !== lane) run.input(lane < run.lane ? 'left' : 'right');
      while (run.distance < next.at + 2 && !run.crash) run.step(0.07);
      expect(run.crash).toBeNull();
      expect(run.items.length).toBeLessThan(48);
    }
    expect(run.speed).toBe(16);
  });
});

describe('Home skin handoff', () => {
  it.each(['default', 'slim'] as const)('turns the same %s model, keeping its cape and pose at frame zero', model => {
    const player = new PlayerObject();
    player.skin.modelType = model;
    player.backEquipment = 'cape';
    new AvatarMotion(true).step(player, 0);
    const run = new Run();
    const worldHead = () => player.skin.head.localToWorld(new Vector3(0, 4, 4));
    const start = worldHead();
    const pose = runnerPose(player);
    pose(run, 0);
    expect(worldHead().distanceTo(start)).toBeLessThan(1e-6);
    pose(run, 0.48);
    expect(player.rotation.y).toBeLessThan(-1);
    pose(run, 1);
    expect(player.rotation.y).toBeCloseTo(-Math.PI);
    expect(player.backEquipment).toBe('cape');
    expect(player.skin.modelType).toBe(model);
    expect(player.skin.rightLeg.rotation.x).toBeCloseTo(-player.skin.leftLeg.rotation.x);
    run.input('left');
    run.input('slide');
    run.step(0.25);
    pose(run, 1);
    expect(player.position.x).toBe(-laneWidth);
    player.updateMatrixWorld(true);
    const headBox = new Box3().setFromObject(player.skin.head.outerLayer);
    expect(headBox.max.y - floor).toBeLessThan(19);
  });
});

it('only starts a run for two nearby taps on the skin, never scenery, a drag, or paused input', () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal('requestAnimationFrame',vi.fn(()=>1));
  const player = new PlayerObject();
  const camera = new PerspectiveCamera(33, 1);
  camera.position.z = 80;
  camera.updateMatrixWorld();
  const origin = { left: 0, top: 0, width: 500, height: 500 };
  const canvas = Object.assign(new EventTarget(), {
    getBoundingClientRect: () => origin, style: {}, focus: vi.fn(),
    setPointerCapture: vi.fn(), hasPointerCapture: () => false,
  });
  const onRun = vi.fn();
  const render = vi.fn();
  const view = attachHomeAvatar({
    canvas: canvas as unknown as HTMLCanvasElement, camera, playerObject: player, skinCanvas: {} as HTMLCanvasElement,
  }, render, onRun);
  const click = (x: number, time: number, move = 0) => {
    for (const type of ['pointerdown', 'pointerup']) {
      const e = Object.assign(new Event(type), { pointerId: 1, pointerType: 'mouse', isPrimary: true,
        button: 0, clientX: type === 'pointerdown' ? x : x + move, clientY: 250 });
      Object.defineProperty(e, 'timeStamp', { value: time });
      canvas.dispatchEvent(e);
    }
  };
  try {
    view.configure(false,false);
    render.mockClear();
    click(250,0);
    expect(render).toHaveBeenCalledOnce();
    expect(render.mock.lastCall?.[1].anger).toBeGreaterThan(0);
    expect(render.mock.lastCall?.[1].blink).toBeLessThan(1);
    expect(vi.getTimerCount()).toBe(0);
    view.configure(false, true);
    click(15, 0);
    click(15, 100);
    click(250, 300, 8);
    click(250, 400);
    // Single-tap feedback must be synchronous even with double-tap enabled.
    expect(render.mock.lastCall?.[1].anger).toBe(1);
    click(250, 1100);
    expect(onRun).not.toHaveBeenCalled();
    click(252, 1290);
    expect(onRun).toHaveBeenCalledWith(origin);
    view.configure(true, false, true);
    render.mockClear();
    click(250, 1500);
    click(250, 1600);
    vi.advanceTimersByTime(1200);
    expect(render).not.toHaveBeenCalled();
    expect(onRun).toHaveBeenCalledTimes(1);
  } finally {
    view.dispose();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

describe('Flight and daily challenge', () => {
  it('spends the charge once on impact, giving a short grace period', () => {
    const run = approach('crate');
    run.charge = 12;
    run.items.push({ at: 4, lane: 0, kind: 'crate' }, { at: 15, lane: 0, kind: 'crate' });
    run.step(0.7);
    expect(run).toMatchObject({ charge: 0, protected: true, crash: null });
    run.step(1.4);
    expect(run.crash).toBe('crate');
  });

  it('can trade a full charge for wings and win a shield in flight', () => {
    const run = approach('crate');
    run.input('fly');
    expect(run.flying).toBe(false);
    run.charge = 12;
    run.input('fly');
    run.input('jump');
    run.step(1.15);
    expect(run).toMatchObject({ charge: 0, flying: true, lift: 1, height: 3.6 });
    for (const ring of run.rings) {
      while (run.lane !== ring.lane) run.input(run.lane < ring.lane ? 'right' : 'left');
      while (run.distance < ring.at) run.step(1 / 60);
    }
    expect(run).toMatchObject({ shield: true, ringsHit: 5, bonus: 1500 });
    while (run.flying) run.step(1 / 60);
    expect(run.protected).toBe(true);
    expect(run.height).toBe(0);
  });

  it('resets the crystal multiplier on a missed pickup', () => {
    const run = new Run();
    run.items.push({ kind: 'gem', lane: -1, at: 21 });
    run.step(2.4);
    expect(run.multiplier).toBe(2);
    run.step(0.5);
    expect(run.multiplier).toBe(1);
  });

  it('matches the three-star fixture verified by the Java bridge and never ranks an unfinished daily', () => {
    const date = new Date('2026-12-13T23:55:00Z');
    const run = dailyRun(date);
    expect(run.replay()).toBeUndefined();
    const commands = [3826,5044,6305,7312,7312,8289,9249,13152,15024,16657,17904,19121,21442,22097,23680,25217,26688,27728,29187,30466];
    const actions = ['left', 'right', 'jump', 'slide', 'fly'] as const;
    let previous = 0;
    for (const command of commands) {
      const tick = Math.floor(command / 8);
      run.step((tick - previous) / 120);
      run.input(actions[command % 8]);
      previous = tick;
    }
    run.step(3);
    expect(run).toMatchObject({ stars: 3, distance: 400, score: 6090, gems: 95, ringsHit: 5 });
    expect(run.replay()).toBe('v1|2026-12-13|20261213|4005|6090|' + commands.join(','));
    expect(dailyRun(new Date('2026-12-14T01:00:00+02:00')).day).toBe(run.day);
    expect(dailyRun(new Date('2026-12-14T00:00:00Z')).day).not.toBe(run.day);
  });
});
