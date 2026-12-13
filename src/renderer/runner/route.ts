// One world section is twelve metres. Both renderers use the same boundaries.
// The last leg extends past the daily finish so the next harbour is not
// visible from the finish line. The scenery never consumes the course RNG.
export const sectionLength = 12;
export const regions = [
  { id: 'harbour', name: 'Парусная гавань', start: 0,
    fog: 0xd6cbd1, paving: [0xd5a269, 0xe1b27a, 0xdba76f], rim: 0x864629, trim: 0xffe5a3, lamp: 0xffae40 },
  { id: 'fair', name: 'Деревенская ярмарка', start: 4,
    fog: 0xf8d7a2, paving: [0xd6b277, 0xe2bc7d, 0xddb376], rim: 0x835839, trim: 0xffedba, lamp: 0xffb746 },
  { id: 'marble', name: 'Белая набережная', start: 8,
    fog: 0xc6dcea, paving: [0xd3dfec, 0xc1d4e5, 0xc8d7eb], rim: 0x7284a8, trim: 0xffffef, lamp: 0xffcd63 },
  { id: 'sunset', name: 'Старый порт', start: 12,
    fog: 0xffbe7f, paving: [0xb2784e, 0xc4885c, 0xc68452], rim: 0x6c3c34, trim: 0xffdc8d, lamp: 0xff9036 },
  { id: 'hall', name: 'Аметистовая галерея', start: 16,
    fog: 0x604052, paving: [0x8968b0, 0x7856a1, 0x9778bf], rim: 0x473254, trim: 0xffdd9a, lamp: 0xff9944 },
  { id: 'throne', name: 'Чёрная цитадель', start: 20,
    fog: 0x23263e, paving: [0x277088, 0x286780, 0x287590], rim: 0x24344e, trim: 0x98eeff, lamp: 0x58e7ff },
  { id: 'watch', name: 'Ночной дозор', start: 24,
    fog: 0x38466b, paving: [0x7e91ba, 0x8fa3c9, 0x8299c6], rim: 0x384467, trim: 0xd7edff, lamp: 0xffb041 },
  { id: 'pass', name: 'Снежный перевал', start: 28,
    fog: 0xe3d5d3, paving: [0xc2d8ea, 0xdae4ef, 0xc9dbee], rim: 0x68728a, trim: 0xfffcf4, lamp: 0xffab41 },
] as const;
export type Region = typeof regions[number];
export const lapSections = 34;
export const lapLength = lapSections * sectionLength;
export const checkpoints = regions.slice(1).map(region => region.start * sectionLength);

export function routeAt(distance: number, daily = false) {
  const metres = Math.max(0, distance);
  const at = daily ? Math.min(metres, lapLength) : metres % lapLength;
  let i = 0;
  while (i + 1 < regions.length && at >= regions[i + 1].start * sectionLength) i++;
  const place = regions[i];
  const next = regions[i + 1] ?? (daily ? place : regions[0]);
  const remaining = (regions[i + 1]?.start ?? lapSections) * sectionLength - at;
  const t = Math.max(0, 1 - remaining / 15);
  return { place, next, mix: t * t * (3 - 2 * t) };
}

export const hex = (color: number) => '#' + color.toString(16).padStart(6, '0');
