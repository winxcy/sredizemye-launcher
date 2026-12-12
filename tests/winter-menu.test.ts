import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../pack/managed');
const config = (file: string) => fs.readFileSync(path.join(root, 'config', file), 'utf8');
const title = config('fancymenu/customization/title_screen_layout.txt');
const loading = config('fancymenu/customization/drippy_loading_overlay_layout.txt');
const early = config('drippyloadingscreen/options.txt');

describe('Winter client menus', () => {
  it('ships each local texture and splash file referenced by both mods', () => {
    for (const layout of [title, loading, early]) {
      const refs = [...layout.matchAll(/\/config\/fancymenu\/assets\/[\w.-]+/g)];
      expect(refs.length).toBeGreaterThan(0);
      for (const [file] of refs) {
        expect(fs.statSync(path.join(root, file)).size, file).toBeGreaterThan(0);
      }
    }
  });

  it('keeps one server action and the standard game controls accessible', () => {
    expect(title.match(/\[action_type:joinserver\] = \{\{SERVER_ADDRESS\}\}/g)).toHaveLength(1);
    const visible = title
      .split(/\n(?:vanilla_button|element|deep_element) \{/)
      .filter((b) => b.includes('navigatable = true'));
    expect(visible).toHaveLength(8);
    const controls = visible.map((block) => {
      expect(block).not.toContain('is_hidden = true');
      expect(block).toContain('anchor_point = mid-left');
      const value = (key: string) => Number(block.match(new RegExp('  ' + key + ' = (-?\\d+)'))?.[1]);
      const x = value('x'),
        y = value('y') + 120;
      return { x, y, right: x + value('width'), bottom: y + value('height') };
    });
    // Minecraft's minimum scaled GUI is 320 × 240. Reserve the bottom for credits.
    for (const [i, a] of controls.entries()) {
      expect(a.x >= 0 && a.y >= 0 && a.right <= 320 && a.bottom <= 220).toBe(true);
      for (const b of controls.slice(i + 1)) {
        expect(a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y).toBe(true);
      }
    }
  });

  it('uses the same game progress for the bar and its percentage', () => {
    expect(loading).toContain('progress_source = {"placeholder":"game_loading_progress"}');
    expect(loading).toContain('source = {"placeholder":"game_loading_progress"}%');
    expect(loading).toContain('smooth_filling_animation = false');
  });
});
