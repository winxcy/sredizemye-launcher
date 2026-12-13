import fs from 'fs';
import path from 'path';
import semver from 'semver';
import type {
  ChannelPointer,
  ChannelProfileRef,
  EngineLock,
  PackManifest,
  PackUpdateDiff,
} from '../../shared/types';
import { BUILTIN_USER_PRESERVED } from '../../shared/constants';
import { canonicalJson, sha256Buffer, verifyEd25519 } from '../../shared/crypto';
import { renameSyncWithRetry, type MirrorNetworkClient } from './mirror-net';
import type { LauncherLogger } from '../logger';

const WINDOWS_RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export class ManifestSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManifestSecurityError';
  }
}

export class LauncherUpdateRequiredError extends ManifestSecurityError {
  constructor(
    message: string,
    readonly requiredVersion: string,
    readonly currentVersion: string,
  ) {
    super(message);
    this.name = 'LauncherUpdateRequiredError';
  }
}

/**
 * Case-insensitive POSIX glob matcher supporting `*` and `**` (safe for Windows & macOS filesystems).
 */
export function matchGlob(relPosixPath: string, pattern: string): boolean {
  const normPath = relPosixPath.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  const normPat = pattern.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();

  if (normPat.endsWith('/**')) {
    const prefix = normPat.slice(0, -3);
    return normPath === prefix || normPath.startsWith(prefix + '/');
  }
  const escaped = normPat
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '::DOUBLE_STAR::')
    .replace(/\*/g, '[^/]*')
    .replace(/::DOUBLE_STAR::/g, '.*');
  return new RegExp(`^${escaped}$`, 'i').test(normPath);
}

export function isUserPreservedPath(relPosixPath: string, manifestPreserved: string[] = []): boolean {
  const all = [...BUILTIN_USER_PRESERVED, ...manifestPreserved];
  return all.some((pat) => matchGlob(relPosixPath, pat));
}

export function validateSafeRelativePath(relPath: string): void {
  if (!relPath || typeof relPath !== 'string') {
    throw new ManifestSecurityError('Пустой путь файла в манифесте');
  }
  if (relPath.includes('\\') || relPath.startsWith('/') || /^[a-zA-Z]:/.test(relPath)) {
    throw new ManifestSecurityError(`Недопустимый абсолютный/Windows-путь в манифесте: ${relPath}`);
  }
  if (relPath.includes('\0')) {
    throw new ManifestSecurityError(`Недопустимый NUL-байт в пути: ${relPath}`);
  }
  const segments = relPath.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new ManifestSecurityError(`Обнаружен path traversal в манифесте: ${relPath}`);
    }
    if (WINDOWS_RESERVED_NAMES.test(seg)) {
      throw new ManifestSecurityError(`Зарезервированное имя файла Windows в манифесте: ${relPath}`);
    }
  }
}

export function validateEngineLock(lock: EngineLock): void {
  if (!lock || lock.schema !== 1 || !lock.minecraft || !lock.loader?.type) {
    throw new ManifestSecurityError('Некорректный формат engine-lock.json');
  }
  if (!lock.authlibInjector || typeof lock.authlibInjector.filename !== 'string') {
    throw new ManifestSecurityError('engine-lock.json не содержит authlibInjector');
  }
  validateSafeRelativePath(lock.authlibInjector.filename);
  if (lock.authlibInjector.filename.includes('/')) {
    throw new ManifestSecurityError(`Недопустимое имя файла authlibInjector: ${lock.authlibInjector.filename}`);
  }
  if (!/^[a-f0-9]{64}$/i.test(lock.authlibInjector.sha256 ?? '')) {
    throw new ManifestSecurityError('Некорректный SHA-256 authlibInjector в engine-lock.json');
  }
  if (lock.javaRuntimes && typeof lock.javaRuntimes === 'object') {
    for (const [key, spec] of Object.entries(lock.javaRuntimes)) {
      if (!spec || !/^[a-f0-9]{64}$/i.test(spec.sha256 ?? '') || !Array.isArray(spec.urls) || spec.urls.length === 0) {
        throw new ManifestSecurityError(`Некорректная запись javaRuntimes[${key}] в engine-lock.json`);
      }
      for (const u of spec.urls) {
        if (typeof u !== 'string' || !/^https?:\/\//i.test(u)) {
          throw new ManifestSecurityError(`Некорректный URL в javaRuntimes[${key}]: ${String(u)}`);
        }
      }
    }
  }
}

