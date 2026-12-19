import fs from 'fs';
import { StringDecoder } from 'node:string_decoder';
import { gameOutputFormatter } from './game-output';
import { DownloadRate } from '../../shared/download-rate';
import path from 'path';
import os from 'os';
import type { ChildProcess } from 'child_process';
import {
  MinecraftFolder,
  Version,
  launch,
  createMinecraftProcessWatcher,
  type ResolvedVersion,
} from '@xmcl/core';
import {
  createNodeInstallRuntime,
  createModernForgeInstallWorkflow,
  createFabricInstallWorkflow,
  diagnoseInstallation,
  executeInstallManifest,
  executeInstallWorkflow,
  resolveAssetMetadataInstallManifest,
  resolveAssetObjectInstallFiles,
  resolveForgeArtifactVersion,
  resolveForgeInstallerFile,
  resolveLibraryInstallFiles,
  resolveMinecraftJarInstallFile,
  resolveMinecraftVersionJsonInstallFile,
  resolveNeoForgedInstallerFile,
  type InstallFile,
  type InstallRuntime,
  type MinecraftVersion,
  type MinecraftVersionList,
} from '@xmcl/installer';
import type {
  AccountProfile,
  EngineLock,
  LaunchProgress,
  LoaderSpec,
  PackManifest,
} from '../../shared/types';
import { AUTHLIB_INJECTOR_DEFAULT, ELY_BY, MIRRORS } from '../../shared/constants';
import { sha1File, sha256File } from '../../shared/crypto';
import {
  buildCategoryMirrorUrls,
  renameSyncWithRetry,
  type MirrorNetworkClient,
} from '../sync/mirror-net';
import { validateSafeRelativePath } from '../sync/manifest';
import type { LauncherLogger } from '../logger';

interface LoaderInstallMarker {
  minecraft: string;
  loader: LoaderSpec;
  versionId: string;
  installedAt: string;
}

const DISALLOWED_JVM_ARG_PATTERNS: RegExp[] = [
  /^-javaagent(?::|=|$)/i,
  /^-agentlib(?::|=|$)/i,
  /^-agentpath(?::|=|$)/i,
  /^-xrunjdwp(?::|=|$)/i,
  /^-xbootclasspath(?::|\/|=|$)/i,
  /^-xx:onoutofmemoryerror(?:=|$)/i,
  /^-xx:onerror(?:=|$)/i,
  /^-xx:heapdumppath(?:=|$)/i,
  /^@/,
];

/**
 * Tokenize JVM arguments honoring quoted substrings (e.g. `-Dfoo="bar baz"` -> `-Dfoo=bar baz`).
 */
export function splitJvmArgs(raw: string): string[] {
  const input = raw.trim();
  if (!input) return [];
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let hasToken = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      hasToken = true;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
    } else if (/\s/.test(ch)) {
      if (hasToken) {
        args.push(current);
        current = '';
        hasToken = false;
      }
    } else {
      current += ch;
      hasToken = true;
    }
  }
  if (hasToken) {
    args.push(current);
  }
  return args.filter(Boolean);
}

export function isDisallowedCustomJvmArg(arg: string): boolean {
  return DISALLOWED_JVM_ARG_PATTERNS.some((re) => re.test(arg.trim()));
}

export function validateCustomJvmArgs(raw: string): string[] {
  const parsed = splitJvmArgs(raw);
  for (const arg of parsed) {
    if (/[\r\n\0]/.test(arg)) {
      throw new Error('JVM-аргументы содержат недопустимые управляющие символы');
    }
    if (isDisallowedCustomJvmArg(arg)) {
      throw new Error(`Запрещённый JVM-аргумент из соображений безопасности: ${arg.split(/[=:]/)[0]}`);
    }
  }
  return parsed;
}

/**
 * Build JVM flags for authlib-injector with Ely.by.
 * Always passes the resolved Yggdrasil API root (`https://account.ely.by/api/authlib-injector`),
 * never bare `ely.by`: when `yggdrasil.prefetched` is provided, authlib-injector skips ALI
 * header discovery (`X-Authlib-Injector-API-Location`) and uses the agent argument directly as apiRoot.
 */
