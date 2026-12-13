import { describe, expect, it } from 'vitest';
import { lapLength, lapSections, regions, routeAt, sectionLength } from '../src/renderer/runner/route';
import { bridgeSpan, half, maxBlocks, maxLights } from '../src/renderer/runner/scenery';
import { paintings, vistas } from '../src/renderer/runner/landscapes';
import { dailyLength } from '../src/renderer/runner/run';

describe('Runner scenery', () => {
  it('visits every place once in the daily run and keeps the finish on the mountain', () => {
    const names = new Set<string>();
    for (let m = 0; m <= dailyLength; m++) names.add(routeAt(m, true).place.id);
    expect([...names]).toEqual(['harbour', 'fair', 'marble', 'sunset', 'hall', 'throne', 'watch', 'pass']);
    expect(new Set(regions.map(region => vistas[region.id][0])).size).toBe(names.size);
    const finish = routeAt(dailyLength, true);
    expect(finish.next).toBe(finish.place);
    expect(routeAt(dailyLength + 60, true).place).toBe(finish.place);
    expect(bridgeSpan(lapSections, true).blocks[0]).toEqual(bridgeSpan(lapSections - 1, true).blocks[0]);
  });

  it('blends into the next region, including the endless loop back to the harbour', () => {
    for (const region of regions) {
      const start = lapLength + sectionLength * region.start;
      const before = routeAt(start - 0.001);
      expect(before.next).toBe(region);
      expect(before.mix).toBeCloseTo(1);
      expect(routeAt(start).place).toBe(region);
      expect(routeAt(start).mix).toBe(0);
    }
    expect(bridgeSpan(lapSections, false)).toEqual(bridgeSpan(0, false));
  });

  it('displays every framed photo once per lap and never exceeds either draw buffer', () => {
    const frames: number[] = [];
    for (let i = 0; i < lapSections; i++) {
      const { gallery, blocks, lights } = bridgeSpan(i, false);
      if (gallery !== null) frames.push(gallery * 2, gallery * 2 + 1);
      expect(blocks.length).toBeLessThanOrEqual(maxBlocks);
      expect(lights.length).toBeLessThanOrEqual(maxLights);
    }
    expect(frames).toEqual(paintings.map((_, i) => i));
    expect(new Set(paintings).size).toBe(8);
  });

  it('leaves the running and flying lanes clear between the deck and the arches', () => {
    for (let i = 0; i < lapSections; i++) {
      const { blocks } = bridgeSpan(i, false);
      const collisions = blocks.filter(([x, y, , w, h, , , angle = 0]) => {
        const c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle));
        const dy = (w * s + h * c) / 2;
        return y + dy > 0.35 && y - dy < 112 && Math.abs(x) - (w * c + h * s) / 2 < half;
      });
      expect(collisions, 'Section ' + i).toEqual([]);
    }
  });
});
