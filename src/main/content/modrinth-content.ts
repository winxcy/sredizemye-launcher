import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type {
  ContentDownloadProgress,
  ContentKind,
  ContentMutationResult,
  InstalledContentItem,
  InstalledContentState,
  ModrinthSearchHit,
  ModrinthSearchRequest,
  ModrinthSearchResult,
  ModrinthSortIndex,
} from '../../shared/types';
import { renameSyncWithRetry, unlinkSyncWithRetry, type MirrorNetworkClient } from '../sync/mirror-net';
import type { LauncherLogger } from '../logger';
import {
  assertNoSymlinkSegments,
  readActiveResourcePacks,
  readActiveShader,
  sanitizeExistingContentEntry,
  sanitizeZipFilename,
  setActiveShader,
  setResourcePackEnabled,
} from './game-content-config';

const DEFAULT_API_BASE = 'https://api.modrinth.com/v2';
const DEFAULT_CDN_ORIGIN = 'https://cdn.modrinth.com';
const MAX_CONTENT_BYTES = 256 * 1024 * 1024; // 256 MiB hard safety limit
const PROJECT_ID_RE = /^[a-zA-Z0-9_-]{3,64}$/;
const SHA1_RE = /^[a-f0-9]{40}$/i;
const SHA512_RE = /^[a-f0-9]{128}$/i;

interface StoredContentMetadata {
  kind: ContentKind;
  filename: string;
  projectId: string;
  slug: string;
  title: string;
  versionId: string;
  versionNumber: string;
  iconUrl?: string;
  author?: string;
  installedAt: string;
}

interface StoredContentIndex {
  schema: 1;
  items: StoredContentMetadata[];
}

interface ModrinthApiFile {
  filename: string;
  url: string;
  size: number;
  primary?: boolean;
  hashes?: {
    sha1?: string;
    sha512?: string;
  };
}

export interface ModrinthApiVersion {
  id: string;
  version_number: string;
  version_type?: string;
  loaders?: string[];
  dependencies?: Array<{
    project_id?: string | null;
    dependency_type?: string;
  }>;
  files: ModrinthApiFile[];
}

export interface ModrinthContentManagerOptions {
  dataDir: string;
  net: MirrorNetworkClient;
  logger: LauncherLogger;
  getGameDir: (instanceId?: string) => string;
  getInstanceId: () => string;
  getMinecraftVersion: () => string;
  hasIrisMod: () => boolean;
  isGameLocked: () => boolean;
  ensureUserPrefsMigrated?: (instanceId: string) => void;
  apiBaseUrl?: string;
  allowedCdnOrigin?: string;
}

