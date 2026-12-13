import { laneWidth, metre } from './pose';
import { lapSections, routeAt, sectionLength, type Region } from './route';

export type Block = [x: number, y: number, z: number, w: number, h: number, d: number, color: number, roll?: number];
export const span = sectionLength * metre;
export const half = laneWidth * 1.5;
export const maxBlocks = 480;
export const maxLights = 16;
const snow = 0xf1f6ff, timber = 0x643821, oak = 0xb37038, slate = 0x343447, brass = 0xeeb24c;
const flags = [0xdf4640, 0x4279b4, 0xffbe36, 0x42a66f];
const sides = [-1, 1];

// A section is rebuilt only when it moves from behind the camera to the horizon.
// Keep the three lanes clear, including the space above them for flight.
class Section {
  blocks: Block[] = [];
  lights: Block[] = [];

  box(...block: Block) { this.blocks.push(block); }
  glow(x: number, y: number, z: number, tint: number, size = 42) {
    this.lights.push([x, y, z, size, size, 1, tint]);
  }

  lantern(x: number, y: number, z: number, tint: number) {
    this.box(x, y, z, 6, 9, 6, tint);
    this.box(x, y, z, 6.3, 5, 6.3, tint === 0x58e7ff ? 0xe4ffff : 0xffefaf);
    for (const d of sides) this.box(x, y + d * 5, z, 8, 2, 8, slate);
    this.glow(x, y, z + 4, tint, 39);
  }

  road(place: Region, part: number) {
    const { id, trim, rim, paving, lamp } = place;
    const deck = id === 'harbour' || id === 'sunset';
    const inside = id === 'hall' || id === 'throne';
    const frosty = id === 'watch' || id === 'pass';
    const field = id === 'fair';
    this.box(0, -5.25, 0, half * 2 + 2, 10, span, rim);
    const count = deck ? 16 : 8;
    const length = span / count;
    for (let j = 0; j < count; j++) {
      const z = (j + 0.5) * length - span / 2;
      for (let lane = -1; lane <= 1; lane++) {
        const x = lane * laneWidth;
        const n = j * 7 + lane * 5 + part * 13 + 12;
        this.box(x, -0.5, z, laneWidth - 0.18, 1, length - 0.28, paving[n % 3]);
        if (deck) {
          this.box(x + (n % 2 ? -15 : 15), 0, z, 1.4, 0.14, 1.4, rim);
          this.box(x + n % 9 - 4, 0, z + 3, 6 + n % 7, 0.09, 0.8, paving[(n + 1) % 3]);
        } else if (id === 'hall') {
          this.box(x + n % 21 - 10, 0, z - 6, 3, 0.1, 3, 0xdbb2ff);
          this.box(x + n % 17 - 8, 0, z + 5, 5, 0.1, 2, 0xb493df);
        } else {
          this.box(x + n % 23 - 11, 0, z + 4, 6, 0.12, 2.5, paving[(n + 1) % 3]);
          this.box(x + 10 - n % 5 * 4, 0, z - 6, 3, 0.1, 3, paving[(n + 2) % 3]);
        }
      }
    }
    for (const side of sides) {
      const x = (half + 4) * side;
      this.box(side * 19, 0, 0, 1.6, 0.27, span, rim);
      this.box(x, 0, 0, 8, 5, span, rim);
      this.box(x, 2.6, 0, 8, 1, span, frosty ? snow : trim);
      this.box(side * 53, 0, 0, 1.3, 0.2, span, trim);
      if (deck || frosty || id === 'marble') {
        this.box(x, 10, 0, 2, 3, span, rim);
        this.box(x, 12, 0, 2, 1, span, frosty ? snow : trim);
      }
      for (let j = -2; j < 2; j++) {
        const z = j * 48;
        this.box(side * 19, 0.16, z, 2.3, 0.2, 20, trim);
        if (!inside && !field) {
          this.box(x, 7, z, 5, 14, 5, rim);
          this.box(x, 14, z, 6, 2, 6, frosty ? snow : trim);
        }
      }
      const z = side * 48;
      const height = inside ? 22 : field ? 16 : 30;
      this.box(x, height / 2, z, 4, height, 4, rim);
      this.box(x, height - 4, z, 5, 2, 5, inside ? trim : brass);
      this.lantern(x, height + 5, z, lamp);
    }
  }