export function buildJvmGcArgs(params: {
  javaMajor: number;
  ramMb: number;
  hostTotalRamMb: number;
  hostCpuThreads: number;
  userJvmArgs?: string[];
}): { gcArgs: string[]; minMemory: number } {
  const userJvm = params.userJvmArgs ?? [];
  const userSpecifiedGc = userJvm.some((a) => /^-XX:[+-]Use.*GC$/i.test(a));
  const isTightRamHost = params.hostTotalRamMb <= 9500 || params.ramMb <= 3584;
  const isLowThreadCpu = params.hostCpuThreads > 0 && params.hostCpuThreads <= 4;
  const gcArgs: string[] = [];

  if (!userSpecifiedGc && params.javaMajor >= 21) {
    // Use Generational ZGC only on >16 GiB hosts with >=8 GiB heap; on <=16 GiB PCs (especially laptops
    // with integrated GPUs sharing system RAM) tuned G1GC keeps RSS much lower and prevents OS swapping!
    if (params.ramMb <= 6144 || params.hostTotalRamMb <= 17000) {
      const regionSize = params.ramMb <= 4096 ? '8M' : '16M';
      gcArgs.push(
        '-XX:+UseG1GC',
        '-XX:+UnlockExperimentalVMOptions',
        '-XX:G1NewSizePercent=20',
        '-XX:G1ReservePercent=20',
        '-XX:MaxGCPauseMillis=40',
        `-XX:G1HeapRegionSize=${regionSize}`,
      );
      if (isTightRamHost) {
        // Actively return unused committed heap pages back to Windows on <=8 GiB RAM laptops
        gcArgs.push(
          '-XX:MaxHeapFreeRatio=30',
          '-XX:MinHeapFreeRatio=15',
          '-XX:G1PeriodicGCInterval=30000',
          '-XX:+G1PeriodicGCInvokesConcurrent',
        );
      }
      if (isLowThreadCpu) {
        // Prevent GC worker threads from starving the Render thread on 2-core / 4-thread CPUs
        gcArgs.push('-XX:ParallelGCThreads=2', '-XX:ConcGCThreads=1');
      }
    } else {
      gcArgs.push('-XX:+UseZGC');
      // `-XX:+ZGenerational` is needed on Java 21-22; generational ZGC is default in 23 and flag removed in 24+
      if (params.javaMajor === 21 || params.javaMajor === 22) {
        gcArgs.push('-XX:+ZGenerational');
      }
    }
    gcArgs.push('-XX:+UseStringDeduplication', '-XX:+ExplicitGCInvokesConcurrent');
  }

  // Keep initial -Xms lean: 1 GiB on <=8 GiB laptops / <=3.5 GiB heaps, 2 GiB on 4-6 GiB, 4 GiB on >=8 GiB
  const minMemory = isTightRamHost
    ? Math.min(params.ramMb, 1024)
    : params.ramMb >= 8192
      ? Math.min(params.ramMb, 4096)
      : Math.min(2048, Math.max(1024, Math.floor(params.ramMb / 2)));

  return { gcArgs, minMemory };
}

export function buildAuthlibJvmArgs(
  authlibJarPath: string,
  prefetchedElyMetaBase64?: string | null,
  apiRootUrl: string = ELY_BY.authlibMetaUrl,
): string[] {
  const args = [`-javaagent:${authlibJarPath}=${apiRootUrl}`];
  if (prefetchedElyMetaBase64) {
    args.push(`-Dauthlibinjector.yggdrasil.prefetched=${prefetchedElyMetaBase64}`);
  }
  return args;
}

function normalizePositiveSize(size?: number): number | undefined {
  return typeof size === 'number' && size > 0 ? size : undefined;
}

// Check independent files in bounded batches. Keep manifest order and never schedule
// the entire resource tree at once (several thousand stat calls on a first install).
export async function findMissingFiles(
  files: InstallFile[], valid: (file: InstallFile) => Promise<boolean>, signal?: AbortSignal,
): Promise<InstallFile[]> {
  const missing: InstallFile[] = [];
  for (let i = 0; i < files.length; i += 8) {
    signal?.throwIfAborted();
    const batch = files.slice(i, i + 8);
    const checks = await Promise.all(batch.map(valid));
    signal?.throwIfAborted();
    batch.forEach((file, j) => { if (!checks[j]) missing.push(file); });
  }
  return missing;
}

const startupMilestones = [
  [/ModLauncher running:|ModLauncher .* starting:/i, 'Загружается NeoForge'],
  [/Found mod file |Loading [0-9]+ mods|ModDiscoverer|Loading mod list/i, 'Загружаются моды'],
  [/Backend library: LWJGL|OpenGL version string|GL info:/i, 'Подготовка графики'],
  [/Reloading ResourceManager:/i, 'Загружаются ресурсы игры'],
  [/Created: .*atlas|Sound engine started/i, 'Подготовка окна игры'],
] as const;

export class XmclGameEngine {
  private mcRoot: string;
  private mcFolder: MinecraftFolder;
  private stateDir: string;
  private authlibDir: string;

  constructor(
    baseDataDir: string,
    private net: MirrorNetworkClient,
    private logger: LauncherLogger,
  ) {
    this.mcRoot = path.join(baseDataDir, 'minecraft');
    this.mcFolder = MinecraftFolder.from(this.mcRoot);
    this.stateDir = path.join(baseDataDir, 'state');
    this.authlibDir = path.join(baseDataDir, 'runtime', 'authlib');
    fs.mkdirSync(this.mcRoot, { recursive: true });
    fs.mkdirSync(this.stateDir, { recursive: true });
    fs.mkdirSync(this.authlibDir, { recursive: true });
  }

  getSharedMinecraftRoot(): string {
    return this.mcRoot;
  }

  private loaderMarkerPath(mcVersion: string, loader: LoaderSpec): string {
    const safe = `${mcVersion}-${loader.type}-${loader.version || 'none'}`.replace(/[^a-zA-Z0-9._-]/g, '_');
    return path.join(this.stateDir, `loader-${safe}.json`);
  }

