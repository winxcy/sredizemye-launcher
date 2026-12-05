import fs from 'fs';
import path from 'path';
import http from 'http';
import crypto from 'crypto';
import { app, BrowserWindow, WebContentsView, dialog, ipcMain, session, shell, systemPreferences, type IpcMainInvokeEvent } from 'electron';
import { APP_NAME, DEFAULT_SERVER, isAdminAccount, isVoiceBridgeAllowedAccount } from '../shared/constants';
import type { ContentKind, MapViewBounds, MapViewState, ModrinthSearchRequest } from '../shared/types';
import { createElectronSafeStorageCipher } from './auth/token-store';
import { LauncherOrchestrator } from './orchestrator';

let mainWindow: BrowserWindow | null = null;
let mapView: WebContentsView | null = null;
let mapViewUrl: string | null = null;
let mapViewOrigin: string | null = null;
let orchestrator: LauncherOrchestrator | null = null;
let localDevFeedServer: http.Server | null = null;
let allowedAppOrigin = 'file://';

function clampMapBounds(raw: unknown): MapViewBounds {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Partial<MapViewBounds>;
  const zoom = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.getZoomFactor() : 1;
  return {
    x: Number.isFinite(b.x) ? Math.max(0, Math.round(b.x! * zoom)) : 0,
    y: Number.isFinite(b.y) ? Math.max(0, Math.round(b.y! * zoom)) : 0,
    width: Number.isFinite(b.width) ? Math.max(0, Math.round(b.width! * zoom)) : 0,
    height: Number.isFinite(b.height) ? Math.max(0, Math.round(b.height! * zoom)) : 0,
  };
}

function sendMapState(state: MapViewState): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('launcher:mapState', state);
  }
}

function destroyMapView(): void {
  if (!mapView) return;
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.contentView.removeChildView(mapView);
    }
  } catch {
    // ignore if already detached
  }
  try {
    if (!mapView.webContents.isDestroyed()) {
      mapView.webContents.close();
    }
  } catch {
    // ignore
  }
  mapView = null;
  mapViewUrl = null;
  mapViewOrigin = null;
}