  flag(x: number, y: number, z: number, color: number, side: number) {
    this.box(x, y + 15, z, 2, 34, 2, timber);
    this.box(x + side * 6, y + 25, z, 12, 13, 2, color);
    this.box(x + side * 16, y + 22, z, 9, 12, 2, color);
    this.box(x, y + 33, z, 3, 3, 3, brass);
  }

  water(side: number, sunset: boolean, part: number) {
    const colors = sunset ? [0xac603b, 0xe59a48, 0xffd476, 0x8d4937] : [0x5794ac, 0x80bace, 0xbde4ec, 0x43839c];
    this.box(side * 368, -16, 0, 624, 3, span, colors[0]);
    for (let j = 0; j < 40; j++) {
      const n = j * 43 + part * 31;
      this.box(side * (84 + n % 277), -14.5, (j * 71 % 186) - 93, 8 + n % 30, 0.28, 1 + n % 4, colors[1 + n % 3]);
    }
  }

  // The broadside faces the runner. Stepped canvas, stays, hull and bowsprit.
  ship(x: number, z: number, side: number, color: number) {
    this.box(x, -8, z, 126, 14, 40, 0x432936);
    this.box(x, 1, z, 145, 10, 48, timber);
    this.box(x, 6, z, 155, 4, 51, oak);
    this.box(x, 13, z, 2, 9, 46, timber);
    this.box(x, 13, z + 21, 144, 2, 2, oak);
    for (let j = -4; j <= 4; j++) this.box(x + j * 16, 10, z + 21, 2, 8, 2, timber);
    this.box(x - side * 70, 12, z, 51, 3, 3, oak, -side * 0.25);
    this.box(x + side * 45, 15, z, 41, 16, 36, 0x905635);
    this.box(x + side * 45, 24, z, 44, 4, 39, timber);
    for (let j = -1; j <= 1; j++) this.box(x + side * 45 + j * 12, 16, z + 18, 7, 7, 2, 0xffc36a);
    this.box(x, 58, z, 4, 108, 4, timber);
    this.box(x, 82, z, 86, 3, 4, oak);
    this.box(x, 32, z, 97, 3, 4, oak);
    for (let i = 0; i < 8; i++) {
      this.box(x + side * (23 - i * 1.5), 36 + i * 8, z + 4, 42 - i * 3, 8, 2, i === 6 ? color : 0xfff4d6);
      this.box(x - side * (32 - i * 3.8), 36 + i * 8, z, 54 - i * 7, 8, 2, 0xffedc6);
    }
    this.box(x - side * 47, 60, z + 1, 1.3, 133, 1.3, timber, -side * 0.77);
    this.flag(x, 101, z, color, side);
  }

  stall(x: number, z: number, fabric: number) {
    this.box(x, -6, z, 67, 12, 54, oak);
    this.box(x, 10, z, 50, 18, 20, timber);
    this.box(x, 20, z, 55, 3, 25, 0xd79652);
    for (const side of sides) {
      for (const end of sides) this.box(x + side * 25, 21, z + end * 19, 4, 44, 4, timber);
      for (let i = 0; i < 7; i++) {
        const tint = i % 2 === 0 ? fabric : 0xfff9e6;
        this.box(x + (i - 3) * 10, 47, z + side * 14, 10, 6, 28, tint);
        this.box(x + (i - 3) * 10, 42, z + side * 27, 10, 7, 4, tint);
      }
    }
    this.lantern(x, 34, z + 23, 0xffb642);
  }

