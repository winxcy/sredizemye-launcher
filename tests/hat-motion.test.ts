import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WinterWordmark } from '../src/renderer/components/WinterWordmark';
import { HatMotion } from '../src/renderer/utils/hat-motion';

describe('Winter hat on the home screen', () => {
  it('keeps the loading logo static and exposes a separate button on the home screen', () => {
    const logo = (home: boolean) => renderToStaticMarkup(createElement(WinterWordmark, { home, label: 'СРЕДИЗЕМЬЕ' }));
    expect(logo(true)).toContain('aria-label="Сбросить шапку"');
    expect(logo(false)).not.toContain('role="button"');
  });

  it.each([-1, 1])('keeps swinging after a brief brush in direction %i, then sleeps', direction => {
    const hat = new HatMotion();
    const rest = hat.pose();
    hat.nudge(direction * 175);
    hat.step(0.08);
    const first = hat.pose();
    expect((first.angle - rest.angle) * direction).toBeGreaterThan(4);
    expect(first.pom * direction).toBeLessThan(-8);
    hat.step(0.2);
    const second = hat.pose();
    expect((second.angle - rest.angle) * direction).toBeLessThan(0);
    expect(Math.abs(second.angle - rest.angle)).toBeLessThan(Math.abs(first.angle - rest.angle));
    hat.nudge(-direction * 175);
    expect(hat.pose()).toEqual(second);
    hat.step(3);
    expect(hat.pose()).toEqual(rest);
    expect(hat.active).toBe(false);
  });

  it.each([30, 60, 144])('falls from the current angle and bounces twice at %i fps', fps => {
    const hat = new HatMotion();
    hat.setFloor(-28, 145);
    const home = hat.pose();
    hat.nudge(175);
    hat.step(0.12);
    const moving = hat.pose();
    hat.toggle(false);
    expect(hat.pose()).toEqual(moving);
    let before = moving.y;
    let falling = false;
    let bounces = 0;
    for (let frame = 0; frame < fps * 3; frame++) {
      hat.step(1 / fps);
      const { y } = hat.pose();
      if (falling && y < before) bounces++;
      falling = y > before;
      before = y;
    }
    expect(bounces).toBe(2);
    expect(hat.active).toBe(false);
    expect(hat.pose()).toEqual({ x: -6, y: 135.5, angle: -180, pom: 0 });
    hat.setFloor(-31, 126);
    hat.nudge(200);
    expect(hat.pose()).toEqual({ x: -9, y: 116.5, angle: -180, pom: 0 });
    hat.toggle(false);
    hat.step(3);
    expect(hat.pose()).toEqual(home);
  });

  it('lets a reduced-motion user drop and retrieve the hat without animation', () => {
    const hat = new HatMotion();
    const home = hat.pose();
    hat.setFloor(-28, 145);
    hat.toggle(true);
    expect(hat.pose().y).toBe(135.5);
    expect(hat.active).toBe(false);
    hat.toggle(true);
    expect(hat.pose()).toEqual(home);
    expect(hat.active).toBe(false);
  });
});
