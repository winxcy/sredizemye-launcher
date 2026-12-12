import { describe, expect, it } from 'vitest';
import { PlayerObject } from 'skinview3d';
import { AvatarMotion } from '../src/renderer/utils/avatar-motion';
import { findEyeRow } from '../src/renderer/utils/avatar-eyes';

describe('Launcher avatar', () => {
  it('turns the head before the shoulders while the feet stay anchored', () => {
    const motion = new AvatarMotion();
    const player = new PlayerObject();
    const { leftLeg, rightLeg, body, head } = player.skin;
    const feet = () => {
      player.updateMatrixWorld();
      return [leftLeg, rightLeg].map((leg) => leg.matrixWorld.toArray());
    };
    motion.step(player, 0);
    const planted = feet();
    motion.lookAt(930, 520);
    const glance = motion.step(player, 1 / 60);
    expect(glance.x).toBeGreaterThan(0.7);
    expect(head.rotation.y).toBeGreaterThan(body.rotation.y);
    const firstTurn = head.rotation.y;
    for (let frame = 0; frame < 60; frame++) motion.step(player, 1 / 60);
    expect(head.rotation.y).toBeGreaterThan(firstTurn);
    expect(body.rotation.y).toBeGreaterThan(0.1);
    expect(head.rotation.x).toBeGreaterThan(0.32);
    expect(feet()).toEqual(planted);
    motion.lookAt(-95, -85);
    for (let frame = 0; frame < 60; frame++) motion.step(player, 1 / 60);
    expect(head.rotation.y).toBeLessThan(-0.4);
    expect(head.rotation.x).toBeLessThan(0.05);
    expect(feet()).toEqual(planted);
  });

  it('bounds the neck angles, recovers on exit and moves consistently across frame rates', () => {
    const simulate = (fps: number) => {
      const motion = new AvatarMotion();
      const player = new PlayerObject();
      const head = player.skin.head;
      motion.lookAt(10000, 10000);
      for (let i = 0; i < fps / 5; i++) motion.step(player, 1 / fps);
      const turn = head.rotation.y;
      expect(turn).toBeLessThan(0.8);
      motion.relax();
      for (let i = 0; i < fps; i++) motion.step(player, 1 / fps);
      expect(Math.abs(head.rotation.y)).toBeLessThan(0.15);
      expect(head.rotation.x).toBeLessThan(0.2);
      return turn;
    };
    expect(simulate(30)).toBeCloseTo(simulate(120), 4);
  });

  it('keeps covered and unfamiliar faces untouched', () => {
    const pixels = new Uint8ClampedArray(64 * 64 * 4);
    const pixel = (x: number, y: number, value: number) =>
      pixels.set([value, value, value, 255], (y * 64 + x) * 4);
    expect(findEyeRow(pixels)).toBeNull();
    for (const x of [9, 14]) pixel(x, 12, 240);
    for (const x of [10, 13]) pixel(x, 12, 60);
    expect(findEyeRow(pixels)).toBe(12);
    pixel(42, 12, 80);
    expect(findEyeRow(pixels)).toBeNull();
  });
});
