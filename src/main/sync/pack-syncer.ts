import fs from 'fs';
import { DownloadRate } from '../../shared/download-rate';
import path from 'path';
import crypto from 'crypto';
import type { LaunchProgress, PackFileEntry, PackManifest } from '../../shared/types';
import { NETWORK_TIMEOUTS } from '../../shared/constants';
import { sha256File } from '../../shared/crypto';
import { renameSyncWithRetry, unlinkSyncWithRetry, type MirrorNetworkClient } from './mirror-net';
import { isUserPreservedPath, validateSafeRelativePath } from './manifest';
import { readActiveShader, setActiveShader } from '../content/game-content-config';
import type { LauncherLogger } from '../logger';

interface SyncJournal {
  instanceId: string;
  startedAt: string;
  toManifestSha: string;
  phase: 'applying' | 'committed';
  replacedPaths: string[];
  createdPaths: string[];
  deletedPaths: string[];
  hadInstalledMeta: boolean;
  hadSeededMeta: boolean;
}

export interface SyncResult {
  syncedFiles: number;
  downloadedFiles: number;
  removedFiles: number;
  displacedMods: string[];
}

function copyFileAtomicSameVolume(src: string, dest: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.srz-tmp-${process.pid}-${crypto.randomUUID().slice(0, 6)}`;
  fs.copyFileSync(src, tmp);
  try {
    renameSyncWithRetry(tmp, dest);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore
    }
    throw err;
  }
}

function ensureInside(baseDir: string, targetPath: string): void {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error(`Выход за пределы каталога экземпляра запрещён: ${targetPath}`);
  }
}

/**
 * Walk every existing path segment from `baseDir` down to `relPosixPath` and reject
 * any symbolic link / junction in ancestors OR leaf so writes/deletes can never escape `gameDir`.
 */
function assertNoSymlinkPath(baseDir: string, relPosixPath: string): void {
  validateSafeRelativePath(relPosixPath);
  const resolvedBase = path.resolve(baseDir);
  if (fs.existsSync(resolvedBase) && fs.lstatSync(resolvedBase).isSymbolicLink()) {
    throw new Error(`Каталог экземпляра является символической ссылкой: ${resolvedBase}`);
  }
  const segments = relPosixPath.split('/');
  let cur = resolvedBase;
  for (const seg of segments) {
    cur = path.join(cur, seg);
    ensureInside(resolvedBase, cur);
    if (fs.existsSync(cur)) {
      if (fs.lstatSync(cur).isSymbolicLink()) {
        throw new Error(`Обнаружена символическая ссылка на пути: ${relPosixPath}`);
      }
    }
  }
}

export class PackSyncer {
  private objectsDir: string;
  private stateDir: string;

  constructor(
    baseDataDir: string,
    private net: MirrorNetworkClient,
    private logger: LauncherLogger,
  ) {
    this.objectsDir = path.join(baseDataDir, 'cache', 'objects');
    this.stateDir = path.join(baseDataDir, 'state');
    fs.mkdirSync(this.objectsDir, { recursive: true });
    fs.mkdirSync(this.stateDir, { recursive: true });
  }

  private objectPath(sha256: string): string {
    return path.join(this.objectsDir, sha256.toLowerCase());
  }

  private installedManifestPath(instanceId: string): string {
    return path.join(this.stateDir, `installed-${instanceId}.json`);
  }

  private seededPath(instanceId: string): string {
    return path.join(this.stateDir, `seeded-${instanceId}.json`);
  }

  private journalPath(instanceId: string): string {
    return path.join(this.stateDir, `journal-${instanceId}.json`);
  }

  private backupDirForInstance(gameDir: string): string {
    return path.join(path.resolve(gameDir), '.srz-txn-backup');
  }

  private installedManifestCache = new Map<string, { mtimeMs: number; size: number; manifest: PackManifest }>();

  getInstalledManifest(instanceId: string): PackManifest | null {
    try {
      const p = this.installedManifestPath(instanceId);
      if (fs.existsSync(p)) {
        const st = fs.statSync(p);
        const cached = this.installedManifestCache.get(instanceId);
        if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
          return cached.manifest;
        }
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as PackManifest;
        this.installedManifestCache.set(instanceId, {
          mtimeMs: st.mtimeMs,
          size: st.size,
          manifest: parsed,
        });
        return parsed;
      }
      this.installedManifestCache.delete(instanceId);
    } catch {
      this.installedManifestCache.delete(instanceId);
    }
    return null;
  }

  private readSeededSet(instanceId: string): Set<string> {
    try {
      const p = this.seededPath(instanceId);
      if (fs.existsSync(p)) {
        return new Set(JSON.parse(fs.readFileSync(p, 'utf8')) as string[]);
      }
    } catch {
      // ignore
    }
    return new Set();
  }

  private writeSeededSet(instanceId: string, set: Set<string>): void {
    const p = this.seededPath(instanceId);
    const tmp = `${p}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(Array.from(set).sort(), null, 2), 'utf8');
    renameSyncWithRetry(tmp, p);
  }

  /**
   * Recover deterministically from an interrupted sync journal.
   * Always derives `backupDir` from `gameDir` (ignoring untrusted paths), restores both
   * game files AND metadata (`installed-*`, `seeded-*`), and retains journal/backups if
   * recovery encounters a transient lock (throwing so a broken half-state is never launched).
   */
  recoverJournalIfNeeded(instanceId: string, gameDir: string): boolean {
    const jPath = this.journalPath(instanceId);
    if (!fs.existsSync(jPath)) return false;

    const backupDir = this.backupDirForInstance(gameDir);
    const journal = JSON.parse(fs.readFileSync(jPath, 'utf8')) as SyncJournal;

    // If commit already finished, just clean up backup & journal idempotently!
    if (journal.phase === 'committed') {
      fs.rmSync(backupDir, { recursive: true, force: true });
      unlinkSyncWithRetry(jPath);
      return true;
    }

    this.logger.warn(
      'sync',
      `Обнаружен незавершённый журнал обновления для ${instanceId} — откатываем файлы и метаданные.`,
    );

    // 1. Validate every journal path before touching disk
    for (const rel of [
      ...(journal.createdPaths ?? []),
      ...(journal.replacedPaths ?? []),
      ...(journal.deletedPaths ?? []),
    ]) {
      assertNoSymlinkPath(gameDir, rel);
    }

    // 2. Remove newly created files that did not exist prior to failed commit
    for (const rel of journal.createdPaths ?? []) {
      const abs = path.join(gameDir, ...rel.split('/'));
      ensureInside(gameDir, abs);
      unlinkSyncWithRetry(abs);
    }

    // 3. Restore replaced & deleted files from same-volume backupDir
    for (const rel of [...(journal.replacedPaths ?? []), ...(journal.deletedPaths ?? [])]) {
      const bkp = path.join(backupDir, 'files', ...rel.split('/'));
      const abs = path.join(gameDir, ...rel.split('/'));
      ensureInside(gameDir, abs);
      if (fs.existsSync(bkp)) {
        copyFileAtomicSameVolume(bkp, abs);
      }
    }

    // 4. Restore metadata files (`installed-*.json` & `seeded-*.json`) so state matches restored files!
    const instPath = this.installedManifestPath(instanceId);
    const instBkp = path.join(backupDir, 'meta-installed.json');
    if (journal.hadInstalledMeta && fs.existsSync(instBkp)) {
      copyFileAtomicSameVolume(instBkp, instPath);
    } else if (!journal.hadInstalledMeta && fs.existsSync(instPath)) {
      unlinkSyncWithRetry(instPath);
    }

    const seedPath = this.seededPath(instanceId);
    const seedBkp = path.join(backupDir, 'meta-seeded.json');
    if (journal.hadSeededMeta && fs.existsSync(seedBkp)) {
      copyFileAtomicSameVolume(seedBkp, seedPath);
    } else if (!journal.hadSeededMeta && fs.existsSync(seedPath)) {
      unlinkSyncWithRetry(seedPath);
    }

    // Only delete backup & journal AFTER every restoration step succeeded!
    fs.rmSync(backupDir, { recursive: true, force: true });
    unlinkSyncWithRetry(jPath);
    this.logger.info('sync', 'Предыдущее состояние сборки и метаданных успешно восстановлено.');
    return true;
  }

  migrateUserPrefsIfNewInstance(prevGameDir: string, nextGameDir: string): void {
    if (!fs.existsSync(prevGameDir)) return;
    let migratedCount = 0;
    const filesToCopy = ['options.txt', 'optionsshaders.txt', 'config/iris.properties', 'config/sodium-options.json'];
    for (const rel of filesToCopy) {
      const src = path.join(prevGameDir, ...rel.split('/'));
      const dst = path.join(nextGameDir, ...rel.split('/'));
      if (fs.existsSync(src) && !fs.existsSync(dst)) {
        assertNoSymlinkPath(nextGameDir, rel);
        copyFileAtomicSameVolume(src, dst);
        migratedCount++;
      }
    }
    // Migrate Xaero's Minimap/WorldMap text configs (`config/xaero*.txt`)
    const prevCfgDir = path.join(prevGameDir, 'config');
    if (fs.existsSync(prevCfgDir)) {
      try {
        for (const name of fs.readdirSync(prevCfgDir)) {
          if (!/^xaero[^/\\]*\.txt$/i.test(name)) continue;
          const rel = `config/${name}`;
          const src = path.join(prevCfgDir, name);
          const dst = path.join(nextGameDir, 'config', name);
          if (fs.existsSync(src) && fs.lstatSync(src).isFile() && !fs.existsSync(dst)) {
            assertNoSymlinkPath(nextGameDir, rel);
            copyFileAtomicSameVolume(src, dst);
            migratedCount++;
          }
        }
      } catch {
        // non-fatal
      }
    }
    const copyDirSafeSync = (srcDir: string, dstDir: string): void => {
      fs.mkdirSync(dstDir, { recursive: true });
      for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) continue;
        const s = path.join(srcDir, entry.name);
        const d = path.join(dstDir, entry.name);
        if (entry.isDirectory()) {
          copyDirSafeSync(s, d);
        } else if (entry.isFile()) {
          fs.copyFileSync(s, d);
        }
      }
    };
    const prevVoice = path.join(prevGameDir, 'config', 'voicechat');
    const nextVoice = path.join(nextGameDir, 'config', 'voicechat');
    if (fs.existsSync(prevVoice) && !fs.existsSync(nextVoice)) {
      assertNoSymlinkPath(nextGameDir, 'config/voicechat');
      copyDirSafeSync(prevVoice, nextVoice);
      migratedCount++;
    }
    const prevXaero = path.join(prevGameDir, 'xaero');
    const nextXaero = path.join(nextGameDir, 'xaero');
    if (fs.existsSync(prevXaero) && !fs.existsSync(nextXaero)) {
      assertNoSymlinkPath(nextGameDir, 'xaero');
      copyDirSafeSync(prevXaero, nextXaero);
      migratedCount++;
    }
    try {
      const migratedShader = readActiveShader(nextGameDir);
      if (migratedShader) {
        const shaderExists = fs.existsSync(path.join(nextGameDir, 'shaderpacks', migratedShader));
        if (!shaderExists) {
          setActiveShader(nextGameDir, null);
        }
      }
    } catch {
      // ignore invalid shader config during migration
    }
    if (migratedCount > 0) {
      this.logger.info('sync', 'Пользовательские настройки (клавиши, микрофон, карта) перенесены в новый сезон.');
    }
  }

  async sync(
    manifest: PackManifest,
    manifestSha256: string,
    gameDir: string,
    opts: {
      signal?: AbortSignal;
      forceVerify?: boolean;
      onProgress?: (progress: LaunchProgress) => void;
    } = {},
  ): Promise<SyncResult> {
    opts.signal?.throwIfAborted();
    fs.mkdirSync(gameDir, { recursive: true });
    this.recoverJournalIfNeeded(manifest.instanceId, gameDir);

    const prevInstalled = this.getInstalledManifest(manifest.instanceId);
    const seededSet = this.readSeededSet(manifest.instanceId);
    let adoptedSeedCount = 0;

    // 1. Determine which files need updating (and adopt pre-existing seed-once files without overwriting!)
    const prevFilesByPath = new Map<string, PackFileEntry>();
    if (prevInstalled) {
      for (const f of prevInstalled.files) {
        prevFilesByPath.set(f.path, f);
      }
    }
    const checkedSafeDirs = new Set<string>();
    const neededEntries: PackFileEntry[] = [];
    const hashCandidates: Array<{ entry: PackFileEntry; targetAbs: string }> = [];

    for (const entry of manifest.files) {
      const slashIdx = entry.path.lastIndexOf('/');
      const parentRel = slashIdx > 0 ? entry.path.slice(0, slashIdx) : '';
      if (parentRel && !checkedSafeDirs.has(parentRel)) {
        assertNoSymlinkPath(gameDir, parentRel);
        checkedSafeDirs.add(parentRel);
      }
      const targetAbs = path.join(gameDir, ...entry.path.split('/'));
      ensureInside(gameDir, targetAbs);
      const stat = fs.lstatSync(targetAbs, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink()) {
        throw new Error(`Обнаружена символическая ссылка в защищённом пути: ${entry.path}`);
      }
      if (isUserPreservedPath(entry.path, manifest.userPreserved)) {
        throw new Error(`Отклонена попытка записи в защищённый путь: ${entry.path}`);
      }

      if (entry.policy === 'seed-once') {
        if (seededSet.has(entry.path)) continue;
        if (stat) {
          // Player already has servers.dat / seed file -> adopt without overwriting!
          seededSet.add(entry.path);
          adoptedSeedCount++;
          continue;
        }
        neededEntries.push(entry);
        continue;
      }

      if (!stat || stat.size !== entry.size) {
        neededEntries.push(entry);
        continue;
      }
      const prevRec = prevFilesByPath.get(entry.path);
      if (opts.forceVerify || prevRec?.sha256 !== entry.sha256 || prevRec.size !== entry.size) {
        hashCandidates.push({ entry, targetAbs });
      }
    }

    // Hash candidate files concurrently (up to 8 parallel streams) instead of serially
    if (hashCandidates.length > 0) {
      opts.onProgress?.({
        stage: 'syncing-pack',
        message: 'Проверка файлов сборки…',
        percent: -1,
        cancellable: true,
      });
      let nextIdx = 0;
      let verified = 0;
      const hashConcurrency = Math.min(8, hashCandidates.length);
      await Promise.all(
        Array.from({ length: hashConcurrency }, async () => {
          while (nextIdx < hashCandidates.length) {
            const item = hashCandidates[nextIdx++];
            const hash = await sha256File(item.targetAbs, opts.signal);
            verified++;
            opts.onProgress?.({
              stage: 'syncing-pack', message: `Проверка файлов (${verified}/${hashCandidates.length})`,
              detail: path.basename(item.entry.path), percent: Math.floor(verified * 100 / hashCandidates.length),
              cancellable: true,
            });
            if (hash !== item.entry.sha256.toLowerCase()) {
              neededEntries.push(item.entry);
            }
          }
        }),
      );
    }

    // Deduplicate CAS downloads by sha256 so two identical files never race on the same object
    const toDownloadMap = new Map<string, PackFileEntry>();
    for (const entry of neededEntries) {
      const shaKey = entry.sha256.toLowerCase();
      if (toDownloadMap.has(shaKey)) continue;
      const obj = this.objectPath(shaKey);
      if (fs.existsSync(obj) && fs.statSync(obj).size === entry.size) {
        const actual = await sha256File(obj, opts.signal);
        if (actual === shaKey) continue;
      }
      toDownloadMap.set(shaKey, entry);
    }
    const toDownload = Array.from(toDownloadMap.values());

    // 2. Download missing objects concurrently with coordinated cancellation on first error
    const totalBytes = toDownload.reduce((sum, e) => sum + e.size, 0);
    let sumBytes = 0;
    let completedCount = 0;
    const rate = new DownloadRate();
    let activeSource = 'Modrinth';

    if (toDownload.length > 0) {
      const batchAbort = new AbortController();
      const signal = opts.signal ? AbortSignal.any([opts.signal, batchAbort.signal]) : batchAbort.signal;

      let nextDownload = 0;
      const concurrency = Math.min(NETWORK_TIMEOUTS.maxConcurrency, toDownload.length);
      let firstError: unknown = null;

      const worker = async () => {
        while (nextDownload < toDownload.length && !signal.aborted) {
          const entry = toDownload[nextDownload++];
          let reportedBytes = 0;
          const destObj = this.objectPath(entry.sha256);
          try {
            const { sourceLabel } = await this.net.downloadFile({
              urls: entry.urls,
              destPath: destObj,
              expectedSize: entry.size,
              expectedSha256: entry.sha256,
              expectedSha1: entry.sha1,
              signal,
              onProgress: (dl, _tot, src, received) => {
                if (signal.aborted) return;
                activeSource = src;
                // Mirrors can restart from zero. Count only the delta for this worker.
                sumBytes += dl - reportedBytes;
                reportedBytes = dl;
                const pct = totalBytes > 0 ? Math.min(99, Math.floor((sumBytes / totalBytes) * 100)) : -1;
                opts.onProgress?.({
                  stage: 'syncing-pack',
                  message: `Загрузка файлов сборки (${completedCount}/${toDownload.length})`,
                  detail: `${path.basename(entry.path)} · ${src}`,
                  percent: pct,
                  bytesDownloaded: sumBytes,
                  bytesTotal: totalBytes,
                  speedBps: rate.record(received),
                  source: src,
                  cancellable: true,
                });
              },
            });
            activeSource = sourceLabel;
            completedCount++;
            sumBytes += entry.size - reportedBytes;
          } catch (err) {
            if (!firstError) firstError = err;
            batchAbort.abort();
            return;
          }
        }
      };

      await Promise.all(Array.from({ length: concurrency }, () => worker()));

      if (opts.signal?.aborted) {
        throw new Error('Синхронизация сборки отменена пользователем');
      }
      if (firstError) {
        throw firstError;
      }
    }

    if (opts.signal?.aborted) {
      throw new Error('Синхронизация сборки отменена пользователем');
    }

    // 3. Plan managed deletions (respecting userPreserved, symlink safety, AND managed->seed-once transitions!)
    const nextManifestPaths = new Set(manifest.files.map((f) => f.path.toLowerCase()));
    const pathsToDelete: string[] = [];
    if (prevInstalled) {
      for (const prev of prevInstalled.files) {
        if (prev.policy !== 'managed') continue;
        if (isUserPreservedPath(prev.path, manifest.userPreserved)) continue;
        if (!nextManifestPaths.has(prev.path.toLowerCase())) {
          assertNoSymlinkPath(gameDir, prev.path);
          const abs = path.join(gameDir, ...prev.path.split('/'));
          ensureInside(gameDir, abs);
          if (fs.existsSync(abs)) {
            pathsToDelete.push(prev.path);
          }
        }
      }
    }

    // 4. Transactional commit with full file + metadata journaling
    const backupDir = this.backupDirForInstance(gameDir);
    const instPath = this.installedManifestPath(manifest.instanceId);
    const seedPath = this.seededPath(manifest.instanceId);
    const jPath = this.journalPath(manifest.instanceId);

    const manifestUnchanged =
      Boolean(prevInstalled) &&
      prevInstalled!.version === manifest.version &&
      prevInstalled!.sequence === manifest.sequence &&
      prevInstalled!.files.length === manifest.files.length &&
      neededEntries.length === 0 &&
      pathsToDelete.length === 0 &&
      adoptedSeedCount === 0;

    if (!manifestUnchanged) {
      if (neededEntries.length > 0 || pathsToDelete.length > 0 || adoptedSeedCount > 0) {
      opts.onProgress?.({
        stage: 'syncing-pack',
        message: 'Применение обновления сборки…',
        detail: `${neededEntries.length} обновить, ${pathsToDelete.length} удалить`,
        percent: -1,
        source: activeSource,
        cancellable: false,
      });

      fs.rmSync(backupDir, { recursive: true, force: true });
      fs.mkdirSync(path.join(backupDir, 'files'), { recursive: true });

      const hadInstalledMeta = fs.existsSync(instPath);
      const hadSeededMeta = fs.existsSync(seedPath);
      if (hadInstalledMeta) copyFileAtomicSameVolume(instPath, path.join(backupDir, 'meta-installed.json'));
      if (hadSeededMeta) copyFileAtomicSameVolume(seedPath, path.join(backupDir, 'meta-seeded.json'));

      const journal: SyncJournal = {
        instanceId: manifest.instanceId,
        startedAt: new Date().toISOString(),
        toManifestSha: manifestSha256,
        phase: 'applying',
        replacedPaths: [],
        createdPaths: [],
        deletedPaths: [],
        hadInstalledMeta,
        hadSeededMeta,
      };

      for (const entry of neededEntries) {
        const abs = path.join(gameDir, ...entry.path.split('/'));
        if (fs.existsSync(abs)) {
          journal.replacedPaths.push(entry.path);
          copyFileAtomicSameVolume(abs, path.join(backupDir, 'files', ...entry.path.split('/')));
        } else {
          journal.createdPaths.push(entry.path);
        }
      }
      for (const rel of pathsToDelete) {
        const abs = path.join(gameDir, ...rel.split('/'));
        journal.deletedPaths.push(rel);
        copyFileAtomicSameVolume(abs, path.join(backupDir, 'files', ...rel.split('/')));
      }

      // Persist journal BEFORE mutating gameDir or metadata
      const jTmp = `${jPath}.tmp-${process.pid}`;
      fs.writeFileSync(jTmp, JSON.stringify(journal, null, 2), 'utf8');
      renameSyncWithRetry(jTmp, jPath);

      try {
        for (const entry of neededEntries) {
          assertNoSymlinkPath(gameDir, entry.path);
          const abs = path.join(gameDir, ...entry.path.split('/'));
          copyFileAtomicSameVolume(this.objectPath(entry.sha256), abs);
          if (entry.policy === 'seed-once') {
            seededSet.add(entry.path);
          }
        }

        for (const rel of pathsToDelete) {
          assertNoSymlinkPath(gameDir, rel);
          const abs = path.join(gameDir, ...rel.split('/'));
          unlinkSyncWithRetry(abs);
        }

        const instTmp = `${instPath}.tmp-${process.pid}`;
        fs.writeFileSync(instTmp, JSON.stringify(manifest, null, 2), 'utf8');
        renameSyncWithRetry(instTmp, instPath);
        this.installedManifestCache.delete(manifest.instanceId);
        this.writeSeededSet(manifest.instanceId, seededSet);

        // Mark journal committed atomically before cleanup so crash during cleanup never rolls back!
        journal.phase = 'committed';
        const jCommitTmp = `${jPath}.commit-${process.pid}`;
        fs.writeFileSync(jCommitTmp, JSON.stringify(journal, null, 2), 'utf8');
        renameSyncWithRetry(jCommitTmp, jPath);

        fs.rmSync(backupDir, { recursive: true, force: true });
        unlinkSyncWithRetry(jPath);
      } catch (err) {
        this.installedManifestCache.delete(manifest.instanceId);
        this.recoverJournalIfNeeded(manifest.instanceId, gameDir);
        throw err;
      }
      } else {
        const instTmp = `${instPath}.tmp-${process.pid}`;
        fs.writeFileSync(instTmp, JSON.stringify(manifest, null, 2), 'utf8');
        renameSyncWithRetry(instTmp, instPath);
        this.installedManifestCache.delete(manifest.instanceId);
      }
    }

    // 5. Quarantine unknown/rogue `.jar` files in `mods/` into `mods-disabled/` — FAIL launch if locked!
    const displacedMods: string[] = [];
    const modsDir = path.join(gameDir, 'mods');
    if (fs.existsSync(modsDir)) {
      assertNoSymlinkPath(gameDir, 'mods');
      const allowedModFiles = new Set(
        manifest.files
          .filter((f) => f.path.startsWith('mods/'))
          .map((f) => path.basename(f.path).toLowerCase()),
      );
      const disabledDir = path.join(gameDir, 'mods-disabled');
      for (const file of fs.readdirSync(modsDir)) {
        if (!file.toLowerCase().endsWith('.jar')) continue;
        if (!allowedModFiles.has(file.toLowerCase())) {
          assertNoSymlinkPath(gameDir, `mods/${file}`);
          fs.mkdirSync(disabledDir, { recursive: true });
          const src = path.join(modsDir, file);
          let dst = path.join(disabledDir, file);
          if (fs.existsSync(dst)) {
            const parsed = path.parse(file);
            dst = path.join(disabledDir, `${parsed.name}.${Date.now()}${parsed.ext}`);
          }
          try {
            renameSyncWithRetry(src, dst);
            displacedMods.push(file);
            this.logger.warn('sync', `Сторонний мод перемещён в mods-disabled/: ${file}`);
          } catch (err) {
            throw new Error(
              `В папке mods/ остался сторонний заблокированный файл ${file} — закройте игру/проводник и попробуйте снова (${String(err)})`,
            );
          }
        }
      }
    }

    // 6. GC old CAS cache objects only when manifest/files actually changed (skip on 0-change warm launch)
    if (!manifestUnchanged || toDownload.length > 0) {
      this.gcCache([manifest, prevInstalled].filter(Boolean) as PackManifest[]);
    }

    opts.onProgress?.({
      stage: 'syncing-pack',
      message: 'Сборка синхронизирована',
      percent: 100,
      source: toDownload.length > 0 ? activeSource : 'Кэш',
    });

    return {
      syncedFiles: neededEntries.length,
      downloadedFiles: toDownload.length,
      removedFiles: pathsToDelete.length,
      displacedMods,
    };
  }

  private gcCache(keepManifests: PackManifest[]): void {
    try {
      const keep = new Set<string>();
      for (const m of keepManifests) {
        for (const f of m.files) {
          keep.add(f.sha256.toLowerCase());
        }
      }
      const staleThresholdMs = Date.now() - 24 * 60 * 60 * 1000;
      for (const file of fs.readdirSync(this.objectsDir)) {
        const abs = path.join(this.objectsDir, file);
        if (file.includes('.part-') || file.endsWith('.resume') || file.endsWith('.resume.meta.json')) {
          try {
            if (fs.statSync(abs).mtimeMs < staleThresholdMs) {
              unlinkSyncWithRetry(abs);
            }
          } catch {
            // ignore
          }
          continue;
        }
        if (!keep.has(file.toLowerCase())) {
          unlinkSyncWithRetry(abs);
        }
      }
    } catch {
      // non-fatal GC error
    }
  }
}