export function validatePackManifest(manifest: PackManifest, currentLauncherVersion: string): void {
  if (manifest.schema !== 1) {
    throw new ManifestSecurityError(`Неподдерживаемая версия схемы манифеста: ${manifest.schema}`);
  }
  if (!manifest.packId || !manifest.profileId || !manifest.instanceId) {
    throw new ManifestSecurityError('Манифест не содержит packId/profileId/instanceId');
  }
  validateSafeRelativePath(manifest.instanceId);
  if (manifest.instanceId.includes('/')) {
    throw new ManifestSecurityError(`instanceId не может содержать подкаталоги: ${manifest.instanceId}`);
  }
  if (manifest.copyUserPrefsFrom) {
    validateSafeRelativePath(manifest.copyUserPrefsFrom);
    if (manifest.copyUserPrefsFrom.includes('/')) {
      throw new ManifestSecurityError(`copyUserPrefsFrom не может содержать подкаталоги: ${manifest.copyUserPrefsFrom}`);
    }
  }
  if (manifest.minLauncher && semver.valid(manifest.minLauncher) && semver.valid(currentLauncherVersion)) {
    if (semver.lt(currentLauncherVersion, manifest.minLauncher)) {
      throw new LauncherUpdateRequiredError(
        `Для сборки v${manifest.version} требуется лаунчер версии ${manifest.minLauncher}+ (у вас ${currentLauncherVersion}). Обновите лаунчер.`,
        manifest.minLauncher,
        currentLauncherVersion,
      );
    }
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new ManifestSecurityError('Манифест сборки не содержит файлов');
  }

  const seenCasefold = new Set<string>();
  for (const f of manifest.files) {
    validateSafeRelativePath(f.path);
    const key = f.path.toLowerCase();
    if (seenCasefold.has(key)) {
      throw new ManifestSecurityError(`Дублирующийся путь в манифесте (без учёта регистра): ${f.path}`);
    }
    seenCasefold.add(key);

    if (f.policy !== 'managed' && f.policy !== 'seed-once') {
      throw new ManifestSecurityError(`Неизвестная политика файла ${f.path}: ${String(f.policy)}`);
    }
    if (!/^[a-f0-9]{64}$/i.test(f.sha256)) {
      throw new ManifestSecurityError(`Некорректный SHA-256 для ${f.path}`);
    }
    if (!Number.isInteger(f.size) || f.size < 0) {
      throw new ManifestSecurityError(`Некорректный размер файла для ${f.path}`);
    }
    if (!Array.isArray(f.urls) || f.urls.length === 0) {
      throw new ManifestSecurityError(`Нет URL для файла ${f.path}`);
    }
    for (const u of f.urls) {
      if (!/^https?:\/\//i.test(u)) {
        throw new ManifestSecurityError(`Некорректный URL для ${f.path}: ${u}`);
      }
    }
    if (isUserPreservedPath(f.path, manifest.userPreserved)) {
      throw new ManifestSecurityError(`Манифест пытается перезаписать защищённый пользовательский путь: ${f.path}`);
    }
  }
}

