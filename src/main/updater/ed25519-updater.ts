import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import semver from 'semver';
import type { LauncherPlatformArtifact, LauncherReleaseManifest, LauncherUpdateInfo } from '../../shared/types';
import { canonicalJson, verifyEd25519 } from '../../shared/crypto';
import type { MirrorNetworkClient } from '../sync/mirror-net';
import type { LauncherLogger } from '../logger';

const execFileAsync = promisify(execFile);
const SHA256_RE = /^[a-f0-9]{64}$/i;
const INSTALLER_FILE_RE =
  /^Sredizemye-Launcher-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)-.*\.(?:exe|dmg|AppImage)(?:\.resume(?:\.meta\.json)?)?$/i;

/**
 * Standard electron-builder NSIS flags for a zero-wizard silent upgrade:
 * - `--updated`: waits gracefully for the running app to quit, keeps user shortcuts & AppData
 * - `/S`: skips all wizard pages and upgrades in place using the saved InstallLocation from registry
 * - `--force-run`: automatically relaunches the updated launcher (as non-elevated user) when finished
 */
export function buildWindowsNsisUpdateArgs(): string[] {
  return ['--updated', '/S', '--force-run'];
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

/**
 * Extracts mount points from `hdiutil attach -plist` XML output.
 */
export function parseHdiutilMountPoints(plistXml: string): string[] {
  const results: string[] = [];
  const re = /<key>\s*mount-point\s*<\/key>\s*<string>([^<]+)<\/string>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(plistXml)) !== null) {
    const decoded = decodeXmlEntities(match[1].trim());
    if (decoded) results.push(decoded);
  }
  return results;
}

/**
 * Resolves the macOS `.app` bundle path to replace during a 1-click update.
 * - Returns `null` when running from Electron dev (`node_modules/electron/...`) or non-`.app` paths.
 * - If launched directly from a read-only mounted DMG (`/Volumes/...`) or App Translocation,
 *   targets `/Applications/<dmgAppName>` so the user gets a clean permanent installation.
 * - Otherwise replaces the currently running `.app` bundle in place (never creating `СРЕДИЗЕМЬЕ 2.app`).
 */
export function resolveMacUpdateTarget(execPath: string, dmgAppName: string): string | null {
  if (!execPath || !dmgAppName || !dmgAppName.endsWith('.app') || dmgAppName.includes('/') || dmgAppName.includes('\\')) {
    return null;
  }
  const normalized = execPath.replace(/\\/g, '/');
  if (normalized.includes('/node_modules/electron/')) {
    return null;
  }
  const macosDir = path.posix.dirname(normalized);
  const contentsDir = path.posix.dirname(macosDir);
  const bundlePath = path.posix.dirname(contentsDir);
  if (
    path.posix.basename(macosDir) !== 'MacOS' ||
    path.posix.basename(contentsDir) !== 'Contents' ||
    !bundlePath.endsWith('.app')
  ) {
    return null;
  }
  if (bundlePath.startsWith('/Volumes/') || bundlePath.includes('/AppTranslocation/')) {
    return path.posix.join('/Applications', dmgAppName);
  }
  return bundlePath;
}

/**
 * Detached macOS shell helper executed via `/bin/sh -c <script> sredizemye-mac-updater $PID $TARGET $STAGED $BACKUP $DMG_PATH`.
 * Waits for the launcher PID to exit, performs an atomic same-volume swap with rollback, cleans up
 * the old bundle and DMG, clears quarantine, and relaunches the updated `.app`.
 */
export const MAC_ATOMIC_SWAP_SCRIPT = [
  'PID="$1"',
  'TARGET="$2"',
  'STAGED="$3"',
  'BACKUP="$4"',
  'DMG_PATH="$5"',
  'i=0',
  'while [ "$i" -lt 100 ]; do',
  '  if ! kill -0 "$PID" 2>/dev/null; then',
  '    break',
  '  fi',
  '  sleep 0.2',
  '  i=$((i + 1))',
  'done',
  'sleep 0.4',
  'rm -rf "$BACKUP" 2>/dev/null || true',
  'if [ -e "$TARGET" ]; then',
  '  if ! mv "$TARGET" "$BACKUP"; then',
  '    rm -rf "$STAGED" 2>/dev/null || true',
  '    exit 1',
  '  fi',
  'fi',
  'if ! mv "$STAGED" "$TARGET"; then',
  '  if [ -e "$BACKUP" ]; then',
  '    mv "$BACKUP" "$TARGET" 2>/dev/null || true',
  '  fi',
  '  exit 1',
  'fi',
  'rm -rf "$BACKUP" "$DMG_PATH" "$DMG_PATH.resume" "$DMG_PATH.resume.meta.json" 2>/dev/null || true',
  'xattr -dr com.apple.quarantine "$TARGET" 2>/dev/null || true',
  'touch "$TARGET" 2>/dev/null || true',
  'open "$TARGET" 2>/dev/null || open -n "$TARGET" 2>/dev/null || true',
].join('\n');