  quay(side: number, part: number) {
    this.water(side, false, part);
    const jetty = (part % 2 === 0) === (side > 0);
    if (!jetty) {
      this.ship(side * (201 + part * 14), -38, side, part % 2 ? 0xbf3b30 : 0x235887);
      return;
    }
    this.box(side * 160, -5, 0, 194, 9, 119, 0xb27340);
    this.stall(side * 148, -24, snow);
    this.flag(side * 203, 44, -44, 0x212535, side);
    this.box(side * 203, 21, -44, 3, 50, 3, oak);
    for (let j = 0; j < 5; j++) {
      const x = side * (82 + j * 41);
      this.box(x, -4, 53, 6, 42, 6, timber);
      this.box(x, 17, 53, 7, 2, 7, oak);
      if (j) this.box(x - side * 20, 12, 53, 41, 3, 3, 0x90502a);
    }
    for (let i = 0; i < 2; i++) {
      const x = side * (102 + i * 23);
      this.box(x, 9, 21, 21, 18, 19, 0xb67528);
      this.box(x, 13, 21, 22, 2, 20, timber);
      this.box(x, 13, 31, 3, 5, 2, brass);
    }
  }

  house(x: number, y: number, z: number, roof: number, winter = false) {
    this.box(x, y + 6, z, 86, 14, 70, 0x76655e);
    this.box(x, y + 32, z, 83, 42, 67, 0xb67644);
    this.box(x + 26, y + 74, z - 10, 12, 43, 12, 0x634c48);
    this.box(x + 26, y + 96, z - 10, 16, 5, 16, 0x948177);
    for (let i = 0; i < 6; i++) {
      const width = 100 - 16 * i;
      this.box(x, y + 53 + i * 6, z, width, 7, 84, roof);
      this.box(x, y + 56 + i * 6, z, width + 1, 2, 85, winter ? snow : 0xb66e43);
      this.box(x, y + 53 + i * 6, z + 37, width - 12, 7, 3, 0x784120);
    }
    this.box(x, y + 20, z + 34, 16, 33, 3, timber);
    this.box(x, y + 65, z + 40, 12, 13, 2, 0xffc86c);
    for (const s of sides) {
      for (const end of sides) {
        this.box(x + s * 39, y + 30, z + end * 33, 6, 46, 6, timber);
        this.box(x + s * 42, y + 30, z + end * 13, 2, 17, 13, 0xffc86c);
        this.box(x + s * 42, y + 30, z + end * 13, 3, 2, 14, timber);
      }
      this.box(x + s * 23, y + 29, z + 34, 16, 17, 2, 0xffd579);
      this.box(x + s * 23, y + 29, z + 35, 2, 18, 2, timber);
      this.box(x + s * 23, y + 29, z + 35, 17, 2, 2, timber);
    }
  }

  fair(side: number, part: number) {
    const n = 2 * part + (side > 0 ? 1 : 0);
    this.box(side * 228, -9, 0, 334, 15, span, 0x83ab45);
    this.box(side * 248, 2, 0, 163, 10, span, 0x659739);
    if (n === 0 || n === 5) {
      // Crossed beams and a tall triangular timber facade.
      const x = side * 187;
      for (let j = 0; j < 13; j++) {
        this.box(x, 5 + j * 8, -17, 189 - j * 14, 8, 83, j % 2 ? 0xce8643 : 0xe3a85c);
      }
      for (const s of sides) this.box(x + s * 36, 65, -17, 10, 182, 91, 0x864328, s * 0.73);
      this.box(x, 21, 26, 26, 42, 3, timber);
    } else {
      this.house(side * 224, 7, -20, 0x706351);
      this.stall(side * 121, -22, flags[n % 4]);
    }
    for (let i = 0; i < 8; i++) {
      const x = side * (82 + i * 14);
      this.box(x, 3, 61, 12, 8 + i % 3, 46, i % 3 ? 0xe4ac32 : 0xffd559);
      for (let j = 0; j < 4; j++) {
        this.box(x + (j % 3 - 1) * 3, 10, 43 + j * 11, 3, 5 + (j + i) % 6, 4, 0xffde62);
      }
    }
    for (let i = 0; i < 13; i++) {
      const z = i * 14 - 86;
      const x = side * (70 + i % 3 * 4);
      this.box(x, 2, z, 2, 6, 2, 0x457b34);
      this.box(x, 6, z, 4, 4, 4, [0xf84e41, 0xffdc58, 0xffeee2, 0x62cfff][i % 4]);
    }
    if (n === 3) {
      this.box(side * 105, 32, 16, 48, 66, 10, 0x342342);
      this.box(side * 105, 32, 22, 32, 50, 3, 0xad45ea);
      this.glow(side * 105, 34, 25, 0xbc4bff, 66);
    }
    this.flag(side * 95, 31, -68, flags[(part + Number(side > 0)) % 4], side);
    this.box(side * 95, 16, -68, 3, 35, 3, timber);
    if (part === 2) {
      // The village's giant face gate. Leave headroom even for the glider.
      this.box(side * 85, 75, -78, 34, 150, 22, 0xb78556);
      this.box(side * 50, 166, -78, 104, 72, 22, 0xc79a5d);
      this.box(side * 50, 206, -78, 104, 15, 24, 0x302233);
      this.box(side * 42, 165, -65, 53, 43, 6, snow);
      this.box(side * 35, 164, -61, 19, 25, 4, 0x242032);
      this.box(side * 32, 193, -59, 60, 9, 5, 0x4a332d, side * 0.15);
    }
  }

