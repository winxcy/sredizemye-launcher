import type { LauncherSettings, ServerEndpoint } from './types';

export const APP_NAME = 'СРЕДИЗЕМЬЕ';
export const APP_ID = 'ru.sredizemye.launcher';
export const DEFAULT_PACK_ID = 'sredizemye-aeronautics';
export const DEFAULT_PROFILE_ID = 'aeronautics-s1';

export const DEFAULT_SERVER: ServerEndpoint = {
  name: 'Средиземье',
  host: '89.248.236.145',
  port: 27100,
  bluemapUrl: 'http://89.248.236.145:27179/',
  adminBridgePublicKey: 'MCowBQYDK2VwAyEA0ZJ9q9clPq0QEawc71uaBZBShhgrHQ6Ec7J8FxRnYyk=',
};

export const ELY_BY = {
  authBase: 'https://authserver.ely.by',
  authlibMetaUrl: 'https://account.ely.by/api/authlib-injector',
  skinsBase: 'https://skinsystem.ely.by',
  registerUrl: 'https://account.ely.by/register',
  skinsPageUrl: 'https://ely.by/skins',
};

export const VOICE_BRIDGE_ALLOWED_UUIDS: readonly string[] = [
  'd859c12de361424292c8c870c010eb02', // winxcy
];

export const ADMIN_ALLOWED_UUIDS: readonly string[] = VOICE_BRIDGE_ALLOWED_UUIDS;

export function isAdminAccount(
  account?: { type?: string; uuid?: string } | null,
): boolean {
  if (!account || account.type !== 'ely' || !account.uuid) return false;
  const norm = account.uuid.trim().replace(/-/g, '').toLowerCase();
  return ADMIN_ALLOWED_UUIDS.includes(norm);
}

export function isVoiceBridgeAllowedAccount(
  account?: { type?: string; uuid?: string } | null,
): boolean {
  return isAdminAccount(account);
}

export const AUTHLIB_INJECTOR_DEFAULT = {
  version: '1.2.8',
  filename: 'authlib-injector-1.2.8.jar',
  size: 349681,
  sha256: '9c7f4343e6c82034958ffb48c14a2cb0c85928be7283103ce17da00c6d5a7b10',
  urls: [
    'https://github.com/yushijinhun/authlib-injector/releases/download/v1.2.8/authlib-injector-1.2.8.jar',
    'https://bmclapi2.bangbang93.com/mirrors/authlib-injector/artifact/56/authlib-injector-1.2.8.jar',
  ],
};

export const MIRRORS = {
  bmclapi: 'https://bmclapi2.bangbang93.com',
  mojangMeta: 'https://piston-meta.mojang.com',
  mojangAssets: 'https://resources.download.minecraft.net',
  mojangLibraries: 'https://libraries.minecraft.net',
  neoforgeMaven: 'https://maven.neoforged.net/releases',
  forgeMaven: 'https://maven.minecraftforge.net',
  fabricMeta: 'https://meta.fabricmc.net',
  tunaAdoptium: 'https://mirrors.tuna.tsinghua.edu.cn/Adoptium',
};

/**
 * Default static feed base URLs (GitHub Pages primary + Cloudflare Pages mirror).
 * Replace OWNER/REPO before public release, or override via SREDIZEMYE_FEED_URL env var.
 */
export const DEFAULT_FEED_BASE_URLS: string[] = [
  'https://winxcy.github.io/sredizemye-launcher',
];

export const BUILTIN_USER_PRESERVED: string[] = [
  'options.txt',
  'optionsof.txt',
  'optionsshaders.txt',
  'config/iris.properties',
  'config/voicechat/**',
  'config/sodium-options.json',
  'config/immediatelyfast.json',
  'config/entityculling.json',
  'config/jade/**',
  'config/jei/**',
  'config/xaero*.txt',
  'config/xaero/**',
  'xaero/**',
  'resourcepacks/**',
  'shaderpacks/**',
  'screenshots/**',
  'saves/**',
  'schematics/**',
  'sredizemye-perf-telemetry.json',
  'sredizemye-sysload.json',
  '.srz-perf-opt-v1',
  '.srz-xaero-opt-v1',
  '.srz-xaero-opt-v2',
  '.srz-ultra-weak-v1',
  '.srz-display-fps-v1',
];

export const NETWORK_TIMEOUTS = {
  connectMs: 4000,
  manifestTotalMs: 8000,
  ttfbMs: 8000,
  stallMs: 20000,
  pingMs: 4500,
  pollIntervalMs: 3 * 60 * 1000,
  maxConcurrency: 6,
};

export function createDefaultSettings(totalRamMb: number): LauncherSettings {
  // Clamp sensible default RAM: 6 GB if >= 16 GB host, 4 GB if >= 10 GB host,
  // 3 GB on 8 GB laptops (prevents Windows 11 paging/swapping!), else half host RAM.
  const recommended =
    totalRamMb >= 15000
      ? 6144
      : totalRamMb >= 10000
        ? 4096
        : totalRamMb >= 7000
          ? 3072
          : Math.max(2048, Math.floor(totalRamMb / 2));

  return {
    ramMb: recommended,
    mirrorMode: 'auto',
    selectedProfileId: DEFAULT_PROFILE_ID,
    closeOnLaunch: false,
    customJvmArgs: '',
    feedBaseUrls: [...DEFAULT_FEED_BASE_URLS],
    verifyBeforeLaunch: true,
    hideToTrayOnLaunch: false,
    quickPlayOnLaunch: false,
    graphicsPreset: 'balanced',
    timeOfDayBackground: true,
    btTelemetryAutoSend: false,
  };
}
