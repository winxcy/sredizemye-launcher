import path from 'node:path';
import { clipboard, dialog, nativeImage, shell, type BrowserWindow } from 'electron';
import type { ScreenshotItem, ScreenshotTransfer, ScreenshotTransferResult } from '../shared/types';
import {
  assertSafeScreenshotFilename,
  listScreenshotsInGameDir,
  readScreenshot,
  screenshotDirectory,
  screenshotFile,
  transferImages,
} from './screenshots';

type TrustedHandler = <T extends unknown[], R>(channel: string, fn: (...args: T) => R | Promise<R>) => void;
const cancelled: ScreenshotTransferResult = { completed: 0, failed: 0, cancelled: true };
const errorText = (err: unknown) => (err instanceof Error ? err.message : 'Не удалось открыть снимок');

export function registerScreenshotHandlers(
  handle: TrustedHandler,
  getWindow: () => BrowserWindow | null,
  gameDir: (profileId?: string) => string,
  dragIcon: () => Electron.NativeImage,
) {
  const window = () => {
    const win = getWindow();
    if (!win || win.isDestroyed()) throw new Error('Окно лаунчера недоступно');
    return win;
  };
  const checkSelection = (items: ScreenshotItem[]) => {
    if (!Array.isArray(items) || !items.length || items.length > 5000)
      throw new Error('Выберите от 1 до 5000 снимков.');
    for (const item of items) assertSafeScreenshotFilename(item?.filename);
  };
  const importFiles = async (paths: string[], id?: string) => {
    if (
      !Array.isArray(paths) ||
      !paths.length ||
      paths.length > 5000 ||
      !paths.every((p) => typeof p === 'string' && path.isAbsolute(p))
    )
      throw new Error('Выберите файлы изображений.');
    return transferImages(
      'import',
      paths.map((file) => ({ path: file })),
      screenshotDirectory(gameDir(id), true),
    );
  };
  let transferring = false;
  const transfer = async (task: () => Promise<ScreenshotTransferResult>) => {
    if (transferring) throw new Error('Дождитесь окончания передачи файлов.');
    transferring = true;
    try {
      return await task();
    } finally {
      transferring = false;
    }
  };
  handle('launcher:listScreenshots', (id?: string) => listScreenshotsInGameDir(gameDir(id)));
  handle('launcher:screenshotBytes', async (item: ScreenshotItem, variant: string, id?: string) => {
    const file = screenshotFile(gameDir(id), item);
    if (variant === 'thumbnail') {
      try {
        const image = await nativeImage.createThumbnailFromPath(file, { width: 640, height: 480 });
        if (!image.isEmpty() && image.getSize().width >= 128) return image.toJPEG(90);
      } catch {
        /* The OS may lack a WebP thumbnail provider. Use original bytes. */
      }
    } else if (variant !== 'original') throw new Error('Неизвестный формат просмотра.');
    return (await readScreenshot(file, item)).bytes;
  });
  handle('launcher:copyScreenshotToClipboard', async (item: ScreenshotItem, id?: string) => {
    try {
      const { bytes } = await readScreenshot(screenshotFile(gameDir(id), item), item);
      // Path-based decoding treats names ending in @2x as Retina assets.
      const image = nativeImage.createFromBuffer(bytes, { scaleFactor: 1 });
      if (image.isEmpty()) return { ok: false, error: 'Не удалось прочитать изображение' };
      clipboard.writeImage(image);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: errorText(err) };
    }
  });
  handle('launcher:openScreenshot', async (item: ScreenshotItem, id?: string) => {
    try {
      const error = await shell.openPath(screenshotFile(gameDir(id), item));
      return error ? { ok: false, error } : { ok: true };
    } catch (err) {
      return { ok: false, error: errorText(err) };
    }
  });
  handle('launcher:showScreenshot', (item: ScreenshotItem, id?: string) => {
    shell.showItemInFolder(screenshotFile(gameDir(id), item));
  });
  handle('launcher:openScreenshotsFolder', async (id?: string) => {
    const error = await shell.openPath(screenshotDirectory(gameDir(id), true));
    if (error) throw new Error(error);
  });
  handle('launcher:dragScreenshots', (items: ScreenshotItem[], id?: string) => {
    checkSelection(items);
    const root = gameDir(id);
    const files = items.map((item) => screenshotFile(root, item));
    window().webContents.startDrag({ file: files[0], files, icon: dragIcon() });
  });
  handle('launcher:importDroppedScreenshots', (paths: string[], id?: string) =>
    transfer(() => importFiles(paths, id)),
  );
  handle('launcher:transferScreenshots', (mode: ScreenshotTransfer, items: ScreenshotItem[], id?: string) =>
    transfer(async () => {
      const root = gameDir(id);
      const checkProfile = () => {
        if (root !== gameDir(id)) throw new Error('Сезон изменился. Откройте галерею заново.');
      };
      if (mode === 'import') {
        const picked = await dialog.showOpenDialog(window(), {
          title: 'Добавить в галерею',
          properties: ['openFile', 'multiSelections'],
          filters: [{ name: 'Изображения', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
        });
        if (picked.canceled || !picked.filePaths.length) return cancelled;
        checkProfile();
        return importFiles(picked.filePaths, id);
      }
      if (mode !== 'copy' && mode !== 'move') throw new Error('Неизвестное действие.');
      checkSelection(items);
      const target = await dialog.showOpenDialog(window(), {
        title: mode === 'copy' ? 'Скопировать снимки в папку' : 'Переместить снимки в папку',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (target.canceled || !target.filePaths.length) return cancelled;
      const dir = target.filePaths[0];
      if (mode === 'move') {
        const confirm = await dialog.showMessageBox(window(), {
          type: 'question',
          title: 'Перемещение снимков',
          message:
            items.length === 1
              ? 'Переместить «' + items[0].filename + '»?'
              : 'Переместить выбранные снимки (' + items.length + ')?',
          detail:
            'Снимки исчезнут из галереи после проверки копий в папке «' +
            dir +
            '». Существующие файлы сохранятся.',
          buttons: ['Отмена', 'Переместить'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        if (confirm.response !== 1) return cancelled;
      }
      checkProfile();
      return transferImages(
        mode,
        items.map((expected) => ({ gameDir: root, expected })),
        dir,
      );
    }),
  );
}