  marble(side: number, part: number) {
    this.water(side, false, part);
    const x = side * 169;
    const temple = (part % 2 === 0) === (side > 0);
    this.box(x, -7, -3, 191, 17, 153, 0x99b2bf);
    for (let i = 0; i < 4; i++) this.box(x, 3 + i * 3, -12, 182 - 10 * i, 4, 128 - i * 8, 0xf6f2e5);
    if (temple) {
      this.box(x, 50, -29, 126, 78, 51, 0xa6accf);
      this.box(x, 49, -2, 61, 74, 8, 0x544286);
      for (let j = -3; j <= 3; j++) {
        const a = x + j * 21;
        this.box(a, 53, 28, 10, 80, 11, 0xfff7f0);
        this.box(a, 53, 34, 3, 80, 1, 0xe1dae0);
        for (const y of [17, 87]) this.box(a, y, 28, 17, 8, 17, 0xffffff);
      }
      this.box(x, 95, -10, 161, 10, 103, 0xf8eadf);
      for (let j = 0; j < 6; j++) {
        this.box(x, 103 + j * 6, -10, 162 - j * 26, 6, 100, 0xf1e7e1);
        this.box(x, 103 + j * 6, 41, 130 - j * 25, 6, 3, 0x694eb4);
      }
      this.box(x, 114, 44, 13, 13, 3, brass, Math.PI / 4);
    } else {
      this.box(x, 48, -18, 130, 77, 111, 0xe2e2eb);
      for (const y of [47, 87]) this.box(x, y, -18, 133, 5, 114, 0xac7663);
      for (let j = -2; j <= 2; j++) {
        for (const y of [32, 69]) this.box(x + j * 24, y, 38, 12, 17, 3, 0x7693ac);
        this.box(x - side * 65, 69, j * 20 - 18, 2, 16, 10, 0x7791a5);
      }
      this.box(x, 31, 39, 20, 31, 2, timber);
    }
    if (part === 2 && side === -1) {
      // Tiered ivory monument with the little grey figure from the hilltop.
      for (let i = 0; i < 8; i++) this.box(-108, 7 + 8 * i, 57, 48 - i * 5, 8, 48 - i * 5, 0xffe7b4);
      this.box(-108, 80, 57, 14, 34, 11, 0x6f7788);
      this.box(-108, 103, 57, 17, 17, 17, 0xa4aab2);
      this.box(-108, 90, 57, 39, 7, 9, 0x989aa4);
      this.box(-108, 89, 63, 4, 7, 2, 0xd53e38);
    }
  }

