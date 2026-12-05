export interface UvRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PartUvSpec {
  back: UvRect;
  backOverlay?: UvRect;
  leftSide: UvRect;
  leftSideOverlay?: UvRect;
  rightSide: UvRect;
  rightSideOverlay?: UvRect;
  top: UvRect;
  topOverlay?: UvRect;
  flipBackX?: boolean;
}

export interface RunnerSkinUvMap {
  isLegacy: boolean;
  armWidth: 3 | 4;
  head: PartUvSpec;
  torso: PartUvSpec;
  leftArm: PartUvSpec;
  rightArm: PartUvSpec;
  leftLeg: PartUvSpec;
  rightLeg: PartUvSpec;
}

export interface RunnerPartSprite {
  backCanvas: HTMLCanvasElement;
  leftSide: string;
  rightSide: string;
  top: string;
}

export interface RunnerSkinSprites {
  armWidth: 3 | 4;
  head: RunnerPartSprite;
  torso: RunnerPartSprite;
  leftArm: RunnerPartSprite;
  rightArm: RunnerPartSprite;
  leftLeg: RunnerPartSprite;
  rightLeg: RunnerPartSprite;
  capeCanvas: HTMLCanvasElement | null;
}

/**
 * Shared fallback green Ranger skin (64x64 Minecraft PNG data URL) for guests
 * or accounts without an uploaded Ely.by skin.
 */
export function createDefaultRangerSkinDataUrl(): string {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;

  ctx.fillStyle = '#d9a982';
  ctx.fillRect(0, 0, 32, 16);
  ctx.fillStyle = '#3b281c';
  ctx.fillRect(8, 0, 8, 8);
  ctx.fillRect(0, 8, 8, 3);
  ctx.fillRect(16, 8, 16, 4);
  ctx.fillRect(8, 8, 8, 2);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(9, 11, 2, 1);
  ctx.fillRect(13, 11, 2, 1);
  ctx.fillStyle = '#1e5c24';
  ctx.fillRect(10, 11, 1, 1);
  ctx.fillRect(13, 11, 1, 1);
  ctx.fillStyle = '#8b5c3c';
  ctx.fillRect(10, 14, 4, 1);

  ctx.fillStyle = '#19541d';
  ctx.fillRect(16, 16, 24, 16);
  ctx.fillStyle = '#4a321f';
  ctx.fillRect(16, 28, 24, 2);
  ctx.fillStyle = '#e5a93c';
  ctx.fillRect(23, 28, 2, 2);

  ctx.fillStyle = '#144417';
  ctx.fillRect(40, 16, 16, 16);
  ctx.fillRect(32, 48, 16, 16);
  ctx.fillStyle = '#d9a982';
  ctx.fillRect(40, 29, 16, 3);
  ctx.fillRect(32, 61, 16, 3);

  ctx.fillStyle = '#252c25';
  ctx.fillRect(0, 16, 16, 16);
  ctx.fillRect(16, 48, 16, 16);
  ctx.fillStyle = '#3a2719';
  ctx.fillRect(0, 28, 16, 4);
  ctx.fillRect(16, 60, 16, 4);

  return c.toDataURL('image/png');
}

