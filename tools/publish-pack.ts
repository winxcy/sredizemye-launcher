import fs from 'fs';
import { reviewMods } from '../src/shared/mod-compatibility';
import path from 'path';
import yaml from 'js-yaml';
import type {
  AuthMode,
  ChannelPointer,
  ChannelProfileRef,
  EngineLock,
  JavaArtifactSpec,
  LoaderSpec,
  PackFileEntry,
  PackManifest,
  ServerEndpoint,
} from '../src/shared/types';
import { AUTHLIB_INJECTOR_DEFAULT, BUILTIN_USER_PRESERVED, MIRRORS } from '../src/shared/constants';
import { canonicalJson, sha1Buffer, sha256Buffer, signEd25519, verifyEd25519 } from '../src/shared/crypto';
import { resolveAdoptiumRuntimeSpec } from '../src/main/runtime/java-manager';
import { validatePackManifest } from '../src/main/sync/manifest';
import semver from 'semver';

interface PackYamlProfile {
  profileId: string;
  displayName: string;
  subtitle?: string;
  announcement?: string;
  changelog?: string[];
  backgroundUrl?: string;
  backgroundVideoUrl?: string;
  wordmarkUrl?: string;
  instanceId: string;
  copyUserPrefsFrom?: string | null;
  version: string;
  minecraft: string;
  loader: LoaderSpec;
  javaMajor: number;
  recommendedRamMb: number;
  authMode: AuthMode;
  server: ServerEndpoint;
  modsSource: string;
  managedDir?: string;
  seedOnceDir?: string;
}

interface PackYamlConfig {
  packId: string;
  channel: string;
  minLauncher: string;
  feedBaseUrls: string[];
  launcherManifestUrls?: string[];
  activeProfileId: string;
  profiles: PackYamlProfile[];
}

interface ModsLockFile {
  generatedAt: string;
  profiles: Record<string, PackFileEntry[]>;
}

const TEMPLATABLE_EXTS = new Set(['.txt', '.toml', '.json', '.cfg', '.properties']);

function parseCliOption(flag: string): string | undefined {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag && args[i + 1]) {
      return args[i + 1];
    }
    if (args[i].startsWith(`${flag}=`)) {
      return args[i].slice(flag.length + 1);
    }
  }
  return undefined;
}

function renderProfileTemplate(relPosix: string, rawData: Buffer, prof: PackYamlProfile): Buffer {
  const ext = path.extname(relPosix).toLowerCase();
  if (!TEMPLATABLE_EXTS.has(ext)) return rawData;
  const text = rawData.toString('utf8');
  if (!text.includes('{{SERVER_')) return rawData;
  const serverAddress = `${prof.server.host}:${prof.server.port}`;
  const replaced = text
    .replace(/\{\{SERVER_ADDRESS\}\}/g, serverAddress)
    .replace(/\{\{SERVER_HOST\}\}/g, prof.server.host)
    .replace(/\{\{SERVER_PORT\}\}/g, String(prof.server.port))
    .replace(/\{\{SERVER_NAME\}\}/g, prof.server.name);
  return Buffer.from(replaced, 'utf8');
}

