import fs from 'fs';
import { DownloadRate } from '../../shared/download-rate';
import path from 'path';
import os from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';
import AdmZip from 'adm-zip';
import * as tar from 'tar';
import type { EngineLock, JavaArtifactSpec, LaunchProgress } from '../../shared/types';
import { MIRRORS } from '../../shared/constants';
import { renameSyncWithRetry, unlinkSyncWithRetry, type MirrorNetworkClient } from '../sync/mirror-net';
import type { LauncherLogger } from '../logger';

const execFileAsync = promisify(execFile);

export interface ProbedJava {
  executable: string;
  major: number;
  rawVersion: string;
  arch: 'arm64' | 'x64' | string;
}

export function expectedJavaArch(): 'arm64' | 'x64' {
  return process.arch === 'arm64' ? 'arm64' : 'x64';
}

export function normalizeJvmArch(rawArch: string): 'arm64' | 'x64' | string {
  const low = rawArch.trim().toLowerCase();
  if (low === 'aarch64' || low === 'arm64') return 'arm64';
  if (low === 'amd64' || low === 'x86_64' || low === 'x64') return 'x64';
  return low;
}

export function parseMajorJavaVersion(raw: string): number {
  const trimmed = raw.trim();
  if (trimmed.startsWith('1.')) {
    const parts = trimmed.split('.');
    return Number(parts[1] || '0');
  }
  const m = trimmed.match(/^(\d+)/);
  return m ? Number(m[1]) : 0;
}

/**
 * Execute `java -XshowSettings:properties -version` (shell: false) to verify real major version
 * and CPU architecture — guarantees Apple Silicon never accidentally runs Rosetta x86_64 Java.
 */
