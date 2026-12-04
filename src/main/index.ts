import fs from 'fs';
import path from 'path';
import http from 'http';
import crypto from 'crypto';
import { app, BrowserWindow, dialog, ipcMain, session, shell, type IpcMainInvokeEvent } from 'electron';
import { APP_NAME } from '../shared/constants';
import { createElectronSafeStorageCipher } from './auth/token-store';
import { LauncherOrchestrator } from './orchestrator';

let mainWindow: BrowserWindow | null = null;
let orchestrator: LauncherOrchestrator | null = null;
let localDevFeedServer: http.Server | null = null;
let allowedAppOrigin = 'file://';

interface EmbeddedFeedConfig {
  feedBaseUrls?: string[];
  launcherManifestUrls?: string[];
}

function validatePublicKeyPem(pem: unknown): string | null {
  if (typeof pem !== 'string' || !pem.trim()) return null;
  try {
    const keyObj = crypto.createPublicKey(pem);
    if (keyObj.asymmetricKeyType !== 'ed25519') return null;
    return pem.trim();
  } catch {
    return null;
  }
}

/**
 * In packaged builds, read Ed25519 public keys EXCLUSIVELY from the signed/bundled app resource
 * (never from process.cwd()!) so an attacker cannot swap working-directory keys.
 */
function loadEmbeddedPublicKeys(): { packPublicKeyPem: string | null; launcherPublicKeyPem: string | null } {
  const candidates = app.isPackaged
    ? [path.join(app.getAppPath(), 'pack', 'public-keys.json')]
    : [
        path.join(app.getAppPath(), 'pack', 'public-keys.json'),
        path.join(process.cwd(), 'pack', 'public-keys.json'),
      ];

  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as {
          packPublicKeyPem?: unknown;
          launcherPublicKeyPem?: unknown;
        };
        return {
          packPublicKeyPem: validatePublicKeyPem(parsed.packPublicKeyPem),
          launcherPublicKeyPem: validatePublicKeyPem(parsed.launcherPublicKeyPem),
        };
      }
    } catch {
      // fail closed on corrupted keys file
    }
  }
  return { packPublicKeyPem: null, launcherPublicKeyPem: null };
}

function loadEmbeddedFeedConfig(): EmbeddedFeedConfig {
  const candidates = app.isPackaged
    ? [path.join(app.getAppPath(), 'pack', 'feed-config.json')]
    : [
        path.join(app.getAppPath(), 'pack', 'feed-config.json'),
        path.join(process.cwd(), 'pack', 'feed-config.json'),
      ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        return JSON.parse(fs.readFileSync(p, 'utf8')) as EmbeddedFeedConfig;
      }
    } catch {
      // ignore
    }
  }
  return {};
}

async function maybeStartLocalDistPackServer(): Promise<string | null> {
  if (app.isPackaged || process.env.SREDIZEMYE_FEED_URL) return null;
  const distPackDir = path.join(process.cwd(), 'dist-pack');
  if (!fs.existsSync(path.join(distPackDir, 'channels', 'stable.json'))) return null;

  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      const safeRel = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '');
      const abs = path.resolve(distPackDir, safeRel);
      if (!abs.startsWith(path.resolve(distPackDir)) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      const ct = abs.endsWith('.json')
        ? 'application/json; charset=utf-8'
        : abs.endsWith('.sig')
          ? 'text/plain; charset=utf-8'
          : abs.endsWith('.webm')
            ? 'video/webm'
            : abs.endsWith('.mp4')
              ? 'video/mp4'
              : abs.endsWith('.jpg') || abs.endsWith('.jpeg')
                ? 'image/jpeg'
                : abs.endsWith('.png')
                  ? 'image/png'
                  : 'application/octet-stream';
      const totalSize = fs.statSync(abs).size;
      const rangeHeader = req.headers.range;
      if (rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader)) {
        const [startStr, endStr] = rangeHeader.replace(/^bytes=/, '').split('-');
        const start = startStr ? parseInt(startStr, 10) : 0;
        const end = endStr ? Math.min(parseInt(endStr, 10), totalSize - 1) : totalSize - 1;
        if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= totalSize) {
          res.writeHead(416, { 'Content-Range': `bytes */${totalSize}` });
          res.end();
          return;
        }
        res.writeHead(206, {
          'Content-Type': ct,
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${totalSize}`,
          'Content-Length': String(end - start + 1),
        });
        fs.createReadStream(abs, { start, end }).pipe(res);
        return;
      }
      res.writeHead(200, {
        'Content-Type': ct,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(totalSize),
      });
      fs.createReadStream(abs).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr === 'object') {
        localDevFeedServer = srv;
        resolve(`http://127.0.0.1:${addr.port}`);
      } else {
        resolve(null);
      }
    });
    srv.on('error', () => resolve(null));
  });
}