async function resolveModsFromDirectory(
  modsDir: string,
  existingEntries: PackFileEntry[] = [],
  dryRunLock = false,
): Promise<PackFileEntry[]> {
  const jars = fs
    .readdirSync(modsDir)
    .filter((f) => f.toLowerCase().endsWith('.jar'))
    .sort();
  if (jars.length === 0) {
    throw new Error(`В папке ${modsDir} нет .jar файлов`);
  }

  const existingBySha256 = new Map<string, PackFileEntry>();
  for (const ent of existingEntries) {
    if (ent.sha256 && Array.isArray(ent.urls) && ent.urls.length > 0) {
      existingBySha256.set(ent.sha256.toLowerCase(), ent);
    }
  }

  const localMeta: Array<{ file: string; size: number; sha1: string; sha256: string }> = [];
  for (const file of jars) {
    const abs = path.join(modsDir, file);
    if (fs.lstatSync(abs).isSymbolicLink()) {
      throw new Error(`Символическая ссылка в папке модов запрещена: ${file}`);
    }
    const buf = fs.readFileSync(abs);
    localMeta.push({
      file,
      size: buf.length,
      sha1: sha1Buffer(buf),
      sha256: sha256Buffer(buf),
    });
  }

  // For a dry run, re-hash every JAR locally. An unchanged set needs no Modrinth request.
  // Real releases still check the API, as do dry runs containing new or changed files.
  if (dryRunLock && localMeta.every((m) => {
    const pinned = existingBySha256.get(m.sha256);
    return pinned?.path === `mods/${m.file}` && pinned.policy === 'managed' &&
      pinned.sha1 === m.sha1 && pinned.size === m.size && pinned.urls.every((u) => /^https:\/\//i.test(u));
  })) {
    console.log(`  ✓ Совпадений с mods-lock.json по SHA-256, SHA-1 и размеру — ${localMeta.length}`);
    return localMeta.map((m) => existingBySha256.get(m.sha256)!);
  }

  const resp = await fetch('https://api.modrinth.com/v2/version_files', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'SredizemyeLauncherPublisher/1.0',
    },
    body: JSON.stringify({
      hashes: localMeta.map((m) => m.sha1),
      algorithm: 'sha1',
    }),
    signal: AbortSignal.timeout(25_000),
  });

  if (!resp.ok) {
    throw new Error(`Modrinth bulk API вернул HTTP ${resp.status}`);
  }

  const modrinthMap = (await resp.json()) as Record<
    string,
    { files: Array<{ url: string; hashes?: { sha1?: string } }> }
  >;

  const entries: PackFileEntry[] = [];
  const unresolved: string[] = [];

  for (const m of localMeta) {
    const versionObj = modrinthMap[m.sha1];
    const matchedFile = versionObj?.files?.find((f) => f.hashes?.sha1 === m.sha1);
    if (matchedFile?.url) {
      entries.push({
        path: `mods/${m.file}`,
        policy: 'managed',
        size: m.size,
        sha256: m.sha256,
        sha1: m.sha1,
        urls: [matchedFile.url],
      });
      continue;
    }

    // Preserve verified non-Modrinth custom URLs (e.g. GitHub Release pack-assets) already pinned in mods-lock.json
    const prevCustom = existingBySha256.get(m.sha256.toLowerCase());
    if (prevCustom && prevCustom.urls.every((u) => /^https:\/\//i.test(u))) {
      console.log(`  ↳ Сохранён кастомный URL из mods-lock.json для ${m.file}`);
      entries.push({
        path: `mods/${m.file}`,
        policy: 'managed',
        size: m.size,
        sha256: m.sha256,
        sha1: m.sha1,
        urls: [...prevCustom.urls],
      });
      continue;
    }

    unresolved.push(`${m.file} (sha1=${m.sha1})`);
  }

  if (unresolved.length > 0) {
    throw new Error(
      `Следующие моды не найдены на Modrinth по SHA-1 (и отсутствуют в pack/mods-lock.json):\n  - ${unresolved.join('\n  - ')}`,
    );
  }

  return entries;
}

function walkFiles(rootDir: string): string[] {
  if (!fs.existsSync(rootDir)) return [];
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === '.DS_Store' || ent.name.startsWith('.')) continue;
      const full = path.join(dir, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) out.push(full);
    }
  };
  walk(rootDir);
  return out.sort();
}

function copyBranding(srcDir: string, dstDir: string): void {
  // Use individual copies for Windows paths containing Cyrillic characters.
  for (const src of walkFiles(srcDir)) {
    const dest = path.join(dstDir, path.relative(srcDir, src));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    try {
      fs.chmodSync(dest, 0o644);
    } catch {
      // non-POSIX / Windows ignore
    }
  }
}

/**
 * Resolve & pin exact Mojang version JSON SHA-1 and NeoForge/Forge installer SHA-1
 * so compromised mirrors can NEVER inject tampered executable loader inputs.
 * Fails CLOSED if required digests cannot be obtained!
 */