export function computeSkinUvMap(
  width: number,
  height: number,
  model: 'classic' | 'slim',
  options?: { ignoreOverlays?: boolean },
): RunnerSkinUvMap {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const isLegacy = safeW / safeH > 1.5;
  const ignoreOverlays = Boolean(options?.ignoreOverlays);
  const includeHatOverlay = !ignoreOverlays;
  const includeBodyOverlays = !isLegacy && !ignoreOverlays;
  const sx = safeW / 64;
  const sy = safeH / (isLegacy ? 32 : 64);
  const armW: 3 | 4 = model === 'slim' ? 3 : 4;

  const uv = (x: number, y: number, w: number, h: number): UvRect => ({
    x: Math.round(x * sx),
    y: Math.round(y * sy),
    w: Math.max(1, Math.round(w * sx)),
    h: Math.max(1, Math.round(h * sy)),
  });

  const head: PartUvSpec = {
    back: uv(24, 8, 8, 8),
    backOverlay: includeHatOverlay ? uv(56, 8, 8, 8) : undefined,
    leftSide: uv(16, 8, 8, 8),
    leftSideOverlay: includeHatOverlay ? uv(48, 8, 8, 8) : undefined,
    rightSide: uv(0, 8, 8, 8),
    rightSideOverlay: includeHatOverlay ? uv(32, 8, 8, 8) : undefined,
    top: uv(8, 0, 8, 8),
    topOverlay: includeHatOverlay ? uv(40, 0, 8, 8) : undefined,
  };

  const torso: PartUvSpec = {
    back: uv(32, 20, 8, 12),
    backOverlay: includeBodyOverlays ? uv(32, 36, 8, 12) : undefined,
    leftSide: uv(28, 20, 4, 12),
    leftSideOverlay: includeBodyOverlays ? uv(28, 36, 4, 12) : undefined,
    rightSide: uv(16, 20, 4, 12),
    rightSideOverlay: includeBodyOverlays ? uv(16, 36, 4, 12) : undefined,
    top: uv(20, 16, 8, 4),
    topOverlay: includeBodyOverlays ? uv(20, 32, 8, 4) : undefined,
  };

  const rightArm: PartUvSpec = {
    back: uv(48 + armW, 20, armW, 12),
    backOverlay: includeBodyOverlays ? uv(48 + armW, 36, armW, 12) : undefined,
    leftSide: uv(44 + armW, 20, 4, 12),
    leftSideOverlay: includeBodyOverlays ? uv(44 + armW, 36, 4, 12) : undefined,
    rightSide: uv(40, 20, 4, 12),
    rightSideOverlay: includeBodyOverlays ? uv(40, 36, 4, 12) : undefined,
    top: uv(44, 16, armW, 4),
    topOverlay: includeBodyOverlays ? uv(44, 32, armW, 4) : undefined,
  };

  const leftArm: PartUvSpec = isLegacy
    ? {
        back: rightArm.back,
        leftSide: rightArm.rightSide,
        rightSide: rightArm.leftSide,
        top: rightArm.top,
        flipBackX: true,
      }
    : {
        back: uv(40 + armW, 52, armW, 12),
        backOverlay: includeBodyOverlays ? uv(56 + armW, 52, armW, 12) : undefined,
        leftSide: uv(36 + armW, 52, 4, 12),
        leftSideOverlay: includeBodyOverlays ? uv(52 + armW, 52, 4, 12) : undefined,
        rightSide: uv(32, 52, 4, 12),
        rightSideOverlay: includeBodyOverlays ? uv(48, 52, 4, 12) : undefined,
        top: uv(36, 48, armW, 4),
        topOverlay: includeBodyOverlays ? uv(52, 48, armW, 4) : undefined,
      };

  const rightLeg: PartUvSpec = {
    back: uv(12, 20, 4, 12),
    backOverlay: includeBodyOverlays ? uv(12, 36, 4, 12) : undefined,
    leftSide: uv(8, 20, 4, 12),
    leftSideOverlay: includeBodyOverlays ? uv(8, 36, 4, 12) : undefined,
    rightSide: uv(0, 20, 4, 12),
    rightSideOverlay: includeBodyOverlays ? uv(0, 36, 4, 12) : undefined,
    top: uv(4, 16, 4, 4),
    topOverlay: includeBodyOverlays ? uv(4, 32, 4, 4) : undefined,
  };

  const leftLeg: PartUvSpec = isLegacy
    ? {
        back: rightLeg.back,
        leftSide: rightLeg.rightSide,
        rightSide: rightLeg.leftSide,
        top: rightLeg.top,
        flipBackX: true,
      }
    : {
        back: uv(28, 52, 4, 12),
        backOverlay: includeBodyOverlays ? uv(12, 52, 4, 12) : undefined,
        leftSide: uv(24, 52, 4, 12),
        leftSideOverlay: includeBodyOverlays ? uv(8, 52, 4, 12) : undefined,
        rightSide: uv(16, 52, 4, 12),
        rightSideOverlay: includeBodyOverlays ? uv(0, 52, 4, 12) : undefined,
        top: uv(20, 48, 4, 4),
        topOverlay: includeBodyOverlays ? uv(4, 48, 4, 4) : undefined,
      };

  return {
    isLegacy,
    armWidth: armW,
    head,
    torso,
    leftArm,
    rightArm,
    leftLeg,
    rightLeg,
  };
}