function resolveTrustedBluemapUrl(): string | null {
  const candidate = orchestrator?.getBootstrapState().activeManifest?.server?.bluemapUrl || DEFAULT_SERVER.bluemapUrl;
  if (!candidate || !/^https?:\/\//i.test(candidate.trim())) return null;
  try {
    return new URL(candidate.trim()).toString();
  } catch {
    return null;
  }
}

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
    // Apply strict Content-Security-Policy to the local app UI in packaged builds (not external map partition)
    if (app.isPackaged) {
      session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
        if (!details.url.startsWith('file://')) {
          callback({ responseHeaders: details.responseHeaders });
          return;
        }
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

    // Harden isolated BlueMap partition: deny all browser permission requests by default
    const bluemapSession = session.fromPartition('persist:bluemap');
    bluemapSession.setPermissionCheckHandler(() => false);
    bluemapSession.setPermissionRequestHandler((_wc, _permission, callback) => {
      callback(false);
    });

    // Default session: allow sanitized clipboard writes for launcher UI, and audio-only mic for winxcy
    const isMainUiFrame = (webContents: Electron.WebContents | null, requestingUrl?: string): boolean => {
      if (!webContents || !mainWindow || mainWindow.isDestroyed() || webContents !== mainWindow.webContents) {
        return false;
      }
      if (!requestingUrl) return true;
      return allowedAppOrigin === 'file://'
        ? requestingUrl.startsWith('file://')
        : requestingUrl.startsWith(allowedAppOrigin);
    };

    session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
      if (!isMainUiFrame(webContents, requestingOrigin)) return false;
      if (permission === 'clipboard-sanitized-write') {
        return details?.isMainFrame !== false;
      }
      if (permission === 'media') {
        const mediaType = (details as { mediaType?: string } | undefined)?.mediaType;
        return (
          details?.isMainFrame !== false &&
          mediaType === 'audio' &&
          isVoiceBridgeAllowedAccount(orchestrator?.auth.getCurrentAccount())
        );
      }
      return false;
    });
    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
      if (!isMainUiFrame(webContents, details?.requestingUrl)) {
        callback(false);
        return;
      }
      if (permission === 'clipboard-sanitized-write') {
        callback(details?.isMainFrame !== false);
        return;
      }
      if (permission === 'media') {
        const mediaTypes = (details as { mediaTypes?: string[] } | undefined)?.mediaTypes;
        const audioOnly =
          Array.isArray(mediaTypes) &&
          mediaTypes.length > 0 &&
          mediaTypes.every((t) => t === 'audio');
        callback(
          details?.isMainFrame !== false &&
            audioOnly &&
            isVoiceBridgeAllowedAccount(orchestrator?.auth.getCurrentAccount()),
        );
        return;
      }
      callback(false);
    });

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

    const sendToRenderer = (channel: string, ...args: unknown[]) => {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send(channel, ...args);
      }
    };

    mainWindow = createWindow();
    mainWindow.on('closed', () => {
      mainWindow = null;
      orchestrator?.voiceBridge.disconnect(false);
      destroyMapView();
    });

    orchestrator.onProgress((p) => {
      sendToRenderer('launcher:progress', p);
    });
    orchestrator.logger.onLog((entry) => {
      sendToRenderer('launcher:log', entry);
    });
    orchestrator.onStateChanged((st) => {
      sendToRenderer('launcher:stateChanged', st);
    });
    orchestrator.voiceBridge.onState((vs) => {
      sendToRenderer('launcher:voiceState', vs);
    });
    orchestrator.voiceBridge.onAudio((senderUuid, pcm) => {
      sendToRenderer('launcher:voiceAudio', senderUuid, pcm);
    });
    orchestrator.content.onProgress((p) => {
      sendToRenderer('launcher:contentProgress', p);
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
      if (!isAdminAccount(orchestrator!.auth.getCurrentAccount())) return;
      await shell.openPath(orchestrator!.getInstanceGameDir());
    });

    handleTrusted('launcher:openScreenshotsFolder', async () => {
      const dir = path.join(orchestrator!.getInstanceGameDir(), 'screenshots');
      fs.mkdirSync(dir, { recursive: true });
      await shell.openPath(dir);
    });

    handleTrusted('launcher:contentSearch', (req) =>
      orchestrator!.content.search((req ?? {}) as ModrinthSearchRequest),
    );
    handleTrusted('launcher:contentListInstalled', () =>
      orchestrator!.content.listInstalled(),
    );
    handleTrusted('launcher:contentInstall', (req) => {
      const { kind, projectId, expectedInstanceId } = (req ?? {}) as {
        kind: ContentKind;
        projectId: string;
        expectedInstanceId?: string;
      };
      return orchestrator!.content.install(
        kind,
        String(projectId ?? ''),
        typeof expectedInstanceId === 'string' ? expectedInstanceId : undefined,
      );
    });
    handleTrusted('launcher:contentRemove', (req) => {
      const { kind, filename, expectedInstanceId } = (req ?? {}) as {
        kind: ContentKind;
        filename: string;
        expectedInstanceId?: string;
      };
      return orchestrator!.content.remove(
        kind,
        String(filename ?? ''),
        typeof expectedInstanceId === 'string' ? expectedInstanceId : undefined,
      );
    });
    handleTrusted('launcher:contentSetShader', (filename, expectedInstanceId) =>
      orchestrator!.content.setShader(
        filename === null ? null : String(filename),
        typeof expectedInstanceId === 'string' ? expectedInstanceId : undefined,
      ),
    );
    handleTrusted('launcher:contentToggleResourcePack', (req) => {
      const { filename, enabled, expectedInstanceId } = (req ?? {}) as {
        filename: string;
        enabled: boolean;
        expectedInstanceId?: string;
      };
      return orchestrator!.content.toggleResourcePack(
        String(filename ?? ''),
        Boolean(enabled),
        typeof expectedInstanceId === 'string' ? expectedInstanceId : undefined,
      );
    });

    handleTrusted('launcher:openMapView', async (rawBounds) => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        return { ok: false, error: 'Окно лаунчера недоступно' };
      }
      const targetUrl = resolveTrustedBluemapUrl();
      if (!targetUrl) {
        const error = 'URL 3D-карты не настроен';
        sendMapState({ loading: false, error });
        return { ok: false, error };
      }
      const bounds = clampMapBounds(rawBounds);
      const targetOrigin = new URL(targetUrl).origin;

      if (mapView && (mapView.webContents.isDestroyed() || mapViewUrl !== targetUrl)) {
        destroyMapView();
      }

      if (!mapView) {
        const view = new WebContentsView({
          webPreferences: {
            partition: 'persist:bluemap',
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
          },
        });

        const isSameOrigin = (navUrl: string): boolean => {
          try {
            return new URL(navUrl).origin === mapViewOrigin;
          } catch {
            return false;
          }
        };

        view.webContents.on('will-navigate', (event, navUrl) => {
          if (!isSameOrigin(navUrl)) {
            event.preventDefault();
            if (/^https?:\/\//i.test(navUrl)) {
              shell.openExternal(navUrl);
            }
          }
        });

        view.webContents.on('will-redirect', (event, redirectUrl, _isInPlace, isMainFrame) => {
          if (isMainFrame && !isSameOrigin(redirectUrl)) {
            event.preventDefault();
            sendMapState({
              loading: false,
              url: targetUrl,
              error: 'Перенаправление 3D-карты на сторонний адрес заблокировано',
            });
          }
        });

        view.webContents.setWindowOpenHandler(({ url: popupUrl }) => {
          if (/^https?:\/\//i.test(popupUrl)) {
            shell.openExternal(popupUrl);
          }
          return { action: 'deny' };
        });

        view.webContents.on('did-start-loading', () => {
          sendMapState({ loading: true, url: targetUrl, error: null });
        });

        view.webContents.on('did-finish-load', () => {
          sendMapState({ loading: false, url: targetUrl, error: null });
        });

        view.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
          if (!isMainFrame || errorCode === -3) return;
          sendMapState({
            loading: false,
            url: validatedUrl || targetUrl,
            error: `Не удалось загрузить 3D-карту (${errorDescription || `код ${errorCode}`})`,
          });
        });

        mapView = view;
        mapViewUrl = targetUrl;
        mapViewOrigin = targetOrigin;
        mainWindow.contentView.addChildView(view);
        view.setBounds(bounds);
        sendMapState({ loading: true, url: targetUrl, error: null });
        view.webContents.loadURL(targetUrl).catch((err) => {
          sendMapState({
            loading: false,
            url: targetUrl,
            error: `Не удалось открыть 3D-карту: ${err instanceof Error ? err.message : String(err)}`,
          });
        });
      } else {
        mapView.setBounds(bounds);
        mapView.setVisible(true);
      }

      return { ok: true };
    });

    handleTrusted('launcher:setMapViewBounds', (rawBounds) => {
      if (!mapView || mapView.webContents.isDestroyed()) return;
      mapView.setBounds(clampMapBounds(rawBounds));
    });

    handleTrusted('launcher:setMapViewVisible', (visible) => {
      if (!mapView || mapView.webContents.isDestroyed()) return;
      mapView.setVisible(Boolean(visible));
    });

    handleTrusted('launcher:reloadMapView', () => {
      if (!mapView || mapView.webContents.isDestroyed()) return;
      const targetUrl = resolveTrustedBluemapUrl();
      sendMapState({ loading: true, url: targetUrl ?? undefined, error: null });
      if (mapView.webContents.getURL()) {
        mapView.webContents.reload();
      } else if (targetUrl) {
        mapView.webContents.loadURL(targetUrl).catch(() => {});
      }
    });

    handleTrusted('launcher:closeMapView', () => {
      destroyMapView();
      sendMapState({ loading: false, error: null });
    });

    handleTrusted('launcher:voiceConnect', () => orchestrator!.voiceBridge.connect());
    handleTrusted('launcher:voiceDisconnect', () => {
      orchestrator!.voiceBridge.disconnect();
    });
    handleTrusted('launcher:voiceJoinGroup', (groupId) =>
      orchestrator!.voiceBridge.joinGroup(String(groupId)),
    );
    handleTrusted('launcher:voiceLeaveGroup', () => orchestrator!.voiceBridge.leaveGroup());
    handleTrusted('launcher:voiceRequestMicAccess', async () => {
      if (!isVoiceBridgeAllowedAccount(orchestrator!.auth.getCurrentAccount())) {
        return false;
      }
      if (process.platform === 'darwin') {
        return systemPreferences.askForMediaAccess('microphone');
      }
      return true;
    });

    ipcMain.on('launcher:voiceSendPcm', (event, rawPcm) => {
      if (!isTrustedIpcSender(event as unknown as IpcMainInvokeEvent)) return;
      if (rawPcm instanceof Uint8Array) {
        orchestrator?.voiceBridge.sendPcm(rawPcm);
      } else if (ArrayBuffer.isView(rawPcm)) {
        orchestrator?.voiceBridge.sendPcm(
          new Uint8Array(rawPcm.buffer, rawPcm.byteOffset, rawPcm.byteLength),
        );
      }
    });

    ipcMain.on('launcher:voiceFlush', (event) => {
      if (!isTrustedIpcSender(event as unknown as IpcMainInvokeEvent)) return;
      orchestrator?.voiceBridge.flush();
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
