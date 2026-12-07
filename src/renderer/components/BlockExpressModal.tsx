import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, X } from 'lucide-react';
import type { LaunchProgress } from '../../shared/types';
import {
  buildRunnerSkinSprites,
  type RunnerPartSprite,
  type RunnerSkinSprites,
} from '../utils/minecraft-skin-sprites';

interface Props {
  open: boolean;
  onClose: () => void;
  progress: LaunchProgress;
  isPreparingGame: boolean;
  skinDataUrl?: string;
  capeDataUrl?: string;
  skinModel?: 'classic' | 'slim';
}

type GameMode = 'intro' | 'running' | 'paused' | 'over';

interface RouteTheme {
  name: string;
  sky: string;
  haze: string;
  ridge: string;
  grass: string;
}

interface TrackItem {
  z: number;
  l: number;
  type: 'diamond' | 'train' | 'flat' | 'barrier';
  high?: boolean;
  taken?: boolean;
}

const ROUTES: RouteTheme[] = [
  { name: 'Сосновый бор', sky: '#6e86a4', haze: '#e3c191', ridge: '#7e9583', grass: '#8a9965' },
  { name: 'Рыжий каньон', sky: '#cd8d88', haze: '#ffda9c', ridge: '#b07c5b', grass: '#b48c64' },
  { name: 'Лунный перегон', sky: '#253957', haze: '#91a6b0', ridge: '#597a81', grass: '#638175' },
];

const TRACK = 1.9;
const PLAYER_Z = 5.5;
const CAMERA = 5.8;
const FAR = 70;
const SECTION_LENGTH = 80;
const FLATCAR = { height: 0.59, length: 2.9 };
const HURDLE = { height: 0.54, length: 0.42 };
const RECORD_KEY = 'sredizemye.block-express.best.v1';

const DIAMOND_PIXELS = [
  '................',
  '.....oooooo.....',
  '...ooedccbaoo...',
  '..oefedccbbbao..',
  '.oefeccbbbbbbao.',
  '.oedccbbbbbbbao.',
  '.odccbbbbcbbbao.',
  '.occbbbbccbbbao.',
  '..ocbbbbbbbbao..',
  '..oobbbbbbbaoo..',
  '...oobbbbbaoo...',
  '....oobbaaoo....',
  '.....ooaaoo.....',
  '......oooo......',
  '................',
  '................',
];

const DIAMOND_PALETTE: Record<string, string> = {
  o: '#134e5e',
  a: '#18889e',
  b: '#29c7d9',
  c: '#52e8f2',
  d: '#9cf7fc',
  e: '#d5fdff',
  f: '#ffffff',
};

const TROPHY_PIXELS = [
  '................',
  '....aaaaaaa.....',
  '..aaabbbbbaaa...',
  '..ababcbbabab...',
  '..ababcbbabab...',
  '..ababcbbabab...',
  '...aaabbbbaa....',
  '.....abbbba.....',
  '......abb.......',
  '.......ab.......',
  '.......ab.......',
  '.....aabba......',
  '....aaaaaaa.....',
  '................',
  '................',
  '................',
];

const TROPHY_PALETTE: Record<string, string> = {
  a: '#a8b8a9',
  b: '#d3dfc9',
  c: '#f2f0d9',
};

const DEMO_ITEMS: TrackItem[] = [
  { z: 12, l: 1, type: 'train' },
  { z: 29, l: -1, type: 'train' },
  { z: 45, l: 0, type: 'flat' },
  ...[7.7, 9.4, 11.1, 12.8, 14.5].map((z) => ({ z, l: 0, type: 'diamond' as const })),
];

function createPixelIconCanvas(rows: string[], colors: Record<string, string>): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 16;
  c.height = 16;
  const pen = c.getContext('2d');
  if (!pen) return null;
  pen.clearRect(0, 0, 16, 16);
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const col = colors[row[x]];
      if (col) {
        pen.fillStyle = col;
        pen.fillRect(x, y, 1, 1);
      }
    }
  });
  return c;
}

function readBestRecord(): number {
  try {
    return Math.max(0, Number.parseInt(localStorage.getItem(RECORD_KEY) ?? '0', 10) || 0);
  } catch {
    return 0;
  }
}

