import type { SkinViewer } from 'skinview3d';
import type { Gaze } from './avatar-motion';

// Only animate a matching pair of unobstructed 2×1 eyes. Leave masks,
// glasses, high-resolution artwork and nonstandard face layouts alone.
export function findEyeRow(pixels: Uint8ClampedArray) {
  const at = (x: number, y: number) => (y * 64 + x) * 4;
  const difference = (a: number, b: number) =>
    Math.max(...[0, 1, 2].map((i) => Math.abs(pixels[a + i] - pixels[b + i])));
  const light = (p: number) => Math.min(pixels[p], pixels[p + 1], pixels[p + 2]);
  for (const y of [12, 11]) {
    const white = at(9, y);
    const iris = at(10, y);
    if (light(white) < 185 || light(white) - light(iris) < 70) continue;
    if (difference(white, at(14, y)) > 24 || difference(iris, at(13, y)) > 24) continue;
    if ([9, 10, 13, 14].some((x) => pixels[at(x + 32, y) + 3] || pixels[at(x, y) + 3] !== 255)) continue;
    if ([9, 10, 13, 14].some((x) => difference(at(x, y + 1), at(x, y)) < 28)) continue;
    return y;
  }
  return null;
}

// Called immediately after loadSkin, before the texture's first render.
// Animate only a local preview copy, keeping both the source and UVs intact.
export function prepareEyes(viewer: SkinViewer) {
  const source = viewer.skinCanvas;
  const map = viewer.playerObject.skin.map;
  if (!map || source.width !== 64 || source.height !== 64) return null;
  let pixels: Uint8ClampedArray | undefined;
  try {
    pixels = source.getContext('2d')?.getImageData(0, 0, 64, 64).data;
  } catch {
    // A blocked canvas read must never replace a player's skin.
    return null;
  }
  if (!pixels) return null;
  const row = findEyeRow(pixels);
  if (row === null) return null;

  const copy = document.createElement('canvas');
  const scale = 4;
  copy.width = copy.height = source.width * scale;
  const ctx = copy.getContext('2d');
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(source, 0, 0, copy.width, copy.height);
  map.image = copy;
  map.needsUpdate = true;
  let last = -1;
  return (gaze: Gaze | null) => {
    if (!gaze) {
      ctx.drawImage(source, 0, 0, copy.width, copy.height);
      map.needsUpdate = true;
      last = -1;
      return;
    }
    const { x, y, blink } = gaze;
    const dx = Math.round(2 * x);
    const dy = Math.round(y);
    const lid = Math.round(4 * Math.min(1, blink * 1.6));
    const brow = Math.round((gaze.anger ?? 0) * 2);
    const key = brow * 75 + (dx + 2) * 15 + (dy + 1) * 5 + lid;
    if (key === last) return;
    last = key;
    const top = row * scale;
    for (const left of [9, 13]) {
      const outer = left === 9 ? 9 : 14;
      const inner = left === 9 ? 10 : 13;
      const start = left * scale;
      ctx.drawImage(source, outer, row, 1, 1, start, top, 8, 4);
      ctx.drawImage(source, inner, row, 1, 1, start + 2 + dx, top + Math.max(0, dy), 4, 4 - Math.abs(dy));
      // Furrow the inner corners within the detected eye pixels only.
      if (brow) {
        ctx.fillStyle = '#36202a';
        const innerStart = left === 9 ? 5 : 0;
        ctx.fillRect(start + (left === 9 ? 1 : 0), top, 7, 1);
        ctx.fillRect(start + innerStart, top + 1, 3, 1);
        if (brow === 2) ctx.fillRect(start + (left === 9 ? 7 : 0), top + 2, 1, 1);
      }
      if (lid) ctx.drawImage(source, inner, row + 1, 1, 1, start, top, 8, lid);
    }
    map.needsUpdate = true;
  };
}