async function resolveExecutableDigests(profile: PackYamlProfile): Promise<{
  minecraftVersionJsonUrl: string;
  minecraftVersionJsonSha1: string;
  loaderInstallerUrl?: string;
  loaderInstallerSha1?: string;
}> {
  let minecraftVersionJsonUrl: string | undefined;
  let minecraftVersionJsonSha1: string | undefined;

  for (const url of [
    `${MIRRORS.mojangMeta}/mc/game/version_manifest_v2.json`,
    `${MIRRORS.bmclapi}/mc/game/version_manifest_v2.json`,
  ]) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!r.ok) continue;
      const list = (await r.json()) as { versions: Array<{ id: string; url: string; sha1?: string }> };
      const hit = list.versions.find((v) => v.id === profile.minecraft);
      if (hit?.url && hit?.sha1 && /^[a-f0-9]{40}$/i.test(hit.sha1)) {
        minecraftVersionJsonUrl = hit.url;
        minecraftVersionJsonSha1 = hit.sha1.toLowerCase();
        break;
      }
    } catch {
      // try next mirror
    }
  }

  if (!minecraftVersionJsonUrl || !minecraftVersionJsonSha1) {
    throw new Error(
      `Fail-closed: не удалось получить SHA-1 для Mojang version JSON (${profile.minecraft}) ни с одного зеркала!`,
    );
  }

  let loaderInstallerUrl: string | undefined;
  let loaderInstallerSha1: string | undefined;

  if (profile.loader.type === 'neoforge') {
    const relPath = `net/neoforged/neoforge/${profile.loader.version}/neoforge-${profile.loader.version}-installer.jar`;
    loaderInstallerUrl = `${MIRRORS.neoforgeMaven}/${relPath}`;
    for (const shaUrl of [
      `${MIRRORS.neoforgeMaven}/${relPath}.sha1`,
      `${MIRRORS.bmclapi}/maven/${relPath}.sha1`,
    ]) {
      try {
        const r = await fetch(shaUrl, { signal: AbortSignal.timeout(10_000) });
        if (r.ok) {
          const hex = (await r.text()).trim().split(/\s+/)[0].toLowerCase();
          if (/^[a-f0-9]{40}$/.test(hex)) {
            loaderInstallerSha1 = hex;
            break;
          }
        }
      } catch {
        // try next mirror
      }
    }
    if (!loaderInstallerSha1) {
      throw new Error(
        `Fail-closed: не удалось получить SHA-1 установщика NeoForge ${profile.loader.version}!`,
      );
    }
  } else if (profile.loader.type === 'forge') {
    const fullVer = `${profile.minecraft}-${profile.loader.version}`;
    const relPath = `net/minecraftforge/forge/${fullVer}/forge-${fullVer}-installer.jar`;
    loaderInstallerUrl = `${MIRRORS.forgeMaven}/${relPath}`;
    for (const shaUrl of [
      `${MIRRORS.forgeMaven}/${relPath}.sha1`,
      `${MIRRORS.bmclapi}/maven/${relPath}.sha1`,
    ]) {
      try {
        const r = await fetch(shaUrl, { signal: AbortSignal.timeout(10_000) });
        if (r.ok) {
          const hex = (await r.text()).trim().split(/\s+/)[0].toLowerCase();
          if (/^[a-f0-9]{40}$/.test(hex)) {
            loaderInstallerSha1 = hex;
            break;
          }
        }
      } catch {
        // try next mirror
      }
    }
    if (!loaderInstallerSha1) {
      throw new Error(
        `Fail-closed: не удалось получить SHA-1 установщика Forge ${fullVer}!`,
      );
    }
  }

  return {
    minecraftVersionJsonUrl,
    minecraftVersionJsonSha1,
    loaderInstallerUrl,
    loaderInstallerSha1,
  };
}

function stripEngineLockTimestamp(lock: EngineLock): Omit<EngineLock, 'generatedAt'> {
  const { generatedAt: _ignored, ...rest } = lock;
  return rest;
}

