import { zoneLength, zones } from './run';

export type Block = [x: number, y: number, z: number, w: number, h: number, d: number, color: number, roll?: number];

export const biome = (at: number) => Math.floor(Math.max(0, at) / zoneLength) % zones.length;

export const paving = [
  [0xbfd8ed, 0xbad3eb, 0xc8dff0, 0xb6d2ea, 0xc3dced],
  [0x9386bb, 0xa79ccc, 0xa399d4, 0x9c8fc6, 0x948acc],
  [0xf0c48e, 0xe5b980, 0xf0c896, 0xeabc88, 0xe4b581],
];

// Large landmarks are baked into the same instanced spans as the road.
export function grotto(out: Block[], lights: Block[], side: number, n: number) {
  const x = (value: number) => side * value;
  out.push([x(196), -2, 0, 235, 58, 192, 0x312759],
    [x(246), 89, 0, 145, 216, 192, 0x231d48],
    [x(192), 156, 0, 163, 62, 192, 0x38295e]);
  for (let i = 0; i < 6; i++) {
    const z = -80 + i * 32;
    const size = 24 + (n * 11 + i * 17) % 60;
    const dx = 104 + (n * 17 + i * 13) % 43;
    out.push([x(dx + 36), 28, z, 52, 50 + size, 32, i % 2 ? 0x453070 : 0x322764]);
    const hue = i % 3 ? 0xb165ef : 0x41e6ee;
    const angle = (i % 2 ? -0.17 : 0.2) * side;
    out.push([x(dx), size / 2, z, 16, size, 16, hue, angle],
      [x(dx - 3), size / 2, z + 9, 4, size, 2, 0xf1cfff, angle],
      [x(dx) - Math.sin(angle) * size / 2, size, z, 14, 14, 13, hue, Math.PI / 4]);
    lights.push([x(dx), size, z + 13, 80, 80, 1, hue]);
  }
  if (n % 2 === 0) {
    out.push([x(78), 41, 8, 17, 85, 25, 0x342b60],
      [x(49), 97, 8, 16, 78, 25, 0x493379, side * 0.92],
      [x(78), 41, 21, 3, 85, 2, 0x8befff], [x(49), 97, 21, 3, 78, 2, 0x8befff, side * 0.92],
      [x(10), 120, 8, 22, 18, 25, 0x573683], [x(10), 120, 21, 22, 3, 2, 0xf0b4ff]);
  }
}

export function skyport(out: Block[], lights: Block[], side: number, n: number) {
  const x = side * (152 + (n * 17) % 72);
  for (let i = 0; i < 4; i++) {
    out.push([x + side * (i - 1) * 46, -39 - (i * 13 + n) % 28, i * 42 - 66, 164, 32, 118, 0xffedcb]);
  }
  if (n % 4 === 0) {
    // Copper airship with a suspended cabin, tail fins and brass bands.
    const y = 75 + (n * 5) % 25;
    for (let j = -3; j <= 3; j++) {
      const size = 66 - Math.abs(j) ** 2 * 5;
      out.push([x, y, j * 20, size, size, 20, Math.abs(j) === 2 ? 0xa75137 : 0xec9743],
        [x, y + 2, j * 20, size + 1, 9, 20, 0xffecab]);
    }
    for (const dz of [-19, 19]) {
      out.push([x, y - 36, dz, 3, 22, 3, 0x483153],
        [x - side * 13, y - 49, dz, 2, 7, 8, 0xffdd7f]);
    }
    out.push([x, y - 50, 0, 24, 14, 54, 0x633a39], [x, y, -64, 9, 55, 25, 0x9e3840],
      [x, y, -64, 52, 5, 25, 0xc96641]);
  } else {
    const y = (n * 15 % 44) - 16;
    const brass = 0xeb9345;
    out.push([x, y - 26, 0, 91, 43, 86, 0x553354], [x, y - 53, 0, 60, 16, 56, 0x422c4d],
      [x, y, 0, 99, 13, 92, 0x397575], [x, y + 26, 0, 36, 45, 40, 0x804148],
      [x, y + 48, 0, 45, 8, 46, brass], [x, y + 60, 0, 26, 17, 26, 0xffc062],
      [x, y + 73, 0, 39, 10, 39, 0x204453], [x, y + 82, 0, 22, 8, 21, 0x27686c]);
    for (let i = 0; i < 3; i++) out.push([x - 18 * side, y + 22 + i * 7, 0, 3, 3, 24, brass]);
    lights.push([x, y + 61, 15, 76, 76, 1, 0xffb235]);
  }
}