  private readLoaderMarker(mcVersion: string, loader: LoaderSpec): LoaderInstallMarker | null {
    try {
      const p = this.loaderMarkerPath(mcVersion, loader);
      if (fs.existsSync(p)) {
        return JSON.parse(fs.readFileSync(p, 'utf8')) as LoaderInstallMarker;
      }
    } catch {
      // ignore
    }
    return null;
  }

  private writeLoaderMarker(marker: LoaderInstallMarker): void {
    const p = this.loaderMarkerPath(marker.minecraft, marker.loader);
    const tmp = `${p}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(marker, null, 2), 'utf8');
    renameSyncWithRetry(tmp, p);
  }

  /**
   * Build an `@xmcl/installer` v6 InstallRuntime whose download step routes every file through
   * `MirrorNetworkClient` with deduplication, coordinated worker cancellation, negative-size
   * normalization (Fabric compatibility), and category-aware BMCLAPI/official fallbacks.
   */
  private createMirroredRuntime(
    stage: 'installing-minecraft' | 'installing-loader',
    label: string,
    signal?: AbortSignal,
    onProgress?: (p: LaunchProgress) => void,
  ): InstallRuntime {
    const mode = this.net.getMode();
    return createNodeInstallRuntime({
      signal,
      download: async (files: InstallFile[]) => {
        if (files.length === 0) return;

        // Deduplicate by resolved destination path so two workers never race on the same target
        const uniqueMap = new Map<string, InstallFile>();
        for (const f of files) {
          const key = path.resolve(f.path);
          if (!uniqueMap.has(key)) uniqueMap.set(key, f);
        }
        const queue = Array.from(uniqueMap.values());
        const totalFiles = queue.length;
        signal?.throwIfAborted();
        let nextFile = 0;
        let doneFiles = 0;
        let completedBytes = 0;
        const totalBytes = queue.every(file => normalizePositiveSize(file.size))
          ? queue.reduce((sum, file) => sum + file.size!, 0) : 0;
        const rate = new DownloadRate();
        const concurrency = totalFiles > 100 ? 12 : totalFiles > 30 ? 8 : 4;

        const batchAbort = new AbortController();
        const onOuterAbort = () => batchAbort.abort();
        signal?.addEventListener('abort', onOuterAbort, { once: true });
        let firstError: unknown = null;

        const worker = async () => {
          while (nextFile < totalFiles && !batchAbort.signal.aborted) {
            const f = queue[nextFile++];
            const expandedUrls: string[] = [];
            for (const u of f.urls) {
              for (const m of buildCategoryMirrorUrls(u, mode)) {
                if (!expandedUrls.includes(m)) expandedUrls.push(m);
              }
            }

            const expectedSha1 =
              f.checksum?.algorithm?.toLowerCase() === 'sha1' ? f.checksum.value : undefined;
            const expectedSha256 =
              f.checksum?.algorithm?.toLowerCase() === 'sha256' ? f.checksum.value : undefined;

            // Keep verified file count separate from the byte progress of
            // active transfers. A retried mirror may start at byte zero.
            let reported = 0;
            const report = (bytes: number, total: number, source: string, received?: number) => {
              if (batchAbort.signal.aborted) return;
              completedBytes += bytes - reported;
              reported = bytes;
              const knownTotal = totalBytes || (totalFiles === 1 && total > 0 ? total : 0);
              const fraction = knownTotal ? completedBytes / knownTotal : doneFiles / totalFiles;
              const percent = doneFiles === totalFiles ? 100 :
                !knownTotal && !doneFiles ? -1 : Math.min(99, Math.floor(fraction * 100));
              onProgress?.({
                stage,
                message: `${label} (${doneFiles}/${totalFiles})`,
                detail: `${path.basename(f.path)} · ${source}`,
                percent,
                source,
                bytesTotal: knownTotal || undefined,
                bytesDownloaded: completedBytes,
                speedBps: rate.record(received),
                cancellable: true,
              });
            };
            try {
              const { sourceLabel, size } = await this.net.downloadFile({
                urls: expandedUrls,
                destPath: f.path,
                expectedSize: normalizePositiveSize(f.size),
                expectedSha1,
                expectedSha256,
                signal: batchAbort.signal,
                onProgress: report,
              });
              doneFiles++;
              report(size, size, sourceLabel, 0);
            } catch (err) {
              if (!firstError) firstError = err;
              batchAbort.abort();
              return;
            }
          }
        };

        try {
          await Promise.allSettled(
            Array.from({ length: Math.min(concurrency, queue.length) }, () => worker()),
          );
        } finally {
          signal?.removeEventListener('abort', onOuterAbort);
        }

        if (signal?.aborted) {
          throw new Error('Установка отменена пользователем');
        }
        if (firstError) {
          throw firstError;
        }
      },
    });
  }

  async ensureAuthlibInjector(
    engineLock: EngineLock | null,
    signal?: AbortSignal,
  ): Promise<string> {
    const spec = engineLock?.authlibInjector ?? AUTHLIB_INJECTOR_DEFAULT;
    validateSafeRelativePath(spec.filename);
    if (spec.filename.includes('/')) {
      throw new Error(`Недопустимое имя файла authlib-injector: ${spec.filename}`);
    }
    const dest = path.join(this.authlibDir, spec.filename);
    if (fs.existsSync(dest) && fs.statSync(dest).size === spec.size) {
      const actual = await sha256File(dest);
      if (actual === spec.sha256.toLowerCase()) {
        return dest;
      }
    }
    this.logger.info('engine', `Загрузка ${spec.filename}…`);
    await this.net.downloadFile({
      urls: spec.urls,
      destPath: dest,
      expectedSize: spec.size,
      expectedSha256: spec.sha256,
      signal,
    });
    return dest;
  }

  /**
   * Ensure Vanilla Minecraft + configured loader (`neoforge` | `fabric` | `forge` | `vanilla`)
   * are fully installed, authenticated against pinned digests in `engineLock`, and diagnosed.
   * Passes with ZERO network requests when already installed & healthy on disk!
   */
  async ensureMinecraftAndLoader(
    minecraftVersion: string,
    loader: LoaderSpec,
    javaPath: string,
    opts: {
      engineLock?: EngineLock | null;
      signal?: AbortSignal;
      onProgress?: (p: LaunchProgress) => void;
    } = {},
  ): Promise<ResolvedVersion> {
    const lock = opts.engineLock;

    // 1. Fast offline-first check: if marker exists and diagnoseInstallation reports 0 issues, skip network!
    const existingMarker = this.readLoaderMarker(minecraftVersion, loader);
    if (existingMarker) {
      let resolved: ResolvedVersion | null = null;
      let issue: Awaited<ReturnType<typeof diagnoseInstallation>> | undefined;
      try {
        resolved = await Version.parse(this.mcFolder, existingMarker.versionId);
        await this.syncAssetIndexAliases(resolved);
        issue = await diagnoseInstallation(resolved, { signal: opts.signal });
      } catch {
        // Profile missing or incomplete -> proceed to full install
        resolved = null;
      }

      if (opts.signal?.aborted) {
        throw new Error('Установка отменена пользователем');
      }

      if (resolved) {
        if (!issue) {
          this.logger.info(
            'engine',
            `Локальный профиль ${existingMarker.versionId} полностью исправен (кэш, без сети).`,
          );
          return resolved;
        }
        const issueKeys = Object.keys(issue as Record<string, unknown>);
        const needsLoaderReinstall = Boolean(issue.profile || issue.forge || issue.optifine);
        this.logger.warn(
          'engine',
          `Обнаружена проблема локального профиля (${issueKeys.join(', ')}) — ${
            needsLoaderReinstall
              ? 'запускаем восстановление загрузчика и недостающих файлов.'
              : 'докачиваем недостающие файлы без переустановки загрузчика.'
          }`,
        );
        if (!needsLoaderReinstall) {
          const repairRuntime = this.createMirroredRuntime(
            'installing-minecraft',
            `Докачка файлов ${existingMarker.versionId}`,
            opts.signal,
            opts.onProgress,
          );
          await this.installMissingVersionFiles(resolved, repairRuntime, opts.signal, opts.onProgress);
          const remaining = await diagnoseInstallation(resolved, { signal: opts.signal });
          if (!remaining) {
            this.logger.info(
              'engine',
              `Локальный профиль ${existingMarker.versionId} восстановлен без переустановки загрузчика.`,
            );
            return resolved;
          }
          this.logger.warn(
            'engine',
            `После докачки остались проблемы (${Object.keys(remaining as Record<string, unknown>).join(', ')}) — переходим к полному восстановлению загрузчика.`,
          );
        }
      }
    }

    if (opts.signal?.aborted) {
      throw new Error('Установка отменена пользователем');
    }

    // 2. Ensure Vanilla Minecraft base version JSON (pinned SHA-1 from engineLock when available!)
    opts.onProgress?.({
      stage: 'installing-minecraft',
      message: `Подготовка Minecraft ${minecraftVersion}…`,
      percent: -1,
      cancellable: true,
    });

    const vanillaJsonPath = this.mcFolder.getVersionJson(minecraftVersion);
    const pinnedVerSha1 =
      lock?.minecraft === minecraftVersion ? lock.minecraftVersionJsonSha1 : undefined;
    const pinnedVerUrl =
      lock?.minecraft === minecraftVersion ? lock.minecraftVersionJsonUrl : undefined;

    const vanillaRuntime = this.createMirroredRuntime(
      'installing-minecraft',
      `Установка Minecraft ${minecraftVersion}`,
      opts.signal,
      opts.onProgress,
    );

    let vanillaJsonValid = fs.existsSync(vanillaJsonPath);
    if (vanillaJsonValid && pinnedVerSha1) {
      const actualSha1 = await vanillaRuntime.checksum(vanillaJsonPath, 'sha1');
      if (actualSha1.toLowerCase() !== pinnedVerSha1.toLowerCase()) {
        vanillaJsonValid = false;
      }
    }

    if (!vanillaJsonValid) {
      let verJsonFile: InstallFile;
      if (pinnedVerUrl && pinnedVerSha1) {
        verJsonFile = {
          path: vanillaJsonPath,
          urls: [pinnedVerUrl],
          checksum: { algorithm: 'sha1', value: pinnedVerSha1 },
          validator: 'json',
        };
      } else {
        const manifestUrls = buildCategoryMirrorUrls(
          `${MIRRORS.mojangMeta}/mc/game/version_manifest_v2.json`,
          this.net.getMode(),
        );
        const manifestRes = await this.net.fetchTextWithFallback(manifestUrls, {
          expectJson: true,
          signal: opts.signal,
        });
        const versionList = JSON.parse(manifestRes.text) as MinecraftVersionList;
        const mcMeta: MinecraftVersion | undefined = versionList.versions.find(
          (v) => v.id === minecraftVersion,
        );
        if (!mcMeta) {
          throw new Error(`Версия Minecraft ${minecraftVersion} не найдена в version_manifest_v2.json`);
        }
        verJsonFile = resolveMinecraftVersionJsonInstallFile(mcMeta, this.mcFolder);
        const manifestSha1 = (mcMeta as MinecraftVersion & { sha1?: string }).sha1;
        if (manifestSha1 && !verJsonFile.checksum) {
          verJsonFile.checksum = { algorithm: 'sha1', value: manifestSha1 };
        }
      }
      await vanillaRuntime.download([verJsonFile]);
    }

    const vanillaResolved = await Version.parse(this.mcFolder, minecraftVersion);
    await this.installMissingVersionFiles(vanillaResolved, vanillaRuntime, opts.signal, opts.onProgress);

    // 3. Install mod loader (with pinned installer SHA-1 from engineLock when available!)
    let finalVersionId = minecraftVersion;
    const pinnedInstallerSha1 =
      lock?.loader.type === loader.type && lock?.loader.version === loader.version
        ? lock.loaderInstallerSha1
        : undefined;

    if (loader.type === 'neoforge') {
      opts.onProgress?.({
        stage: 'installing-loader',
        message: `Установка NeoForge ${loader.version} (процессоры Java)…`,
        detail: 'Первый запуск может занять 30–60 сек',
        percent: -1,
        cancellable: true,
      });

      const mavenHosts =
        this.net.getMode() === 'china'
          ? [`${MIRRORS.bmclapi}/maven`, MIRRORS.neoforgeMaven]
          : [MIRRORS.neoforgeMaven, `${MIRRORS.bmclapi}/maven`];

      const installOptions = {
        side: 'client' as const,
        java: javaPath,
        mavenHost: mavenHosts,
        signal: opts.signal,
      };

      const { file: installerFile } = await resolveNeoForgedInstallerFile(
        'neoforge',
        loader.version,
        this.mcFolder,
        installOptions,
      );
      if (pinnedInstallerSha1) {
        installerFile.checksum = { algorithm: 'sha1', value: pinnedInstallerSha1 };
      }

      const workflow = createModernForgeInstallWorkflow({
        id: `neoforge-${loader.version}`,
        minecraft: this.mcFolder,
        minecraftVersion,
        installer: installerFile,
        artifactVersion: loader.version,
        java: javaPath,
        installOptions,
        side: 'client',
      });

      const loaderRuntime = this.createMirroredRuntime(
        'installing-loader',
        `Установка NeoForge ${loader.version}`,
        opts.signal,
        opts.onProgress,
      );

      const result = await executeInstallWorkflow(workflow, loaderRuntime, {
        signal: opts.signal,
        onEvent: (ev) => {
          if (ev.type === 'task-start' && ev.task.type === 'java') {
            opts.onProgress?.({
              stage: 'installing-loader',
              message: `Выполнение патчеров NeoForge ${loader.version}…`,
              detail: ev.task.id,
              percent: -1,
              cancellable: true,
            });
          }
        },
      });
      finalVersionId = result.version;
    } else if (loader.type === 'forge') {
      opts.onProgress?.({
        stage: 'installing-loader',
        message: `Установка Forge ${loader.version}…`,
        percent: -1,
        cancellable: true,
      });
      const mavenHosts =
        this.net.getMode() === 'china'
          ? [`${MIRRORS.bmclapi}/maven`, MIRRORS.forgeMaven]
          : [MIRRORS.forgeMaven, `${MIRRORS.bmclapi}/maven`];
      const installOptions = {
        side: 'client' as const,
        java: javaPath,
        mavenHost: mavenHosts,
        signal: opts.signal,
      };
      const artifactVersion = resolveForgeArtifactVersion(minecraftVersion, loader.version);
      const { file: installerFile } = resolveForgeInstallerFile(
        artifactVersion,
        undefined,
        this.mcFolder,
        installOptions,
      );
      if (pinnedInstallerSha1) {
        installerFile.checksum = { algorithm: 'sha1', value: pinnedInstallerSha1 };
      }
      const workflow = createModernForgeInstallWorkflow({
        id: `forge-${artifactVersion}`,
        minecraft: this.mcFolder,
        minecraftVersion,
        installer: installerFile,
        artifactVersion,
        java: javaPath,
        installOptions,
        side: 'client',
      });
      const loaderRuntime = this.createMirroredRuntime(
        'installing-loader',
        `Установка Forge ${loader.version}`,
        opts.signal,
        opts.onProgress,
      );
      const result = await executeInstallWorkflow(workflow, loaderRuntime, { signal: opts.signal });
      finalVersionId = result.version;
    } else if (loader.type === 'fabric') {
      opts.onProgress?.({
        stage: 'installing-loader',
        message: `Установка Fabric ${loader.version}…`,
        percent: -1,
        cancellable: true,
      });
      const workflow = createFabricInstallWorkflow({
        minecraftVersion,
        version: loader.version,
        minecraft: this.mcFolder,
        side: 'client',
      });
      const loaderRuntime = this.createMirroredRuntime(
        'installing-loader',
        `Установка Fabric ${loader.version}`,
        opts.signal,
        opts.onProgress,
      );
      finalVersionId = await executeInstallWorkflow(workflow, loaderRuntime, { signal: opts.signal });
    }

    // 4. Parse merged final profile and verify/install all remaining libraries & assets
    const finalResolved = await Version.parse(this.mcFolder, finalVersionId);
    const finalRuntime = this.createMirroredRuntime(
      'installing-loader',
      `Проверка библиотек ${finalVersionId}`,
      opts.signal,
      opts.onProgress,
    );
    await this.installMissingVersionFiles(finalResolved, finalRuntime, opts.signal, opts.onProgress);

    this.writeLoaderMarker({
      minecraft: minecraftVersion,
      loader,
      versionId: finalVersionId,
      installedAt: new Date().toISOString(),
    });
    this.logger.info('engine', `Профиль ${finalVersionId} полностью готов к запуску.`);
    return finalResolved;
  }

  private async installMissingVersionFiles(
    resolved: ResolvedVersion,
    runtime: InstallRuntime,
    signal?: AbortSignal,
    onProgress?: (p: LaunchProgress) => void,
  ): Promise<void> {
    const missingFiles: InstallFile[] = [];

    const jarFile = resolveMinecraftJarInstallFile(resolved, { side: 'client' });
    if (jarFile && !(await this.fileValid(jarFile, runtime))) {
      missingFiles.push(jarFile);
    }

    const libFiles = resolveLibraryInstallFiles(resolved.libraries, this.mcFolder, {
      mavenHost:
        this.net.getMode() === 'china'
          ? [`${MIRRORS.bmclapi}/maven`, MIRRORS.mojangLibraries, MIRRORS.neoforgeMaven]
          : [MIRRORS.mojangLibraries, MIRRORS.neoforgeMaven, `${MIRRORS.bmclapi}/maven`],
    });
    missingFiles.push(...await findMissingFiles(libFiles, file => this.fileValid(file, runtime), signal));

    if (missingFiles.length > 0) {
      await runtime.download(missingFiles);
    }

    // Ensure BOTH <sha1>.json (checked by diagnoseInstallation with useHashForAssetsIndex: true)
    // and <assets-id>.json (used by Minecraft --assetIndex) exist on disk using atomic copy
    // (never hard links, so FAT32/exFAT/network shares never fail with EPERM/EXDEV).
    await this.syncAssetIndexAliases(resolved);
    const assetMetaPlan = resolveAssetMetadataInstallManifest(resolved, this.mcFolder, {
      useHashForAssetsIndex: Boolean(resolved.assetIndex?.sha1),
    });
    const assetMetaDownloadOnly = {
      ...assetMetaPlan,
      tasks: assetMetaPlan.tasks.filter((t) => t.id !== 'asset-index-alias'),
    };
    await executeInstallManifest(assetMetaDownloadOnly, runtime, { signal });
    await this.syncAssetIndexAliases(resolved);

    // Asset objects (sounds, lang files, etc.)
    const assetObjs = await resolveAssetObjectInstallFiles(resolved, this.mcFolder, {
      assetsHost:
        this.net.getMode() === 'china'
          ? [`${MIRRORS.bmclapi}/assets`, MIRRORS.mojangAssets]
          : [MIRRORS.mojangAssets, `${MIRRORS.bmclapi}/assets`],
    });
    const missingAssets = await findMissingFiles(assetObjs, async file => {
      const st = await runtime.stat(file.path);
      const size = normalizePositiveSize(file.size);
      return Boolean(st && (size === undefined || st.size === size));
    }, signal);
    if (missingAssets.length > 0) {
      onProgress?.({
        stage: 'installing-minecraft',
        message: `Загрузка ресурсов Minecraft (${missingAssets.length} файлов)…`,
        percent: -1,
        cancellable: true,
      });
      await runtime.download(missingAssets);
    }
  }

  private async syncAssetIndexAliases(resolved: ResolvedVersion): Promise<void> {
    const assetIndex = resolved.assetIndex;
    if (!assetIndex?.sha1 || !resolved.assets || assetIndex.sha1 === resolved.assets) {
      return;
    }
    const expectedSha1 = assetIndex.sha1.toLowerCase();
    const expectedSize = normalizePositiveSize(assetIndex.size);
    const namedPath = this.mcFolder.getPath('assets', 'indexes', `${resolved.assets}.json`);
    const hashedPath = this.mcFolder.getPath('assets', 'indexes', `${assetIndex.sha1}.json`);

    const isValidIndex = async (filePath: string): Promise<boolean> => {
      try {
        const st = fs.statSync(filePath);
        if (!st.isFile()) return false;
        if (expectedSize !== undefined && st.size !== expectedSize) return false;
        const actual = await sha1File(filePath);
        if (actual.toLowerCase() !== expectedSha1) return false;
        JSON.parse(fs.readFileSync(filePath, 'utf8'));
        return true;
      } catch {
        return false;
      }
    };

    const [namedValid, hashedValid] = await Promise.all([
      isValidIndex(namedPath),
      isValidIndex(hashedPath),
    ]);

    const atomicCopy = (src: string, dst: string): void => {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      const tmp = `${dst}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
      try {
        fs.copyFileSync(src, tmp);
        renameSyncWithRetry(tmp, dst);
      } catch (err) {
        try {
          if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
        } catch {
          // ignore
        }
        throw err;
      }
    };