  port(side: number, part: number) {
    if ((part < 2) === (side < 0)) {
      this.water(side, true, part);
      if (part % 2 === 0) this.ship(side * 206, 4, side, 0xc84834);
      else {
        // Dockside hoist, hanging rope and a pallet.
        this.box(side * 130, 0, -18, 145, 8, 86, 0xa05b36);
        this.box(side * 163, 48, -16, 13, 100, 12, timber);
        this.box(side * 134, 93, -16, 109, 7, 7, oak);
        this.box(side * 140, 73, -16, 8, 55, 8, timber, side * 0.79);
        this.box(side * 95, 72, -16, 1.5, 46, 2, 0x432530);
        this.box(side * 95, 39, -16, 23, 21, 21, oak);
        this.box(side * 95, 39, -16, 4, 22, 22, timber);
      }
    } else {
      this.box(side * 183, -15, 0, 225, 28, span, 0x6c5360);
      this.box(side * 227, 13, 0, 125, 43, span, 0x83605b);
      this.house(side * 238, 34, 5, 0x923c29);
      this.house(side * 118, -1, -33, 0x733020);
      this.lantern(side * 92, 42, 12, 0xffaa45);
      this.flag(side * 240, 116, 3, 0x912b31, side);
      for (let j = 0; j < 6; j++) this.box(side * 113, 1 + j * 2, 20 + j * 8, 54, 6, 8, oak);
    }
  }

  hall(side: number, part: number, dark: boolean) {
    const x = side * 114;
    const base = dark ? 0x211f31 : 0x815330;
    const post = dark ? 0x3b374a : 0x56331d;
    const trim = dark ? 0x5ce7ff : brass;
    this.box(side * 93, -5, 0, 68, 10, span, dark ? 0x514967 : 0x9b7055);
    this.box(side * 122, 75, 0, 18, 154, span, base);
    this.box(side * 63, 161, 0, 126, 14, span, base);
    for (let j = 0; j < 6; j++) {
      this.box(side * (8 + j * 19), 153, 0, 15, 3, span, post);
      this.box(x - side * 1.4, 12 + j * 25, 0, 3, 1.8, span, post);
    }
    for (let i = 0; i < 8; i++) {
      this.box(side * 84, 0, i * 24 - 84, 35, 0.5, 22, i % 2 ? post : base);
    }
    this.box(side * 93, 71, -73, 27, 144, 25, post);
    this.box(side * 93, 71, -59, 14, 144, 4, base);
    for (const y of [8, 18, 108, 137]) {
      this.box(side * 93, y, -73, 37, 7, 33, post);
      this.box(side * 93, y + 4, -73, 38, 2, 34, y === 18 ? trim : base);
    }
    if (dark && part === 1) {
      // Tiered silver seats with a turquoise carpet and two soul lanterns.
      for (let j = 0; j < 4; j++) {
        this.box(side * (86 + j * 4), j * 5, 16, 40 - j * 8, 9, 54, 0xb6bbd0);
        this.box(side * (86 + j * 4), j * 5 + 5, 16, 40 - j * 8, 2, 26, 0x2698b7);
      }
      for (const end of sides) {
        this.box(side * 98, 47, 16 + end * 19, 11, 64, 8, 0xd9dbe9);
        this.lantern(side * 98, 84, 16 + end * 19, trim);
      }
      this.box(side * 98, 45, 16, 9, 55, 31, 0x267588);
      this.box(side * 92, 48, 16, 4, 14, 12, 0xf4f7ff);
    }
    this.box(side * 52, 143, -73, 105, 12, 32, post);
    this.box(side * 83, 129, -73, 16, 56, 26, post, side * 0.82);
    this.box(side * 66, 133, -73, 2, 10, 2, post);
    this.lantern(side * 66, 125, -73, dark ? 0x58e7ff : 0xffac3a);
    if (dark) {
      // Blackstone, cold braziers and the white diamonds of the throne hall.
      for (let i = 0; i < 4; i++) {
        const z = i * 37 - 31;
        this.box(side * 104, 67, z, 12, 134, 25, i % 2 ? base : post);
        if (part !== 1 || i === 0 || i === 3) {
          this.box(side * 78, 10, z, 11, 21, 10, slate);
          this.lantern(side * 78, 24, z, 0x58e7ff);
        }
      }
      this.box(side * 89, 73, -55, 33, 57, 3, 0x131727);
      this.box(side * 89, 91, -53, 33, 22, 2, 0x1f98ae);
      this.box(side * 89, 79, -51, 14, 14, 2, 0xe5f6ff, Math.PI / 4);
      if (part === 0 || part === 3) {
        this.box(side * 90, 66, -31, 39, 132, 12, 0x6f4327);
        for (let j = 0; j < 4; j++) this.box(side * 90, 15 + j * 32, -23, 40, 3, 5, slate);
        this.box(side * 90, 84, -21, 23, 23, 3, 0x168a9b, Math.PI / 4);
        this.box(side * 90, 84, -19, 14, 14, 2, trim, Math.PI / 4);
      }
    } else {
      // A wood and gold frame on the inside wall. The image is a separate
      // textured plane facing the road, with a low cyan runner underneath.
      this.box(side * 112, 68, 10, 6, 66, 113, 0x372132);
      this.box(side * 109, 68, 10, 2, 59, 106, brass);
      this.box(side * 91, 17, 10, 28, 6, 112, timber);
      this.box(side * 91, 20, 10, 14, 1, 112, 0x209eb0);
      for (const end of sides) {
        this.box(side * 88, 9, 10 + end * 46, 6, 18, 6, timber);
        this.lantern(side * 88, 26, 10 + end * 46, 0xffad45);
      }
      const a = side * 91;
      this.box(a, 67, -54, 26, 45, 3, 0x301c32);
      for (const d of sides) this.box(a, 67, -51, 5, 44, 2, 0xb92d2a, d * 0.54);
      this.box(a, 67, -49, 14, 14, 2, brass, Math.PI / 4);
      this.box(a, 67, -47, 8, 8, 2, 0x6b2f2c);
      this.box(a, 67, -45, 5, 5, 2, 0xffde60);
    }
  }

