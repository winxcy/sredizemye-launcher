import path from 'path';
import os from 'os';
import { spawn } from 'child_process';
import semver from 'semver';
import type { LauncherReleaseManifest, LauncherUpdateInfo } from '../../shared/types';
import { canonicalJson, verifyEd25519 } from '../../shared/crypto';
import type { MirrorNetworkClient } from '../sync/mirror-net';
import type { LauncherLogger } from '../logger';

export function currentPlatformKey(): string {
  return `${process.platform}-${process.arch}`;
}

export class Ed25519LauncherUpdater {
  private lastVerifiedManifest: LauncherReleaseManifest | null = null;

  constructor(
    private currentVersion: string,
    private launcherPublicKeyPem: string | null,
    private net: MirrorNetworkClient,
    private logger: LauncherLogger,
    private requireSignature = false,
  ) {}

  async checkForUpdate(feedBaseUrls: string[], extraManifestUrls: string[] = []): Promise<LauncherUpdateInfo> {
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

      const platKey = currentPlatformKey();
      const artifact = manifest.platforms[platKey];
      const isNewer = semver.gt(manifest.version, this.currentVersion);

      if (!isNewer || !artifact) {
        return {
          available: false,
          currentVersion: this.currentVersion,
          latestVersion: manifest.version,
        };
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

  /**
   * Download the cryptographically verified installer artifact (Windows NSIS or macOS ARM64 DMG)
   * and trigger installation safely — awaiting `spawn` confirmation before quitting on Windows.
   */
  async downloadAndApplyUpdate(
    openPathFn: (p: string) => Promise<string>,
    quitAppFn: () => void,
    onProgress?: (downloaded: number, total: number, source: string) => void,
    confirmMacQuitFn?: (version: string) => Promise<boolean>,
  ): Promise<{ ok: boolean; message?: string; error?: string }> {
    const manifest = this.lastVerifiedManifest;
    if (!manifest) {
      return { ok: false, error: 'Сначала проверьте наличие обновления.' };
    }
    const platKey = currentPlatformKey();
    const artifact = manifest.platforms[platKey];
    if (!artifact) {
      return { ok: false, error: `Нет установщика для платформы ${platKey}.` };
    }

    const ext =
      artifact.installerType === 'nsis'
        ? 'exe'
        : artifact.installerType === 'dmg'
          ? 'dmg'
          : 'AppImage';
    const dest = path.join(os.tmpdir(), `Sredizemye-Launcher-${manifest.version}-${platKey}.${ext}`);

    try {
      const urls = [artifact.url, ...(artifact.mirrorUrls ?? [])];
      await this.net.downloadFile({
        urls,
        destPath: dest,
        expectedSize: artifact.size,
        expectedSha256: artifact.sha256,
        onProgress,
      });

      this.logger.info('updater', `Установщик v${manifest.version} скачан и проверен по SHA-256: ${dest}`);

      if (process.platform === 'win32' && artifact.installerType === 'nsis') {
        await new Promise<void>((resolve, reject) => {
          const child = spawn(dest, [], { detached: true, stdio: 'ignore', shell: false });
          child.once('error', (err) => reject(err));
          child.once('spawn', () => {
            child.unref();
            resolve();
          });
        });
        quitAppFn();
        return { ok: true, message: 'Установщик обновления запущен.' };
      }

      // macOS ARM64 DMG: open in Finder, show explicit guidance before quitting so user isn't surprised
      const openErr = await openPathFn(dest);
      if (openErr) {
        return { ok: false, error: `Файл проверен (${dest}), но не удалось открыть: ${openErr}` };
      }
      if (process.platform === 'darwin') {
        if (confirmMacQuitFn) {
          const shouldQuit = await confirmMacQuitFn(manifest.version);
          if (shouldQuit) {
            quitAppFn();
          }
          return {
            ok: true,
            message: 'Образ DMG открыт — перетащите «СРЕДИЗЕМЬЕ» в папку «Программы» (Applications).',
          };
        }
        setTimeout(() => quitAppFn(), 1500);
        return {
          ok: true,
          message:
            'Образ DMG открыт, лаунчер закроется для замены — перетащите «СРЕДИЗЕМЬЕ» в «Программы» (Applications).',
        };
      }
      return { ok: true, message: `Обновление скачано: ${dest}` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