function isTrustedIpcSender(event: IpcMainInvokeEvent): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (event.senderFrame !== mainWindow.webContents.mainFrame) return false;
  const url = event.senderFrame.url || '';
  if (allowedAppOrigin === 'file://') {
    return url.startsWith('file://');
  }
  return url.startsWith(allowedAppOrigin);
}

function handleTrusted<TArgs extends unknown[], TReturn>(
  channel: string,
  fn: (...args: TArgs) => TReturn | Promise<TReturn>,
): void {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedIpcSender(event)) {
      throw new Error(`Отклонён недоверенный IPC-вызов: ${channel}`);
    }
    return fn(...(args as TArgs));
  });
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1120,
    height: 700,
    minWidth: 960,
    minHeight: 620,
    title: APP_NAME,
    backgroundColor: '#111611',
    frame: false,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  // Never allow the renderer window to navigate to untrusted origins (prevents preload bridge exposure!)
  win.webContents.on('will-navigate', (event, targetUrl) => {
    const allowed =
      allowedAppOrigin === 'file://'
        ? targetUrl.startsWith('file://')
        : targetUrl.startsWith(allowedAppOrigin);
    if (!allowed) {
      event.preventDefault();
      if (/^https?:\/\//i.test(targetUrl)) {
        shell.openExternal(targetUrl);
      }
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // Gate VITE_DEV_SERVER_URL strictly on !app.isPackaged!
  const devUrl = !app.isPackaged ? process.env.VITE_DEV_SERVER_URL : undefined;
  if (devUrl && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(devUrl)) {
    allowedAppOrigin = new URL(devUrl).origin;
    win.loadURL(devUrl);
  } else {
    allowedAppOrigin = 'file://';
    win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  return win;
}

const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    // Apply strict Content-Security-Policy in packaged builds (keeps dev Vite HMR working smoothly)
    if (app.isPackaged) {
      session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
        callback({
          responseHeaders: {
            ...details.responseHeaders,
            'Content-Security-Policy': [
              "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' data: blob: https:; connect-src 'self' data: blob:; font-src 'self' data:;",
            ],
          },
        });
      });
    }

    const dataDir = path.join(app.getPath('appData'), 'SredizemyeLauncher');
    const keys = loadEmbeddedPublicKeys();
    const feedConfig = loadEmbeddedFeedConfig();
    const localFeed = await maybeStartLocalDistPackServer();

    const feedOverride = localFeed
      ? [localFeed, ...(feedConfig.feedBaseUrls ?? [])]
      : feedConfig.feedBaseUrls;

    orchestrator = new LauncherOrchestrator({
      dataDir,
      appVersion: app.getVersion(),
      cipher: createElectronSafeStorageCipher(),
      packPublicKeyPem: keys.packPublicKeyPem,
      launcherPublicKeyPem: keys.launcherPublicKeyPem,
      requireSignature: app.isPackaged,
      defaultFeedOverride: feedOverride,
      launcherManifestUrls: feedConfig.launcherManifestUrls,
      onCloseForLaunch: () => {
        mainWindow?.minimize();
      },
    });

    if (app.isPackaged && (!keys.packPublicKeyPem || !keys.launcherPublicKeyPem)) {
      orchestrator.logger.error(
        'security',
        'КРИТИЧЕСКАЯ ОШИБКА: отсутствуют встроенные Ed25519 публичные ключи — установка обновлений заблокирована (fail-closed).',
      );
    }

    if (localFeed) {
      orchestrator.logger.info('main', `Локальный dev-фид сборки подключён: ${localFeed}`);
    }

    mainWindow = createWindow();

    orchestrator.onProgress((p) => {
      mainWindow?.webContents.send('launcher:progress', p);
    });
    orchestrator.logger.onLog((entry) => {
      mainWindow?.webContents.send('launcher:log', entry);
    });
    orchestrator.onStateChanged((st) => {
      mainWindow?.webContents.send('launcher:stateChanged', st);
    });

    orchestrator.startBackgroundPolling();

    // Register strictly authenticated main-frame-only IPC handlers
    handleTrusted('launcher:getBootstrapState', () => orchestrator!.getBootstrapState());
    handleTrusted('launcher:loginEly', (req) => orchestrator!.loginEly(req as Parameters<LauncherOrchestrator['loginEly']>[0]));
    handleTrusted('launcher:loginOffline', (username) => orchestrator!.loginOffline(String(username)));
    handleTrusted('launcher:logout', () => orchestrator!.logout());
    handleTrusted('launcher:refreshSkin', () => orchestrator!.refreshSkin());
    handleTrusted('launcher:updateSettings', (patch) =>
      orchestrator!.updateSettings(patch as Parameters<LauncherOrchestrator['updateSettings']>[0]),
    );
    handleTrusted('launcher:selectProfile', (id) => orchestrator!.selectProfile(String(id)));
    handleTrusted('launcher:checkForUpdates', () => orchestrator!.checkForUpdates());
    handleTrusted('launcher:pingServer', () => orchestrator!.pingServer());
    handleTrusted('launcher:play', () => orchestrator!.play());
    handleTrusted('launcher:cancelLaunch', () => orchestrator!.cancelLaunch());
    handleTrusted('launcher:killGame', () => orchestrator!.killGame());
    handleTrusted('launcher:clearCrash', () => orchestrator!.clearCrash());
    handleTrusted('launcher:repairPack', () => orchestrator!.repairPack());
    handleTrusted('launcher:getRecentLogs', () => orchestrator!.logger.getRecent());

    handleTrusted('launcher:applyLauncherUpdate', async () => {
      return orchestrator!.applyLauncherUpdate(
        (p) => shell.openPath(p),
        () => app.quit(),
        async (version) => {
          if (!mainWindow || mainWindow.isDestroyed()) return true;
          const choice = await dialog.showMessageBox(mainWindow, {
            type: 'info',
            title: `Обновление СРЕДИЗЕМЬЕ v${version}`,
            message: `Образ установки v${version} открыт в Finder`,
            detail:
              'Перетащите «СРЕДИЗЕМЬЕ» в папку «Программы» (Applications). Чтобы система дала заменить работающее приложение, закройте текущий лаунчер.',
            buttons: ['Закрыть лаунчер сейчас', 'Оставить открытым'],
            defaultId: 0,
            cancelId: 1,
          });
          return choice.response === 0;
        },
      );
    });

    handleTrusted('launcher:exportDiagnostics', async () => {
      if (!mainWindow) return { ok: false, error: 'Окно не найдено' };
      const saveRes = await dialog.showSaveDialog(mainWindow, {
        title: 'Сохранить диагностику СРЕДИЗЕМЬЕ',
        defaultPath: `sredizemye-diagnostics-${Date.now()}.zip`,
        filters: [{ name: 'ZIP Archive', extensions: ['zip'] }],
      });
      if (saveRes.canceled || !saveRes.filePath) return { ok: false };
      try {
        const out = orchestrator!.exportDiagnostics(saveRes.filePath);
        shell.showItemInFolder(out);
        return { ok: true, path: out };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });

    handleTrusted('launcher:openExternal', async (url) => {
      if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
        await shell.openExternal(url);
      }
    });

    handleTrusted('launcher:openInstanceFolder', async () => {
      await shell.openPath(orchestrator!.getInstanceGameDir());
    });

    handleTrusted('window:minimize', () => {
      mainWindow?.minimize();
    });

    handleTrusted('window:toggleMaximize', () => {
      if (!mainWindow) return false;
      if (mainWindow.isMaximized()) {
        mainWindow.unmaximize();
        return false;
      }
      mainWindow.maximize();
      return true;
    });

    handleTrusted('window:close', () => {
      mainWindow?.close();
    });
  });

  app.on('window-all-closed', () => {
    orchestrator?.stopBackgroundPolling();
    localDevFeedServer?.close();
    app.quit();
  });
}