export function validateModrinthDownloadUrl(
  rawUrl: string,
  allowedOrigin = DEFAULT_CDN_ORIGIN,
): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Некорректный URL загрузки Modrinth: ${rawUrl}`);
  }
  const isLocalMock = allowedOrigin !== DEFAULT_CDN_ORIGIN && parsed.hostname === '127.0.0.1';
  if (parsed.origin !== allowedOrigin || (!isLocalMock && parsed.protocol !== 'https:')) {
    throw new Error(`Недоверенный источник загрузки контента: ${parsed.origin}`);
  }
}

export function extractValidDigests(hashes?: { sha1?: string; sha512?: string }): {
  sha1?: string;
  sha512?: string;
} {
  const sha1 = typeof hashes?.sha1 === 'string' && SHA1_RE.test(hashes.sha1) ? hashes.sha1 : undefined;
  const sha512 =
    typeof hashes?.sha512 === 'string' && SHA512_RE.test(hashes.sha512) ? hashes.sha512 : undefined;
  return { sha1, sha512 };
}

export function selectBestModrinthVersion(
  versions: ModrinthApiVersion[],
  allowedOrigin = DEFAULT_CDN_ORIGIN,
): { version: ModrinthApiVersion; file: ModrinthApiFile; digests: { sha1?: string; sha512?: string } } {
  const rank = (t?: string): number => (t === 'release' ? 0 : t === 'beta' ? 1 : 2);
  const ranked = versions
    .map((v, idx) => ({ v, idx, r: rank(v.version_type) }))
    .sort((a, b) => (a.r !== b.r ? a.r - b.r : a.idx - b.idx));

  for (const { v } of ranked) {
    if (!Array.isArray(v.files) || v.files.length === 0) continue;
    const zips = v.files.filter(
      (f) => typeof f.filename === 'string' && f.filename.toLowerCase().endsWith('.zip'),
    );
    const candidate = zips.find((f) => f.primary) ?? zips[0];
    if (!candidate) continue;
    try {
      validateModrinthDownloadUrl(candidate.url, allowedOrigin);
      sanitizeZipFilename(candidate.filename);
      const digests = extractValidDigests(candidate.hashes);
      if (!digests.sha1 && !digests.sha512) {
        continue;
      }
      return { version: v, file: candidate, digests };
    } catch {
      continue;
    }
  }

  throw new Error('На Modrinth нет проверенной .zip версии с контрольной суммой для этой версии Minecraft.');
}

function contentFolderName(kind: ContentKind): 'shaderpacks' | 'resourcepacks' {
  return kind === 'shader' ? 'shaderpacks' : 'resourcepacks';
}

function assertValidKind(kind: unknown): asserts kind is ContentKind {
  if (kind !== 'shader' && kind !== 'resourcepack') {
    throw new Error(`Неподдерживаемый тип контента: ${String(kind)}`);
  }
}

export class ModrinthContentManager {
  private readonly stateDir: string;
  private readonly apiBase: string;
  private readonly allowedCdnOrigin: string;
  private readonly inFlightInstalls = new Map<
    string,
    { abort: AbortController; progress: ContentDownloadProgress; settled: Promise<void> }
  >();
  private readonly reservedFilenames = new Set<string>();
  private readonly progressListeners = new Set<(p: ContentDownloadProgress) => void>();

  constructor(private readonly opts: ModrinthContentManagerOptions) {
    this.stateDir = path.join(opts.dataDir, 'state');
    fs.mkdirSync(this.stateDir, { recursive: true });
    this.apiBase = (opts.apiBaseUrl ?? DEFAULT_API_BASE).replace(/\/+$/, '');
    this.allowedCdnOrigin = opts.allowedCdnOrigin ?? DEFAULT_CDN_ORIGIN;
  }

  onProgress(cb: (p: ContentDownloadProgress) => void): () => void {
    this.progressListeners.add(cb);
    return () => this.progressListeners.delete(cb);
  }

  private emitProgress(p: ContentDownloadProgress): void {
    for (const cb of this.progressListeners) {
      try {
        cb(p);
      } catch {
        // ignore listener error
      }
    }
  }

  /**
   * Abort any in-flight Modrinth downloads and wait for them to unwind cleanly
   * so game launch never overlaps with content file writes.
   */
  async abortAndWaitAllInstalls(): Promise<void> {
    if (this.inFlightInstalls.size === 0) return;
    const pending: Promise<void>[] = [];
    for (const entry of this.inFlightInstalls.values()) {
      entry.abort.abort();
      pending.push(entry.settled);
    }
    await Promise.allSettled(pending);
  }

  private metadataPath(instanceId: string): string {
    return path.join(this.stateDir, `modrinth-content-${instanceId}.json`);
  }

  private readMetadata(instanceId: string): StoredContentMetadata[] {
    try {
      const p = this.metadataPath(instanceId);
      if (!fs.existsSync(p)) return [];
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as Partial<StoredContentIndex>;
      return Array.isArray(parsed.items) ? parsed.items : [];
    } catch {
      return [];
    }
  }

  private writeMetadata(instanceId: string, items: StoredContentMetadata[]): void {
    const p = this.metadataPath(instanceId);
    const tmp = `${p}.tmp-${process.pid}-${crypto.randomUUID().slice(0, 6)}`;
    fs.writeFileSync(tmp, JSON.stringify({ schema: 1, items } satisfies StoredContentIndex, null, 2), 'utf8');
    renameSyncWithRetry(tmp, p);
  }

  private resolveSafeTargetFilename(
    instanceId: string,
    kind: ContentKind,
    gameDir: string,
    desiredZipFilename: string,
    canonicalProjectId: string,
    meta: StoredContentMetadata[],
  ): string {
    const folder = contentFolderName(kind);
    const canUseCandidate = (candidate: string): boolean => {
      const reserveKey = `${instanceId}:${folder}:${candidate.toLowerCase()}`;
      if (this.reservedFilenames.has(reserveKey)) return false;

      const abs = assertNoSymlinkSegments(gameDir, [folder, candidate]);
      if (!fs.existsSync(abs)) return true;

      // Existing file on disk may only be overwritten if it belongs to THIS exact Modrinth project!
      const owner = meta.find((m) => m.kind === kind && m.filename === candidate);
      return Boolean(owner && owner.projectId === canonicalProjectId);
    };

    if (canUseCandidate(desiredZipFilename)) {
      return desiredZipFilename;
    }

    const stem = desiredZipFilename.slice(0, -4);
    const idTag = canonicalProjectId.replace(/[^a-zA-Z0-9_-]/g, '');
    const tagged = sanitizeZipFilename(`${stem}-${idTag}.zip`);
    if (canUseCandidate(tagged)) {
      return tagged;
    }

    for (let i = 2; i <= 50; i++) {
      const numbered = sanitizeZipFilename(`${stem}-${idTag}-${i}.zip`);
      if (canUseCandidate(numbered)) {
        return numbered;
      }
    }
    throw new Error(`Не удалось подобрать свободное имя файла для ${desiredZipFilename}`);
  }

  async search(req: ModrinthSearchRequest): Promise<ModrinthSearchResult> {
    const limit = Math.min(Math.max(Number(req.limit) || 20, 1), 30);
    const offset = Math.max(Number(req.offset) || 0, 0);

    try {
      assertValidKind(req.kind);
      const mcVersion = this.opts.getMinecraftVersion() || '1.21.1';
      const query = (req.query ?? '').trim();
      const index: ModrinthSortIndex =
        req.index === 'downloads' || req.index === 'relevance' || req.index === 'updated'
          ? req.index
          : query
            ? 'relevance'
            : 'downloads';

      const facets: string[][] = [
        [`project_type:${req.kind}`],
        [`versions:${mcVersion}`],
      ];
      if (req.kind === 'shader') {
        facets.push(['categories:iris']);
      }

      const params = new URLSearchParams({
        facets: JSON.stringify(facets),
        limit: String(limit),
        offset: String(offset),
        index,
      });
      if (query) {
        params.set('query', query);
      }

      const res = await this.opts.net.fetchTextWithFallback(
        [`${this.apiBase}/search?${params.toString()}`],
        { expectJson: true, timeoutMs: 10_000 },
      );

      const raw = JSON.parse(res.text) as {
        hits?: Array<{
          project_id?: string;
          slug?: string;
          title?: string;
          description?: string;
          author?: string;
          icon_url?: string;
          downloads?: number;
          categories?: string[];
        }>;
        total_hits?: number;
      };

      const hits: ModrinthSearchHit[] = [];
      for (const h of raw.hits ?? []) {
        if (!h.project_id || !h.slug || !h.title) continue;
        hits.push({
          projectId: h.project_id,
          slug: h.slug,
          title: h.title,
          description: h.description ?? '',
          author: h.author ?? '',
          iconUrl:
            typeof h.icon_url === 'string' && /^https:\/\//i.test(h.icon_url)
              ? h.icon_url
              : undefined,
          downloads: typeof h.downloads === 'number' ? h.downloads : 0,
          categories: Array.isArray(h.categories)
            ? h.categories.filter((c): c is string => typeof c === 'string')
            : [],
          projectUrl: `https://modrinth.com/${req.kind}/${encodeURIComponent(h.slug)}`,
        });
      }

      return {
        ok: true,
        hits,
        totalHits: typeof raw.total_hits === 'number' ? raw.total_hits : hits.length,
        offset,
        limit,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.opts.logger.warn('content', `Ошибка поиска Modrinth (${String(req.kind)}): ${msg}`);
      return {
        ok: false,
        hits: [],
        totalHits: 0,
        offset,
        limit,
        error: msg,
      };
    }
  }

  listInstalled(): InstalledContentState {
    const instanceId = this.opts.getInstanceId();
    const gameDir = this.opts.getGameDir(instanceId);
    const metaItems = this.readMetadata(instanceId);

    const activeShader = readActiveShader(gameDir);
    const activeResourcePacks = new Set(readActiveResourcePacks(gameDir));

    const scanKind = (kind: ContentKind): InstalledContentItem[] => {
      const folder = contentFolderName(kind);
      const dir = assertNoSymlinkSegments(gameDir, [folder]);
      if (!fs.existsSync(dir)) return [];

      const result: InstalledContentItem[] = [];
      for (const entry of fs.readdirSync(dir)) {
        if (entry.startsWith('.') || entry.includes('.srz-tmp-') || entry.includes('.part-')) {
          continue;
        }
        let abs: string;
        try {
          abs = assertNoSymlinkSegments(gameDir, [folder, entry]);
        } catch {
          continue;
        }
        let st: fs.Stats;
        try {
          st = fs.lstatSync(abs);
        } catch {
          continue;
        }
        const isDir = st.isDirectory();
        if (!isDir && !entry.toLowerCase().endsWith('.zip')) {
          // Ignore sidecar config files like `PackName.zip.txt` created by Iris
          continue;
        }

        const meta = metaItems.find((m) => m.kind === kind && m.filename === entry);
        const active =
          kind === 'shader'
            ? activeShader !== null && activeShader === entry
            : activeResourcePacks.has(entry);

        result.push({
          kind,
          filename: entry,
          title: meta?.title ?? entry.replace(/\.zip$/i, ''),
          size: isDir ? 0 : st.size,
          active,
          managed: Boolean(meta),
          isDirectory: isDir || undefined,
          projectId: meta?.projectId,
          slug: meta?.slug,
          versionId: meta?.versionId,
          versionNumber: meta?.versionNumber,
          iconUrl: meta?.iconUrl,
          author: meta?.author,
          installedAt: meta?.installedAt,
        });
      }

      return result.sort((a, b) => {
        if (a.active !== b.active) return a.active ? -1 : 1;
        return a.title.localeCompare(b.title, 'ru');
      });
    };

    const activeInstalls = Array.from(this.inFlightInstalls.values())
      .map((e) => e.progress)
      .filter((p) => p.instanceId === instanceId);

    return {
      instanceId,
      shaders: scanKind('shader'),
      resourcepacks: scanKind('resourcepack'),
      hasIrisMod: this.opts.hasIrisMod(),
      minecraftVersion: this.opts.getMinecraftVersion() || '1.21.1',
      activeInstalls,
    };
  }

  private validateInstanceMatch(expectedInstanceId?: string): string {
    const currentId = this.opts.getInstanceId();
    if (expectedInstanceId && expectedInstanceId !== currentId) {
      throw new Error('Выбранный сезон изменился — обновите список перед изменением.');
    }
    return currentId;
  }

  async install(
    kind: ContentKind,
    projectId: string,
    expectedInstanceId?: string,
  ): Promise<ContentMutationResult> {
    if (this.opts.isGameLocked()) {
      return {
        ok: false,
        error: 'Запуск или игра сейчас выполняются — закройте Minecraft перед установкой.',
      };
    }

    let instanceId: string;
    try {
      assertValidKind(kind);
      instanceId = this.validateInstanceMatch(expectedInstanceId);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }

    const cleanId = (projectId ?? '').trim();
    if (!PROJECT_ID_RE.test(cleanId)) {
      return { ok: false, error: 'Некорректный идентификатор проекта Modrinth.' };
    }

    const lockKey = `${instanceId}:${kind}:${cleanId}`;
    if (this.inFlightInstalls.has(lockKey)) {
      return { ok: false, error: 'Загрузка этого файла уже выполняется.' };
    }

    const abortController = new AbortController();
    let resolveSettled!: () => void;
    const settled = new Promise<void>((r) => {
      resolveSettled = r;
    });

    const initialProgress: ContentDownloadProgress = {
      kind,
      projectId: cleanId,
      instanceId,
      status: 'downloading',
      percent: 0,
      downloaded: 0,
      total: 0,
    };
    const record = { abort: abortController, progress: initialProgress, settled };
    this.inFlightInstalls.set(lockKey, record);
    this.emitProgress(initialProgress);

    let reservedKey: string | null = null;
    try {
      const mcVersion = this.opts.getMinecraftVersion() || '1.21.1';
      const gameDir = this.opts.getGameDir(instanceId);

      // 1. Verify project type on Modrinth so a mod can NEVER be downloaded here
      const projRes = await this.opts.net.fetchTextWithFallback(
        [`${this.apiBase}/project/${encodeURIComponent(cleanId)}`],
        { expectJson: true, timeoutMs: 10_000, signal: abortController.signal },
      );
      const project = JSON.parse(projRes.text) as {
        id?: string;
        slug?: string;
        title?: string;
        project_type?: string;
        icon_url?: string;
      };
      if (project.project_type !== kind) {
        throw new Error(
          `Проект «${project.title ?? cleanId}» имеет тип ${String(project.project_type)}, а не ${kind}.`,
        );
      }

      // 2. Fetch compatible versions for exact Minecraft version (and Iris loader for shaders)
      const params = new URLSearchParams({
        game_versions: JSON.stringify([mcVersion]),
      });
      if (kind === 'shader') {
        params.set('loaders', JSON.stringify(['iris']));
      }

      const verRes = await this.opts.net.fetchTextWithFallback(
        [`${this.apiBase}/project/${encodeURIComponent(cleanId)}/version?${params.toString()}`],
        { expectJson: true, timeoutMs: 10_000, signal: abortController.signal },
      );
      const versions = JSON.parse(verRes.text) as ModrinthApiVersion[];
      if (!Array.isArray(versions) || versions.length === 0) {
        throw new Error(`Нет версии для Minecraft ${mcVersion}.`);
      }

      const { version, file, digests } = selectBestModrinthVersion(versions, this.allowedCdnOrigin);
      if (!Number.isInteger(file.size) || file.size <= 0 || file.size > MAX_CONTENT_BYTES) {
        throw new Error(`Недопустимый размер файла (${file.size} байт).`);
      }

      const desiredFilename = sanitizeZipFilename(file.filename);
      const canonicalProjectId = project.id ?? cleanId;
      const folder = contentFolderName(kind);

      const stagedPath = assertNoSymlinkSegments(gameDir, [
        folder,
        `.srz-dl-${process.pid}-${crypto.randomUUID().slice(0, 6)}.part`,
      ]);
      fs.mkdirSync(path.dirname(stagedPath), { recursive: true });

      let targetFilename = desiredFilename;
      let destPath = assertNoSymlinkSegments(gameDir, [folder, targetFilename]);
      let publishedNewFile = false;
      let prevBackupPath: string | null = null;
      const prevShaderBefore = kind === 'shader' ? readActiveShader(gameDir) : null;
      const prevRpEnabledBefore =
        kind === 'resourcepack' ? readActiveResourcePacks(gameDir) : null;

      try {
        await this.opts.net.downloadFile({
          urls: [file.url],
          destPath: stagedPath,
          expectedSize: file.size,
          expectedSha1: digests.sha1,
          expectedSha512: digests.sha512,
          allowedRedirectOrigin: this.allowedCdnOrigin,
          signal: abortController.signal,
          onProgress: (downloaded, total) => {
            const pct = total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : 0;
            record.progress = {
              kind,
              projectId: cleanId,
              instanceId,
              status: 'downloading',
              filename: desiredFilename,
              percent: pct,
              downloaded,
              total,
            };
            this.emitProgress(record.progress);
          },
        });

        // Re-check lock right before committing & migrate previous season prefs first if needed
        if (this.opts.isGameLocked() || abortController.signal.aborted) {
          throw new Error('Установка прервана: выполняется запуск или работа Minecraft.');
        }
        this.opts.ensureUserPrefsMigrated?.(instanceId);

        // Resolve filename collision against BOTH fresh metadata and live disk state atomically
        const freshMeta = this.readMetadata(instanceId);
        targetFilename = this.resolveSafeTargetFilename(
          instanceId,
          kind,
          gameDir,
          desiredFilename,
          canonicalProjectId,
          freshMeta,
        );
        reservedKey = `${instanceId}:${folder}:${targetFilename.toLowerCase()}`;
        this.reservedFilenames.add(reservedKey);
        destPath = assertNoSymlinkSegments(gameDir, [folder, targetFilename]);

        if (fs.existsSync(destPath)) {
          prevBackupPath = `${destPath}.srz-bkp-${process.pid}-${crypto.randomUUID().slice(0, 6)}`;
          renameSyncWithRetry(destPath, prevBackupPath);
        }

        renameSyncWithRetry(stagedPath, destPath);
        publishedNewFile = true;

        const nextMeta = freshMeta.filter(
          (m) =>
            !(
              m.kind === kind &&
              (m.projectId === canonicalProjectId || m.filename === targetFilename)
            ),
        );
        nextMeta.push({
          kind,
          filename: targetFilename,
          projectId: canonicalProjectId,
          slug: project.slug ?? canonicalProjectId,
          title: project.title ?? targetFilename.replace(/\.zip$/i, ''),
          versionId: version.id,
          versionNumber: version.version_number,
          iconUrl:
            typeof project.icon_url === 'string' && /^https:\/\//i.test(project.icon_url)
              ? project.icon_url
              : undefined,
          installedAt: new Date().toISOString(),
        });
        this.writeMetadata(instanceId, nextMeta);

        const previous = freshMeta.find(
          (m) => m.kind === kind && m.projectId === canonicalProjectId,
        );
        const replacedActiveShader =
          Boolean(previous && previous.filename !== targetFilename && prevShaderBefore === previous.filename);

        if (kind === 'shader') {
          if (replacedActiveShader || prevShaderBefore === null) {
            setActiveShader(gameDir, targetFilename);
          }
        } else {
          setResourcePackEnabled(gameDir, targetFilename, true);
        }

        // Only remove previous version/backup AFTER metadata + config commit succeeded
        if (prevBackupPath && fs.existsSync(prevBackupPath)) {
          fs.rmSync(prevBackupPath, { recursive: true, force: true });
          prevBackupPath = null;
        }
        if (previous && previous.filename !== targetFilename) {
          try {
            const oldEntry = sanitizeExistingContentEntry(previous.filename);
            if (kind === 'resourcepack') {
              setResourcePackEnabled(gameDir, oldEntry, false);
            }
            const oldAbs = assertNoSymlinkSegments(gameDir, [folder, oldEntry]);
            if (fs.existsSync(oldAbs)) {
              fs.rmSync(oldAbs, { recursive: true, force: true });
            }
          } catch {
            // non-fatal cleanup error
          }
        }
      } catch (err) {
        // Roll back published file & config if metadata/config commit failed after rename
        if (publishedNewFile) {
          try {
            if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
            if (prevBackupPath && fs.existsSync(prevBackupPath)) {
              renameSyncWithRetry(prevBackupPath, destPath);
            }
            if (kind === 'shader' && readActiveShader(gameDir) !== prevShaderBefore) {
              setActiveShader(gameDir, prevShaderBefore);
            } else if (kind === 'resourcepack' && prevRpEnabledBefore && !prevRpEnabledBefore.includes(targetFilename)) {
              setResourcePackEnabled(gameDir, targetFilename, false);
            }
          } catch {
            // ignore rollback cleanup failure
          }
        }
        try {
          if (fs.existsSync(stagedPath)) fs.unlinkSync(stagedPath);
        } catch {
          // ignore cleanup error
        }
        throw err;
      }

      // Surface missing required Modrinth dependencies cleanly (e.g. EMF/ETF for Fresh Animations)
      let warning: string | undefined;
      const missingDeps = (version.dependencies ?? []).filter(
        (d) =>
          d.dependency_type === 'required' &&
          d.project_id &&
          !this.readMetadata(instanceId).some((m) => m.projectId === d.project_id),
      );
      if (missingDeps.length > 0) {
        warning =
          'У этого пака есть обязательные зависимости на Modrinth — часть моделей или эффектов может требовать отдельной поддержки в сборке.';
      }

      this.opts.logger.info('content', `Установлен ${kind} ${targetFilename} (${project.title ?? cleanId})`);

      // Remove from active map before emitting final `done` so `listInstalled()` reflects settled state
      if (reservedKey) {
        this.reservedFilenames.delete(reservedKey);
        reservedKey = null;
      }
      this.inFlightInstalls.delete(lockKey);
      this.emitProgress({
        kind,
        projectId: cleanId,
        instanceId,
        status: 'done',
        filename: targetFilename,
        percent: 100,
        downloaded: file.size,
        total: file.size,
      });

      return {
        ok: true,
        warning,
        installedFilename: targetFilename,
        installed: this.listInstalled(),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.opts.logger.warn('content', `Не удалось установить ${kind} ${cleanId}: ${msg}`);
      if (reservedKey) {
        this.reservedFilenames.delete(reservedKey);
        reservedKey = null;
      }
      this.inFlightInstalls.delete(lockKey);
      this.emitProgress({
        kind,
        projectId: cleanId,
        instanceId,
        status: 'error',
        percent: 0,
        downloaded: 0,
        total: 0,
        error: msg,
      });
      return { ok: false, error: msg };
    } finally {
      if (reservedKey) this.reservedFilenames.delete(reservedKey);
      this.inFlightInstalls.delete(lockKey);
      resolveSettled();
    }
  }

  async remove(
    kind: ContentKind,
    filename: string,
    expectedInstanceId?: string,
  ): Promise<ContentMutationResult> {
    if (this.opts.isGameLocked()) {
      return { ok: false, error: 'Закройте Minecraft перед удалением шейдеров или текстур-паков.' };
    }

    try {
      assertValidKind(kind);
      const instanceId = this.validateInstanceMatch(expectedInstanceId);
      const safeName = sanitizeExistingContentEntry(filename);
      const gameDir = this.opts.getGameDir(instanceId);
      const folder = contentFolderName(kind);
      const targetAbs = assertNoSymlinkSegments(gameDir, [folder, safeName]);

      // Protect unpacked/unmanaged user directories & manual files from destructive deletion
      const currentMeta = this.readMetadata(instanceId);
      const managedEntry = currentMeta.find((m) => m.kind === kind && m.filename === safeName);
      if (!managedEntry) {
        return {
          ok: false,
          error: 'Этот файл или папка добавлены вручную — удаление через лаунчер отключено для сохранности ваших данных.',
        };
      }
      if (fs.existsSync(targetAbs) && fs.lstatSync(targetAbs).isDirectory()) {
        return {
          ok: false,
          error: 'Удаление папок через лаунчер отключено для сохранности данных.',
        };
      }

      this.opts.ensureUserPrefsMigrated?.(instanceId);

      // Delete file BEFORE mutating iris.properties/options.txt so Windows locks never leave config desynced
      if (fs.existsSync(targetAbs)) {
        unlinkSyncWithRetry(targetAbs);
      }

      if (kind === 'shader') {
        if (readActiveShader(gameDir) === safeName) {
          setActiveShader(gameDir, null);
        }
      } else {
        setResourcePackEnabled(gameDir, safeName, false);
      }

      const nextMeta = currentMeta.filter(
        (m) => !(m.kind === kind && m.filename === safeName),
      );
      this.writeMetadata(instanceId, nextMeta);

      this.opts.logger.info('content', `Удалён ${kind}: ${safeName}`);
      return { ok: true, installed: this.listInstalled() };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: msg };
    }
  }

  async setShader(
    filename: string | null,
    expectedInstanceId?: string,
  ): Promise<ContentMutationResult> {
    if (this.opts.isGameLocked()) {
      return { ok: false, error: 'Закройте Minecraft перед сменой шейдеров.' };
    }

    try {
      const instanceId = this.validateInstanceMatch(expectedInstanceId);
      const gameDir = this.opts.getGameDir(instanceId);
      this.opts.ensureUserPrefsMigrated?.(instanceId);
      if (filename !== null) {
        const safeName = sanitizeExistingContentEntry(filename);
        const targetAbs = assertNoSymlinkSegments(gameDir, ['shaderpacks', safeName]);
        if (!fs.existsSync(targetAbs)) {
          return { ok: false, error: `Шейдер не найден: ${safeName}` };
        }
        setActiveShader(gameDir, safeName);
      } else {
        setActiveShader(gameDir, null);
      }
      return { ok: true, installed: this.listInstalled() };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async toggleResourcePack(
    filename: string,
    enabled: boolean,
    expectedInstanceId?: string,
  ): Promise<ContentMutationResult> {
    if (this.opts.isGameLocked()) {
      return { ok: false, error: 'Закройте Minecraft перед изменением списка текстур-паков.' };
    }

    try {
      const instanceId = this.validateInstanceMatch(expectedInstanceId);
      const gameDir = this.opts.getGameDir(instanceId);
      this.opts.ensureUserPrefsMigrated?.(instanceId);
      const safeName = sanitizeExistingContentEntry(filename);
      if (enabled) {
        const targetAbs = assertNoSymlinkSegments(gameDir, ['resourcepacks', safeName]);
        if (!fs.existsSync(targetAbs)) {
          return { ok: false, error: `Текстур-пак не найден: ${safeName}` };
        }
      }
      setResourcePackEnabled(gameDir, safeName, Boolean(enabled));
      return { ok: true, installed: this.listInstalled() };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