export function computePackDiff(
  installed: PackManifest | null,
  latest: PackManifest,
  offlineCached: boolean,
): PackUpdateDiff {
  if (!installed) {
    return {
      available: true,
      offlineCached,
      currentSequence: 0,
      latestSequence: latest.sequence,
      currentVersion: 'Не установлена',
      latestVersion: latest.version,
      addedMods: latest.files.filter((f) => f.path.startsWith('mods/')).map((f) => path.basename(f.path)),
      removedMods: [],
      updatedMods: [],
      loaderChanged: true,
      minecraftChanged: true,
      announcement: latest.announcement,
    };
  }

  const prevMods = new Map(
    installed.files.filter((f) => f.path.startsWith('mods/')).map((f) => [f.path, f.sha256]),
  );
  const nextMods = new Map(
    latest.files.filter((f) => f.path.startsWith('mods/')).map((f) => [f.path, f.sha256]),
  );

  const addedMods: string[] = [];
  const removedMods: string[] = [];
  const updatedMods: string[] = [];

  for (const [p, sha] of nextMods) {
    if (!prevMods.has(p)) {
      addedMods.push(path.basename(p));
    } else if (prevMods.get(p) !== sha) {
      updatedMods.push(path.basename(p));
    }
  }
  for (const p of prevMods.keys()) {
    if (!nextMods.has(p)) {
      removedMods.push(path.basename(p));
    }
  }

  const minecraftChanged = installed.minecraft !== latest.minecraft;
  const loaderChanged =
    installed.loader.type !== latest.loader.type || installed.loader.version !== latest.loader.version;

  const filesChanged =
    installed.files.length !== latest.files.length ||
    installed.files.some((f, idx) => {
      const n = latest.files[idx];
      return !n || n.path !== f.path || n.sha256 !== f.sha256 || n.policy !== f.policy;
    });

  const available =
    latest.sequence > installed.sequence || minecraftChanged || loaderChanged || filesChanged;

  return {
    available,
    offlineCached,
    currentSequence: installed.sequence,
    latestSequence: latest.sequence,
    currentVersion: installed.version,
    latestVersion: latest.version,
    addedMods,
    removedMods,
    updatedMods,
    loaderChanged,
    minecraftChanged,
    announcement: latest.announcement,
  };
}

export interface FetchedPackBundle {
  channel: ChannelPointer;
  profileRef: ChannelProfileRef;
  manifest: PackManifest;
  engineLock: EngineLock;
  fromCache: boolean;
  sourceLabel: string;
}

interface SequenceRecord {
  sequence: number;
  channelDigest: string;
  updatedAt: string;
}