export const BlockExpressModal: React.FC<Props> = ({
  open,
  onClose,
  progress,
  isPreparingGame,
  skinDataUrl,
  capeDataUrl,
  skinModel = 'classic',
}) => {
  const [mode, setMode] = useState<GameMode>('intro');
  const [diamondsCount, setDiamondsCount] = useState(0);
  const [bestMeters, setBestMeters] = useState<number>(() => readBestRecord());
  const [distanceMeters, setDistanceMeters] = useState(0);
  const [sectionTitle, setSectionTitle] = useState(ROUTES[0].name);
  const [sectionProgress, setSectionProgress] = useState(0);
  const [lastFinishStats, setLastFinishStats] = useState<{
    route: string;
    meters: number;
    diamonds: number;
    isNewBest: boolean;
  } | null>(null);

  const worldCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const actionBtnRef = useRef<HTMLButtonElement | null>(null);
  const skinSpritesRef = useRef<RunnerSkinSprites | null>(null);

  const startFnRef = useRef<(() => void) | null>(null);
  const pauseFnRef = useRef<(() => void) | null>(null);
  const resumeFnRef = useRef<(() => void) | null>(null);
  const redrawFnRef = useRef<(() => void) | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const { diamondSpriteCanvas, diamondDataUrl, trophyDataUrl } = useMemo(() => {
    const dCanvas = createPixelIconCanvas(DIAMOND_PIXELS, DIAMOND_PALETTE);
    const tCanvas = createPixelIconCanvas(TROPHY_PIXELS, TROPHY_PALETTE);
    return {
      diamondSpriteCanvas: dCanvas,
      diamondDataUrl: dCanvas ? dCanvas.toDataURL('image/png') : '',
      trophyDataUrl: tCanvas ? tCanvas.toDataURL('image/png') : '',
    };
  }, []);

  // Reset UI mode cleanly whenever modal opens & restore focus on close
  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    setMode('intro');
    setDiamondsCount(0);
    setDistanceMeters(0);
    setSectionTitle(ROUTES[0].name);
    setSectionProgress(0);
    setLastFinishStats(null);
    setBestMeters(readBestRecord());
    const t = setTimeout(() => actionBtnRef.current?.focus({ preventScroll: true }), 20);
    return () => {
      clearTimeout(t);
      if (previouslyFocused && typeof previouslyFocused.focus === 'function' && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, [open]);

  // Transfer player's Minecraft skin + cape into runner sprite sheets
  useEffect(() => {
    if (!open) {
      skinSpritesRef.current = null;
      return;
    }
    let cancelled = false;
    skinSpritesRef.current = null;
    redrawFnRef.current?.();
    buildRunnerSkinSprites({
      skinDataUrl,
      capeDataUrl,
      model: skinModel,
    })
      .then((sprites) => {
        if (cancelled) return;
        skinSpritesRef.current = sprites;
        redrawFnRef.current?.();
      })
      .catch(() => {
        if (!cancelled) {
          skinSpritesRef.current = null;
          redrawFnRef.current?.();
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, skinDataUrl, capeDataUrl, skinModel]);

  // Run the 2D isometric runner canvas loop while modal is open
  useEffect(() => {
    if (!open) return;
    const canvas = worldCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    const backdrop = document.createElement('canvas');

    let section = 0;
    let region = ROUTES[0];
    let pickupTime = 0;
    let pickupLane = 0;
    let pickupHeight = 0;
    let best = readBestRecord();

    let currentMode: GameMode = 'intro';
    let meters = 0;
    let diamonds = 0;
    let lane = 0;
    let x = 0;
    let jumpT = -1;
    let rows: TrackItem[] = [];
    let nextRow = 0;
    let rowsBeforeHurdle = 0;

    let w = 332;
    let h = 498;
    let focal = w * 0.92;
    let horizon = h * 0.15;
    let center = w / 2;
    let sceneryOffset = 0;
    let lastTime = 0;
    let frame = 0;
    let hudTick = 0;
    let focusTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const heightAt = (t: number) => (t < 0 ? 0 : Math.max(0, 6.8 * t - 8.5 * t * t));
    const rect = (rx: number, ry: number, rw: number, rh: number, color: string) => {
      ctx.fillStyle = color;
      ctx.fillRect(
        Math.round(rx),
        Math.round(ry),
        Math.max(1, Math.round(rw)),
        Math.max(1, Math.round(rh)),
      );
    };
    const poly = (color: string, ...points: Array<[number, number]>) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      points.forEach(([px, py], i) =>
        i ? ctx.lineTo(Math.round(px), Math.round(py)) : ctx.moveTo(Math.round(px), Math.round(py)),
      );
      ctx.closePath();
      ctx.fill();
    };
    const point = (px: number, py: number, pz: number): [number, number] => [
      center + (px * focal) / pz,
      horizon + ((CAMERA - py) * focal) / pz,
    ];
    const slab = (x1: number, x2: number, py: number, z1: number, z2: number, color: string) => {
      poly(color, point(x1, py, z1), point(x2, py, z1), point(x2, py, z2), point(x1, py, z2));
    };
    const block = (
      bx: number,
      by: number,
      bz: number,
      bw: number,
      bh: number,
      bd: number,
      front: string,
      side: string,
      top: string,
    ) => {
      const left = bx - bw / 2;
      const right = bx + bw / 2;
      const back = bz + bd;
      const high = by + bh;
      if (right < 0 || left > 0) {
        const edge = right < 0 ? right : left;
        poly(side, point(edge, by, bz), point(edge, high, bz), point(edge, high, back), point(edge, by, back));
      }
      if (high < CAMERA) slab(left, right, high, bz, back, top);
      const [sx, sy] = point(left, high, bz);
      rect(sx, sy, (bw * focal) / bz, (bh * focal) / bz, front);
    };
    const texturedBlock = (
      bx: number,
      by: number,
      bz: number,
      bw: number,
      bh: number,
      bd: number,
      part: RunnerPartSprite,
    ) => {
      const left = bx - bw / 2;
      const right = bx + bw / 2;
      const back = bz + bd;
      const high = by + bh;
      if (right < 0) {
        poly(
          part.rightSide,
          point(right, by, bz),
          point(right, high, bz),
          point(right, high, back),
          point(right, by, back),
        );
      } else if (left > 0) {
        poly(
          part.leftSide,
          point(left, by, bz),
          point(left, high, bz),
          point(left, high, back),
          point(left, by, back),
        );
      }
      if (high < CAMERA) slab(left, right, high, bz, back, part.top);
      const [sx, sy] = point(left, high, bz);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(
        part.backCanvas,
        Math.round(sx),
        Math.round(sy),
        Math.max(1, Math.round((bw * focal) / bz)),
        Math.max(1, Math.round((bh * focal) / bz)),
      );
    };
    const noise = (n: number) => {
      const v = Math.sin(n * 17.73 + 9.31) * 43758.54;
      return v - Math.floor(v);
    };

    const landscape = () => {
      const sky = ctx.createLinearGradient(0, 0, 0, horizon);
      sky.addColorStop(0, region.sky);
      sky.addColorStop(1, region.haze);
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, w, h);

      const night = region === ROUTES[2];
      const sunY = horizon * (region === ROUTES[1] ? 0.42 : 0.14);
      rect(w * 0.76, sunY, horizon * 0.3, horizon * 0.3, night ? '#becdd3' : '#ffeab2');
      rect(w * 0.76 + 3, sunY + 3, horizon * 0.3 - 6, horizon * 0.3 - 6, night ? '#edf5f1' : '#fff1c8');
      if (night) {
        for (let i = 0; i < 28; i++) rect(noise(i) * w, noise(i + 10) * horizon * 0.6, 1, 1, '#edf5f1');
      }
      for (let i = 0; i < (night ? 0 : 7); i++) {
        const cx = (i * 0.21 - 0.05) * w;
        const cy = (0.17 + noise(i) * 0.34) * horizon;
        const unit = horizon * 0.045;
        rect(cx, cy, 8 * unit, unit, '#e1e5ce');
        rect(cx + unit, cy - unit, 6 * unit, unit * 1.7, '#f6efd8');
        rect(cx + 3 * unit, cy - 2 * unit, 2.8 * unit, unit * 1.3, '#f6efd8');
      }
      for (let layer = 0; layer < 2; layer++) {
        const step = Math.max(4, Math.round(horizon * 0.079));
        for (let sx = 0; sx < w; sx += step) {
          const t = (sx / w) * 1.7 + layer * 2;
          const ridge = (Math.sin(t * 4.3) + 0.55 * Math.sin(t * 9.8 + 0.7)) * 0.13;
          const ry = Math.round(((0.72 + layer * 0.12 + ridge) * horizon) / step) * step;
          rect(sx, ry, step, horizon - ry + 2, layer ? region.ridge : region.haze);
        }
      }

      const unit = Math.max(1, Math.round(w / 170));
      const base = horizon + unit;
      const stone = night ? '#424e59' : '#6c6d63';
      const light = night ? '#576370' : '#8e8b7b';
      rect(w * 0.75, base - unit * 5, w * 0.16, unit * 6, stone);
      for (const [offset, kh] of [
        [0.74, 11],
        [0.84, 17],
        [0.92, 12],
      ]) {
        const kx = w * offset;
        const ky = base - kh * unit;
        rect(kx, ky, 8 * unit, kh * unit, stone);
        rect(kx, ky, 2 * unit, kh * unit, light);
        for (let k = 0; k < 3; k++) rect(kx + (k * 3 - 1) * unit, ky - 2 * unit, 3 * unit, 2 * unit, k === 0 ? light : stone);
        rect(kx + 3 * unit, ky + 3 * unit, unit, 2 * unit, night ? '#ffd184' : '#4c504c');
        rect(kx + 4 * unit, ky - 7 * unit, unit, 6 * unit, '#5e5349');
        rect(kx + 5 * unit, ky - 7 * unit, 4 * unit, 3 * unit, '#984f46');
      }
      rect(0, horizon, w, h - horizon, region.grass);
    };

    const refreshBackdrop = () => {
      landscape();
      backdrop.width = w;
      backdrop.height = h;
      backdrop.getContext('2d')?.drawImage(canvas, 0, 0);
    };

    const ground = () => {
      slab(-3.2, 3.2, 0, 2, FAR, '#817a65');
      for (const side of [-1, 1]) {
        slab(side * 3.2, side * 3.42, 0.01, 2, FAR, '#baad78');
        slab(side * 3.48, side * 3.75, 0.01, 2, FAR, '#a5b267');
      }
      const shift = sceneryOffset % 1.05;
      const base = Math.floor(sceneryOffset / 1.05);
      for (let i = 61; i >= 0; i--) {
        const z = 2.6 + i * 1.05 - shift;
        if (z < 2.4) continue;
        for (let l = -1; l <= 1; l++) {
          const cx = l * TRACK;
          slab(cx - 0.75, cx + 0.75, 0.018, z, z + 0.24, (base + i) % 4 ? '#5b5247' : '#6b5947');
        }
        for (const s of [-1, 1]) {
          const n = base + i + (s + 1) * 51;
          const gx = s * (3.9 + noise(n) * 4.5);
          slab(gx, gx + 0.15 + noise(n + 8) * 0.42, 0.02, z, z + 0.31, n % 3 ? '#789153' : '#b6bd72');
        }
      }
      for (let l = -1; l <= 1; l++) {
        for (const dx of [-0.51, 0.51]) {
          const rx = l * TRACK + dx;
          slab(rx - 0.058, rx + 0.058, 0.055, 2, FAR, '#586563');
          slab(rx - 0.045, rx + 0.014, 0.075, 2, FAR, '#d6cfaa');
        }
      }
    };

    const pine = (px: number, pz: number, n: number) => {
      const s = 0.75 + noise(n) * 0.65;
      block(px, 0, pz, 0.34 * s, 1.47 * s, 0.4 * s, '#826c48', '#625b40', '#998152');
      const greens: [string, string, string] =
        n % 3 ? ['#4c8259', '#386a50', '#6c9b68'] : ['#68905b', '#4f7b51', '#87a56c'];
      for (let i = 0; i < 3; i++) {
        const a = (2.2 - i * 0.59) * s;
        block(px, (0.95 + i * 0.72) * s, pz - a * 0.42, a, 0.85 * s, a, ...greens);
        if (pz < 29) {
          const k = 1 + ((n + i) % 3);
          const [sx, sy] = point(px - a * 0.42 + a * k * 0.12, (1.56 + i * 0.72) * s, pz - a * 0.42);
          rect(sx, sy, (0.28 * s * focal) / pz, (0.12 * s * focal) / pz, greens[2]);
        }
      }
    };

    const flowers = (fx: number, fz: number) => {
      for (let i = 0; i < 3; i++) {
        const [sx, sy] = point(fx + i * 0.18, 0.04, fz + i * 0.15);
        const size = focal / fz;
        rect(sx, sy - size * 0.19, size * 0.04, size * 0.19, '#557b49');
        rect(sx - size * 0.04, sy - size * 0.22, size * 0.13, size * 0.09, i === 1 ? '#f9d882' : '#cc7250');
      }
    };

    const lamp = (lx: number, lz: number) => {
      const sign = Math.sign(lx);
      block(lx, 0, lz, 0.19, 3.48, 0.22, '#79654c', '#584d3e', '#ae9367');
      block(lx - sign * 0.44, 3.29, lz, 1.05, 0.19, 0.24, '#8f7654', '#695a47', '#b49c72');
      block(lx - sign * 0.86, 2.82, lz, 0.31, 0.44, 0.32, '#654e36', '#4b4940', '#a5824f');
      block(lx - sign * 0.86, 2.89, lz - 0.012, 0.22, 0.25, 0.02, '#ffd875', '#cbab60', '#ffe89b');
    };

    const train = (l: number, z: number, low: boolean) => {
      const tx = l * TRACK;
      const body = low ? 0.4 : 1.65;
      block(tx, 0, z + 0.05, 1.04, 0.28, 2.6, '#3c4540', '#4e5148', '#656454');
      block(
        tx,
        0.18,
        z,
        1.53,
        body,
        2.9,
        low ? '#a97548' : '#a74e3d',
        low ? '#795638' : '#743c32',
        low ? '#d7a567' : '#aea895',
      );
      if (low) {
        for (let k = 0; k < 4; k++) {
          slab(tx - 0.72, tx + 0.72, 0.59, z + 0.33 + k * 0.65, z + 0.38 + k * 0.65, '#a47b50');
        }
      } else {
        block(tx, 1.76, z - 0.015, 1.64, 0.13, 3.02, '#686e65', '#505c56', '#b3b2a0');
        for (const d of [-0.31, 0.31]) {
          block(tx + d, 1.09, z - 0.02, 0.48, 0.46, 0.025, '#3d5759', '#456469', '#b9b7a0');
          block(tx + d - 0.06, 1.36, z - 0.025, 0.33, 0.12, 0.015, '#82a7a1', '#708d87', '#9cb9ab');
          block(tx + d * 1.65, 0.62, z - 0.025, 0.16, 0.16, 0.04, '#ffe09b', '#bd954c', '#ffedbf');
        }
        block(tx, 0.87, z - 0.035, 1.53, 0.1, 0.05, '#e4bf82', '#af8b60', '#f1cf94');
        for (let i = 0; i < 3; i++) {
          block(tx, 0.39 + i * 0.11, z - 0.04, 0.44, 0.046, 0.05, '#653f35', '#624135', '#c37556');
        }
        block(tx, 1.89, z + 0.65, 0.66, 0.085, 0.9, '#686d63', '#555f58', '#969a88');
      }
      block(tx, 0.2, z - 0.07, 1.35, 0.14, 0.15, '#525651', '#3c4541', '#8b8b74');
    };

    const barrier = (z: number) => {
      for (const px of [-2.58, 0, 2.58]) {
        block(px, 0, z, 0.27, 0.09, HURDLE.length, '#555953', '#454a44', '#888875');
        block(px, 0.09, z + 0.09, 0.14, 0.4, 0.2, '#72543a', '#664832', '#aa8054');
      }
      block(0, 0.23, z + 0.04, 5.55, HURDLE.height - 0.23, 0.28, '#ffc75b', '#976b39', '#ffdf88');
      for (let px = -2.65; px < 2.54; px += 0.49) {
        poly(
          '#574639',
          point(px, 0.23, z + 0.039),
          point(px + 0.19, 0.23, z + 0.039),
          point(px + 0.38, HURDLE.height, z + 0.039),
          point(px + 0.19, HURDLE.height, z + 0.039),
        );
      }
    };

    const drawDiamond = (l: number, z: number, high?: boolean) => {
      if (!diamondSpriteCanvas) return;
      const bob = Math.sin(sceneryOffset * 1.15 + z * 0.45) * 0.07;
      const [cx, cy] = point(l * TRACK, (high ? 1.82 : 0.8) + bob, z);
      const scale = (focal / z) * 0.031;
      const drawH = Math.max(4, Math.round(16 * scale));
      const drawW = Math.max(3, Math.round(16 * scale * (0.72 + 0.28 * Math.cos(sceneryOffset * 0.75 + z * 0.24))));
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(
        diamondSpriteCanvas,
        Math.round(cx - drawW / 2),
        Math.round(cy - drawH / 2),
        drawW,
        drawH,
      );
    };

    const drawSparkles = () => {
      const t = 1 - pickupTime / 0.28;
      const [cx, cy] = point(pickupLane * TRACK, pickupHeight, PLAYER_Z);
      const radius = (0.028 + t * 0.067) * w;
      const size = Math.max(1, (1 - t) * w * 0.013);
      const colors = ['#2ce6f5', '#9cf7fc', '#ffffff'];
      for (let i = 0; i < 6; i++) {
        const angle = (i * Math.PI) / 3;
        rect(
          cx + Math.cos(angle) * radius,
          cy + Math.sin(angle) * radius - t * w * 0.045,
          size,
          size,
          colors[i % colors.length],
        );
      }
    };

    const drawCape = (
      capeCanvas: HTMLCanvasElement,
      px: number,
      py: number,
      pz: number,
      stride: number,
    ) => {
      const strips = 4;
      const totalH = 0.66;
      const baseW = 0.46;
      const flare = 0.07 + Math.abs(stride) * 0.42 + (jumpT >= 0 ? 0.14 : 0);
      const sway = Math.sin(meters * 2.4) * 0.035;
      const srcStripH = capeCanvas.height / strips;
      ctx.imageSmoothingEnabled = false;
      for (let i = 0; i < strips; i++) {
        const t0 = i / strips;
        const t1 = (i + 1) / strips;
        const yTop = py + 0.99 - t0 * totalH;
        const yBot = py + 0.99 - t1 * totalH;
        const zTop = pz - 0.015 - t0 * t0 * flare;
        const zBot = pz - 0.015 - t1 * t1 * flare;
        const wTop = baseW * (1 + t0 * 0.08);
        const wBot = baseW * (1 + t1 * 0.08);
        const [sxTop, syTop] = point(px - wTop / 2 + sway * t0, yTop, zTop);
        const [, syBot] = point(px - wBot / 2 + sway * t1, yBot, zBot);
        ctx.drawImage(
          capeCanvas,
          0,
          i * srcStripH,
          capeCanvas.width,
          Math.max(1, srcStripH),
          Math.round(sxTop),
          Math.round(syTop),
          Math.max(1, Math.round((wTop * focal) / zTop)),
          Math.max(1, Math.round(syBot) - Math.round(syTop)),
        );
      }
    };

    const runner = () => {
      const z = PLAYER_Z;
      const px = x * TRACK;
      const y = heightAt(jumpT);
      const stride = currentMode === 'intro' ? 0.08 : jumpT < 0 ? Math.sin(meters * 1.7) * 0.18 : 0.16;
      const sprites = skinSpritesRef.current;

      if (!sprites) {
        // Minimal Ranger fallback for the brief tick before skin canvas resolves
        const part = (
          dx: number,
          dy: number,
          dz: number,
          bx: number,
          by: number,
          bz: number,
          front: string,
          side: string,
          top: string,
        ) => block(px + dx, y + dy, z + dz, bx, by, bz, front, side, top);

        for (const s of [-1, 1]) {
          const dz = s * stride;
          const lift = Math.max(0, -dz) * 0.42;
          part(s * 0.115, lift, dz, 0.215, 0.48, 0.24, '#252c25', '#1c211c', '#3a2719');
        }
        part(0, 0.46, 0, 0.46, 0.56, 0.24, '#19541d', '#134016', '#216b26');
        for (const s of [-1, 1]) {
          const dz = -s * stride;
          part(s * 0.33, 0.46, dz, 0.205, 0.54, 0.22, '#144417', '#103612', '#1d5d21');
        }
        part(0, 1.0, 0, 0.45, 0.45, 0.42, '#3b281c', '#2d1e15', '#4a3324');
        return;
      }

      const armW = sprites.armWidth === 3 ? 0.165 : 0.205;
      const armOffset = 0.23 + armW / 2;

      const legs: Array<{ side: -1 | 1; dz: number; lift: number; sprite: RunnerPartSprite }> = [
        { side: -1, dz: -stride, lift: Math.max(0, stride) * 0.42, sprite: sprites.leftLeg },
        { side: 1, dz: stride, lift: Math.max(0, -stride) * 0.42, sprite: sprites.rightLeg },
      ];
      legs.sort((a, b) => b.dz - a.dz);
      for (const leg of legs) {
        texturedBlock(
          px + leg.side * 0.115,
          y + leg.lift,
          z + leg.dz,
          0.215,
          0.48,
          0.24,
          leg.sprite,
        );
      }

      const arms: Array<{ side: -1 | 1; dz: number; sprite: RunnerPartSprite }> = [
        { side: -1, dz: stride, sprite: sprites.leftArm },
        { side: 1, dz: -stride, sprite: sprites.rightArm },
      ];

      // Forward-swinging arm(s) behind the torso
      for (const arm of arms) {
        if (arm.dz > 0) {
          texturedBlock(
            px + arm.side * armOffset,
            y + 0.45,
            z + arm.dz,
            armW,
            0.54,
            0.22,
            arm.sprite,
          );
        }
      }

      // Torso (player's actual skin back & jacket overlay)
      texturedBlock(px, y + 0.46, z, 0.46, 0.56, 0.24, sprites.torso);

      // Fluttering cape behind torso when equipped
      if (sprites.capeCanvas) {
        drawCape(sprites.capeCanvas, px, y, z, stride);
      }

      // Backward-swinging arm(s) closer to camera than torso
      for (const arm of arms) {
        if (arm.dz <= 0) {
          texturedBlock(
            px + arm.side * armOffset,
            y + 0.45,
            z + arm.dz,
            armW,
            0.54,
            0.22,
            arm.sprite,
          );
        }
      }

      // Head on top (base + hat overlay)
      texturedBlock(px, y + 1.0, z, 0.45, 0.45, 0.42, sprites.head);
    };

    const draw = () => {
      sceneryOffset = currentMode === 'intro' ? 3 : meters;
      ctx.drawImage(backdrop, 0, 0);
      ground();
      slab(x * TRACK - 0.34, x * TRACK + 0.34, 0.025, PLAYER_Z - 0.14, PLAYER_Z + 0.34, '#504e40');

      const objects: Array<{ z: number; paint: () => void }> = [];
      const first = Math.floor(sceneryOffset / 4.8);
      for (let i = first + 14; i >= first; i--) {
        const z = 3 + (i - first) * 4.8 - (sceneryOffset % 4.8);
        if (z < 2.9) continue;
        for (const s of [-1, 1]) {
          const n = i * 2 + (s === 1 ? 1 : 0);
          const ox = s * (4.7 + noise(n + 1) * 3.3);
          if (Math.floor((i * 4.8 + 3) / SECTION_LENGTH) % ROUTES.length === 1) {
            objects.push({
              z,
              paint: () => {
                const size = 1.3 + noise(n) * 1.3;
                block(ox, 0, z, size, 1.1, size, '#ab7050', '#94644d', '#cb956d');
                block(ox, 1.1, z + 0.16, size * 0.76, size * 0.64, size * 0.75, '#bd815a', '#a56e52', '#e0ad79');
              },
            });
          } else {
            objects.push({ z, paint: () => pine(ox, z, n) });
          }
          if (n % 4 === 1) objects.push({ z, paint: () => flowers(s * 3.85, z) });
        }
        if (i % 4 === 2) objects.push({ z, paint: () => lamp((i % 8 === 2 ? 1 : -1) * 3.65, z) });
      }

      const activeItems = currentMode === 'intro' ? DEMO_ITEMS : rows;
      for (const item of activeItems) {
        const z = currentMode === 'intro' ? item.z : item.z - meters;
        if (item.taken || z < 0.7 || z > FAR) continue;
        if (item.type === 'diamond') {
          objects.push({ z, paint: () => drawDiamond(item.l, z, item.high) });
        } else if (item.type === 'train') {
          objects.push({ z, paint: () => train(item.l, z, false) });
        } else {
          const isBarrier = item.type === 'barrier';
          const shape = isBarrier ? HURDLE : FLATCAR;
          let depth = z + shape.length;
          if (heightAt(jumpT) >= shape.height) depth = Math.max(depth, PLAYER_Z + 0.01);
          objects.push({ z: depth, paint: () => (isBarrier ? barrier(z) : train(item.l, z, true)) });
        }
      }

      objects.push({ z: PLAYER_Z, paint: runner });
      objects.sort((a, b) => b.z - a.z).forEach((obj) => obj.paint());
      if (pickupTime > 0) drawSparkles();
    };

    const populate = () => {
      while (nextRow - meters < FAR) {
        if (rowsBeforeHurdle === 0) {
          rows.push({ z: nextRow, l: 0, type: 'barrier' });
          rowsBeforeHurdle = 2 + Math.floor(Math.random() * 2);
          nextRow += 17;
          continue;
        }
        rowsBeforeHurdle--;
        const l = Math.floor(Math.random() * 3) - 1;
        const flat = Math.random() < 0.38;
        rows.push({ z: nextRow, l, type: flat ? 'flat' : 'train' });
        if (flat && nextRow >= SECTION_LENGTH) {
          rows.push({ z: nextRow + 1.3, l, type: 'diamond', high: true });
        }
        const free = [-1, 0, 1].filter((i) => i !== l);
        const pathLane = free[Math.floor(Math.random() * 2)];
        if (Math.random() < 0.25 && nextRow > 65) {
          rows.push({ z: nextRow, l: free.find((i) => i !== pathLane) ?? 0, type: 'train' });
        }
        for (let j = 0; j < 3; j++) {
          rows.push({ z: nextRow - 4 + j * 1.9, l: pathLane, type: 'diamond' });
        }
        nextRow += 15 + Math.random() * 4;
      }
    };

    const enterSection = (index: number) => {
      section = index;
      region = ROUTES[index % ROUTES.length];
      setSectionTitle(region.name);
      refreshBackdrop();
    };

    const show = (nextState: GameMode, isNewBest = false) => {
      if (disposed) return;
      currentMode = nextState;
      cancelAnimationFrame(frame);
      frame = 0;
      setMode(nextState);
      if (nextState === 'paused' || nextState === 'over') {
        setDistanceMeters(Math.floor(meters));
        setSectionProgress(meters % SECTION_LENGTH);
        if (nextState === 'over') {
          setLastFinishStats({
            route: region.name,
            meters: Math.floor(meters),
            diamonds,
            isNewBest,
          });
        }
        if (focusTimer) clearTimeout(focusTimer);
        focusTimer = setTimeout(() => {
          if (!disposed) actionBtnRef.current?.focus({ preventScroll: true });
        }, 10);
      }
      if (nextState === 'running') {
        lastTime = performance.now();
        frame = requestAnimationFrame(tick);
      }
      draw();
    };

    const finish = () => {
      const finalMeters = Math.floor(meters);
      const isNewBest = finalMeters > 0 && finalMeters > best;
      best = Math.max(best, finalMeters);
      setBestMeters(best);
      try {
        localStorage.setItem(RECORD_KEY, String(best));
      } catch {
        // ignore storage error
      }
      show('over', isNewBest);
    };

    const start = () => {
      meters = 0;
      diamonds = 0;
      x = 0;
      lane = 0;
      jumpT = -1;
      nextRow = 23;
      rowsBeforeHurdle = 0;
      pickupTime = 0;
      rows = [9, 11, 13].map((z) => ({ z, l: 0, type: 'diamond' }));
      enterSection(0);
      populate();
      setDiamondsCount(0);
      setDistanceMeters(0);
      setSectionProgress(0);
      setLastFinishStats(null);
      show('running');
    };

    const advance = (dt: number) => {
      meters += dt * Math.min(12, 7 + meters * 0.025);
      const index = Math.floor(meters / SECTION_LENGTH);
      if (index !== section) enterSection(index);
      pickupTime = Math.max(0, pickupTime - dt);
      x += Math.sign(lane - x) * Math.min(Math.abs(lane - x), dt * 6.8);
      if (jumpT >= 0) {
        jumpT += dt;
        if (jumpT >= 0.8) jumpT = -1;
      }
      const y = heightAt(jumpT);
      for (const item of rows) {
        const ahead = item.z - meters - PLAYER_Z;
        if (item.taken || (item.type !== 'barrier' && Math.abs(x - item.l) > 0.51)) continue;
        if (item.type === 'diamond') {
          if (Math.abs(ahead) < 0.4 && (item.high ? y >= 0.59 : y < 1.12)) {
            item.taken = true;
            diamonds++;
            setDiamondsCount(diamonds);
            pickupTime = 0.28;
            pickupLane = item.l;
            pickupHeight = item.high ? 1.82 : 0.8;
          }
        } else {
          const shape = item.type === 'barrier' ? HURDLE : FLATCAR;
          if (ahead < 0.19 && ahead > -shape.length - 0.07 && (item.type === 'train' || y < shape.height)) {
            finish();
            return;
          }
        }
      }
      rows = rows.filter((item) => item.z - meters > 0.7);
      populate();
    };

    function tick(now: number) {
      if (disposed || currentMode !== 'running') return;
      frame = requestAnimationFrame(tick);
      const elapsed = now - lastTime;
      if (elapsed < 1000 / 30 - 0.5) return;
      lastTime = now;
      const dt = Math.min(elapsed / 1000, 0.09);
      const steps = Math.ceil(dt / 0.016);
      for (let i = 0; i < steps && currentMode === 'running'; i++) {
        advance(dt / steps);
      }
      if (currentMode === 'running') {
        hudTick++;
        if (hudTick % 2 === 0) {
          setDistanceMeters(Math.floor(meters));
          setSectionProgress(meters % SECTION_LENGTH);
        }
        draw();
      }
    }

    const pause = () => {
      if (currentMode === 'running') show('paused');
    };
    const resume = () => {
      if (currentMode === 'paused' && !document.hidden) show('running');
    };
    const move = (dir: number) => {
      lane = Math.max(-1, Math.min(1, lane + dir));
    };
    const jump = () => {
      if (jumpT < 0) jumpT = 0;
    };

    startFnRef.current = start;
    pauseFnRef.current = pause;
    resumeFnRef.current = resume;
    redrawFnRef.current = draw;

    const resize = () => {
      if (disposed) return;
      const box = canvas.getBoundingClientRect();
      w = canvas.width = Math.min(560, Math.max(1, Math.round(box.width)));
      h = canvas.height = Math.max(1, Math.round((w * box.height) / Math.max(1, box.width)));
      ctx.imageSmoothingEnabled = false;
      center = w / 2;
      horizon = h * 0.15;
      focal = w * 0.92;
      refreshBackdrop();
      draw();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const dialogEl = dialogRef.current;

      if (e.code === 'Tab' && dialogEl) {
        const focusables = Array.from(
          dialogEl.querySelectorAll<HTMLElement>('button:not([disabled]), [tabindex]:not([tabindex="-1"])'),
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length > 0) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          const active = document.activeElement as HTMLElement | null;
          if (e.shiftKey) {
            if (!active || active === first || !dialogEl.contains(active)) {
              e.preventDefault();
              last.focus();
            }
          } else if (!active || active === last || !dialogEl.contains(active)) {
            e.preventDefault();
            first.focus();
          }
        }
        return;
      }

      if (e.code === 'Escape') {
        e.preventDefault();
        if (e.repeat) return;
        if (currentMode === 'running') pause();
        else if (currentMode === 'paused') resume();
        else onCloseRef.current();
        return;
      }
      if (currentMode !== 'running') {
        const target = e.target as HTMLElement | null;
        const insideModal = !dialogEl || !target || dialogEl.contains(target);
        const onInteractive = Boolean(
          target?.closest('button, input, textarea, select, a, [contenteditable="true"]'),
        );
        if (
          insideModal &&
          !onInteractive &&
          (e.code === 'Space' || e.code === 'Enter') &&
          !e.repeat
        ) {
          e.preventDefault();
          if (currentMode === 'paused') resume();
          else start();
        }
        return;
      }
      const commands: Record<string, () => void> = {
        ArrowLeft: () => move(-1),
        KeyA: () => move(-1),
        ArrowRight: () => move(1),
        KeyD: () => move(1),
        Space: jump,
        ArrowUp: jump,
        KeyW: jump,
      };
      if (commands[e.code]) {
        e.preventDefault();
        if (!e.repeat) commands[e.code]();
      }
    };

    let touch: [number, number] | null = null;
    let swiped = false;
    const onPointerDown = (e: PointerEvent) => {
      if (currentMode !== 'running' || !e.isPrimary) return;
      canvas.setPointerCapture(e.pointerId);
      touch = [e.clientX, e.clientY];
      swiped = false;
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!touch || swiped || !e.isPrimary || currentMode !== 'running') return;
      const dx = e.clientX - touch[0];
      const dy = e.clientY - touch[1];
      if (Math.abs(dx) > 20 && Math.abs(dx) > Math.abs(dy) * 1.15) {
        swiped = true;
        move(Math.sign(dx));
      } else if (dy < -22 && Math.abs(dy) > Math.abs(dx) * 1.15) {
        swiped = true;
        jump();
      }
    };
    const onPointerUp = (e: PointerEvent) => {
      if (!touch || !e.isPrimary || currentMode !== 'running') return;
      const dx = e.clientX - touch[0];
      const dy = e.clientY - touch[1];
      touch = null;
      if (swiped) {
        swiped = false;
        return;
      }
      if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy)) move(Math.sign(dx));
      else if (dy < -14 || (Math.abs(dx) <= 14 && Math.abs(dy) <= 14)) jump();
    };
    const onPointerCancel = () => {
      touch = null;
      swiped = false;
    };

    const onVisibilityChange = () => {
      if (document.hidden) pause();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', pause);
    document.addEventListener('visibilitychange', onVisibilityChange);
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerCancel);

    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    const io = new IntersectionObserver((entries) => {
      if (!entries[0]?.isIntersecting) pause();
    });
    io.observe(canvas);

    resize();

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      if (focusTimer) clearTimeout(focusTimer);
      startFnRef.current = null;
      pauseFnRef.current = null;
      resumeFnRef.current = null;
      redrawFnRef.current = null;
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', pause);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerCancel);
      ro.disconnect();
      io.disconnect();
    };
  }, [open, diamondSpriteCanvas]);

  if (!open) return null;

  const pct = progress.percent > 0 ? Math.min(100, Math.round(progress.percent)) : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[3px] p-3"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Мини-игра Блок-экспресс"
        className="mc-panel flex flex-col overflow-hidden shadow-[0_24px_64px_rgba(0,0,0,0.82)] outline-none"
        style={{ width: 'min(332px, 90vw, calc((100vh - 76px) * 2 / 3))' }}
      >
        {/* Minimal Header */}
        <header className="h-9 px-3 bg-[#0c0f0e] border-b border-white/[0.07] flex items-center gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`inline-flex items-center gap-1.5 text-[11px] font-mono font-semibold ${
                diamondsCount > 0 ? 'text-[#aaf6fc]' : 'text-zinc-300'
              }`}
              title="Алмазы за забег"
            >
              {diamondDataUrl && (
                <img
                  src={diamondDataUrl}
                  alt=""
                  aria-hidden="true"
                  className="w-3.5 h-3.5 shrink-0"
                  style={{ imageRendering: 'pixelated' }}
                />
              )}
              <span>{diamondsCount}</span>
            </div>

            <div
              className="inline-flex items-center gap-1.5 text-[11px] font-mono font-medium text-zinc-400"
              title="Рекорд дистанции"
            >
              {trophyDataUrl && (
                <img
                  src={trophyDataUrl}
                  alt=""
                  aria-hidden="true"
                  className="w-3.5 h-3.5 shrink-0 opacity-85"
                  style={{ imageRendering: 'pixelated' }}
                />
              )}
              <span>{bestMeters} м</span>
            </div>
          </div>

          <div className="ml-auto flex items-center gap-1.5 shrink-0">
            {isPreparingGame && (
              <span
                title={progress.message}
                className="inline-flex items-center gap-1 text-[10px] font-mono text-[#8ad7a7] px-1.5 py-0.5 bg-[#16221b] border border-[#64bd86]/25"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-[#64bd86] animate-pulse" />
                {pct > 0 ? `${pct}%` : '…'}
              </span>
            )}

            {(mode === 'running' || mode === 'paused') && (
              <button
                type="button"
                onClick={() => (mode === 'paused' ? resumeFnRef.current?.() : pauseFnRef.current?.())}
                aria-label={mode === 'paused' ? 'Продолжить' : 'Пауза'}
                title="Пауза (Esc)"
                className="p-1 text-zinc-300 hover:text-white transition"
              >
                {mode === 'paused' ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="Закрыть мини-игру"
              className="p-1 text-zinc-400 hover:text-white transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Strict 2:3 Stage Canvas + Minimalist Overlays */}
        <div className="relative w-full aspect-[2/3] bg-[#38434a] overflow-hidden select-none">
          {isPreparingGame && (
            <div className="absolute top-0 inset-x-0 z-20 h-[2px] bg-black/40 pointer-events-none">
              <div
                className="h-full bg-[#64bd86] transition-all duration-200"
                style={{ width: `${pct > 0 ? pct : 30}%` }}
              />
            </div>
          )}

          <canvas
            ref={worldCanvasRef}
            aria-label="Три железнодорожных пути в кубическом лесу"
            className="block w-full h-full"
            style={{ imageRendering: 'pixelated' }}
          />

          {mode === 'running' && (
            <>
              <div className="absolute top-2.5 left-2.5 bg-black/45 backdrop-blur-[2px] px-2 py-0.5 font-mono text-xs font-bold text-white">
                {distanceMeters} м
              </div>
              <div className="absolute top-2.5 right-2.5 bg-black/45 backdrop-blur-[2px] px-2 py-1 text-[11px] font-medium text-zinc-100">
                <div>{sectionTitle}</div>
                <div className="mt-1 h-[2px] w-full bg-white/15">
                  <div
                    className="h-full bg-[#64bd86]"
                    style={{ width: `${Math.min(100, (sectionProgress / SECTION_LENGTH) * 100)}%` }}
                  />
                </div>
              </div>
            </>
          )}

          {mode !== 'running' && (
            <div
              className="absolute inset-0 flex flex-col justify-end"
              style={{
                background:
                  'linear-gradient(0deg, rgba(11,14,13,0.96) 0%, rgba(11,14,13,0.84) 33%, rgba(11,14,13,0.12) 62%, transparent 100%)',
              }}
            >
              <div className="px-4 pb-4 pt-8 space-y-2.5">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg font-extrabold text-[#f5f6f5] leading-tight tracking-tight">
                      {mode === 'over' && lastFinishStats
                        ? `${lastFinishStats.meters} м`
                        : mode === 'paused'
                          ? 'Пауза'
                          : 'Блок-экспресс'}
                    </h2>
                    {mode === 'over' && lastFinishStats?.isNewBest && (
                      <span className="px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider bg-[#dfaa4c]/20 text-[#f3ca7a] border border-[#dfaa4c]/40">
                        Новый рекорд
                      </span>
                    )}
                  </div>

                  <p className="text-xs text-zinc-300 leading-snug">
                    {mode === 'over' && lastFinishStats ? (
                      <span className="inline-flex items-center gap-1.5">
                        {diamondDataUrl && (
                          <img
                            src={diamondDataUrl}
                            alt=""
                            aria-hidden="true"
                            className="w-3.5 h-3.5 shrink-0"
                            style={{ imageRendering: 'pixelated' }}
                          />
                        )}
                        <span className="font-mono font-semibold text-[#aaf6fc]">
                          {lastFinishStats.diamonds}
                        </span>
                        <span className="text-zinc-500">·</span>
                        <span>{lastFinishStats.route}</span>
                      </span>
                    ) : mode === 'paused' ? (
                      'Забег на паузе'
                    ) : (
                      'Обходи поезда, собирай алмазы и не скучай.'
                    )}
                  </p>
                </div>

                <button
                  ref={actionBtnRef}
                  type="button"
                  onClick={() => (mode === 'paused' ? resumeFnRef.current?.() : startFnRef.current?.())}
                  className="mc-btn-play w-full py-2 text-xs font-bold tracking-[0.1em] uppercase text-white"
                >
                  {mode === 'over' ? 'Ещё раз' : mode === 'paused' ? 'Продолжить' : 'Играть'}
                </button>

                <div className="text-center space-y-0.5 pt-0.5">
                  <div className="text-[10px] font-mono text-zinc-400">
                    ← →  ·  Пробел  ·  Esc
                  </div>
                  {mode === 'intro' && isPreparingGame && (
                    <div className="text-[10px] text-[#8ad7a7]/75">
                      Закроется сама, когда откроется Minecraft
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