/**
 * Removes downloaded installer binaries from `updatesDir` whose version is `<= currentVersion`,
 * preventing 100+ MB leftovers after silent Windows/macOS self-updates while preserving any
 * in-progress `.resume` download for a newer version.
 */
export function cleanupOldInstallers(updatesDir: string, currentVersion: string): number {
  if (!updatesDir || !semver.valid(currentVersion) || !fs.existsSync(updatesDir)) {
    return 0;
  }
  let removed = 0;
  try {
    for (const entry of fs.readdirSync(updatesDir)) {
      const m = INSTALLER_FILE_RE.exec(entry);
      if (!m) continue;
      const ver = m[1];
      if (!semver.valid(ver) || semver.gt(ver, currentVersion)) continue;
      try {
        fs.rmSync(path.join(updatesDir, entry), { force: true });
        removed++;
      } catch {
        // Ignore EBUSY if an installer process is still shutting down
      }
    }
  } catch {
    // Ignore unreadable directory
  }
  return removed;
}

function validateArtifact(artifact: LauncherPlatformArtifact | undefined): LauncherPlatformArtifact | null {
  if (!artifact || typeof artifact !== 'object') return null;
  if (typeof artifact.url !== 'string' || !/^https?:\/\//i.test(artifact.url)) return null;
  if (typeof artifact.sha256 !== 'string' || !SHA256_RE.test(artifact.sha256)) return null;
  if (!Number.isInteger(artifact.size) || artifact.size <= 0) return null;
  return artifact;
}

function findAppBundleInMount(mountPoint: string, preferredName?: string): string | null {
  let entries: string[];
  try {
    entries = fs.readdirSync(mountPoint);
  } catch {
    return null;
  }
  const candidates = entries.filter((name) => name.endsWith('.app'));
  if (preferredName) {
    candidates.sort((a, b) => (a === preferredName ? -1 : b === preferredName ? 1 : a.localeCompare(b)));
  }
  for (const name of candidates) {
    const fullPath = path.join(mountPoint, name);
    try {
      const st = fs.lstatSync(fullPath);
      if (!st.isDirectory() || st.isSymbolicLink()) continue;
      if (fs.existsSync(path.join(fullPath, 'Contents', 'Info.plist'))) {
        return fullPath;
      }
    } catch {
      // skip invalid entry
    }
  }
  return null;
}

async function ejectMacDmg(mountPoint: string): Promise<void> {
  try {
    await execFileAsync('diskutil', ['eject', mountPoint], { timeout: 20_000 });
    return;
  } catch {
    // Fall back to hdiutil detach -force
  }
  try {
    await execFileAsync('hdiutil', ['detach', '-force', mountPoint], { timeout: 20_000 });
  } catch {
    // Best-effort cleanup
  }
}

export interface UpdaterSystemDeps {
  platform?: NodeJS.Platform;
  arch?: string;
  execPath?: string;
  pid?: number;
  spawnProc?: typeof spawn;
  attachMacDmg?: (dmgPath: string) => Promise<string[]>;
  copyMacApp?: (srcApp: string, dstApp: string) => Promise<void>;
  clearMacQuarantine?: (appPath: string) => Promise<void>;
  ejectMacVolume?: (mountPoint: string) => Promise<void>;
}

export function currentPlatformKey(): string {
  return `${process.platform}-${process.arch}`;
}

export class Ed25519LauncherUpdater {
  private lastVerifiedManifest: LauncherReleaseManifest | null = null;
  private readonly updatesDir: string;
  private readonly sys: UpdaterSystemDeps;

  constructor(
    private currentVersion: string,
    private launcherPublicKeyPem: string | null,
    private net: MirrorNetworkClient,
    private logger: LauncherLogger,
    private requireSignature = false,
    updatesDir?: string,
    sys: UpdaterSystemDeps = {},
  ) {
    this.updatesDir = updatesDir ?? path.join(os.tmpdir(), `sredizemye-updates-${process.pid}`);
    this.sys = sys;
  }

  private platformKey(): string {
    return `${this.sys.platform ?? process.platform}-${this.sys.arch ?? process.arch}`;
  }

  cleanupOldInstallers(): number {
    const removed = cleanupOldInstallers(this.updatesDir, this.currentVersion);
    if (removed > 0) {
      this.logger.info('updater', `Очищены старые установочные файлы лаунчера: ${removed}`);
    }
    return removed;
  }

  async checkForUpdate(feedBaseUrls: string[], extraManifestUrls: string[] = []): Promise<LauncherUpdateInfo> {
    this.lastVerifiedManifest = null;
    if (this.requireSignature && !this.launcherPublicKeyPem) {
      return {
        available: false,
        currentVersion: this.currentVersion,
        latestVersion: this.currentVersion,
        error: 'Отсутствует встроенный публичный ключ Ed25519 для обновлений лаунчера (fail-closed).',
      };
    }

    const bases = feedBaseUrls
      .map((u) => u.trim().replace(/\/+$/, ''))
      .filter((u) => /^https?:\/\//i.test(u));

    const urls = [
      ...bases.map((b) => `${b}/launcher/latest.json`),
      ...extraManifestUrls.filter((u) => /^https?:\/\//i.test(u)),
    ];

    if (urls.length === 0) {
      return {
        available: false,
        currentVersion: this.currentVersion,
        latestVersion: this.currentVersion,
      };
    }

    try {
      const res = await this.net.fetchTextWithFallback(urls, {
        expectJson: true,
        timeoutMs: 6_000,
      });
      const manifest = JSON.parse(res.text) as LauncherReleaseManifest;

      if (manifest.schema !== 1 || !semver.valid(manifest.version)) {
        throw new Error('Некорректный формат launcher/latest.json');
      }

      if (this.launcherPublicKeyPem) {
        const sigRes = await this.net.fetchTextWithFallback([`${res.sourceUrl}.sig`], {
          expectJson: false,
          timeoutMs: 6_000,
        });
        const ok =
          verifyEd25519(canonicalJson(manifest), sigRes.text, this.launcherPublicKeyPem) ||
          verifyEd25519(res.text, sigRes.text, this.launcherPublicKeyPem);
        if (!ok) {
          throw new Error('Недействительная Ed25519-подпись обновления лаунчера!');
        }
      }

      const platKey = this.platformKey();
      const rawArtifact = manifest.platforms?.[platKey];
      const isNewer = semver.gt(manifest.version, this.currentVersion);

      if (!isNewer || !rawArtifact) {
        return {
          available: false,
          currentVersion: this.currentVersion,
          latestVersion: manifest.version,
        };
      }

      const artifact = validateArtifact(rawArtifact);
      if (!artifact) {
        throw new Error(`Некорректные метаданные установщика (отсутствует SHA-256 или размер) для ${platKey}`);
      }

      this.lastVerifiedManifest = manifest;
      return {
        available: true,
        currentVersion: this.currentVersion,
        latestVersion: manifest.version,
        notes: manifest.notes,
        size: artifact.size,
        installerType: artifact.installerType,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn('updater', `Проверка обновления лаунчера не удалась: ${msg}`);
      return {
        available: false,
        currentVersion: this.currentVersion,
        latestVersion: this.currentVersion,
        error: msg,
      };
    }
  }

  private async installMacDmgInPlace(
    dmgPath: string,
    quitAppFn: () => void,
    onStageMessage?: (message: string, detail?: string) => void,
  ): Promise<{ ok: true; message: string } | { ok: false; fallbackReason: string }> {
    const spawnFn = this.sys.spawnProc ?? spawn;
    const execPath = this.sys.execPath ?? process.execPath;
    const pid = this.sys.pid ?? process.pid;

    onStageMessage?.('Распаковка обновления…', 'Монтируем образ DMG и подготавливаем замену приложения.');

    let mountPoints: string[] = [];
    let stagedAppPath: string | null = null;
    let swapSpawned = false;

    try {
      if (this.sys.attachMacDmg) {
        mountPoints = await this.sys.attachMacDmg(dmgPath);
      } else {
        const { stdout } = await execFileAsync(
          'hdiutil',
          ['attach', '-nobrowse', '-readonly', '-noverify', '-noautoopen', '-plist', dmgPath],
          { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 },
        );
        mountPoints = parseHdiutilMountPoints(stdout);
      }

      if (mountPoints.length === 0) {
        return { ok: false, fallbackReason: 'Не удалось определить точку монтирования DMG.' };
      }

      const currentBundleName = path.posix.basename(
        path.posix.dirname(path.posix.dirname(path.posix.dirname(execPath.replace(/\\/g, '/')))),
      );
      let sourceAppPath: string | null = null;
      for (const mp of mountPoints) {
        sourceAppPath = findAppBundleInMount(mp, currentBundleName.endsWith('.app') ? currentBundleName : 'СРЕДИЗЕМЬЕ.app');
        if (sourceAppPath) break;
      }
      if (!sourceAppPath) {
        return { ok: false, fallbackReason: 'В образе DMG не найден валидный пакет .app.' };
      }

      const dmgAppName = path.basename(sourceAppPath);
      const targetAppPath = resolveMacUpdateTarget(execPath, dmgAppName);
      if (!targetAppPath) {
        return { ok: false, fallbackReason: 'Автозамена недоступна для текущего пути запуска.' };
      }

      const targetParentDir = path.dirname(targetAppPath);
      try {
        fs.accessSync(targetParentDir, fs.constants.W_OK);
        if (fs.existsSync(targetAppPath)) {
          fs.accessSync(targetAppPath, fs.constants.W_OK);
        }
      } catch {
        return { ok: false, fallbackReason: `Нет прав на запись в ${targetParentDir}.` };
      }

      const targetBaseName = path.basename(targetAppPath);
      // Hidden sibling staging dir (does not end in .app so Spotlight/LaunchServices never index it)
      // on the same APFS/HFS+ volume so the final mv swap is atomic and instant.
      stagedAppPath = path.join(targetParentDir, `.${targetBaseName}.update-${pid}.tmp`);
      const backupAppPath = path.join(targetParentDir, `.${targetBaseName}.backup-${pid}.tmp`);

      fs.rmSync(stagedAppPath, { recursive: true, force: true });

      if (this.sys.copyMacApp) {
        await this.sys.copyMacApp(sourceAppPath, stagedAppPath);
      } else {
        await execFileAsync('ditto', ['--noqtn', sourceAppPath, stagedAppPath], { timeout: 120_000 });
      }

      if (!fs.existsSync(path.join(stagedAppPath, 'Contents', 'Info.plist'))) {
        return { ok: false, fallbackReason: 'Скопированный пакет .app неполный (отсутствует Info.plist).' };
      }

      if (this.sys.clearMacQuarantine) {
        await this.sys.clearMacQuarantine(stagedAppPath);
      } else {
        try {
          await execFileAsync('xattr', ['-dr', 'com.apple.quarantine', stagedAppPath], { timeout: 15_000 });
        } catch {
          // Quarantine xattr may not exist — safe to ignore
        }
      }

      // Eject DMG BEFORE quitting so no stale /Volumes/СРЕДИЗЕМЬЕ* ever remains mounted.
      const toEject = [...mountPoints];
      mountPoints = [];
      for (const mp of toEject) {
        if (this.sys.ejectMacVolume) {
          await this.sys.ejectMacVolume(mp);
        } else {
          await ejectMacDmg(mp);
        }
      }

      onStageMessage?.('Перезапуск лаунчера…', 'Применяем обновление и запускаем новую версию.');

      await new Promise<void>((resolve, reject) => {
        const child = spawnFn(
          '/bin/sh',
          ['-c', MAC_ATOMIC_SWAP_SCRIPT, 'sredizemye-mac-updater', String(pid), targetAppPath, stagedAppPath!, backupAppPath, dmgPath],
          { detached: true, stdio: 'ignore', shell: false },
        );
        child.once('error', (err) => reject(err));
        child.once('spawn', () => {
          child.unref();
          resolve();
        });
      });
      swapSpawned = true;

      this.logger.info('updater', `Автозамена macOS запущена: ${targetAppPath}`);
      quitAppFn();
      return { ok: true, message: 'Обновление установлено — лаунчер перезапускается…' };
    } catch (err) {
      return {
        ok: false,
        fallbackReason: err instanceof Error ? err.message : String(err),
      };
    } finally {
      for (const mp of mountPoints) {
        try {
          if (this.sys.ejectMacVolume) {
            await this.sys.ejectMacVolume(mp);
          } else {
            await ejectMacDmg(mp);
          }
        } catch {
          // ignore cleanup failure
        }
      }
      if (!swapSpawned && stagedAppPath) {
        try {
          fs.rmSync(stagedAppPath, { recursive: true, force: true });
        } catch {
          // ignore cleanup failure
        }
      }
    }
  }

  /**
   * Download the cryptographically verified installer artifact (Windows NSIS or macOS ARM64 DMG)
   * and trigger a 1-click silent in-place update with automatic relaunch on both Windows and macOS.
   */
  async downloadAndApplyUpdate(
    openPathFn: (p: string) => Promise<string>,
    quitAppFn: () => void,
    onProgress?: (downloaded: number, total: number, source: string, received?: number) => void,
    confirmMacQuitFn?: (version: string) => Promise<boolean>,
    onStageMessage?: (message: string, detail?: string) => void,
  ): Promise<{ ok: boolean; message?: string; error?: string }> {
    const manifest = this.lastVerifiedManifest;
    if (!manifest) {
      return { ok: false, error: 'Сначала проверьте наличие обновления.' };
    }
    const platKey = this.platformKey();
    const artifact = validateArtifact(manifest.platforms?.[platKey]);
    if (!artifact) {
      return { ok: false, error: `Нет проверенного установщика с SHA-256 для платформы ${platKey}.` };
    }

    const platform = this.sys.platform ?? process.platform;
    const spawnFn = this.sys.spawnProc ?? spawn;
    const ext =
      artifact.installerType === 'nsis'
        ? 'exe'
        : artifact.installerType === 'dmg'
          ? 'dmg'
          : 'AppImage';
    fs.mkdirSync(this.updatesDir, { recursive: true, mode: 0o700 });
    const dest = path.join(this.updatesDir, `Sredizemye-Launcher-${manifest.version}-${platKey}.${ext}`);

    try {
      const urls = [artifact.url, ...(artifact.mirrorUrls ?? [])];
      await this.net.downloadFile({
        urls,
        destPath: dest,
        expectedSize: artifact.size,
        expectedSha256: artifact.sha256,
        resumable: true,
        onProgress,
      });

      this.logger.info('updater', `Установщик v${manifest.version} скачан и проверен по SHA-256: ${dest}`);

      if (artifact.installerType === 'appimage' && platform !== 'win32') {
        try {
          fs.chmodSync(dest, 0o755);
        } catch {
          // ignore
        }
      }

      if (platform === 'win32' && artifact.installerType === 'nsis') {
        onStageMessage?.('Установка обновления…', 'Лаунчер закроется, обновится в фоне и запустится автоматически.');
        await new Promise<void>((resolve, reject) => {
          const child = spawnFn(dest, buildWindowsNsisUpdateArgs(), {
            detached: true,
            stdio: 'ignore',
            shell: false,
          });
          child.once('error', (err) => reject(err));
          child.once('spawn', () => {
            child.unref();
            resolve();
          });
        });
        quitAppFn();
        return { ok: true, message: 'Устанавливаем обновление — лаунчер перезапустится автоматически.' };
      }

      if (platform === 'darwin' && artifact.installerType === 'dmg') {
        const autoRes = await this.installMacDmgInPlace(dest, quitAppFn, onStageMessage);
        if (autoRes.ok) {
          return autoRes;
        }
        this.logger.warn(
          'updater',
          `Автоустановка macOS DMG переведена в ручной режим (${autoRes.fallbackReason}) — открываем образ в Finder.`,
        );
      }

      // Fallback (non-writable /Applications on macOS, dev mode, or Linux): open installer cleanly
      const openErr = await openPathFn(dest);
      if (openErr) {
        return { ok: false, error: `Файл проверен (${dest}), но не удалось открыть: ${openErr}` };
      }
      if (platform === 'darwin') {
        if (confirmMacQuitFn) {
          const shouldQuit = await confirmMacQuitFn(manifest.version);
          if (shouldQuit) {
            quitAppFn();
          }
          return {
            ok: true,
            message: 'Образ DMG открыт — перетащите «СРЕДИЗЕМЬЕ» в «Программы» и выберите «Заменить».',
          };
        }
        setTimeout(() => quitAppFn(), 1500);
        return {
          ok: true,
          message:
            'Образ DMG открыт, лаунчер закроется для замены — перетащите «СРЕДИЗЕМЬЕ» в «Программы» и выберите «Заменить».',
        };
      }
      return { ok: true, message: `Обновление скачано: ${dest}` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
