import fs from 'fs';
import { reviewMods } from '../shared/mod-compatibility';
import path from 'path';
import http from 'http';
import crypto from 'crypto';
import { pathToFileURL } from 'url';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  net,
  protocol,
  screen,
  session,
  shell,
  systemPreferences,
  Tray,
  WebContentsView,
  type IpcMainInvokeEvent,
} from 'electron';
import { APP_NAME, DEFAULT_SERVER, isAdminAccount, isVoiceBridgeAllowedAccount } from '../shared/constants';
import type {
  AdminPublishRequest,
  AdminSecretsPatch,
  AdminServerModEntry,
  ContentKind,
  CrashQuickFixId,
  DiagSubmitRequest,
  GraphicsPreset,
  MapViewBounds,
  MapViewState,
  ModrinthSearchRequest,
} from '../shared/types';
import { createElectronSafeStorageCipher } from './auth/token-store';
import { LauncherOrchestrator } from './orchestrator';
import { canUseLocalDevPack } from './sync/manifest';
import { isKnownServerOnlyModFilename } from '../shared/admin-mod-plan';
import { listScreenshotsInGameDir, resolveSafeScreenshotPath } from './screenshots';
import {
  APP_PROTOCOL_ORIGIN,
  APP_PROTOCOL_SCHEME,
  buildAppCspHeader,
  isExactAllowedOrigin,
  parseSafeExternalHttpUrl,
  resolveAppProtocolFilePath,
} from './security-guards';

// Register custom privileged `app://sredizemye/` scheme BEFORE `app.whenReady()` so
// packaged renderer receives true HTTP `Content-Security-Policy` headers & secure-context APIs (H1 + H2).
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_PROTOCOL_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);

let mainWindow: BrowserWindow | null = null;
let appTray: Tray | null = null;
let mapView: WebContentsView | null = null;
let mapViewUrl: string | null = null;
let mapViewOrigin: string | null = null;
let mapViewLoaded = false;
let mapViewDesiredVisible = true;
let orchestrator: LauncherOrchestrator | null = null;
let localDevFeedServer: http.Server | null = null;
let allowedAppOrigin = APP_PROTOCOL_ORIGIN;

interface ApprovedPickerFile {
  filePath: string;
  kind: 'image' | 'video' | 'wordmark';
  name: string;
  size: number;
}
const approvedPickerFiles = new Map<string, ApprovedPickerFile>();

function registerApprovedPickerFile(entry: ApprovedPickerFile): string {
  if (approvedPickerFiles.size >= 32) {
    const oldest = approvedPickerFiles.keys().next().value;
    if (oldest) approvedPickerFiles.delete(oldest);
  }
  const handle = crypto.randomUUID();
  approvedPickerFiles.set(handle, entry);
  return handle;
}

function resolveApprovedPickerHandle(
  handle: string | null | undefined,
  expectedKind: ApprovedPickerFile['kind'],
): string | undefined {
  if (!handle) return undefined;
  const entry = approvedPickerFiles.get(handle);
  if (!entry || entry.kind !== expectedKind) {
    throw new Error('Выбранный файл не найден в списке подтверждённых диалогом выбора');
  }
  return entry.filePath;
}

function releaseApprovedPickerHandles(handles: Array<string | null | undefined>): void {
  for (const h of handles) {
    if (h) approvedPickerFiles.delete(h);
  }
}

function loadTrayIcon(): Electron.NativeImage {
  const candidates: string[] = [
    path.join(app.getAppPath(), 'build', 'icon.png'),
    path.join(app.getAppPath(), 'dist', 'renderer', 'assets', 'logo.png'),
    path.join(process.cwd(), 'build', 'icon.png'),
  ];
  // Vite hashes bundled logo.png to dist/renderer/assets/logo-<hash>.png in packaged ASAR builds
  try {
    const assetsDir = path.join(app.getAppPath(), 'dist', 'renderer', 'assets');
    if (fs.existsSync(assetsDir)) {
      const hashedLogo = fs.readdirSync(assetsDir).find((f) => /^logo-.*\.png$/i.test(f));
      if (hashedLogo) {
        candidates.unshift(path.join(assetsDir, hashedLogo));
      }
    }
  } catch {
    // ignore
  }
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const img = nativeImage.createFromPath(p);
        if (!img.isEmpty()) {
          return process.platform === 'darwin'
            ? img.resize({ width: 18, height: 18 })
            : img.resize({ width: 24, height: 24 });
        }
      }
    } catch {
      // try next candidate
    }
  }
  return nativeImage.createEmpty();
}

function restoreMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
}

function destroyTray(): void {
  if (!appTray) return;
  try {
    appTray.destroy();
  } catch {
    // ignore
  }
  appTray = null;
}

