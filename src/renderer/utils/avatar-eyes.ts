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
  if (!map) return null;
  const atlas = createEyeAtlas(source,() => { map.needsUpdate = true; });
  if (!atlas) return null;
  map.image = atlas.canvas;
  map.needsUpdate = true;
  return atlas.update;
}

// Canvas2D and WebGL share the same eye geometry and untouched source.
export function createEyeAtlas(source:HTMLCanvasElement, notify?:()=>void) {
  if (source.width !== 64 || source.height !== 64) return null;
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
  let last = -1;
  const update = (gaze: Gaze | null) => {
    if (!gaze) {
      ctx.drawImage(source, 0, 0, copy.width, copy.height);
      notify?.();
      last = -1;
      return;
    }
    const { x, blink } = gaze;
    // Keep the native iris shape and horizontal spacing. The head handles
    // large turns. A slight glance is enough on an eight-pixel face.
    const dx = Math.max(-1,Math.min(1,Math.round(x * 1.25)));
    const lid = Math.round(4 * Math.min(1, blink * 1.3));
    const brow = Math.round((gaze.anger ?? 0) * 2);
    const key = (brow * 3 + dx + 1) * 5 + lid;
    if (key === last) return;
    last = key;
    const top = row * scale;
    for (const left of [9, 13]) {
      const leftEye = left === 9;
      const outer = leftEye ? 9 : 14;
      const inner = leftEye ? 10 : 13;
      const start = left * scale;
      ctx.drawImage(source,left,row-1,2,1,start,top-4,8,4);
      ctx.drawImage(source, outer, row, 1, 1, start, top, 8, 4);
      const iris = (leftEye ? 3 : 1) + dx;
      ctx.drawImage(source, inner, row, 1, 1, start + iris, top, 4, 4);
      // A stepped brow starts above the eye so the pupil never flattens into a slit.
      if (brow) {
        ctx.fillStyle = 'rgba(39, 25, 21, .94)';
        const step = (x:number,y:number,w:number,h:number) =>
          ctx.fillRect(start + (leftEye ? x : 8 - x - w), top + y, w, h);
        step(0,-2,3,1);
        step(3,-1,3,brow);
        step(6,brow-2,2,1);
      }
      if (lid) ctx.drawImage(source, inner, row + 1, 1, 1, start, top, 8, lid);
    }
    notify?.();
  };
  return {canvas:copy,update};
}
