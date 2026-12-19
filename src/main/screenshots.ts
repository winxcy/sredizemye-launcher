import fs from 'node:fs';
import path from 'node:path';
import type { ScreenshotItem, ScreenshotTransfer, ScreenshotTransferResult } from '../shared/types';
import { assertNoSymlinkSegments } from './content/game-content-config';

const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const extensions = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const maxSize = 96 * 1024 ** 2;

export function assertSafeScreenshotFilename(raw: unknown): string {
  if (
    typeof raw !== 'string' ||
    !raw ||
    raw.startsWith('.') ||
    raw !== raw.trim() ||
    /[<>:"/\\|?*\x00-\x1f\x7f]/.test(raw) ||
    reserved.test(raw) ||
    !extensions.has(path.extname(raw).toLowerCase())
  ) {
    throw new Error('Выберите файл PNG, JPEG или WebP с допустимым именем.');
  }
  return raw;
}

export function screenshotDirectory(gameDir: string, create = false) {
  const dir = assertNoSymlinkSegments(gameDir, ['screenshots']);
  const st = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (st && !st.isDirectory()) throw new Error('Каталог снимков недоступен');
  if (!st && create) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function checkFile(file: string, expected?: ScreenshotItem) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st?.isFile() || !st.size) throw new Error('Снимок не найден. Обновите галерею.');
  if (st.size > maxSize) throw new Error('Изображение больше 96 МБ. Откройте его в папке.');
  if (expected && (expected.sizeBytes !== st.size || expected.mtimeMs !== st.mtimeMs)) {
    throw new Error('Снимок изменился. Обновите галерею.');
  }
  return st;
}

export function resolveSafeScreenshotPath(gameDir: string, filename: unknown, expected?: ScreenshotItem) {
  const name = assertSafeScreenshotFilename(filename);
  const file = assertNoSymlinkSegments(gameDir, ['screenshots', name]);
  checkFile(file, expected);
  return file;
}

export function screenshotFile(gameDir: string, item: ScreenshotItem) {
  return resolveSafeScreenshotPath(gameDir, item?.filename, item);
}

// Metadata only. No decoding, blocking reads per entry or hard cutoff at 48.
export async function listScreenshotsInGameDir(gameDir: string): Promise<ScreenshotItem[]> {
  const dir = screenshotDirectory(gameDir);
  if (!fs.existsSync(dir)) return [];
  const entries = await fs.promises.readdir(dir, { withFileTypes: true });
  const items: ScreenshotItem[] = [];
  let next = 0;
  const worker = async () => {
    while (next < entries.length) {
      const entry = entries[next++];
      if (!entry.isFile()) continue;
      try {
        const filename = assertSafeScreenshotFilename(entry.name);
        const st = await fs.promises.lstat(path.join(dir, filename));
        if (st.isFile() && st.size) items.push({ filename, sizeBytes: st.size, mtimeMs: st.mtimeMs });
      } catch {
        /* A screenshot may be removed while the folder is being listed. */
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, entries.length) }, worker));
  return items.sort((a, b) => b.mtimeMs - a.mtimeMs || b.filename.localeCompare(a.filename));
}

function sameFile(a: fs.Stats, b: fs.Stats) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

export async function readScreenshot(file: string, expected?: ScreenshotItem) {
  const before = checkFile(file, expected);
  const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const actual = await handle.stat();
    if (!actual.isFile() || !sameFile(before, actual)) throw new Error('Снимок изменился.');
    const bytes = await handle.readFile();
    if (!sameFile(before, await handle.stat()) || bytes.length !== before.size)
      throw new Error('Снимок ещё записывается.');
    const ext = path.extname(file).toLowerCase();
    const valid =
      ext === '.png'
        ? bytes.length >= 24 && bytes.toString('hex', 0, 8) === '89504e470d0a1a0a'
        : ext === '.webp'
          ? bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
          : bytes.length >= 4 && bytes.toString('hex', 0, 3) === 'ffd8ff';
    if (!valid) throw new Error('Не удалось прочитать изображение.');
    if (ext === '.png' && bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 100_000_000) {
      throw new Error('Изображение слишком велико для предпросмотра.');
    }
    return { bytes, before };
  } finally {
    await handle.close();
  }
}

async function writeUnique(dir: string, name: string, bytes: Buffer) {
  const { name: base, ext } = path.parse(name);
  for (let suffix = 0; suffix < 10_000; suffix++) {
    const dest = path.join(dir, suffix ? base + ' (' + suffix + ')' + ext : name);
    let file: fs.promises.FileHandle;
    try {
      file = await fs.promises.open(dest, 'wx');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw err;
    }
    try {
      await file.writeFile(bytes);
      await file.sync();
    } catch (err) {
      await file.close().catch(() => {});
      await fs.promises.unlink(dest).catch(() => {});
      throw err;
    }
    await file.close();
    return dest;
  }
  throw new Error('Слишком много файлов с одинаковым именем.');
}

export type TransferSource =
  | { path: string; expected?: ScreenshotItem }
  | { gameDir: string; expected: ScreenshotItem };

function resolveSource(source: TransferSource) {
  return 'gameDir' in source ? screenshotFile(source.gameDir, source.expected) : source.path;
}

export async function transferImages(
  mode: ScreenshotTransfer,
  sources: TransferSource[],
  dir: string,
): Promise<ScreenshotTransferResult> {
  const to = await fs.promises.lstat(dir);
  if (!to.isDirectory()) throw new Error('Выберите папку назначения.');
  const result: ScreenshotTransferResult = { completed: 0, failed: 0, added: [] };
  // Serialise large files to keep peak memory bounded, also across volumes.
  for (const source of sources) {
    try {
      // Resolve one entry at a time. A deleted or replaced photo must not
      // invalidate the rest of the batch or block the main thread up front.
      const file = resolveSource(source);
      const name = assertSafeScreenshotFilename(path.basename(file));
      const parent = await fs.promises.stat(path.dirname(file));
      if (parent.dev === to.dev && parent.ino === to.ino) throw new Error('Файл уже находится в этой папке.');
      const { bytes, before } = await readScreenshot(file, source.expected);
      const dest = await writeUnique(dir, name, bytes);
      if (mode === 'move') {
        const saved = await readScreenshot(dest);
        if (!saved.bytes.equals(bytes) || !sameFile(before, checkFile(resolveSource(source)))) {
          throw new Error('Не удалось подтвердить копию. Исходный файл сохранён.');
        }
        await fs.promises.unlink(file);
      }
      if (mode === 'import') result.added!.push(path.basename(dest));
      result.completed++;
    } catch (err) {
      result.failed++;
      if (source.expected) (result.skipped ??= []).push(source.expected.filename);
      result.firstError ??=
        err instanceof Error && !('code' in err) ? err.message : 'Проверьте права доступа и свободное место.';
    }
  }
  return result;
}