export function hasTransparentPixels(rgba: Uint8ClampedArray): boolean {
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] < 255) return true;
  }
  return false;
}

export function computeCapeUvRect(width: number, height: number): UvRect {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const ratio = safeW / safeH;
  // Support 46x22 capes (Ely.by/OptiFine, ratio ~2.0909) as well as 64x32 (2.0) and 22x17 (~1.294)
  const is46x22 = safeW * 22 === safeH * 46 || Math.abs(ratio - 46 / 22) < 0.025;
  const scale = is46x22 ? safeW / 46 : ratio >= 1.5 ? safeW / 64 : safeW / 22;
  return {
    x: Math.round(scale),
    y: Math.round(scale),
    w: Math.max(1, Math.round(10 * scale)),
    h: Math.max(1, Math.round(16 * scale)),
  };
}

function toHexByte(v: number): string {
  return Math.max(0, Math.min(255, Math.round(v)))
    .toString(16)
    .padStart(2, '0');
}

export function shadeHexColor(hex: string, factor: number): string {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  if (clean.length !== 6) return hex;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if ([r, g, b].some(Number.isNaN)) return hex;
  return `#${toHexByte(r * factor)}${toHexByte(g * factor)}${toHexByte(b * factor)}`;
}

export function sampleAverageHex(rgba: Uint8ClampedArray, fallback: string): string {
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let weightSum = 0;

  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a <= 16) continue;
    const w = a / 255;
    rSum += rgba[i] * w;
    gSum += rgba[i + 1] * w;
    bSum += rgba[i + 2] * w;
    weightSum += w;
  }

  if (weightSum <= 0) return fallback;
  return `#${toHexByte(rSum / weightSum)}${toHexByte(gSum / weightSum)}${toHexByte(bSum / weightSum)}`;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Image load failed'));
    img.src = src;
  });
}