  pine(x: number, y: number, z: number, size: number, night: boolean) {
    this.box(x, y + size * 0.23, z, size * 0.1, size * 0.53, size * 0.1, timber);
    for (let i = 0; i < 4; i++) {
      const w = size * (0.53 - i * 0.13);
      const top = y + size * (0.4 + 0.19 * i);
      this.box(x, top - size * 0.09, z, w, size * 0.2, w, night ? 0x142a42 : 0x295756);
      this.box(x, top, z, w + 0.8, size * 0.08, w + 0.8, night ? 0x8599bf : snow);
    }
  }

  mountains(side: number, part: number, night: boolean, beyondFinish: boolean) {
    const stone = night ? 0x354466 : 0x927f75;
    const cap = night ? 0x728bb8 : 0xf4f4fa;
    const n = 2 * part + Number(side > 0);
    this.box(side * 181, -31, 0, 219, 48, span, stone);
    this.box(side * 181, -7, 0, 220, 6, span, cap);
    for (let i = 0; i < 4; i++) {
      const z = -72 + i * 48;
      for (let j = 0; j < 5; j++) {
        const a = (i * 17 + j * 29 + n * 11) % 31;
        const y = night ? 1 + a * 0.45 + j * (side > 0 ? 19 : 4)
          : 12 + a + j * (side > 0 ? 29 : 13);
        const x = side * (186 + j * 33 + a);
        this.box(x, y / 2 - 4, z, 64, y + 10, 48, stone);
        this.box(x, y + 3, z, 65, 6, 49, cap);
      }
    }
    if (beyondFinish) {
      this.pine(side * 144, -5, -28, 54, false);
      return;
    }
    // The night valley opens toward the distant beacon on the left.
    // One tall, tapering watchtower overlooks a cluster of snowy cottages.
    if (night) {
      if (n === 5) {
        const x = side * 138;
        for (let i = 0; i < 5; i++) {
          const w = 54 - i * 6;
          const y = i * 38 + 13;
          this.box(x, y, -25, w, 39, w, stone);
          this.box(x, y + 19, -25, w + 5, 6, w + 5, slate);
          for (const s of sides) {
            this.box(x + s * (w / 2 - 4), y + 6, w / 2 - 25, 6, 9, 4, 0xffc682);
            this.box(x + s * (w / 2 - 1), y - 1, -25, 7, 38, w, 0x243254);
          }
          this.glow(x, y + 6, w / 2 - 21, 0xffa03a, 72);
        }
        this.flag(x, 187, -25, 0x3885a9, side);
      } else if (n === 1 || n === 6) {
        this.house(side * 131, -4, -32, 0x402c42, true);
      } else {
        this.pine(side * 119, -5, -40, 52 + n * 4, true);
        this.pine(side * 153, -5, -62, 108 - n * 6, true);
        // A string of warm lamps climbs the mountainside.
        for (let j = 0; j < 5; j++) {
          const x = side * (176 + j * 31);
          const y = 18 + j * (side > 0 ? 19 : 4);
          this.box(x, y - 9, j * 29 - 58, 2, 16, 2, timber);
          this.lantern(x, y, j * 29 - 58, 0xffbd63);
        }
      }
    } else if (n === 0 || n === 5 || n === 11) {
      this.house(side * 126, -4, -34, 0x73412d, true);
    } else if (n % 3 === 1) {
      // Exposed stone piers of the mountain aqueduct.
      for (let j = 0; j < 3; j++) {
        const z = j * 64 - 64;
        this.box(side * 146, 39, z, 30, 91, 27, stone);
        this.box(side * 146, 82, z, 35, 13, 55, stone);
      }
      this.box(side * 146, 94, 0, 36, 15, span, stone);
      this.box(side * 146, 103, 0, 37, 4, span, snow);
    } else {
      const x = side * 126;
      const height = 102;
      this.box(x, height / 2 - 6, -24, 55, height + 2, 54, stone);
      for (let y = 22; y < height; y += 39) {
        this.box(x, y, -24, 60, 5, 60, slate);
        this.box(x, y + 4, -24, 61, 3, 61, cap);
        for (const s of sides) this.box(x + s * 12, y - 12, 4, 6, 13, 2, 0xffbd63);
      }
      this.box(x, height, -24, 68, 14, 67, stone);
      for (let j = -2; j <= 2; j++) {
        this.box(x + j * 14, height + 11, 3, 9, 13, 11, stone);
        this.box(x + j * 14, height + 18, 3, 10, 3, 12, cap);
      }
      this.flag(x, height + 7, -21, 0xc43336, side);
    }
    if (!night || n % 2) this.pine(side * (99 + n % 3 * 9), -5, 53, 58 + n % 4 * 12, night);
    if (n % 3 === 0) this.pine(side * 151, -5, 71, 64, night);
    if (!night && part === 3) {
      this.box(side * 88, 65, -80, 27, 144, 24, stone);
      this.box(side * 66, 143, -80, 17, 47, 23, stone, side * 0.84);
      this.box(side * 47, 151, -80, 95, 20, 25, stone);
      this.box(side * 47, 164, -80, 95, 6, 26, snow);
      this.flag(side * 83, 166, -80, 0xc53536, side);
      for (let i = 0; i < 4; i++) {
        this.box(side * (12 + i * 22), 171, -80, 13, 11, 21, stone);
        this.box(side * (12 + i * 22), 178, -80, 14, 4, 22, snow);
      }
      this.box(side * 89, 114, -66, 18, 42, 2, 0xbf3436);
      this.box(side * 89, 119, -64, 9, 9, 2, brass, Math.PI / 4);
    }
  }
}

export function bridgeSpan(index: number, daily: boolean) {
  const section = Math.max(0, daily ? Math.min(index, lapSections - 1) : index % lapSections);
  const place = routeAt(section * sectionLength).place;
  const part = section - place.start;
  const scene = new Section();
  scene.road(place, part);
  for (const side of sides) {
    switch (place.id) {
      case 'harbour': scene.quay(side, part); break;
      case 'fair': scene.fair(side, part); break;
      case 'marble': scene.marble(side, part); break;
      case 'sunset': scene.port(side, part); break;
      case 'hall': case 'throne': scene.hall(side, part, place.id === 'throne'); break;
      case 'watch': case 'pass': scene.mountains(side, part, place.id === 'watch', daily && index >= lapSections); break;
    }
  }
  return { blocks: scene.blocks, lights: scene.lights, gallery: place.id === 'hall' ? part : null };
}