async function resolveEngineLock(
  profile: PackYamlProfile,
  existingLockCachePath: string,
  dryRunLock: boolean,
): Promise<EngineLock> {
  let prev: EngineLock | null = null;
  if (fs.existsSync(existingLockCachePath)) {
    try {
      prev = JSON.parse(fs.readFileSync(existingLockCachePath, 'utf8')) as EngineLock;
    } catch {
      prev = null;
    }
  }

  let javaRuntimes: Record<string, JavaArtifactSpec>;
  if (
    !process.argv.includes('--refresh-java') &&
    prev &&
    prev.javaMajor === profile.javaMajor &&
    prev.javaRuntimes?.['win32-x64'] &&
    prev.javaRuntimes?.['darwin-arm64'] &&
    prev.javaRuntimes?.['linux-x64']
  ) {
    javaRuntimes = prev.javaRuntimes;
  } else {
    console.log(`→ Поиск актуальных сборок Eclipse Temurin JDK ${profile.javaMajor} (Adoptium + TUNA)…`);
    const [winX64, macArm64, linuxX64] = await Promise.all([
      resolveAdoptiumRuntimeSpec(profile.javaMajor, 'win32', 'x64'),
      resolveAdoptiumRuntimeSpec(profile.javaMajor, 'darwin', 'arm64'),
      resolveAdoptiumRuntimeSpec(profile.javaMajor, 'linux', 'x64'),
    ]);
    javaRuntimes = {
      'win32-x64': winX64,
      'darwin-arm64': macArm64,
      'linux-x64': linuxX64,
    };
  }

  let digests: {
    minecraftVersionJsonUrl?: string;
    minecraftVersionJsonSha1?: string;
    loaderInstallerUrl?: string;
    loaderInstallerSha1?: string;
  };
  if (
    prev &&
    prev.minecraft === profile.minecraft &&
    prev.loader.type === profile.loader.type &&
    prev.loader.version === profile.loader.version &&
    prev.minecraftVersionJsonUrl &&
    prev.minecraftVersionJsonSha1 &&
    (profile.loader.type === 'vanilla' ||
      profile.loader.type === 'fabric' ||
      (prev.loaderInstallerUrl && prev.loaderInstallerSha1))
  ) {
    digests = {
      minecraftVersionJsonUrl: prev.minecraftVersionJsonUrl,
      minecraftVersionJsonSha1: prev.minecraftVersionJsonSha1,
      loaderInstallerUrl: prev.loaderInstallerUrl,
      loaderInstallerSha1: prev.loaderInstallerSha1,
    };
  } else {
    console.log(`→ Закрепление SHA-1 Mojang ${profile.minecraft} и установщика ${profile.loader.type}…`);
    digests = await resolveExecutableDigests(profile);
  }

  const candidateBody: Omit<EngineLock, 'generatedAt'> = {
    schema: 1,
    minecraft: profile.minecraft,
    ...digests,
    loader: profile.loader,
    javaMajor: profile.javaMajor,
    javaRuntimes,
    authlibInjector: { ...AUTHLIB_INJECTOR_DEFAULT },
  };

  // Preserve previous generatedAt if lock contents are identical so engineLockSha256 doesn't churn
  const unchanged =
    prev !== null &&
    Boolean(prev.generatedAt) &&
    canonicalJson(stripEngineLockTimestamp(prev)) === canonicalJson(candidateBody);

  const lock: EngineLock = {
    schema: 1,
    generatedAt: unchanged && prev ? prev.generatedAt : new Date().toISOString(),
    minecraft: candidateBody.minecraft,
    ...(candidateBody.minecraftVersionJsonUrl
      ? { minecraftVersionJsonUrl: candidateBody.minecraftVersionJsonUrl }
      : {}),
    ...(candidateBody.minecraftVersionJsonSha1
      ? { minecraftVersionJsonSha1: candidateBody.minecraftVersionJsonSha1 }
      : {}),
    ...(candidateBody.loaderInstallerUrl ? { loaderInstallerUrl: candidateBody.loaderInstallerUrl } : {}),
    ...(candidateBody.loaderInstallerSha1 ? { loaderInstallerSha1: candidateBody.loaderInstallerSha1 } : {}),
    loader: candidateBody.loader,
    javaMajor: candidateBody.javaMajor,
    javaRuntimes: candidateBody.javaRuntimes,
    authlibInjector: candidateBody.authlibInjector,
  };

  if (!dryRunLock && (!unchanged || !fs.existsSync(existingLockCachePath))) {
    fs.writeFileSync(existingLockCachePath, JSON.stringify(lock, null, 2), 'utf8');
  }
  return lock;
}