function extractCompositedCanvas(
  sourceCanvas: HTMLCanvasElement,
  baseRect: UvRect,
  overlayRect: UvRect | undefined,
  canonicalW: number,
  canonicalH: number,
  flipX: boolean,
  fallbackHex: string,
): { canvas: HTMLCanvasElement; avgHex: string } {
  const out = document.createElement('canvas');
  out.width = Math.min(baseRect.w, canonicalW * 2);
  out.height = Math.min(baseRect.h, canonicalH * 2);
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;

  ctx.save();
  if (flipX) {
    ctx.translate(out.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(
    sourceCanvas,
    baseRect.x,
    baseRect.y,
    baseRect.w,
    baseRect.h,
    0,
    0,
    out.width,
    out.height,
  );
  if (overlayRect) {
    ctx.drawImage(
      sourceCanvas,
      overlayRect.x,
      overlayRect.y,
      overlayRect.w,
      overlayRect.h,
      0,
      0,
      out.width,
      out.height,
    );
  }
  ctx.restore();

  const imgData = ctx.getImageData(0, 0, out.width, out.height).data;
  let hasOpaque = false;
  for (let i = 3; i < imgData.length; i += 4) {
    if (imgData[i] > 16) {
      hasOpaque = true;
      break;
    }
  }
  if (!hasOpaque) {
    ctx.fillStyle = fallbackHex;
    ctx.fillRect(0, 0, out.width, out.height);
    return { canvas: out, avgHex: fallbackHex };
  }

  return {
    canvas: out,
    avgHex: sampleAverageHex(imgData, fallbackHex),
  };
}

function buildPartSprite(
  sourceCanvas: HTMLCanvasElement,
  spec: PartUvSpec,
  canonicalW: number,
  canonicalH: number,
  fallbackHex: string,
): RunnerPartSprite {
  const back = extractCompositedCanvas(
    sourceCanvas,
    spec.back,
    spec.backOverlay,
    canonicalW,
    canonicalH,
    Boolean(spec.flipBackX),
    fallbackHex,
  );
  const left = extractCompositedCanvas(
    sourceCanvas,
    spec.leftSide,
    spec.leftSideOverlay,
    Math.min(canonicalW, 8),
    canonicalH,
    false,
    back.avgHex,
  );
  const right = extractCompositedCanvas(
    sourceCanvas,
    spec.rightSide,
    spec.rightSideOverlay,
    Math.min(canonicalW, 8),
    canonicalH,
    false,
    back.avgHex,
  );
  const top = extractCompositedCanvas(
    sourceCanvas,
    spec.top,
    spec.topOverlay,
    canonicalW,
    Math.min(canonicalW, 8),
    false,
    back.avgHex,
  );

  return {
    backCanvas: back.canvas,
    leftSide: shadeHexColor(left.avgHex, 0.82),
    rightSide: shadeHexColor(right.avgHex, 0.82),
    top: shadeHexColor(top.avgHex, 1.08),
  };
}

export async function buildRunnerSkinSprites(options: {
  skinDataUrl?: string;
  capeDataUrl?: string;
  model?: 'classic' | 'slim';
}): Promise<RunnerSkinSprites> {
  const fallbackSrc = createDefaultRangerSkinDataUrl();
  let skinImg: HTMLImageElement;
  try {
    skinImg = await loadImageElement(options.skinDataUrl || fallbackSrc);
  } catch {
    skinImg = await loadImageElement(fallbackSrc);
  }

  const width = skinImg.naturalWidth || skinImg.width || 64;
  const height = skinImg.naturalHeight || skinImg.height || 64;
  const sourceCanvas = document.createElement('canvas');
  sourceCanvas.width = width;
  sourceCanvas.height = height;
  const sCtx = sourceCanvas.getContext('2d')!;
  sCtx.imageSmoothingEnabled = false;
  sCtx.drawImage(skinImg, 0, 0, width, height);

  const atlasPixels = sCtx.getImageData(0, 0, width, height).data;
  const isOpaqueAtlas = !hasTransparentPixels(atlasPixels);
  const uvMap = computeSkinUvMap(width, height, options.model ?? 'classic', {
    ignoreOverlays: isOpaqueAtlas,
  });

  let capeCanvas: HTMLCanvasElement | null = null;
  if (options.capeDataUrl) {
    try {
      const capeImg = await loadImageElement(options.capeDataUrl);
      const cw = capeImg.naturalWidth || capeImg.width;
      const ch = capeImg.naturalHeight || capeImg.height;
      if (cw > 0 && ch > 0) {
        const capeRect = computeCapeUvRect(cw, ch);
        const out = document.createElement('canvas');
        out.width = Math.min(capeRect.w, 20);
        out.height = Math.min(capeRect.h, 32);
        const cCtx = out.getContext('2d')!;
        cCtx.imageSmoothingEnabled = false;
        cCtx.drawImage(capeImg, capeRect.x, capeRect.y, capeRect.w, capeRect.h, 0, 0, out.width, out.height);
        const data = cCtx.getImageData(0, 0, out.width, out.height).data;
        for (let i = 3; i < data.length; i += 4) {
          if (data[i] > 16) {
            capeCanvas = out;
            break;
          }
        }
      }
    } catch {
      capeCanvas = null;
    }
  }

  return {
    armWidth: uvMap.armWidth,
    head: buildPartSprite(sourceCanvas, uvMap.head, 8, 8, '#3b281c'),
    torso: buildPartSprite(sourceCanvas, uvMap.torso, 8, 12, '#19541d'),
    leftArm: buildPartSprite(sourceCanvas, uvMap.leftArm, uvMap.armWidth, 12, '#144417'),
    rightArm: buildPartSprite(sourceCanvas, uvMap.rightArm, uvMap.armWidth, 12, '#144417'),
    leftLeg: buildPartSprite(sourceCanvas, uvMap.leftLeg, 4, 12, '#252c25'),
    rightLeg: buildPartSprite(sourceCanvas, uvMap.rightLeg, 4, 12, '#252c25'),
    capeCanvas,
  };
}