export async function probeJavaBinary(javaExe: string, signal?: AbortSignal): Promise<ProbedJava | null> {
  signal?.throwIfAborted();
  if (!javaExe || !fs.existsSync(javaExe)) return null;
  try {
    const { stdout, stderr } = await execFileAsync(
      javaExe,
      ['-XshowSettings:properties', '-version'],
      { timeout: 6_000, windowsHide: true, signal },
    );
    const combined = `${stdout}\n${stderr}`;
    const verMatch = combined.match(/java\.specification\.version\s*=\s*([^\r\n]+)/);
    const archMatch = combined.match(/os\.arch\s*=\s*([^\r\n]+)/);
    const fullVerMatch = combined.match(/java\.version\s*=\s*([^\r\n]+)/);

    if (!verMatch || !archMatch) return null;
    const major = parseMajorJavaVersion(verMatch[1]);
    const arch = normalizeJvmArch(archMatch[1]);
    if (!major) return null;

    return {
      executable: javaExe,
      major,
      rawVersion: (fullVerMatch?.[1] ?? verMatch[1]).trim(),
      arch,
    };
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

function findJavaExecutableInDir(rootDir: string): string | null {
  if (!fs.existsSync(rootDir)) return null;
  const binName = process.platform === 'win32' ? 'java.exe' : 'java';

  // Common direct paths first
  const directCandidates = [
    path.join(rootDir, 'bin', binName),
    path.join(rootDir, 'Contents', 'Home', 'bin', binName),
  ];
  for (const c of directCandidates) {
    if (fs.existsSync(c)) return c;
  }

  // Check one level of unpacked Temurin root folder (e.g. jdk-21.0.7+6/Contents/Home/bin/java)
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const sub = path.join(rootDir, entry.name);
    for (const rel of [
      path.join('bin', binName),
      path.join('Contents', 'Home', 'bin', binName),
    ]) {
      const candidate = path.join(sub, rel);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Query Adoptium API dynamically if `engineLock` doesn't contain a pinned runtime for this platform/major.
 */
export async function resolveAdoptiumRuntimeSpec(
  major: number,
  platform: 'win32' | 'darwin' | 'linux',
  arch: 'x64' | 'arm64',
  signal?: AbortSignal,
): Promise<JavaArtifactSpec> {
  const adoptOs = platform === 'win32' ? 'windows' : platform === 'darwin' ? 'mac' : 'linux';
  const adoptArch = arch === 'arm64' ? 'aarch64' : 'x64';
  const apiUrl = `https://api.adoptium.net/v3/assets/latest/${major}/hotspot?architecture=${adoptArch}&image_type=jdk&os=${adoptOs}&vendor=eclipse`;

  const timeoutSignal = AbortSignal.timeout(12_000);
  const fetchSignal = signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal;
  const resp = await fetch(apiUrl, {
    headers: { 'User-Agent': 'SredizemyeLauncher/1.0' },
    signal: fetchSignal,
  });
  if (!resp.ok) {
    throw new Error(`Adoptium API HTTP ${resp.status}`);
  }
  const items = (await resp.json()) as Array<{
    release_name: string;
    binary?: {
      package?: {
        name: string;
        link: string;
        size: number;
        checksum: string;
      };
    };
  }>;
  const item = items.find((x) => x.binary?.package?.link);
  if (!item?.binary?.package) {
    throw new Error(`Adoptium не вернул JDK ${major} для ${adoptOs}/${adoptArch}`);
  }

  const pkg = item.binary.package;
  if (!/^https:\/\//i.test(pkg.link)) {
    throw new Error(`Adoptium вернул недопустимую ссылку: ${pkg.link}`);
  }
  if (typeof pkg.checksum !== 'string' || !/^[a-f0-9]{64}$/i.test(pkg.checksum)) {
    throw new Error('Adoptium не вернул корректную контрольную сумму SHA-256');
  }
  const archiveType = pkg.name.endsWith('.zip') ? 'zip' : 'tar.gz';
  const tunaUrl = `${MIRRORS.tunaAdoptium}/${major}/jdk/${adoptArch}/${adoptOs}/${pkg.name}`;

  return {
    major,
    version: item.release_name,
    arch,
    platform,
    archiveType,
    size: pkg.size,
    sha256: pkg.checksum.toLowerCase(),
    urls: [pkg.link, tunaUrl],
  };
}

export class JavaRuntimeManager {
  private runtimeBaseDir: string;

  constructor(
    baseDataDir: string,
    private net: MirrorNetworkClient,
    private logger: LauncherLogger,
  ) {
    this.runtimeBaseDir = path.join(baseDataDir, 'runtime');
    fs.mkdirSync(this.runtimeBaseDir, { recursive: true });
  }

  private managedJavaDir(major: number): string {
    return path.join(this.runtimeBaseDir, `java-${major}-${process.arch}`);
  }

  private probeCache = new Map<string, ProbedJava | null>();

  private async probeJavaCached(normExe: string, signal?: AbortSignal): Promise<ProbedJava | null> {
    signal?.throwIfAborted();
    try {
      const st = fs.statSync(normExe);
      const cacheKey = `${normExe}|${st.size}|${Math.trunc(st.mtimeMs)}`;
      if (this.probeCache.has(cacheKey)) {
        return this.probeCache.get(cacheKey) ?? null;
      }
      const probed = await probeJavaBinary(normExe, signal);
      if (probed) {
        this.probeCache.set(cacheKey, probed);
      }
      return probed;
    } catch {
      signal?.throwIfAborted();
      return null;
    }
  }

  /**
   * Look for an already-installed matching Java (managed dir first, then common OS/launcher paths).
   */
  async findExistingJava(major: number, signal?: AbortSignal): Promise<ProbedJava | null> {
    signal?.throwIfAborted();
    const wantArch = expectedJavaArch();

    // 1. Fast path: probe launcher's own managed runtime BEFORE scanning OS/external launcher directories!
    const managedExe = findJavaExecutableInDir(this.managedJavaDir(major));
    if (managedExe) {
      const normManaged = path.resolve(managedExe);
      const probed = await this.probeJavaCached(normManaged, signal);
      if (probed && probed.major === major && probed.arch === wantArch) {
        return probed;
      }
    }

    const candidates: string[] = [];

    // 2. Common existing local JDKs (e.g. macOS /Library/Java, Freesm/Prism managed Java, JAVA_HOME)
    const binName = process.platform === 'win32' ? 'java.exe' : 'java';
    if (process.env.JAVA_HOME) {
      candidates.push(path.join(process.env.JAVA_HOME, 'bin', binName));
    }

    if (process.platform === 'darwin') {
      const scanRoots = [
        '/Library/Java/JavaVirtualMachines',
        path.join(os.homedir(), 'Library', 'Application Support', 'FreesmLauncher', 'java'),
        path.join(os.homedir(), 'Library', 'Application Support', 'PrismLauncher', 'java'),
      ];
      for (const root of scanRoots) {
        if (!fs.existsSync(root)) continue;
        try {
          for (const entry of fs.readdirSync(root)) {
            const found = findJavaExecutableInDir(path.join(root, entry));
            if (found) candidates.push(found);
          }
        } catch {
          // ignore unreadable dir
        }
      }
    } else if (process.platform === 'win32') {
      const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
      const appData = process.env.APPDATA || '';
      const scanRoots = [
        path.join(programFiles, 'Eclipse Adoptium'),
        path.join(programFiles, 'Java'),
        path.join(programFiles, 'Zulu'),
        ...(appData
          ? [
              path.join(appData, 'FreesmLauncher', 'java'),
              path.join(appData, 'PrismLauncher', 'java'),
            ]
          : []),
      ];
      for (const root of scanRoots) {
        if (!fs.existsSync(root)) continue;
        try {
          for (const entry of fs.readdirSync(root)) {
            const found = findJavaExecutableInDir(path.join(root, entry));
            if (found) candidates.push(found);
          }
        } catch {
          // ignore
        }
      }
    }

    const seen = new Set<string>();
    for (const exe of candidates) {
      const norm = path.resolve(exe);
      if (seen.has(norm)) continue;
      seen.add(norm);
      const probed = await this.probeJavaCached(norm, signal);
      if (probed && probed.major === major && probed.arch === wantArch) {
        return probed;
      }
    }
    return null;
  }

  /**
   * Ensure an exact-architecture Java runtime for `major` is ready on disk.
   * Downloads and extracts Eclipse Temurin JDK (with Tsinghua TUNA mirror fallback) if missing.
   */
  async ensureJava(
    major: number,
    engineLock: EngineLock | null,
    opts: {
      signal?: AbortSignal;
      onProgress?: (progress: LaunchProgress) => void;
    } = {},
  ): Promise<ProbedJava> {
    opts.onProgress?.({
      stage: 'ensuring-java',
      message: `Проверка Java ${major} (${expectedJavaArch()})…`,
      percent: -1,
      cancellable: true,
    });

    const existing = await this.findExistingJava(major, opts.signal);
    opts.signal?.throwIfAborted();
    if (existing) {
      this.logger.info(
        'java',
        `Найдена готовая Java ${existing.rawVersion} (${existing.arch}): ${existing.executable}`,
      );
      return existing;
    }

    const platKey = `${process.platform}-${expectedJavaArch()}`;
    let spec: JavaArtifactSpec | undefined = engineLock?.javaRuntimes?.[platKey];
    if (!spec || spec.major !== major) {
      this.logger.info('java', `Запрашиваем свежую сборку Eclipse Temurin JDK ${major} (${platKey})…`);
      spec = await resolveAdoptiumRuntimeSpec(
        major,
        process.platform as 'win32' | 'darwin' | 'linux',
        expectedJavaArch(),
        opts.signal,
      );
    }

    const archiveExt = spec.archiveType === 'zip' ? 'zip' : 'tar.gz';
    const archivePath = path.join(this.runtimeBaseDir, `temurin-${major}-${platKey}.${archiveExt}`);

    const rate = new DownloadRate();
    await this.net.downloadFile({
      urls: spec.urls,
      destPath: archivePath,
      expectedSize: spec.size,
      expectedSha256: spec.sha256,
      resumable: true,
      signal: opts.signal,
      onProgress: (dl, tot, src, received) => {
        const pct = tot > 0 ? Math.min(99, Math.floor((dl / tot) * 100)) : -1;
        opts.onProgress?.({
          stage: 'ensuring-java',
          message: `Загрузка Java ${major} (${spec.version})`,
          detail: `Источник: ${src}`,
          percent: pct,
          bytesDownloaded: dl,
          bytesTotal: tot,
          speedBps: rate.record(received),
          source: src,
          cancellable: true,
        });
      },
    });

    opts.signal?.throwIfAborted();
    opts.onProgress?.({
      stage: 'ensuring-java',
      message: `Распаковка Java ${major}…`,
      percent: -1,
      cancellable: false,
    });

    const targetDir = this.managedJavaDir(major);
    const stagingDir = `${targetDir}.staging-${process.pid}`;
    fs.rmSync(stagingDir, { recursive: true, force: true });
    fs.mkdirSync(stagingDir, { recursive: true });

    try {
      if (spec.archiveType === 'zip') {
        const zip = new AdmZip(archivePath);
        await new Promise<void>((resolve, reject) => {
          zip.extractAllToAsync(stagingDir, true, false, (err) => {
            if (err) reject(err);
            else resolve();
          });
        });
      } else {
        await tar.x({ file: archivePath, cwd: stagingDir });
      }

      const exeInStaging = findJavaExecutableInDir(stagingDir);
      if (!exeInStaging) {
        throw new Error('В скачанном архиве Java не найден исполняемый файл bin/java');
      }
      if (process.platform !== 'win32') {
        fs.chmodSync(exeInStaging, 0o755);
      }

      // Probe BEFORE replacing targetDir so a broken/wrong-arch archive never clobbers a working JDK
      const stagedProbed = await probeJavaBinary(exeInStaging);
      if (!stagedProbed || stagedProbed.major !== major || stagedProbed.arch !== expectedJavaArch()) {
        throw new Error(
          `Проверка распакованной Java не прошла (ожидалось Java ${major}/${expectedJavaArch()}, получено ${stagedProbed?.major}/${stagedProbed?.arch})`,
        );
      }

      fs.rmSync(targetDir, { recursive: true, force: true });
      renameSyncWithRetry(stagingDir, targetDir);

      const finalExe = findJavaExecutableInDir(targetDir);
      if (!finalExe) {
        throw new Error('Не удалось найти bin/java после распаковки');
      }
      const probed: ProbedJava = {
        ...stagedProbed,
        executable: finalExe,
      };
      this.logger.info('java', `Установлена Java ${probed.rawVersion} (${probed.arch}): ${probed.executable}`);
      return probed;
    } catch (err) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
      throw err;
    } finally {
      try {
        unlinkSyncWithRetry(archivePath);
      } catch {
        // non-fatal cleanup error
      }
    }
  }
}