// A leftover dev build must not shadow the configured remote feed. The regular
// signature and rollback checks still apply when the local server is selected.
export function canUseLocalDevPack(projectDir: string, stateDir: string): boolean {
  try {
    const channelPath = path.join(projectDir, 'dist-pack', 'channels', 'stable.json');
    const channel = JSON.parse(fs.readFileSync(channelPath, 'utf8')) as ChannelPointer;
    if (!Number.isSafeInteger(channel.sequence) || channel.sequence < 1) return false;
    for (const file of [path.join(projectDir, 'pack', 'sequence.json'), path.join(stateDir, 'max-sequence.json')]) {
      if (!fs.existsSync(file)) continue;
      const seen = JSON.parse(fs.readFileSync(file, 'utf8')) as SequenceRecord;
      if (channel.sequence < seen.sequence) return false;
      if (channel.sequence === seen.sequence && seen.channelDigest &&
          sha256Buffer(canonicalJson(channel)) !== seen.channelDigest) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export class ManifestService {
  private channelCachePath: string;
  private channelSigCachePath: string;
  private maxSeqPath: string;
  private manifestsCacheDir: string;
  private locksCacheDir: string;
  private lastChannelEtag?: string;

  constructor(
    stateDir: string,
    private net: MirrorNetworkClient,
    private logger: LauncherLogger,
    private packPublicKeyPem: string | null,
    private appVersion: string,
    private requireSignature = false,
  ) {
    this.channelCachePath = path.join(stateDir, 'channel-stable.cache.json');
    this.channelSigCachePath = path.join(stateDir, 'channel-stable.cache.json.sig');
    this.maxSeqPath = path.join(stateDir, 'max-sequence.json');
    this.manifestsCacheDir = path.join(stateDir, 'manifests');
    this.locksCacheDir = path.join(stateDir, 'locks');
    fs.mkdirSync(this.manifestsCacheDir, { recursive: true });
    fs.mkdirSync(this.locksCacheDir, { recursive: true });
  }

  private assertSigningReady(): void {
    if (this.requireSignature && !this.packPublicKeyPem) {
      throw new ManifestSecurityError(
        'Отсутствует встроенный публичный ключ Ed25519 для проверки сборок (fail-closed).',
      );
    }
  }

  private verifyChannelSignature(parsed: ChannelPointer, rawText: string, sigText: string | null): void {
    this.assertSigningReady();
    if (!this.packPublicKeyPem) return;
    if (!sigText) {
      throw new ManifestSecurityError('Отсутствует Ed25519-подпись channels/stable.json! Обновление отклонено.');
    }
    const canonical = canonicalJson(parsed);
    const sigOk =
      verifyEd25519(canonical, sigText, this.packPublicKeyPem) ||
      verifyEd25519(rawText, sigText, this.packPublicKeyPem);
    if (!sigOk) {
      throw new ManifestSecurityError('Недействительная Ed25519-подпись channels/stable.json! Обновление отклонено.');
    }
  }

  private readMaxSequence(): SequenceRecord {
    try {
      if (fs.existsSync(this.maxSeqPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.maxSeqPath, 'utf8')) as Partial<SequenceRecord>;
        if (typeof parsed.sequence === 'number') {
          return {
            sequence: parsed.sequence,
            channelDigest: parsed.channelDigest ?? '',
            updatedAt: parsed.updatedAt ?? '',
          };
        }
      }
    } catch {
      // ignore
    }
    return { sequence: 0, channelDigest: '', updatedAt: '' };
  }

  private assertCurrentSequence(sequence: number, digest: string): void {
    const known = this.readMaxSequence();
    if (sequence < known.sequence) {
      throw new ManifestSecurityError(
        `Откат канала отклонён (получен sequence ${sequence} < известного ${known.sequence})`,
      );
    }
    if (sequence === known.sequence && known.channelDigest && digest !== known.channelDigest) {
      throw new ManifestSecurityError(`Подмена канала при совпадающем sequence=${sequence} отклонена (разные хеши).`);
    }
  }

  private writeMaxSequence(seq: number, channelDigest: string): void {
    const tmp = `${this.maxSeqPath}.tmp-${process.pid}`;
    fs.writeFileSync(
      tmp,
      JSON.stringify({ sequence: seq, channelDigest, updatedAt: new Date().toISOString() }),
      'utf8',
    );
    renameSyncWithRetry(tmp, this.maxSeqPath);
  }

  /**
   * Read and cryptographically re-verify the cached channel envelope on every read.
   */
  getCachedChannel(): ChannelPointer | null {
    try {
      this.assertSigningReady();
      if (!fs.existsSync(this.channelCachePath)) return null;
      const raw = fs.readFileSync(this.channelCachePath, 'utf8');
      const parsed = JSON.parse(raw) as ChannelPointer;
      if (parsed.schema !== 1 || !Array.isArray(parsed.profiles) || parsed.profiles.length === 0) {
        return null;
      }
      const sig = fs.existsSync(this.channelSigCachePath)
        ? fs.readFileSync(this.channelSigCachePath, 'utf8')
        : null;
      this.verifyChannelSignature(parsed, raw, sig);

      this.assertCurrentSequence(parsed.sequence, sha256Buffer(canonicalJson(parsed)));
      return parsed;
    } catch {
      return null;
    }
  }

  getCachedManifest(sha256: string): PackManifest | null {
    try {
      const p = path.join(this.manifestsCacheDir, `${sha256}.json`);
      if (fs.existsSync(p)) {
        const raw = fs.readFileSync(p, 'utf8');
        if (sha256Buffer(raw) === sha256.toLowerCase()) {
          return JSON.parse(raw) as PackManifest;
        }
      }
    } catch {
      // ignore
    }
    return null;
  }

  getCachedEngineLock(sha256: string): EngineLock | null {
    try {
      const p = path.join(this.locksCacheDir, `${sha256}.json`);
      if (fs.existsSync(p)) {
        const raw = fs.readFileSync(p, 'utf8');
        if (sha256Buffer(raw) === sha256.toLowerCase()) {
          return JSON.parse(raw) as EngineLock;
        }
      }
    } catch {
      // ignore
    }
    return null;
  }

  /**
   * Fetch and cryptographically verify `channels/stable.json`, the chosen profile's
   * immutable `manifests/<sha256>.json`, and its `locks/<sha256>.json`.
   * Only promotes the cached channel pointer AFTER the manifest & engineLock are verified,
   * so a broken deployment never strands a previously working offline installation!
   */
  async fetchPackBundle(
    feedBaseUrls: string[],
    selectedProfileId?: string,
    opts?: { signal?: AbortSignal; allowCacheFallback?: boolean },
  ): Promise<FetchedPackBundle> {
    this.assertSigningReady();
    const allowCache = opts?.allowCacheFallback ?? true;
    const bases = feedBaseUrls
      .map((u) => u.trim().replace(/\/+$/, ''))
      .filter((u) => /^https?:\/\//i.test(u));

    let remoteError: string | null = null;

    if (bases.length > 0) {
      try {
        const channelUrls = bases.map((b) => `${b}/channels/stable.json`);
        const res = await this.net.fetchTextWithFallback(channelUrls, {
          expectJson: true,
          etag: this.lastChannelEtag,
          signal: opts?.signal,
        });

        let candidateChannel: ChannelPointer | null = null;
        let candidateRaw: string | null = null;
        let candidateSig: string | null = null;
        let effectiveEtag = res.etag;
        let effectiveSourceLabel = res.sourceLabel;

        if (res.notModified) {
          candidateChannel = this.getCachedChannel();
          if (!candidateChannel) {
            // Re-fetch cleanly without ETag if local cache was missing or tampered
            this.lastChannelEtag = undefined;
            const freshRes = await this.net.fetchTextWithFallback(channelUrls, {
              expectJson: true,
              signal: opts?.signal,
            });
            candidateRaw = freshRes.text;
            candidateChannel = JSON.parse(freshRes.text) as ChannelPointer;
            if (this.packPublicKeyPem) {
              const sigRes = await this.net.fetchTextWithFallback([`${freshRes.sourceUrl}.sig`], {
                expectJson: false,
                signal: opts?.signal,
              });
              candidateSig = sigRes.text;
            }
            effectiveEtag = freshRes.etag;
            effectiveSourceLabel = freshRes.sourceLabel;
          }
        } else {
          candidateRaw = res.text;
          candidateChannel = JSON.parse(res.text) as ChannelPointer;
          if (this.packPublicKeyPem) {
            const sigRes = await this.net.fetchTextWithFallback([`${res.sourceUrl}.sig`], {
              expectJson: false,
              signal: opts?.signal,
            });
            candidateSig = sigRes.text;
          }
        }

        if (!candidateChannel || candidateChannel.schema !== 1 || !candidateChannel.profiles?.length) {
          throw new Error('Некорректный формат channels/stable.json');
        }

        const candidateDigest = sha256Buffer(canonicalJson(candidateChannel));
        if (candidateRaw !== null) {
          this.verifyChannelSignature(candidateChannel, candidateRaw, candidateSig);
          this.assertCurrentSequence(candidateChannel.sequence, candidateDigest);
        }

        if (
          candidateChannel.minLauncher &&
          semver.valid(candidateChannel.minLauncher) &&
          semver.valid(this.appVersion) &&
          semver.lt(this.appVersion, candidateChannel.minLauncher)
        ) {
          throw new LauncherUpdateRequiredError(
            `Для канала обновлений требуется лаунчер версии ${candidateChannel.minLauncher}+ (у вас ${this.appVersion}). Обновите лаунчер.`,
            candidateChannel.minLauncher,
            this.appVersion,
          );
        }

        const profileRef =
          candidateChannel.profiles.find((p) => p.profileId === selectedProfileId) ??
          candidateChannel.profiles.find((p) => p.profileId === candidateChannel.activeProfileId) ??
          candidateChannel.profiles[0];

        // Resolve manifest & engineLock BEFORE committing new channel pointer to disk!
        const { manifest, engineLock } = await this.resolveManifestAndLock(profileRef, opts?.signal);

        // A concurrent launch or background poll may have advanced the channel
        // while we were awaiting the manifest. Recheck immediately before commit.
        opts?.signal?.throwIfAborted();
        this.assertCurrentSequence(candidateChannel.sequence, candidateDigest);
        if (candidateRaw !== null) {
          if (candidateSig !== null) {
            const sigTmp = `${this.channelSigCachePath}.tmp-${process.pid}`;
            fs.writeFileSync(sigTmp, candidateSig, 'utf8');
            renameSyncWithRetry(sigTmp, this.channelSigCachePath);
          }
          const chTmp = `${this.channelCachePath}.tmp-${process.pid}`;
          fs.writeFileSync(chTmp, candidateRaw, 'utf8');
          renameSyncWithRetry(chTmp, this.channelCachePath);
          this.writeMaxSequence(candidateChannel.sequence, candidateDigest);
          this.lastChannelEtag = effectiveEtag;
        }

        return {
          channel: candidateChannel,
          profileRef,
          manifest,
          engineLock,
          fromCache: false,
          sourceLabel: effectiveSourceLabel,
        };
      } catch (err) {
        if (opts?.signal?.aborted) {
          throw err;
        }
        // Never swallow signature forgery, rollback, equivocation, minLauncher, or integrity/validation errors!
        if (err instanceof ManifestSecurityError) {
          throw err;
        }
        const msg = err instanceof Error ? err.message : String(err);
        remoteError = msg;
        this.logger.warn('manifest', `Удалённый канал недоступен (${msg}) — пробуем проверенный локальный кэш.`);
      }
    }

    if (!allowCache) {
      throw new Error(remoteError || 'Канал обновлений недоступен');
    }

    const cachedChannel = this.getCachedChannel();
    if (!cachedChannel) {
      throw new Error(
        `Канал обновлений недоступен (${remoteError ?? 'нет сети'}), и проверенный локальный кэш пуст.`,
      );
    }

    const profileRef =
      cachedChannel.profiles.find((p) => p.profileId === selectedProfileId) ??
      cachedChannel.profiles.find((p) => p.profileId === cachedChannel.activeProfileId) ??
      cachedChannel.profiles[0];

    const manifest = this.getCachedManifest(profileRef.manifestSha256);
    if (!manifest) {
      throw new Error('Локальный кэш manifest.json отсутствует для выбранного профиля.');
    }
    validatePackManifest(manifest, this.appVersion);

    const engineLock = this.getCachedEngineLock(manifest.engineLockSha256);
    if (!engineLock) {
      throw new Error('Локальный кэш engine-lock.json отсутствует для выбранного профиля.');
    }
    validateEngineLock(engineLock);

    return {
      channel: cachedChannel,
      profileRef,
      manifest,
      engineLock,
      fromCache: true,
      sourceLabel: 'Кэш',
    };
  }

  private async resolveManifestAndLock(
    profileRef: ChannelProfileRef,
    signal?: AbortSignal,
  ): Promise<{ manifest: PackManifest; engineLock: EngineLock }> {
    let manifest = this.getCachedManifest(profileRef.manifestSha256);
    if (!manifest) {
      const mRes = await this.net.fetchTextWithFallback(profileRef.manifestUrls, {
        expectJson: true,
        signal,
      });
      const actualHash = sha256Buffer(mRes.text);
      if (actualHash !== profileRef.manifestSha256.toLowerCase()) {
        throw new ManifestSecurityError(
          `Хеш manifest.json не совпадает (${actualHash.slice(0, 12)} != ${profileRef.manifestSha256.slice(0, 12)})`,
        );
      }
      manifest = JSON.parse(mRes.text) as PackManifest;
      validatePackManifest(manifest, this.appVersion);
      const dest = path.join(this.manifestsCacheDir, `${profileRef.manifestSha256.toLowerCase()}.json`);
      const tmp = `${dest}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, mRes.text, 'utf8');
      renameSyncWithRetry(tmp, dest);
    } else {
      validatePackManifest(manifest, this.appVersion);
    }

    let engineLock = this.getCachedEngineLock(manifest.engineLockSha256);
    if (!engineLock) {
      const lRes = await this.net.fetchTextWithFallback(manifest.engineLockUrls, {
        expectJson: true,
        signal,
      });
      const actualHash = sha256Buffer(lRes.text);
      if (actualHash !== manifest.engineLockSha256.toLowerCase()) {
        throw new ManifestSecurityError('Хеш engine-lock.json не совпадает');
      }
      engineLock = JSON.parse(lRes.text) as EngineLock;
      validateEngineLock(engineLock);
      const dest = path.join(this.locksCacheDir, `${manifest.engineLockSha256.toLowerCase()}.json`);
      const tmp = `${dest}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, lRes.text, 'utf8');
      renameSyncWithRetry(tmp, dest);
    } else {
      validateEngineLock(engineLock);
    }

    return { manifest, engineLock };
  }
}
