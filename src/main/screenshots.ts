import fs from 'fs';
import path from 'path';
import type { ScreenshotItem } from '../shared/types';
import { assertNoSymlinkSegments } from './content/game-content-config';

const WINDOWS_RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const ALLOWED_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const MAX_SCREENSHOTS = 48;

export function assertSafeScreenshotFilename(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new Error('Некорректное имя файла скриншота');
  }
  const name = raw;
  if (
    !name ||
    name === '.' ||
    name === '..' ||
    name !== name.trim() ||
    name.includes('/') ||
    name.includes('\\') ||
    name.includes('\0') ||
    /[\x00-\x1f\x7f]/.test(name) ||
    WINDOWS_RESERVED_NAMES.test(name)
  ) {
    throw new Error(`Недопустимое имя файла скриншота: ${raw}`);
  }
  const ext = path.extname(name).toLowerCase();
  if (!ALLOWED_IMAGE_EXTS.has(ext)) {
    throw new Error(`Неподдерживаемый формат скриншота: ${name}`);
  }
  return name;
}

export function resolveSafeScreenshotPath(gameDir: string, filename: unknown): string {
  const safeName = assertSafeScreenshotFilename(filename);
  const abs = assertNoSymlinkSegments(gameDir, ['screenshots', safeName]);
  if (!fs.existsSync(abs) || !fs.lstatSync(abs).isFile()) {
    throw new Error(`Скриншот не найден: ${safeName}`);
  }
  return abs;
}

export type ThumbnailBuilder = (absPath: string) => string;

const MAX_THUMBNAIL_CACHE_ENTRIES = 128;
const thumbnailCache = new Map<string, string>();

function getCachedThumbnail(
  absPath: string,
  sizeBytes: number,
  mtimeMs: number,
  buildThumbnail: ThumbnailBuilder,
): string {
  const key = `${absPath}|${sizeBytes}|${Math.trunc(mtimeMs)}`;
  const cached = thumbnailCache.get(key);
  if (cached !== undefined) {
    // Refresh LRU order
    thumbnailCache.delete(key);
    thumbnailCache.set(key, cached);
    return cached;
  }
  const built = buildThumbnail(absPath);
  if (built) {
    thumbnailCache.set(key, built);
    if (thumbnailCache.size > MAX_THUMBNAIL_CACHE_ENTRIES) {
      const oldest = thumbnailCache.keys().next().value;
      if (oldest !== undefined) thumbnailCache.delete(oldest);
    }
  }
  return built;
}

export function listScreenshotsInGameDir(
  gameDir: string,
  buildThumbnail: ThumbnailBuilder,
  limit = MAX_SCREENSHOTS,
): ScreenshotItem[] {
  let screenshotsDir: string;
  try {
    screenshotsDir = assertNoSymlinkSegments(gameDir, ['screenshots']);
  } catch {
    return [];
  }
  if (!fs.existsSync(screenshotsDir)) return [];

  const maxItems = Math.max(1, Math.min(MAX_SCREENSHOTS, limit));
  const candidates: Array<{ filename: string; absPath: string; sizeBytes: number; mtimeMs: number }> = [];

  for (const entry of fs.readdirSync(screenshotsDir)) {
    if (entry.startsWith('.')) continue;
    let safeName: string;
    try {
      safeName = assertSafeScreenshotFilename(entry);
    } catch {
      continue;
    }
    let abs: string;
    try {
      abs = assertNoSymlinkSegments(gameDir, ['screenshots', safeName]);
    } catch {
      continue;
    }
    let st: fs.Stats;
    try {
      st = fs.lstatSync(abs);
    } catch {
      continue;
    }
    if (!st.isFile() || st.size <= 0) continue;
    candidates.push({
      filename: safeName,
      absPath: abs,
      sizeBytes: st.size,
      mtimeMs: st.mtimeMs,
    });
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || b.filename.localeCompare(a.filename));

  const out: ScreenshotItem[] = [];
  for (const item of candidates.slice(0, maxItems)) {
    let thumbnailDataUrl = '';
    try {
      thumbnailDataUrl = getCachedThumbnail(item.absPath, item.sizeBytes, item.mtimeMs, buildThumbnail);
    } catch {
      thumbnailDataUrl = '';
    }
    out.push({
      filename: item.filename,
      path: item.absPath,
      sizeBytes: item.sizeBytes,
      mtimeMs: item.mtimeMs,
      thumbnailDataUrl,
    });
  }
  return out;
}