async function main(): Promise<void> {
  const root = process.cwd();
  const yamlPath = path.join(root, 'pack', 'pack.yaml');
  const modsLockPath = path.join(root, 'pack', 'mods-lock.json');
  const seqPath = path.join(root, 'pack', 'sequence.json');
  const pubKeysPath = path.join(root, 'pack', 'public-keys.json');
  const feedConfigPath = path.join(root, 'pack', 'feed-config.json');
  const lockCacheDir = path.join(root, 'pack', 'engine-locks');

  const outDirArg = parseCliOption('--out-dir');
  const outDir = outDirArg ? path.resolve(root, outDirArg) : path.join(root, 'dist-pack');
  const dryRunLock = process.argv.includes('--dry-run-lock');
  const noBump = process.argv.includes('--no-bump');
  const minSeqArg = Number(parseCliOption('--min-sequence') || process.env.MIN_SEQUENCE || '0');

  // Require Ed25519 private key & shipped public key (fail closed — never deploy unsigned channel!)
  const privKeyPem =
    process.env.PACK_SIGNING_PRIVATE_KEY?.trim() ||
    (fs.existsSync(path.join(root, 'keys', 'pack.private.pem'))
      ? fs.readFileSync(path.join(root, 'keys', 'pack.private.pem'), 'utf8')
      : null);
  if (!privKeyPem) {
    throw new Error(
      'Приватный ключ PACK_SIGNING_PRIVATE_KEY (или keys/pack.private.pem) не найден! Запустите npm run gen-keys.',
    );
  }
  if (!fs.existsSync(pubKeysPath)) {
    throw new Error('Файл pack/public-keys.json не найден! Запустите npm run gen-keys.');
  }
  const pubKeys = JSON.parse(fs.readFileSync(pubKeysPath, 'utf8')) as { packPublicKeyPem?: string };
  if (!pubKeys.packPublicKeyPem) {
    throw new Error('packPublicKeyPem отсутствует в pack/public-keys.json');
  }

  const cfg = yaml.load(fs.readFileSync(yamlPath, 'utf8')) as PackYamlConfig;
  if (!cfg.minLauncher || !semver.valid(cfg.minLauncher)) {
    throw new Error(`Некорректная SemVer версия minLauncher в pack.yaml: ${String(cfg.minLauncher)}`);
  }
  if (!Array.isArray(cfg.profiles) || cfg.profiles.length === 0) {
    throw new Error('В pack/pack.yaml не задан ни один профиль');
  }
  if (!cfg.profiles.some((p) => p.profileId === cfg.activeProfileId)) {
    throw new Error(`activeProfileId "${cfg.activeProfileId}" не найден среди профилей pack.yaml`);
  }

  const feedOverride = process.env.FEED_BASE_URL?.trim();
  const primaryFeedBase = process.env.PRIMARY_FEED_BASE_URL?.trim();
  let rawFeedBases: string[];
  if (feedOverride) {
    // Exclusive override (used by local E2E server)
    rawFeedBases = [feedOverride];
  } else if (primaryFeedBase) {
    // Merge primary CI Pages URL while preserving secondary mirrors configured in pack.yaml
    rawFeedBases = Array.from(
      new Set([primaryFeedBase, ...(cfg.feedBaseUrls ?? [])].map((u) => u.trim().replace(/\/+$/, '')).filter(Boolean)),
    );
  } else {
    rawFeedBases = cfg.feedBaseUrls;
  }
  const feedBases = rawFeedBases.map((u) => u.replace(/\/+$/, ''));
  if (feedBases.length === 0) {
    throw new Error('Список feedBaseUrls в pack.yaml пуст!');
  }

  // Determine strictly monotonic sequence (CI passes FORCE_SEQUENCE or MIN_SEQUENCE above live+local)
  const localSeq = fs.existsSync(seqPath)
    ? ((JSON.parse(fs.readFileSync(seqPath, 'utf8')) as { sequence?: number }).sequence ?? 0)
    : 0;
  const forcedSeq = Number(process.env.FORCE_SEQUENCE || '0');
  let sequence: number;
  if (forcedSeq > 0) {
    sequence = Math.max(localSeq, forcedSeq, minSeqArg);
  } else {
    const baseSeq = noBump ? Math.max(1, localSeq) : localSeq + 1;
    sequence = Math.max(baseSeq, minSeqArg);
  }

  let modsLock: ModsLockFile = { generatedAt: new Date().toISOString(), profiles: {} };
  if (fs.existsSync(modsLockPath)) {
    modsLock = JSON.parse(fs.readFileSync(modsLockPath, 'utf8')) as ModsLockFile;
  }

  if (!dryRunLock) {
    fs.mkdirSync(lockCacheDir, { recursive: true });
  }

  // Clean output directory per build so stale manifests/locks/files never accumulate
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, 'channels'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'manifests'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'locks'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'files'), { recursive: true });

  const brandingSrcDir = path.join(root, 'pack', 'branding');
  if (fs.existsSync(brandingSrcDir)) {
    const brandingDstDir = path.join(outDir, 'branding');
    copyBranding(brandingSrcDir, brandingDstDir);
    const todDir = path.join(brandingDstDir, 'time-of-day');
    const todFiles = fs.existsSync(todDir)
      ? fs.readdirSync(todDir).filter((f) => f.endsWith('.webm')).sort()
      : [];
    if (todFiles.length > 0) {
      console.log(`→ Скопированы фоны по времени суток: ${todFiles.join(', ')}`);
    }
  }

  const profileRefs: ChannelProfileRef[] = [];

  for (const prof of cfg.profiles) {
    console.log(`\n=== Сборка профиля: ${prof.displayName} (${prof.profileId}) ===`);
    const resolvedModsSource = path.resolve(root, prof.modsSource);
    let modEntries: PackFileEntry[];

    if (fs.existsSync(resolvedModsSource) && fs.statSync(resolvedModsSource).isDirectory()) {
      console.log(`→ Проверка модов из ${resolvedModsSource}…`);
      modEntries = await resolveModsFromDirectory(
        resolvedModsSource,
        modsLock.profiles[prof.profileId] ?? [],
        dryRunLock,
      );
      if (!dryRunLock) {
        modsLock.profiles[prof.profileId] = modEntries;
        modsLock.generatedAt = new Date().toISOString();
      }
    } else if (modsLock.profiles[prof.profileId]?.length) {
      console.log(`→ Используется зафиксированный pack/mods-lock.json (${modsLock.profiles[prof.profileId].length} модов)`);
      modEntries = modsLock.profiles[prof.profileId];
    } else {
      throw new Error(`Источник модов ${resolvedModsSource} не найден, и pack/mods-lock.json пуст!`);
    }

    const extraEntries: PackFileEntry[] = [];
    for (const [policy, dirRel] of [
      ['managed', prof.managedDir] as const,
      ['seed-once', prof.seedOnceDir] as const,
    ]) {
      if (!dirRel) continue;
      const absRoot = path.resolve(root, dirRel);
      for (const fileAbs of walkFiles(absRoot)) {
        const relPosix = path.relative(absRoot, fileAbs).split(path.sep).join('/');
        const rawData = fs.readFileSync(fileAbs);
        const data = renderProfileTemplate(relPosix, rawData, prof);
        const digest = sha256Buffer(data);
        const ext = path.extname(relPosix).toLowerCase();
        const objectName = /^\.[a-z0-9]{1,8}$/.test(ext) ? `${digest}${ext}` : digest;
        fs.writeFileSync(path.join(outDir, 'files', objectName), data);
        extraEntries.push({
          path: relPosix,
          policy,
          size: data.length,
          sha256: digest,
          urls: feedBases.map((b) => `${b}/files/${objectName}`),
        });
      }
    }

    const allFiles = [...modEntries, ...extraEntries].sort((a, b) => a.path.localeCompare(b.path));
    const compatibility = reviewMods(allFiles);
    if (compatibility.errors.length) throw new Error(compatibility.errors.join('\n'));

    const lockCacheFile = path.join(lockCacheDir, `${prof.profileId}-java${prof.javaMajor}.json`);
    const engineLock = await resolveEngineLock(prof, lockCacheFile, dryRunLock);
    const engineLockJson = JSON.stringify(engineLock, null, 2);
    const engineLockSha = sha256Buffer(engineLockJson);
    fs.writeFileSync(path.join(outDir, 'locks', `${engineLockSha}.json`), engineLockJson, 'utf8');

    const manifest: PackManifest = {
      schema: 1,
      packId: cfg.packId,
      profileId: prof.profileId,
      displayName: prof.displayName,
      subtitle: prof.subtitle,
      announcement: prof.announcement,
      changelog: Array.isArray(prof.changelog) ? prof.changelog.map(String) : undefined,
      backgroundUrl: prof.backgroundUrl,
      backgroundVideoUrl: prof.backgroundVideoUrl,
      wordmarkUrl: prof.wordmarkUrl,
      instanceId: prof.instanceId,
      copyUserPrefsFrom: prof.copyUserPrefsFrom ?? null,
      sequence,
      version: prof.version,
      minLauncher: cfg.minLauncher,
      minecraft: prof.minecraft,
      loader: prof.loader,
      javaMajor: prof.javaMajor,
      recommendedRamMb: prof.recommendedRamMb,
      authMode: prof.authMode,
      server: prof.server,
      engineLockSha256: engineLockSha,
      engineLockUrls: feedBases.map((b) => `${b}/locks/${engineLockSha}.json`),
      userPreserved: [...BUILTIN_USER_PRESERVED],
      files: allFiles,
    };

    // Pre-sign validation gate: reject collisions, path traversal, or userPreserved overwrites BEFORE signing!
    validatePackManifest(manifest, cfg.minLauncher);

    const manifestJson = JSON.stringify(manifest, null, 2);
    const manifestSha = sha256Buffer(manifestJson);
    fs.writeFileSync(path.join(outDir, 'manifests', `${manifestSha}.json`), manifestJson, 'utf8');

    profileRefs.push({
      profileId: prof.profileId,
      displayName: prof.displayName,
      subtitle: prof.subtitle,
      minecraft: prof.minecraft,
      loader: prof.loader,
      version: prof.version,
      sequence,
      announcement: prof.announcement,
      backgroundUrl: prof.backgroundUrl,
      backgroundVideoUrl: prof.backgroundVideoUrl,
      wordmarkUrl: prof.wordmarkUrl,
      server: prof.server,
      authMode: prof.authMode,
      recommendedRamMb: prof.recommendedRamMb,
      manifestSha256: manifestSha,
      manifestUrls: feedBases.map((b) => `${b}/manifests/${manifestSha}.json`),
    });

    console.log(
      `  ✓ Файлов: ${allFiles.length} | MC SHA-1: ${engineLock.minecraftVersionJsonSha1?.slice(0, 10) ?? 'n/a'} | Loader SHA-1: ${engineLock.loaderInstallerSha1?.slice(0, 10) ?? 'n/a'} | EngineLock: ${engineLockSha.slice(0, 10)}`,
    );
  }

  if (!dryRunLock) {
    fs.writeFileSync(modsLockPath, JSON.stringify(modsLock, null, 2), 'utf8');
    fs.writeFileSync(seqPath, JSON.stringify({ sequence }, null, 2), 'utf8');

    // Keep embedded feed-config.json in sync with pack.yaml (unless running a local localhost test override)
    if (!feedOverride) {
      fs.writeFileSync(
        feedConfigPath,
        JSON.stringify(
          {
            feedBaseUrls: feedBases,
            launcherManifestUrls: cfg.launcherManifestUrls ?? [],
          },
          null,
          2,
        ),
        'utf8',
      );
    }
  }

  const channelPointer: ChannelPointer = {
    schema: 1,
    channel: cfg.channel,
    sequence,
    publishedAt: new Date().toISOString(),
    minLauncher: cfg.minLauncher,
    activeProfileId: cfg.activeProfileId,
    profiles: profileRefs,
  };

  const channelJson = JSON.stringify(channelPointer, null, 2);
  const channelOutPath = path.join(outDir, 'channels', `${cfg.channel}.json`);
  fs.writeFileSync(path.join(outDir, '.nojekyll'), '', 'utf8');
  fs.writeFileSync(
    path.join(outDir, 'index.html'),
    `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>СРЕДИЗЕМЬЕ — Обновления сборки</title></head><body style="background:#0d100f;color:#eef1ef;font-family:sans-serif;padding:40px"><h1>СРЕДИЗЕМЬЕ</h1><p>Статический сервер обновлений работает (sequence #${sequence}).</p><p><a style="color:#64bd86" href="./channels/${cfg.channel}.json">channels/${cfg.channel}.json</a></p></body></html>\n`,
    'utf8',
  );
  fs.writeFileSync(channelOutPath, channelJson, 'utf8');

  const sig = signEd25519(canonicalJson(channelPointer), privKeyPem);
  // Self-verify signature against the shipped public key BEFORE succeeding!
  if (!verifyEd25519(canonicalJson(JSON.parse(channelJson)), sig, pubKeys.packPublicKeyPem)) {
    throw new Error('Самопроверка подписи провалилась: приватный ключ не соответствует pack/public-keys.json!');
  }
  fs.writeFileSync(`${channelOutPath}.sig`, sig + '\n', 'utf8');

  console.log(`\n✓ Канал channels/${cfg.channel}.json подписан и проверен по pack/public-keys.json (sequence=${sequence}${dryRunLock ? ', dry-run-lock' : ''})`);
  console.log(`✓ Готовая статика записана в: ${outDir}`);
}

main().catch((err) => {
  console.error('Ошибка публикации сборки:', err);
  process.exit(1);
});