function ensureTray(): void {
  if (appTray) return;
  try {
    const tray = new Tray(loadTrayIcon());
    tray.setToolTip(`${APP_NAME} — Minecraft запущен`);
    const menu = Menu.buildFromTemplate([
      {
        label: 'Показать лаунчер',
        click: () => {
          restoreMainWindow();
          destroyTray();
        },
      },
      { type: 'separator' },
      {
        label: 'Выход',
        click: () => {
          destroyTray();
          app.quit();
        },
      },
    ]);
    tray.setContextMenu(menu);
    tray.on('click', () => {
      restoreMainWindow();
      destroyTray();
    });
    tray.on('double-click', () => {
      restoreMainWindow();
      destroyTray();
    });
    appTray = tray;
  } catch {
    // Fallback cleanly if OS tray unavailable
    mainWindow?.minimize();
  }
}

function buildScreenshotThumbnail(absPath: string): string {
  const img = nativeImage.createFromPath(absPath);
  if (img.isEmpty()) return '';
  const size = img.getSize();
  const targetWidth = size.width > 320 ? 320 : size.width;
  const thumb = targetWidth > 0 && size.width > 320 ? img.resize({ width: targetWidth, quality: 'good' }) : img;
  return `data:image/jpeg;base64,${thumb.toJPEG(78).toString('base64')}`;
}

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
  mapViewLoaded = false;
  mapViewDesiredVisible = true;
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

