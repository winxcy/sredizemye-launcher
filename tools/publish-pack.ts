import fs from 'fs';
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

async function resolveModsFromDirectory(modsDir: string): Promise<PackFileEntry[]> {
  const jars = fs
    .readdirSync(modsDir)
    .filter((f) => f.toLowerCase().endsWith('.jar'))
    .sort();
  if (jars.length === 0) {
    throw new Error(`В папке ${modsDir} нет .jar файлов`);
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
    if (!matchedFile?.url) {
      unresolved.push(`${m.file} (sha1=${m.sha1})`);
      continue;
    }
    entries.push({
      path: `mods/${m.file}`,
      policy: 'managed',
      size: m.size,
      sha256: m.sha256,
      sha1: m.sha1,
      urls: [matchedFile.url],
    });
  }

  if (unresolved.length > 0) {
    throw new Error(
      `Следующие моды не найдены на Modrinth по SHA-1:\n  - ${unresolved.join('\n  - ')}`,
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

/**
 * Resolve & pin exact Mojang version JSON SHA-1 and NeoForge/Forge installer SHA-1
 * so compromised mirrors can NEVER inject tampered executable loader inputs!
 */
async function resolveExecutableDigests(profile: PackYamlProfile): Promise<{
  minecraftVersionJsonUrl?: string;
  minecraftVersionJsonSha1?: string;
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
      if (hit?.url && hit?.sha1) {
        minecraftVersionJsonUrl = hit.url;
        minecraftVersionJsonSha1 = hit.sha1.toLowerCase();
        break;
      }
    } catch {
      // try next mirror
    }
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
  }

  return {
    minecraftVersionJsonUrl,
    minecraftVersionJsonSha1,
    loaderInstallerUrl,
    loaderInstallerSha1,
  };
}

async function resolveEngineLock(
  profile: PackYamlProfile,
  existingLockCachePath: string,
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
    prev.javaRuntimes?.['darwin-arm64']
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
    prev.minecraftVersionJsonSha1 &&
    (profile.loader.type === 'vanilla' || profile.loader.type === 'fabric' || prev.loaderInstallerSha1)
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

  const lock: EngineLock = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    minecraft: profile.minecraft,
    ...digests,
    loader: profile.loader,
    javaMajor: profile.javaMajor,
    javaRuntimes,
    authlibInjector: { ...AUTHLIB_INJECTOR_DEFAULT },
  };
  fs.writeFileSync(existingLockCachePath, JSON.stringify(lock, null, 2), 'utf8');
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
  const outDir = path.join(root, 'dist-pack');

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
  const feedOverride = process.env.FEED_BASE_URL?.trim();
  const feedBases = (feedOverride ? [feedOverride] : cfg.feedBaseUrls).map((u) => u.replace(/\/+$/, ''));

  // Determine strictly monotonic sequence (CI can pass FORCE_SEQUENCE=$GITHUB_RUN_NUMBER)
  const localSeq = fs.existsSync(seqPath)
    ? ((JSON.parse(fs.readFileSync(seqPath, 'utf8')) as { sequence?: number }).sequence ?? 0)
    : 0;
  const forcedSeq = Number(process.env.FORCE_SEQUENCE || '0');
  let sequence: number;
  if (forcedSeq > 0) {
    sequence = Math.max(localSeq, forcedSeq);
  } else {
    sequence = process.argv.includes('--no-bump') ? Math.max(1, localSeq) : localSeq + 1;
  }

  let modsLock: ModsLockFile = { generatedAt: new Date().toISOString(), profiles: {} };
  if (fs.existsSync(modsLockPath)) {
    modsLock = JSON.parse(fs.readFileSync(modsLockPath, 'utf8')) as ModsLockFile;
  }

  fs.mkdirSync(lockCacheDir, { recursive: true });
  fs.mkdirSync(path.join(outDir, 'channels'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'manifests'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'locks'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'files'), { recursive: true });

  fs.cpSync(path.join(root, 'pack', 'branding'), path.join(outDir, 'branding'), { recursive: true });

  const profileRefs: ChannelProfileRef[] = [];

  for (const prof of cfg.profiles) {
    console.log(`\n=== Сборка профиля: ${prof.displayName} (${prof.profileId}) ===`);
    const resolvedModsSource = path.resolve(root, prof.modsSource);
    let modEntries: PackFileEntry[];

    if (fs.existsSync(resolvedModsSource) && fs.statSync(resolvedModsSource).isDirectory()) {
      console.log(`→ Сканирование модов из ${resolvedModsSource} и сверка с Modrinth API…`);
      modEntries = await resolveModsFromDirectory(resolvedModsSource);
      modsLock.profiles[prof.profileId] = modEntries;
      modsLock.generatedAt = new Date().toISOString();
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
        const data = fs.readFileSync(fileAbs);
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

    const lockCacheFile = path.join(lockCacheDir, `${prof.profileId}-java${prof.javaMajor}.json`);
    const engineLock = await resolveEngineLock(prof, lockCacheFile);
    const engineLockJson = JSON.stringify(engineLock, null, 2);
    const engineLockSha = sha256Buffer(engineLockJson);
    fs.writeFileSync(path.join(outDir, 'locks', `${engineLockSha}.json`), engineLockJson, 'utf8');

    const allFiles = [...modEntries, ...extraEntries].sort((a, b) => a.path.localeCompare(b.path));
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
      `  ✓ Файлов: ${allFiles.length} | MC SHA-1: ${engineLock.minecraftVersionJsonSha1?.slice(0, 10) ?? 'n/a'} | Loader SHA-1: ${engineLock.loaderInstallerSha1?.slice(0, 10) ?? 'n/a'}`,
    );
  }

  fs.writeFileSync(modsLockPath, JSON.stringify(modsLock, null, 2), 'utf8');
  fs.writeFileSync(seqPath, JSON.stringify({ sequence }, null, 2), 'utf8');

  // Keep embedded feed-config.json in sync with pack.yaml (unless running a local localhost test override)
  if (!feedOverride) {
    fs.writeFileSync(
      feedConfigPath,
      JSON.stringify(
        {
          feedBaseUrls: cfg.feedBaseUrls,
          launcherManifestUrls: cfg.launcherManifestUrls ?? [],
        },
        null,
        2,
      ),
      'utf8',
    );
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

  console.log(`\n✓ Канал channels/${cfg.channel}.json подписан и проверен по pack/public-keys.json (sequence=${sequence})`);
  console.log(`✓ Готовая статика записана в: ${outDir}`);
}

main().catch((err) => {
  console.error('Ошибка публикации сборки:', err);
  process.exit(1);
});