    if (hashedValid && !namedValid) {
      atomicCopy(hashedPath, namedPath);
    } else if (namedValid && !hashedValid) {
      atomicCopy(namedPath, hashedPath);
    }
  }

  private async fileValid(f: InstallFile, runtime: InstallRuntime): Promise<boolean> {
    const st = await runtime.stat(f.path);
    if (!st) return false;
    const expectedSz = normalizePositiveSize(f.size);
    if (expectedSz !== undefined && st.size !== expectedSz) return false;
    if (f.checksum?.value) {
      const actual = await runtime.checksum(f.path, f.checksum.algorithm);
      if (actual.toLowerCase() !== f.checksum.value.toLowerCase()) return false;
    }
    return true;
  }

  /**
   * Spawn Minecraft cleanly (awaiting `spawn` confirmation so spawn failures never lock Play),
   * line-buffering stdout/stderr for complete secret redaction, and never leaking Ely tokens in offline modes.
   */
  async launchGame(params: {
    manifest: PackManifest;
    resolvedVersion: ResolvedVersion;
    gameDir: string;
    javaPath: string;
    ramMb: number;
    account: AccountProfile;
    accessToken: string;
    authlibJarPath?: string;
    prefetchedElyMetaBase64?: string | null;
    customJvmArgs?: string;
    quickPlayMultiplayer?: string;
    onStartup?: (detail: string) => void;
    onWindowReady?: () => void;
    onExit?: (info: { code: number | null; signal: string | null; crashReportLocation?: string }) => void;
  }): Promise<ChildProcess> {
    const extraJVMArgs: string[] = [];
    const useElyOnline =
      params.manifest.authMode === 'ely-online' &&
      params.account.type === 'ely' &&
      Boolean(params.authlibJarPath);

    if (useElyOnline && params.authlibJarPath) {
      extraJVMArgs.push(
        ...buildAuthlibJvmArgs(params.authlibJarPath, params.prefetchedElyMetaBase64),
      );
    }

    const userJvm = splitJvmArgs(params.customJvmArgs ?? '').filter((a) => !isDisallowedCustomJvmArg(a));
    // XMCL announces resource reload before the first swap. The managed window mod can
    // signal that swap on macOS too. Keep an explicit driver workaround from the user.
    const hasWindowMod = params.manifest.loader.type === 'neoforge' &&
      params.manifest.files.some(file => file.path === 'mods/sredizemye-window.jar' && file.policy === 'managed');
    const property = '-Dsredizemye.deferWindow';
    const configured = [...userJvm].reverse().find(arg => arg === property || arg.startsWith(property + '='));
    const deferOnMac = hasWindowMod && process.platform === 'darwin' && !configured;
    if (deferOnMac) extraJVMArgs.push(property + '=true');
    // On Windows the mod always emits the signal, including when window hiding is disabled.
    const waitForFrame = hasWindowMod && (process.platform === 'win32' || deferOnMac ||
      configured?.slice(property.length + 1).toLowerCase() === 'true');
    const hostTotalRamMb = Math.floor(os.totalmem() / (1024 * 1024));
    const hostCpuThreads = Math.max(1, (os.cpus() || []).length);
    const { gcArgs, minMemory } = buildJvmGcArgs({
      javaMajor: params.manifest.javaMajor,
      ramMb: params.ramMb,
      hostTotalRamMb,
      hostCpuThreads,
      userJvmArgs: userJvm,
    });
    extraJVMArgs.push(...gcArgs, ...userJvm,
      `-Dsredizemye.profileId=${params.manifest.profileId}`,
      `-Dsredizemye.serverAddress=${params.manifest.server.host}:${params.manifest.server.port}`);
    // Only pass the live Ely token when authlib-injector online auth is actually active!
    const effectiveToken = useElyOnline && params.accessToken ? params.accessToken : '0';
    const quickPlay =
      params.quickPlayMultiplayer && /^[^\s]+$/.test(params.quickPlayMultiplayer.trim())
        ? params.quickPlayMultiplayer.trim()
        : undefined;

    this.logger.info(
      'launch',
      `Запуск ${params.resolvedVersion.id} · RAM ${minMemory}-${params.ramMb} МиБ · игрок ${params.account.username} · authMode=${params.manifest.authMode}${quickPlay ? ` · quickPlay=${quickPlay}` : ''}`,
    );

    const proc = await launch({
      gamePath: params.gameDir,
      resourcePath: this.mcRoot,
      javaPath: params.javaPath,
      version: params.resolvedVersion,
      gameProfile: {
        id: params.account.uuid,
        name: params.account.username,
      },
      accessToken: effectiveToken,
      userType: 'mojang',
      minMemory,
      maxMemory: params.ramMb,
      launcherName: 'СРЕДИЗЕМЬЕ',
      launcherBrand: 'sredizemye',
      extraJVMArgs,
      quickPlayMultiplayer: quickPlay,
      extraExecOption: {
        shell: false,
      },
    });

    // Wait for `spawn` confirmation or immediate `error` so a failed exec never leaves UI locked
    await new Promise<void>((resolve, reject) => {
      if (proc.pid) {
        resolve();
        return;
      }
      const onSpawn = () => {
        proc.off('error', onErr);
        resolve();
      };
      const onErr = (err: Error) => {
        proc.off('spawn', onSpawn);
        reject(err);
      };
      proc.once('spawn', onSpawn);
      proc.once('error', onErr);
    });

    let milestone = -1;
    let windowReady = false;
    let exitNotified = false;
    const notifyWindowReady = () => {
      if (windowReady || exitNotified || proc.killed || proc.exitCode !== null || proc.signalCode !== null) return;
      windowReady = true;
      this.logger.info('launch', 'Окно Minecraft открыто.');
      params.onWindowReady?.();
    };

    // Line-buffered stdout/stderr forwarding (prevents split-chunk secret redaction leaks!)
    const attachLineStream = (stream: NodeJS.ReadableStream | null, prefix: string, isStderr: boolean) => {
      if (!stream) return;
      const decoder = new StringDecoder('utf8');
      const printable = gameOutputFormatter();
      let remainder = '';
      const forward = (line: string) => {
        if (!line.trim()) return;
        const text = printable(line);
        if (text) this.logger.game(prefix + text, isStderr);
        if (windowReady || exitNotified || proc.exitCode !== null || proc.signalCode !== null) return;
        if (waitForFrame && line.includes('SREDIZEMYE_WINDOW_SHOWN')) {
          notifyWindowReady();
          return;
        }
        // Only predefined labels leave the engine. A progress hint never signals readiness.
        for (let i = milestone + 1; i < startupMilestones.length; i++) {
          if (startupMilestones[i][0].test(line)) {
            milestone = i;
            params.onStartup?.(startupMilestones[i][1]);
            break;
          }
        }
      };
      stream.on('data', (chunk: Buffer) => {
        remainder += decoder.write(chunk);
        const lines = remainder.split(/\r?\n/);
        remainder = lines.pop() ?? '';
        for (const line of lines) forward(line);
      });
      stream.on('end', () => {
        forward(remainder + decoder.end());
        remainder = '';
      });
    };
    attachLineStream(proc.stdout, '', false);
    attachLineStream(proc.stderr, '[STDERR] ', true);

    let capturedCrashReportLocation: string | undefined;
    let exitFallbackTimer: NodeJS.Timeout | null = null;
    const notifyOnce = (info: { code: number | null; signal: string | null; crashReportLocation?: string }) => {
      if (exitNotified) return;
      exitNotified = true;
      if (exitFallbackTimer) {
        clearTimeout(exitFallbackTimer);
        exitFallbackTimer = null;
      }
      params.onExit?.({
        code: info.code,
        signal: info.signal,
        crashReportLocation: info.crashReportLocation ?? capturedCrashReportLocation,
      });
    };

    const watcher = createMinecraftProcessWatcher(proc);
    // Prevent uncaught EventEmitter 'error' crash when `@xmcl/core` forwards `proc` errors to `watcher`
    watcher.on('error', (err: Error) => {
      this.logger.error('launch', `Ошибка watcher процесса Java: ${err?.message ?? String(err)}`);
    });
    if (!waitForFrame) watcher.on('minecraft-window-ready', notifyWindowReady);
    watcher.on('minecraft-exit', (ev) => {
      if (ev.crashReportLocation) {
        capturedCrashReportLocation = ev.crashReportLocation;
      }
      this.logger.info(
        'launch',
        `Процесс Minecraft завершился (код ${ev.code}${ev.signal ? `, сигнал ${ev.signal}` : ''})`,
      );
      // Defer crash diagnosis until `close` so stdout/stderr pipes finish flushing (with 1.5s fallback)
      if (!exitNotified && !exitFallbackTimer) {
        exitFallbackTimer = setTimeout(() => {
          notifyOnce({
            code: ev.code,
            signal: ev.signal || null,
            crashReportLocation: capturedCrashReportLocation,
          });
        }, 1_500);
      }
    });
    proc.once('error', (err) => {
      this.logger.error('launch', `Ошибка процесса Java: ${err.message}`);
      notifyOnce({ code: -1, signal: null });
    });
    proc.once('close', (code, signal) => {
      notifyOnce({ code, signal: signal || null, crashReportLocation: capturedCrashReportLocation });
    });

    return proc;
  }
}