async function maybeStartLocalDistPackServer(dataDir: string): Promise<string | null> {
  if (app.isPackaged || process.env.SREDIZEMYE_FEED_URL) return null;
  const distPackDir = path.join(process.cwd(), 'dist-pack');
  if (!canUseLocalDevPack(process.cwd(), path.join(dataDir, 'state'))) return null;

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
      const corsHeaders = { 'Access-Control-Allow-Origin': '*' };
      const totalSize = fs.statSync(abs).size;
      const rangeHeader = req.headers.range;
      if (rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader)) {
        const [startStr, endStr] = rangeHeader.replace(/^bytes=/, '').split('-');
        const start = startStr ? parseInt(startStr, 10) : 0;
        const end = endStr ? Math.min(parseInt(endStr, 10), totalSize - 1) : totalSize - 1;
        if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= totalSize) {
          res.writeHead(416, { ...corsHeaders, 'Content-Range': `bytes */${totalSize}` });
          res.end();
          return;
        }
        res.writeHead(206, {
          ...corsHeaders,
          'Content-Type': ct,
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${totalSize}`,
          'Content-Length': String(end - start + 1),
        });
        fs.createReadStream(abs, { start, end }).pipe(res);
        return;
      }
      res.writeHead(200, {
        ...corsHeaders,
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
  return isExactAllowedOrigin(url, allowedAppOrigin);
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
    trafficLightPosition: process.platform === 'darwin' ? { x: 14, y: 25 } : undefined,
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

  // Never allow the renderer window to navigate or redirect to untrusted origins (including drag-dropped file:// HTML!)
  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isExactAllowedOrigin(targetUrl, allowedAppOrigin)) {
      event.preventDefault();
      const safeExternal = parseSafeExternalHttpUrl(targetUrl);
      if (safeExternal) {
        shell.openExternal(safeExternal);
      }
    }
  });

  win.webContents.on('will-redirect', (event, redirectUrl) => {
    if (!isExactAllowedOrigin(redirectUrl, allowedAppOrigin)) {
      event.preventDefault();
    }
  });

  win.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    const safeExternal = parseSafeExternalHttpUrl(url);
    if (safeExternal) {
      shell.openExternal(safeExternal);
    }
    return { action: 'deny' };
  });

  // Sync OS maximize/unmaximize events back to renderer titlebar controls
  const emitWindowState = () => {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('window:stateChanged', { maximized: win.isMaximized() });
    }
  };
  win.on('maximize', emitWindowState);
  win.on('unmaximize', emitWindowState);
  win.on('enter-full-screen', emitWindowState);
  win.on('leave-full-screen', emitWindowState);

  // Gate VITE_DEV_SERVER_URL strictly on !app.isPackaged!
  const devUrl = !app.isPackaged ? process.env.VITE_DEV_SERVER_URL : undefined;
  if (devUrl && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(devUrl)) {
    allowedAppOrigin = new URL(devUrl).origin;
    win.loadURL(devUrl);
  } else {
    allowedAppOrigin = APP_PROTOCOL_ORIGIN;
    win.loadURL(`${APP_PROTOCOL_ORIGIN}/index.html`);
  }

  return win;
}

const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    restoreMainWindow();
    destroyTray();
  });

  app.whenReady().then(async () => {
    // Serve built renderer strictly over `app://sredizemye/` with real HTTP Content-Security-Policy (H1 + H2)
    const rendererRoot = path.resolve(__dirname, '../renderer');
    const cspHeader = buildAppCspHeader(app.isPackaged);
    protocol.handle(APP_PROTOCOL_SCHEME, async (request) => {
      const resolved = resolveAppProtocolFilePath(request.url, rendererRoot);
      if (!resolved) {
        return new Response('Forbidden', { status: 403 });
      }
      try {
        const st = await fs.promises.stat(resolved);
        if (!st.isFile()) {
          return new Response('Not Found', { status: 404 });
        }
      } catch {
        return new Response('Not Found', { status: 404 });
      }
      const upstream = await net.fetch(pathToFileURL(resolved).toString(), {
        method: request.method,
        headers: request.headers,
      });
      const headers = new Headers(upstream.headers);
      headers.set('Content-Security-Policy', cspHeader);
      headers.set('X-Content-Type-Options', 'nosniff');
      return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers,
      });
    });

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
      if (!requestingUrl) {
        return isExactAllowedOrigin(webContents.getURL(), allowedAppOrigin);
      }
      return isExactAllowedOrigin(requestingUrl, allowedAppOrigin);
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
    const localFeed = await maybeStartLocalDistPackServer(dataDir);

    orchestrator = new LauncherOrchestrator({
      dataDir,
      appVersion: app.getVersion(),
      cipher: createElectronSafeStorageCipher(),
      packPublicKeyPem: keys.packPublicKeyPem,
      launcherPublicKeyPem: keys.launcherPublicKeyPem,
      requireSignature: app.isPackaged,
      isPackaged: app.isPackaged,
      defaultFeedOverride: feedConfig.feedBaseUrls,
      localDevFeed: localFeed ?? undefined,
      launcherManifestUrls: feedConfig.launcherManifestUrls,
      getWindowMaximized: () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized()),
      getDisplayRefreshRateHz: () => {
        try {
          const targetDisplay =
            mainWindow && !mainWindow.isDestroyed()
              ? screen.getDisplayMatching(mainWindow.getBounds())
              : screen.getPrimaryDisplay();
          const hz = targetDisplay?.displayFrequency;
          if (typeof hz === 'number' && Number.isFinite(hz) && hz >= 30 && hz <= 480) {
            return Math.round(hz);
          }
          const primaryHz = screen.getPrimaryDisplay()?.displayFrequency;
          if (typeof primaryHz === 'number' && Number.isFinite(primaryHz) && primaryHz >= 30 && primaryHz <= 480) {
            return Math.round(primaryHz);
          }
        } catch {
          // ignore if display info unavailable
        }
        return undefined;
      },
      onCloseForLaunch: () => {
        mainWindow?.minimize();
      },
      onGameStarted: (settings) => {
        if (settings.hideToTrayOnLaunch) {
          ensureTray();
          mainWindow?.hide();
        } else if (settings.closeOnLaunch) {
          mainWindow?.minimize();
        }
      },
      onGameExited: () => {
        if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
          restoreMainWindow();
        }
        destroyTray();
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
      destroyTray();
      orchestrator?.voiceBridge.disconnect(false);
      orchestrator?.adminBridge.disconnect(false);
      approvedPickerFiles.clear();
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
    orchestrator.adminBridge.onState((ast) => {
      sendToRenderer('launcher:adminState', ast);
    });

    orchestrator.startBackgroundPolling();

    // Register strictly authenticated main-frame-only IPC handlers
    handleTrusted('launcher:getBootstrapState', () => orchestrator!.getBootstrapState());
    handleTrusted('launcher:loginEly', (req) => orchestrator!.loginEly(req as Parameters<LauncherOrchestrator['loginEly']>[0]));
    handleTrusted('launcher:loginOffline', (username) => orchestrator!.loginOffline(String(username)));
    handleTrusted('launcher:logout', () => {
      approvedPickerFiles.clear();
      return orchestrator!.logout();
    });
    handleTrusted('launcher:refreshSkin', () => orchestrator!.refreshSkin());
    handleTrusted('launcher:updateSettings', (patch) =>
      orchestrator!.updateSettings(patch as Parameters<LauncherOrchestrator['updateSettings']>[0]),
    );
    handleTrusted('launcher:selectProfile', (id) => orchestrator!.selectProfile(String(id)));
    handleTrusted('launcher:checkForUpdates', () => orchestrator!.checkForUpdates());
    handleTrusted('launcher:runnerBoard', (replay) => orchestrator!.runnerBoard(replay as string | undefined));
    handleTrusted('launcher:getFriends', () => orchestrator!.getFriends());
    handleTrusted('launcher:pingServer', () => orchestrator!.pingServer());
    handleTrusted('launcher:play', () => orchestrator!.play());
    handleTrusted('launcher:cancelLaunch', () => orchestrator!.cancelLaunch());
    handleTrusted('launcher:killGame', () => orchestrator!.killGame());
    handleTrusted('launcher:clearCrash', () => orchestrator!.clearCrash());
    handleTrusted('launcher:applyCrashQuickFix', (fixId, targetRamMb) =>
      orchestrator!.applyCrashQuickFix(
        fixId as CrashQuickFixId,
        typeof targetRamMb === 'number' ? targetRamMb : undefined,
      ),
    );
    handleTrusted('launcher:getGraphicsStatus', () => orchestrator!.getGraphicsStatus());
    handleTrusted('launcher:restoreGraphics', () => orchestrator!.restoreGraphics());
    handleTrusted('launcher:applyGraphicsPreset', (preset) =>
      orchestrator!.applyGraphicsPreset(preset as GraphicsPreset),
    );
    handleTrusted('launcher:listScreenshots', (profileId) => {
      const gameDir = orchestrator!.resolveGameDirForProfile(
        typeof profileId === 'string' && profileId.trim() ? profileId.trim() : undefined,
      );
      return listScreenshotsInGameDir(gameDir, buildScreenshotThumbnail);
    });
    handleTrusted('launcher:copyScreenshotToClipboard', (filename, profileId) => {
      try {
        const gameDir = orchestrator!.resolveGameDirForProfile(
          typeof profileId === 'string' && profileId.trim() ? profileId.trim() : undefined,
        );
        const absPath = resolveSafeScreenshotPath(gameDir, filename);
        const img = nativeImage.createFromPath(absPath);
        if (img.isEmpty()) {
          return { ok: false, error: 'Не удалось прочитать изображение скриншота' };
        }
        clipboard.writeImage(img);
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:openScreenshot', async (filename, profileId) => {
      try {
        const gameDir = orchestrator!.resolveGameDirForProfile(
          typeof profileId === 'string' && profileId.trim() ? profileId.trim() : undefined,
        );
        const absPath = resolveSafeScreenshotPath(gameDir, filename);
        const openErr = await shell.openPath(absPath);
        return openErr ? { ok: false, error: openErr } : { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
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
              'Автоматическая замена не смогла записать в папку приложений. Перетащите «СРЕДИЗЕМЬЕ» в «Программы» (Applications) и выберите «Заменить» (не «Оставить оба»). Чтобы система дала заменить приложение, закройте текущий лаунчер.',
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

    handleTrusted('launcher:getDiagnosticsPreview', async () => {
      return orchestrator!.getDiagnosticsPreview();
    });

    handleTrusted('launcher:submitDiagnosticsReport', async (req) => {
      try {
        const r = (req ?? {}) as Partial<DiagSubmitRequest>;
        return await orchestrator!.submitDiagnosticsReport({
          category: r.category ?? 'other',
          note: typeof r.note === 'string' ? r.note : '',
          sparkUrl: typeof r.sparkUrl === 'string' ? r.sparkUrl : undefined,
          trigger: r.trigger,
        });
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });

    handleTrusted('launcher:openExternal', async (url) => {
      const safeExternal = parseSafeExternalHttpUrl(url);
      if (safeExternal) {
        await shell.openExternal(safeExternal);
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
            // Never auto-invoke shell.openExternal on unprompted script navigation over plaintext HTTP (M3)
            event.preventDefault();
          }
        });

        view.webContents.on('will-redirect', (event, redirectUrl, _isInPlace, isMainFrame) => {
          if (isMainFrame && !isSameOrigin(redirectUrl)) {
            event.preventDefault();
            sendMapState({
              loading: false,
              url: mapViewUrl ?? targetUrl,
              error: 'Перенаправление 3D-карты на сторонний адрес заблокировано',
            });
          }
        });

        view.webContents.on('will-attach-webview', (event) => {
          event.preventDefault();
        });

        view.webContents.setWindowOpenHandler(({ url: popupUrl }) => {
          const safeExternal = parseSafeExternalHttpUrl(popupUrl);
          if (safeExternal) {
            shell.openExternal(safeExternal);
          }
          return { action: 'deny' };
        });

        view.webContents.on('did-start-loading', () => {
          mapViewLoaded = false;
          sendMapState({ loading: true, url: mapViewUrl ?? targetUrl, error: null });
        });

        view.webContents.on('did-finish-load', () => {
          mapViewLoaded = true;
          view.setVisible(mapViewDesiredVisible);
          sendMapState({ loading: false, url: mapViewUrl ?? targetUrl, error: null });
        });

        view.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
          if (!isMainFrame || errorCode === -3) return;
          mapViewLoaded = false;
          view.setVisible(false);
          const errUrl = validatedUrl || mapViewUrl || targetUrl;
          orchestrator?.logger.warn(
            'map',
            `Ошибка загрузки 3D-карты (${errorCode}): ${errorDescription || 'unknown'} [${errUrl}]`,
          );
          sendMapState({
            loading: false,
            url: errUrl,
            error: `Не удалось загрузить 3D-карту (${errorDescription || `код ${errorCode}`})`,
          });
        });

        mapView = view;
        mapViewUrl = targetUrl;
        mapViewOrigin = targetOrigin;
        mapViewLoaded = false;
        mapViewDesiredVisible = true;
        mainWindow.contentView.addChildView(view);
        view.setBounds(bounds);
        // Keep initial blank WebContentsView hidden until did-finish-load so loading overlay stays visible
        view.setVisible(false);
        sendMapState({ loading: true, url: targetUrl, error: null });
        view.webContents.loadURL(targetUrl).catch((err) => {
          mapViewLoaded = false;
          view.setVisible(false);
          const msg = err instanceof Error ? err.message : String(err);
          orchestrator?.logger.warn('map', `Не удалось открыть 3D-карту: ${msg}`);
          sendMapState({
            loading: false,
            url: targetUrl,
            error: `Не удалось открыть 3D-карту: ${msg}`,
          });
        });
      } else {
        mapView.setBounds(bounds);
        mapView.setVisible(mapViewDesiredVisible && mapViewLoaded);
      }

      return { ok: true };
    });

    handleTrusted('launcher:setMapViewBounds', (rawBounds) => {
      if (!mapView || mapView.webContents.isDestroyed()) return;
      mapView.setBounds(clampMapBounds(rawBounds));
    });

    handleTrusted('launcher:setMapViewVisible', (visible) => {
      mapViewDesiredVisible = Boolean(visible);
      if (!mapView || mapView.webContents.isDestroyed()) return;
      mapView.setVisible(mapViewDesiredVisible && mapViewLoaded);
    });

    handleTrusted('launcher:reloadMapView', () => {
      if (!mapView || mapView.webContents.isDestroyed()) return;
      const targetUrl = resolveTrustedBluemapUrl();
      mapViewLoaded = false;
      mapView.setVisible(false);
      if (targetUrl) {
        mapViewUrl = targetUrl;
        mapViewOrigin = new URL(targetUrl).origin;
        sendMapState({ loading: true, url: targetUrl, error: null });
        mapView.webContents.loadURL(targetUrl).catch(() => {});
      } else {
        sendMapState({ loading: true, url: mapViewUrl ?? undefined, error: null });
        if (mapView.webContents.getURL()) {
          mapView.webContents.reload();
        }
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

    const assertAdmin = async (): Promise<void> => {
      await orchestrator!.verifyAdminSession();
    };

    const resolveTargetProfileSpec = (requestedProfileId?: string) => {
      const boot = orchestrator!.getBootstrapState();
      const targetId =
        typeof requestedProfileId === 'string' && requestedProfileId.trim()
          ? requestedProfileId.trim()
          : boot.activeManifest?.profileId;
      const fromChannel = boot.channel?.profiles.find((p) => p.profileId === targetId);
      const minecraft =
        fromChannel?.minecraft ?? boot.activeManifest?.minecraft ?? '1.21.1';
      const loaderType =
        fromChannel?.loader.type ?? boot.activeManifest?.loader.type ?? 'neoforge';
      return { profileId: targetId, minecraft, loaderType };
    };

    const optProfile = (v: unknown): string | undefined =>
      typeof v === 'string' && v.trim() ? v.trim() : undefined;

    handleTrusted('launcher:adminGetSecretsStatus', async () => {
      await assertAdmin();
      return orchestrator!.adminSecrets.getStatus();
    });
    handleTrusted('launcher:adminSaveSecrets', async (patch) => {
      // Enforce authorization BEFORE try/catch so unauthorized callers NEVER receive adminSecrets.getStatus() (M2)
      await assertAdmin();
      try {
        const status = orchestrator!.adminSecrets.update((patch ?? {}) as AdminSecretsPatch);
        return { ok: true, status };
      } catch (err) {
        return {
          ok: false,
          status: orchestrator!.adminSecrets.getStatus(),
          error: err instanceof Error ? err.message : String(err),
        };
      }
    });
    handleTrusted('launcher:adminTestGithub', async () => {
      try {
        await assertAdmin();
        return await orchestrator!.adminPublisher.testConnection();
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminTestPterodactyl', async () => {
      try {
        await assertAdmin();
        const resources = await orchestrator!.pterodactyl.getResources();
        return { ok: true, resources };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminConnectBridge', async (expectedProfileId) => {
      try {
        await assertAdmin();
        return await orchestrator!.adminBridge.connect(optProfile(expectedProfileId));
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminDisconnectBridge', () => {
      if (!isAdminAccount(orchestrator!.auth.getCurrentAccount())) {
        throw new Error('Админ-панель доступна только для winxcy');
      }
      orchestrator!.adminBridge.disconnect();
    });
    handleTrusted('launcher:adminRefreshSnapshot', async (expectedProfileId) => {
      try {
        await assertAdmin();
        const snapshot = await orchestrator!.adminBridge.refreshSnapshot(optProfile(expectedProfileId));
        return { ok: true, snapshot };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminBanPlayer', async (req) => {
      try {
        await assertAdmin();
        const output = await orchestrator!.adminBridge.banPlayer(
          (req ?? {}) as { name?: string; uuid?: string; reason?: string; expectedProfileId?: string },
        );
        return { ok: true, output };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminUnbanPlayer', async (req) => {
      try {
        await assertAdmin();
        const output = await orchestrator!.adminBridge.unbanPlayer(
          (req ?? {}) as { name?: string; uuid?: string; expectedProfileId?: string },
        );
        return { ok: true, output };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminKickPlayer', async (req) => {
      try {
        await assertAdmin();
        const r = (req ?? {}) as { name?: string; reason?: string; expectedProfileId?: string };
        const output = await orchestrator!.adminBridge.kickPlayer(
          String(r.name ?? ''),
          r.reason,
          optProfile(r.expectedProfileId),
        );
        return { ok: true, output };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminSetWhitelist', async (req) => {
      try {
        await assertAdmin();
        const output = await orchestrator!.adminBridge.setWhitelist(
          (req ?? {}) as { enabled?: boolean; addName?: string; removeName?: string; expectedProfileId?: string },
        );
        return { ok: true, output };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminSetOp', async (req) => {
      try {
        await assertAdmin();
        const r = (req ?? {}) as { name?: string; op?: boolean; expectedProfileId?: string };
        const output = await orchestrator!.adminBridge.setOp(
          String(r.name ?? ''),
          Boolean(r.op),
          optProfile(r.expectedProfileId),
        );
        return { ok: true, output };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminBroadcast', async (message, expectedProfileId) => {
      try {
        await assertAdmin();
        const output = await orchestrator!.adminBridge.broadcast(
          String(message ?? ''),
          optProfile(expectedProfileId),
        );
        return { ok: true, output };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminRunCommand', async (command, expectedProfileId) => {
      try {
        await assertAdmin();
        const output = await orchestrator!.adminBridge.runCommand(
          String(command ?? ''),
          optProfile(expectedProfileId),
        );
        return { ok: true, output };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminLogsTail', async (lines, expectedProfileId) => {
      try {
        await assertAdmin();
        const out = await orchestrator!.adminBridge.logsTail(
          typeof lines === 'number' ? lines : 180,
          optProfile(expectedProfileId),
        );
        return { ok: true, lines: out };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminStopServer', async (expectedProfileId, force) => {
      try {
        await assertAdmin();
        await orchestrator!.adminBridge.stopServer(optProfile(expectedProfileId), Boolean(force));
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminListServerMods', async (expectedProfileId) => {
      try {
        await assertAdmin();
        const mods = await orchestrator!.adminBridge.listServerMods(optProfile(expectedProfileId));
        return { ok: true, mods };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminDeleteServerMod', async (filename, expectedProfileId) => {
      try {
        await assertAdmin();
        const mods = await orchestrator!.adminBridge.deleteServerMod(
          String(filename ?? ''),
          optProfile(expectedProfileId),
        );
        return { ok: true, mods };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminUploadServerMod', async (expectedProfileId) => {
      try {
        await assertAdmin();
        if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: 'Окно недоступно' };
        const res = await dialog.showOpenDialog(mainWindow, {
          title: 'Выберите .jar файл мода',
          properties: ['openFile'],
          filters: [{ name: 'Minecraft Mod JAR', extensions: ['jar'] }],
        });
        if (res.canceled || !res.filePaths[0]) return { ok: false, canceled: true };
        const absPath = res.filePaths[0];
        const stat = await fs.promises.stat(absPath);
        if (!stat.isFile() || stat.size <= 0 || stat.size > 80 * 1024 * 1024) {
          throw new Error('Размер .jar должен быть от 1 Б до 80 МБ');
        }
        const filename = path.basename(absPath);
        const jarBuf = await fs.promises.readFile(absPath);

        const up = await orchestrator!.adminBridge.uploadServerModBuffer(
          jarBuf,
          filename,
          optProfile(expectedProfileId),
        );
        if (isKnownServerOnlyModFilename(up.filename)) {
          return { ok: true, ...up, warning: `${up.filename} установлен только на сервере. Раздача игрокам не требуется.` };
        }
        let downloadUrl: string | undefined;
        let warning: string | undefined;
        if (orchestrator!.adminSecrets.getStatus().hasGithubToken) {
          try {
            downloadUrl = await orchestrator!.adminPublisher.uploadCustomAssetBufferToRelease(jarBuf, up.filename);
          } catch (ghErr) {
            warning = `Мод загружен на сервер, но не удалось загрузить его в GitHub Release: ${
              ghErr instanceof Error ? ghErr.message : String(ghErr)
            }`;
          }
        }
        return { ok: true, ...up, downloadUrl, warning };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminLoadRemotePack', async (profileId) => {
      try {
        await assertAdmin();
        return await orchestrator!.adminPublisher.loadRemotePackState(optProfile(profileId));
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminPlanModSync', async (serverMods, profileId) => {
      try {
        await assertAdmin();
        const plan = await orchestrator!.adminPublisher.planServerModSync(
          (Array.isArray(serverMods) ? serverMods : []) as AdminServerModEntry[],
          optProfile(profileId),
        );
        return { ok: true, plan };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminSearchModrinthMods', async (query, profileId) => {
      try {
        await assertAdmin();
        const spec = resolveTargetProfileSpec(optProfile(profileId));
        const hits = await orchestrator!.adminPublisher.searchModrinthMods(
          String(query ?? ''),
          spec.minecraft,
          spec.loaderType,
        );
        return { ok: true, hits };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminInstallModrinthModEverywhere', async (projectId, profileId) => {
      try {
        await assertAdmin();
        const targetProfileId = optProfile(profileId);
        const spec = resolveTargetProfileSpec(targetProfileId);
        const serverMods = await orchestrator!.adminBridge.listServerMods(targetProfileId);

        let clientEntries =
          orchestrator!.getBootstrapState().activeManifest?.profileId === spec.profileId
            ? (orchestrator!.getBootstrapState().activeManifest?.files.filter((f) =>
                f.path.toLowerCase().startsWith('mods/'),
              ) ?? [])
            : [];
        if (orchestrator!.adminSecrets.getStatus().hasGithubToken) {
          const remote = await orchestrator!.adminPublisher.loadRemotePackState(spec.profileId);
          if (remote.ok && remote.currentMods) {
            clientEntries = remote.currentMods;
          }
        }

        const dl = await orchestrator!.adminPublisher.downloadModrinthModJar({
          projectId: String(projectId ?? ''),
          mcVersion: spec.minecraft,
          loaderType: spec.loaderType,
          serverMods,
          clientEntries,
        });
        const up = await orchestrator!.adminBridge.uploadServerModBuffer(
          dl.data,
          dl.filename,
          targetProfileId,
        );
        return {
          ok: true,
          filename: dl.filename,
          clientSide: dl.clientSide,
          mods: up.mods,
          entry: {
            path: `mods/${dl.filename}`,
            policy: 'managed',
            size: dl.size,
            sha256: dl.sha256,
            sha1: dl.sha1,
            urls: [dl.url],
          },
        };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminPublishChanges', async (req) => {
      try {
        await assertAdmin();
        const r = (req ?? {}) as AdminPublishRequest;
        let compatibility;
        if (r.updatedMods !== undefined) {
          if (!Array.isArray(r.updatedMods)) throw new Error('Некорректный список модов');
          const profile = optProfile(r.profileId);
          if (!profile) throw new Error('Для сверки модов выберите профиль');
          // Re-read the bridge and validate the submitted files, including manual overrides.
          const server = await orchestrator!.adminBridge.listServerMods(profile);
          const metadata = await orchestrator!.adminPublisher.lookupModMetadata(server, r.updatedMods);
          compatibility = reviewMods(r.updatedMods, server, metadata);
          if (compatibility.errors.length) {
            return { ok: false, compatibility, error: 'Публикация остановлена. ' + compatibility.errors[0] };
          }
        }
        const resolvedBackgroundFilePath = resolveApprovedPickerHandle(r.backgroundFileHandle, 'image');
        const resolvedBackgroundVideoFilePath = resolveApprovedPickerHandle(r.backgroundVideoFileHandle, 'video');
        const resolvedWordmarkFilePath = resolveApprovedPickerHandle(r.wordmarkFileHandle, 'wordmark');
        const res = await orchestrator!.adminPublisher.publishChanges({
          ...r,
          resolvedBackgroundFilePath,
          resolvedBackgroundVideoFilePath,
          resolvedWordmarkFilePath,
        });
        if (res.ok) {
          releaseApprovedPickerHandles([
            r.backgroundFileHandle,
            r.backgroundVideoFileHandle,
            r.wordmarkFileHandle,
          ]);
        }
        return { ...res, compatibility };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminGetWorkflows', async () => {
      try {
        await assertAdmin();
        const runs = await orchestrator!.adminPublisher.getWorkflowRuns();
        return { ok: true, runs };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminPickMediaFile', async (kind) => {
      try {
        await assertAdmin();
        if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, canceled: true };
        const mediaKind: ApprovedPickerFile['kind'] =
          kind === 'video' ? 'video' : kind === 'wordmark' ? 'wordmark' : 'image';
        const filters =
          mediaKind === 'video'
            ? [{ name: 'Видео (.webm, .mp4, .ogv)', extensions: ['webm', 'mp4', 'ogv'] }]
            : mediaKind === 'wordmark'
              ? [{ name: 'Логотип (.png, .webp)', extensions: ['png', 'webp'] }]
              : [{ name: 'Изображения (.png, .jpg, .webp)', extensions: ['png', 'jpg', 'jpeg', 'webp'] }];
        const res = await dialog.showOpenDialog(mainWindow, {
          properties: ['openFile'],
          filters,
        });
        if (res.canceled || !res.filePaths[0]) return { ok: true, canceled: true };
        const fp = res.filePaths[0];
        const st = fs.statSync(fp);
        if (!st.isFile() || st.size <= 0 || st.size > 15 * 1024 * 1024) {
          return { ok: false, error: 'Размер файла оформления должен быть от 1 Б до 15 МБ' };
        }
        const name = path.basename(fp);
        const handle = registerApprovedPickerFile({ filePath: fp, kind: mediaKind, name, size: st.size });
        return { ok: true, canceled: false, handle, name, size: st.size };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminPteroResources', async () => {
      try {
        await assertAdmin();
        const resources = await orchestrator!.pterodactyl.getResources();
        return { ok: true, resources };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminPteroPower', async (signal) => {
      try {
        await assertAdmin();
        const valid = ['start', 'restart', 'stop', 'kill'].includes(String(signal));
        if (!valid) throw new Error('Неверный сигнал питания');
        await orchestrator!.pterodactyl.sendPower(signal as 'start' | 'restart' | 'stop' | 'kill');
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminPteroListBackups', async () => {
      try {
        await assertAdmin();
        const backups = await orchestrator!.pterodactyl.listBackups();
        return { ok: true, backups };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminPteroCreateBackup', async (name) => {
      try {
        await assertAdmin();
        const backup = await orchestrator!.pterodactyl.createBackup(typeof name === 'string' ? name : undefined);
        return { ok: true, backup };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminListDiagReports', async (limit, expectedProfileId) => {
      try {
        await assertAdmin();
        const res = await orchestrator!.adminBridge.listDiagReports(
          typeof limit === 'number' ? limit : 100,
          optProfile(expectedProfileId),
        );
        return { ok: true, ...res };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminGetDiagReport', async (id, expectedProfileId) => {
      try {
        await assertAdmin();
        const res = await orchestrator!.adminBridge.getDiagReport(
          String(id ?? ''),
          optProfile(expectedProfileId),
        );
        return { ok: true, ...res };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminDeleteDiagReport', async (id, expectedProfileId) => {
      try {
        await assertAdmin();
        const res = await orchestrator!.adminBridge.deleteDiagReport(
          String(id ?? ''),
          optProfile(expectedProfileId),
        );
        return { ok: true, ...res };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    handleTrusted('launcher:adminSaveDiagFile', async (opts) => {
      try {
        await assertAdmin();
        if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: 'Окно не найдено' };
        const r = (opts ?? {}) as { filename?: string; content?: string; format?: 'md' | 'json' };
        const ext = r.format === 'json' ? 'json' : 'md';
        const safeName = (r.filename || `bt-report-${Date.now()}.${ext}`)
          .replace(/[^A-Za-z0-9._-]+/g, '_')
          .slice(0, 96);
        const saveRes = await dialog.showSaveDialog(mainWindow, {
          title: 'Сохранить БТ-отчёт производительности',
          defaultPath: safeName.endsWith(`.${ext}`) ? safeName : `${safeName}.${ext}`,
          filters: [
            ext === 'json'
              ? { name: 'JSON Report', extensions: ['json'] }
              : { name: 'Markdown Report', extensions: ['md'] },
          ],
        });
        if (saveRes.canceled || !saveRes.filePath) return { ok: false, canceled: true };
        await fs.promises.writeFile(saveRes.filePath, String(r.content ?? ''), 'utf8');
        shell.showItemInFolder(saveRes.filePath);
        return { ok: true, path: saveRes.filePath };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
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

    handleTrusted('window:isMaximized', () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized()));

    handleTrusted('window:close', () => {
      mainWindow?.close();
    });
  });

  app.on('before-quit', () => {
    orchestrator?.cancelLaunch().catch(() => {});
    orchestrator?.content.abortAndWaitAllInstalls().catch(() => {});
    orchestrator?.stopBackgroundPolling();
    orchestrator?.systemLoadMonitor.stop();
    orchestrator?.logger.flushSync();
    destroyTray();
    localDevFeedServer?.close();
  });

  app.on('window-all-closed', () => {
    orchestrator?.cancelLaunch().catch(() => {});
    orchestrator?.content.abortAndWaitAllInstalls().catch(() => {});
    orchestrator?.stopBackgroundPolling();
    orchestrator?.systemLoadMonitor.stop();
    destroyTray();
    localDevFeedServer?.close();
    app.quit();
  });
}
