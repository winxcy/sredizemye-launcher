import { memoryBudget, presetMemoryMb } from '../shared/memory';
import fs from 'fs';
import path from 'path';
import os from 'os';
import type { ChildProcess } from 'child_process';
import type {
  AppBootstrapState,
  ChannelPointer,
  CrashDiagnosis,
  CrashQuickFix,
  CrashQuickFixId,
  DiagPreviewInfo,
  DiagSubmitRequest,
  DiagSubmitResult,
  EngineLock,
  GraphicsPreset,
  GraphicsPresetResult,
  GraphicsPresetSetting,
  LauncherSettings,
  LauncherUpdateInfo,
  LaunchProgress,
  LoginRequest,
  LoginResult,
  MirrorMode,
  PackManifest,
  PackUpdateDiff,
  PlayResult,
  RefreshSkinResult,
  ServerPingResult,
  WeakPcAdvice,
} from '../shared/types';
import {
  createDefaultSettings,
  DEFAULT_SERVER,
  NETWORK_TIMEOUTS,
} from '../shared/constants';
import { LauncherLogger } from './logger';
import { MirrorNetworkClient, renameSyncWithRetry } from './sync/mirror-net';
import { TokenStore, type SecretCipher } from './auth/token-store';
import { ElyAuthService } from './auth/ely-yggdrasil';
import { computePackDiff, LauncherUpdateRequiredError, ManifestService } from './sync/manifest';
import { PackSyncer } from './sync/pack-syncer';
import { ensureServerEntryName } from './sync/servers-dat';
import { JavaRuntimeManager } from './runtime/java-manager';
import { validateCustomJvmArgs, XmclGameEngine } from './runtime/xmcl-engine';
import { pingMinecraftServer } from './network/server-ping';
import { Ed25519LauncherUpdater } from './updater/ed25519-updater';
import { VoiceBridgeClient } from './voice/voice-bridge-client';
import { ModrinthContentManager } from './content/modrinth-content';
import {
  assertNoSymlinkSegments,
  readActiveShader,
  setActiveShader,
} from './content/game-content-config';
import {
  applyBaselineWeakPcTuningOnce,
  applyDisplayFpsCapOnce,
  applyGraphicsPresetConfigs,
  applyUltraWeakMigrationOnce,
  evaluateWeakPcHardware,
  healSodiumRenderAheadLimit,
  isUltraWeakHardware,
} from './content/graphics-presets';
import { AdminSecretsStore } from './admin/admin-secrets';
import { AdminBridgeClient } from './admin/admin-bridge-client';
import { AdminGitHubPublisher } from './admin/admin-github-publisher';
import { PterodactylClient } from './admin/pterodactyl-client';
import {
  buildDiagnosticsPreview,
  collectDiagnosticsReport,
  detectPhysicalGpus,
} from './diag/diagnostics-collector';
import { uploadDiagnosticsReport } from './diag/diag-uploader';
import { SystemLoadMonitor } from './diag/system-load-monitor';

export interface OrchestratorOptions {
  dataDir: string;
  appVersion: string;
  cipher: SecretCipher;
  packPublicKeyPem: string | null;
  launcherPublicKeyPem: string | null;
  requireSignature?: boolean;
  isPackaged?: boolean;
  defaultFeedOverride?: string[];
  launcherManifestUrls?: string[];
  onCloseForLaunch?: () => void;
  onGameStarted?: (settings: LauncherSettings) => void;
  onGameExited?: () => void;
  getWindowMaximized?: () => boolean;
  getDisplayRefreshRateHz?: () => number | undefined;
}

export function presetSsrdDistance(preset: GraphicsPreset): number {
  return preset === 'low' ? 24 : 48;
}

export function writeSsrdDistance(gameDir: string, distance: number): void {
  const safeDist = Math.max(16, Math.min(256, Math.round(distance)));
  const tomlPath = assertNoSymlinkSegments(gameDir, ['config', 'ssrd-common.toml']);
  fs.mkdirSync(path.dirname(tomlPath), { recursive: true });
  let nextContent: string;
  if (fs.existsSync(tomlPath)) {
    const raw = fs.readFileSync(tomlPath, 'utf8');
    if (/^\s*physicsRenderDistance\s*=/m.test(raw)) {
      nextContent = raw.replace(
        /^(\s*physicsRenderDistance\s*=\s*).*$/m,
        `$1${safeDist}`,
      );
    } else {
      nextContent = `${raw.replace(/\s*$/, '')}\nphysicsRenderDistance = ${safeDist}\n`;
    }
  } else {
    nextContent = [
      '#The render distance for physics objects (SubLevels) in chunks.',
      '# Default: 128',
      '# Range: 1 ~ 1000000',
      `physicsRenderDistance = ${safeDist}`,
      'minPhysicsRenderDistance = 16',
      'maxPhysicsRenderDistance = 4096',
      '',
    ].join('\n');
  }
  const tmp = `${tomlPath}.srz-tmp-${process.pid}`;
  fs.writeFileSync(tmp, nextContent, 'utf8');
  renameSyncWithRetry(tmp, tomlPath);
}

export function diagnoseMinecraftCrash(
  exitCode: number,
  recentLogs: string,
  crashReportLocation?: string,
  opts?: { signal?: string | null; currentRamMb?: number; totalRamMb?: number; recommendedRamMb?: number },
): CrashDiagnosis {
  const crashFile = crashReportLocation ? path.basename(crashReportLocation) : undefined;
  const occurredAt = new Date().toISOString();
  const signal = opts?.signal ?? null;

  const heapError = /OutOfMemoryError|GC overhead limit exceeded/i.test(recentLogs);
  if (heapError || exitCode === 137 || signal === 'SIGKILL' || /Cannot allocate memory/i.test(recentLogs)) {
    const totalMb = opts?.totalRamMb ?? Math.floor(os.totalmem() / (1024 * 1024));
    const budget = memoryBudget(totalMb, opts?.recommendedRamMb);
    const current = opts?.currentRamMb ?? budget.normalMb;
    const target = Math.min(budget.upperMb, Math.max(budget.recommendedMb, (Math.floor(current / 1024) + 2) * 1024));
    const quickFix: CrashQuickFix | undefined = target > current ? {
      id: 'raise-ram',
      label: `Увеличить память с ${+(current / 1024).toFixed(1)} до ${target / 1024} ГБ`,
      targetRamMb: target,
    } : undefined;
    return {
      exitCode,
      title: 'Игра закрылась с ошибкой',
      probableCause: heapError
        ? 'Игре не хватило оперативной памяти.'
        : 'Возможно, игре или системе не хватило оперативной памяти.',
      suggestion: `Закройте лишние программы. Рекомендуемый объём для игры — ${budget.label}. ` +
        (quickFix ? 'Можно увеличить выделенную память и повторить запуск.' : 'Проверьте настройки и попробуйте запустить игру без шейдеров.'),
      crashFile,
      occurredAt,
      quickFix,
    };
  }

  if (/UnsupportedClassVersionError|NoClassDefFoundError|could not find or load main class/i.test(recentLogs)) {
    return {
      exitCode,
      title: 'Игра закрылась с ошибкой',
      probableCause: 'Повреждена установка Java или системных библиотек игры.',
      suggestion: 'Нажмите «Починить сборку» — лаунчер перепроверит Java и файлы игры.',
      crashFile,
      occurredAt,
      quickFix: { id: 'verify-files', label: 'Проверить файлы и перезапустить' },
    };
  }

  if (
    /GLFW|OpenGL|Pixel format not accelerated|nvoglv|atio6axx|ig[0-9]+icd/i.test(recentLogs) ||
    signal === 'SIGSEGV' ||
    signal === 'SIGBUS' ||
    signal === 'SIGABRT'
  ) {
    return {
      exitCode,
      title: 'Игра закрылась с ошибкой',
      probableCause: signal
        ? `Аварийный сбой нативного модуля или графического драйвера (${signal}).`
        : 'Сбой графического драйвера (OpenGL / видеокарта).',
      suggestion: 'Обновите драйвер видеокарты и попробуйте запустить игру снова.',
      crashFile,
      occurredAt,
      quickFix: { id: 'verify-files', label: 'Проверить файлы и перезапустить' },
    };
  }

  if (/ModLoadingException|Missing or unsupported mandatory dependencies|MixinApplyError/i.test(recentLogs)) {
    return {
      exitCode,
      title: 'Игра закрылась с ошибкой',
      probableCause: 'Повреждён или конфликтует файл одного из модов.',
      suggestion: 'Нажмите «Починить сборку» — лаунчер сверит все моды по SHA-256.',
      crashFile,
      occurredAt,
      quickFix: { id: 'verify-files', label: 'Починить сборку и запустить' },
    };
  }

  return {
    exitCode,
    title: 'Игра закрылась с ошибкой',
    probableCause: signal
      ? `Процесс Minecraft аварийно завершён сигналом ${signal}.`
      : `Процесс Minecraft неожиданно завершился (код ${exitCode}).`,
    suggestion: 'Попробуйте «Починить сборку» или сохраните архив диагностики, чтобы отправить администратору.',
    crashFile,
    occurredAt,
    quickFix: { id: 'verify-files', label: 'Проверить файлы и перезапустить' },
  };
}

export class LauncherOrchestrator {
  readonly logger: LauncherLogger;
  readonly net: MirrorNetworkClient;
  readonly tokenStore: TokenStore;
  readonly auth: ElyAuthService;
  readonly manifestService: ManifestService;
  readonly syncer: PackSyncer;
  readonly javaManager: JavaRuntimeManager;
  readonly gameEngine: XmclGameEngine;
  readonly updater: Ed25519LauncherUpdater;
  readonly voiceBridge: VoiceBridgeClient;
  readonly content: ModrinthContentManager;
  readonly adminSecrets: AdminSecretsStore;
  readonly adminBridge: AdminBridgeClient;
  readonly adminPublisher: AdminGitHubPublisher;
  readonly pterodactyl: PterodactylClient;
  readonly systemLoadMonitor: SystemLoadMonitor;

  private settingsPath: string;
  private settings: LauncherSettings;
  private channel: ChannelPointer | null = null;
  private activeManifest: PackManifest | null = null;
  private activeManifestSha256: string | null = null;
  private activeEngineLock: EngineLock | null = null;
  private updateDiff: PackUpdateDiff | null = null;
  private launcherUpdate: LauncherUpdateInfo | null = null;
  private serverPing: ServerPingResult | null = null;
  private offlineModeBanner: string | null = null;
  private displacedMods: string[] = [];
  private lastCrash: CrashDiagnosis | null = null;
  private hadSavedSettingsOnBoot = false;
  private detectedWeakPcAdvice: WeakPcAdvice | null = null;
  private hardwareDetectStarted = false;

  private progress: LaunchProgress = {
    stage: 'idle',
    message: 'Готов к запуску',
    percent: 0,
  };

  private currentGameProc: ChildProcess | null = null;
  private lastGameStartedAtMs = 0;
  private lastAutoDiagSentAtMs = 0;
  private userKilledGame = false;
  private killEscalationTimer: NodeJS.Timeout | null = null;
  private gameWindowReady = false;
  private launchAbort: AbortController | null = null;
  private isBusy = false;
  private applyingLauncherUpdate = false;
  private startPollTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private selectionGeneration = 0;
  private verifiedAdminSession: { uuid: string; generation: number; verifiedAtMs: number } | null = null;
  private inflightVerifyAdmin: { generation: number; promise: Promise<void> } | null = null;

  private progressListeners = new Set<(p: LaunchProgress) => void>();
  private stateListeners = new Set<(s: AppBootstrapState) => void>();

  constructor(private opts: OrchestratorOptions) {
    fs.mkdirSync(opts.dataDir, { recursive: true });
    const stateDir = path.join(opts.dataDir, 'state');
    const logsDir = path.join(opts.dataDir, 'logs');
    const skinCacheDir = path.join(opts.dataDir, 'cache', 'skins');
    fs.mkdirSync(stateDir, { recursive: true });

    this.logger = new LauncherLogger(logsDir);
    this.settingsPath = path.join(stateDir, 'settings.json');
    this.settings = this.loadSettings();

    this.net = new MirrorNetworkClient(this.logger, this.settings.mirrorMode);
    this.tokenStore = new TokenStore(stateDir, opts.cipher);
    this.auth = new ElyAuthService(this.tokenStore, skinCacheDir, stateDir, this.logger);
    this.manifestService = new ManifestService(
      stateDir,
      this.net,
      this.logger,
      opts.packPublicKeyPem,
      opts.appVersion,
      opts.requireSignature ?? false,
    );
    this.syncer = new PackSyncer(opts.dataDir, this.net, this.logger);
    this.javaManager = new JavaRuntimeManager(opts.dataDir, this.net, this.logger);
    this.gameEngine = new XmclGameEngine(opts.dataDir, this.net, this.logger);
    this.updater = new Ed25519LauncherUpdater(
      opts.appVersion,
      opts.launcherPublicKeyPem,
      this.net,
      this.logger,
      opts.requireSignature ?? false,
      path.join(opts.dataDir, 'updates'),
    );
    this.voiceBridge = new VoiceBridgeClient(
      this.auth,
      this.logger,
      () => this.activeManifest?.server?.bluemapUrl ?? DEFAULT_SERVER.bluemapUrl,
      () => this.auth.getCurrentAccount(),
    );
    this.content = new ModrinthContentManager({
      dataDir: opts.dataDir,
      net: this.net,
      logger: this.logger,
      getGameDir: (id) => this.getInstanceGameDir(id),
      getInstanceId: () => this.activeManifest?.instanceId ?? 'sredizemye-s1-1.21.1',
      getMinecraftVersion: () => this.activeManifest?.minecraft ?? '1.21.1',
      hasIrisMod: () =>
        Boolean(
          this.activeManifest?.files.some(
            (f) =>
              /^mods\/(?:iris|oculus)(?:[-_+].*)?\.jar$/i.test(f.path),
          ),
        ),
      isGameLocked: () => this.isBusy || this.applyingLauncherUpdate || this.currentGameProc !== null,
      ensureUserPrefsMigrated: (targetInstanceId) => {
        if (
          this.activeManifest &&
          this.activeManifest.instanceId === targetInstanceId &&
          this.activeManifest.copyUserPrefsFrom
        ) {
          const prevDir = path.join(this.opts.dataDir, 'instances', this.activeManifest.copyUserPrefsFrom);
          const nextDir = this.getInstanceGameDir(targetInstanceId);
          this.syncer.migrateUserPrefsIfNewInstance(prevDir, nextDir);
        }
      },
    });
    this.adminSecrets = new AdminSecretsStore(stateDir, opts.cipher, this.logger);
    this.adminBridge = new AdminBridgeClient(
      this.auth,
      this.logger,
      () =>
        this.activeManifest
          ? {
              profileId: this.activeManifest.profileId,
              bluemapUrl: this.activeManifest.server?.bluemapUrl,
              adminBridgePublicKey: this.activeManifest.server?.adminBridgePublicKey,
            }
          : null,
      () => this.auth.getCurrentAccount(),
    );
    this.adminPublisher = new AdminGitHubPublisher(this.adminSecrets, this.logger);
    this.pterodactyl = new PterodactylClient(this.adminSecrets);
    this.systemLoadMonitor = new SystemLoadMonitor();

    this.hydrateFromCache();
  }

  private isPlaceholderFeed(url: string): boolean {
    return /https?:\/\/OWNER\.github\.io\b/i.test(url.trim());
  }

  private getDisplayRefreshRateHz(): number | undefined {
    try {
      const hz = this.opts.getDisplayRefreshRateHz?.();
      if (typeof hz === 'number' && Number.isFinite(hz) && hz >= 30 && hz <= 480) {
        return Math.round(hz);
      }
    } catch {
      // ignore
    }
    return undefined;
  }

  private getEffectiveFeeds(): string[] {
    const envFeed = process.env.SREDIZEMYE_FEED_URL?.trim();
    const raw: string[] = [];
    if (envFeed) raw.push(envFeed);
    if (this.opts.defaultFeedOverride && this.opts.defaultFeedOverride.length > 0) {
      raw.push(...this.opts.defaultFeedOverride);
    }
    raw.push(...this.settings.feedBaseUrls);
    return Array.from(
      new Set(raw.map((u) => u.trim()).filter((u) => /^https?:\/\//i.test(u) && !this.isPlaceholderFeed(u))),
    );
  }

  private loadSettings(): LauncherSettings {
    const totalRamMb = Math.floor(os.totalmem() / (1024 * 1024));
    const defaults = createDefaultSettings(totalRamMb);
    const realOverrideFeeds = (this.opts.defaultFeedOverride ?? []).filter(
      (u) => /^https?:\/\//i.test(u) && !this.isPlaceholderFeed(u),
    );
    if (realOverrideFeeds.length > 0) {
      defaults.feedBaseUrls = realOverrideFeeds;
    }

    try {
      if (fs.existsSync(this.settingsPath)) {
        this.hadSavedSettingsOnBoot = true;
        const saved = JSON.parse(fs.readFileSync(this.settingsPath, 'utf8')) as Partial<LauncherSettings>;
        const cleanedSavedFeeds = Array.isArray(saved.feedBaseUrls)
          ? saved.feedBaseUrls.filter((u) => typeof u === 'string' && !this.isPlaceholderFeed(u))
          : [];
        return {
          ...defaults,
          ...saved,
          feedBaseUrls: cleanedSavedFeeds.length > 0 ? cleanedSavedFeeds : defaults.feedBaseUrls,
          ramMb: Math.min(Math.max(saved.ramMb ?? defaults.ramMb, 2048), memoryBudget(totalRamMb).maxMb),
        };
      }
    } catch {
      // fall back to defaults
    }
    return defaults;
  }

  private saveSettings(): void {
    const tmp = `${this.settingsPath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(this.settings, null, 2), 'utf8');
    renameSyncWithRetry(tmp, this.settingsPath);
  }

  private hydrateFromCache(): void {
    const cachedChannel = this.manifestService.getCachedChannel();
    if (!cachedChannel) return;
    this.channel = cachedChannel;
    const ref =
      cachedChannel.profiles.find((p) => p.profileId === this.settings.selectedProfileId) ??
      cachedChannel.profiles.find((p) => p.profileId === cachedChannel.activeProfileId) ??
      cachedChannel.profiles[0];
    if (!ref) return;
    const cachedManifest = this.manifestService.getCachedManifest(ref.manifestSha256);
    if (cachedManifest) {
      this.activeManifest = cachedManifest;
      this.activeManifestSha256 = ref.manifestSha256;
      this.activeEngineLock = this.manifestService.getCachedEngineLock(cachedManifest.engineLockSha256);
      const installed = this.syncer.getInstalledManifest(cachedManifest.instanceId);
      this.updateDiff = computePackDiff(installed, cachedManifest, true);
    }
  }

  startBackgroundPolling(): void {
    if (this.pollTimer || this.startPollTimer) return;
    this.startPollTimer = setTimeout(() => {
      this.startPollTimer = null;
      this.checkForUpdates().catch(() => {});
      this.pingServer().catch(() => {});
      this.detectWeakPcHardwareAsync().catch(() => {});
      // Clean up already-installed launcher .exe/.dmg leftovers after installer exits
      setTimeout(() => {
        try {
          this.updater.cleanupOldInstallers();
        } catch {
          // ignore
        }
      }, 4_500).unref();
    }, 500);

    this.pollTimer = setInterval(() => {
      if (!this.isBusy && !this.currentGameProc) {
        this.checkForUpdates().catch(() => {});
        this.pingServer().catch(() => {});
      }
    }, NETWORK_TIMEOUTS.pollIntervalMs);
  }

  stopBackgroundPolling(): void {
    if (this.startPollTimer) {
      clearTimeout(this.startPollTimer);
      this.startPollTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  onProgress(cb: (p: LaunchProgress) => void): () => void {
    this.progressListeners.add(cb);
    return () => this.progressListeners.delete(cb);
  }

  onStateChanged(cb: (s: AppBootstrapState) => void): () => void {
    this.stateListeners.add(cb);
    return () => this.stateListeners.delete(cb);
  }

  private lastProgressEmitAt = 0;
  private lastProgressStage: LaunchProgress['stage'] | null = null;

  private emitProgress(p: LaunchProgress): void {
    this.progress = p;
    const now = Date.now();
    const isTerminalOrStageChange =
      p.stage !== this.lastProgressStage || p.percent >= 100 || p.percent <= 0 || p.stage === 'idle' || p.stage === 'running';
    if (!isTerminalOrStageChange && now - this.lastProgressEmitAt < 80) {
      return;
    }
    this.lastProgressEmitAt = now;
    this.lastProgressStage = p.stage;
    for (const cb of this.progressListeners) {
      try {
        cb(p);
      } catch {
        // ignore
      }
    }
  }

  private emitState(): void {
    const state = this.getBootstrapState();
    for (const cb of this.stateListeners) {
      try {
        cb(state);
      } catch {
        // ignore
      }
    }
  }

  getInstanceGameDir(instanceId?: string): string {
    const id = instanceId ?? this.activeManifest?.instanceId ?? 'sredizemye-s1-1.21.1';
    const dir = path.join(this.opts.dataDir, 'instances', id);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  resolveGameDirForProfile(profileId?: string): string {
    const clean = typeof profileId === 'string' && profileId.trim() ? profileId.trim() : undefined;
    if (!clean || clean === this.activeManifest?.profileId) {
      return this.getInstanceGameDir();
    }
    const ref = this.channel?.profiles.find((p) => p.profileId === clean);
    if (ref) {
      const cached = this.manifestService.getCachedManifest(ref.manifestSha256);
      if (cached?.instanceId) {
        return this.getInstanceGameDir(cached.instanceId);
      }
    }
    return this.getInstanceGameDir();
  }

  private async detectWeakPcHardwareAsync(): Promise<void> {
    if (this.hardwareDetectStarted) return;
    this.hardwareDetectStarted = true;
    try {
      const gpus = await detectPhysicalGpus();
      const totalRamMb = Math.floor(os.totalmem() / (1024 * 1024));
      const cpuCores = (os.cpus() || []).length;
      const advice = evaluateWeakPcHardware({
        platform: process.platform,
        totalRamMb,
        cpuCores,
        gpus,
      });
      this.detectedWeakPcAdvice = advice;

      if (advice) {
        const gameDir = this.getInstanceGameDir();
        const isFreshInstall =
          !this.hadSavedSettingsOnBoot && !fs.existsSync(path.join(gameDir, 'options.txt'));
        if (isFreshInstall && !this.isBusy && !this.currentGameProc) {
          const res = await this.applyGraphicsPreset('low');
          if (res.ok) {
            this.logger.info(
              'hardware',
              `Автоопределение слабого ПК (${advice.reason}${advice.gpuName ? `: ${advice.gpuName}` : ''}) — применён пресет «Слабый ПК».`,
            );
          }
          return;
        }
        this.logger.info(
          'hardware',
          `Обнаружен слабый ПК (${advice.reason}${advice.gpuName ? `: ${advice.gpuName}` : ''}) — показана рекомендация пресета «Слабый ПК».`,
        );
        this.emitState();
      }
    } catch {
      // best effort
    }
  }

  getBootstrapState(): AppBootstrapState {
    const totalRamMb = Math.floor(os.totalmem() / (1024 * 1024));
    const installed = this.activeManifest
      ? this.syncer.getInstalledManifest(this.activeManifest.instanceId)
      : null;

    return {
      appVersion: this.opts.appVersion,
      platform: process.platform,
      arch: process.arch,
      totalRamMb,
      account: this.auth.getCurrentAccount(),
      settings: { ...this.settings },
      channel: this.channel,
      activeManifest: this.activeManifest,
      installedVersion: installed?.version ?? null,
      installedSequence: installed?.sequence ?? 0,
      updateDiff: this.updateDiff,
      launcherUpdate: this.launcherUpdate,
      progress: this.progress,
      isGameRunning: this.currentGameProc !== null,
      isGameWindowReady: this.gameWindowReady,
      isWindowMaximized: this.opts.getWindowMaximized?.() ?? false,
      serverPing: this.serverPing,
      offlineModeBanner: this.offlineModeBanner,
      displacedMods: [...this.displacedMods],
      lastCrash: this.lastCrash,
      weakPcAdvice:
        this.detectedWeakPcAdvice &&
        this.settings.graphicsPreset !== 'low' &&
        !this.settings.weakPcAdviceDismissed
          ? this.detectedWeakPcAdvice
          : null,
    };
  }

  async loginEly(req: LoginRequest): Promise<LoginResult> {
    if (this.isBusy) {
      return { ok: false, error: 'Дождитесь завершения текущей загрузки перед входом в другой аккаунт.' };
    }
    this.verifiedAdminSession = null;
    this.inflightVerifyAdmin = null;
    const res = await this.auth.loginEly(req);
    this.emitState();
    return res;
  }

  loginOffline(username: string): LoginResult {
    if (this.isBusy) {
      return { ok: false, error: 'Дождитесь завершения текущей загрузки перед сменой аккаунта.' };
    }
    this.verifiedAdminSession = null;
    this.inflightVerifyAdmin = null;
    const res = this.auth.loginOffline(username);
    this.emitState();
    return res;
  }

  async logout(): Promise<void> {
    if (this.isBusy) {
      await this.cancelLaunch();
    }
    this.verifiedAdminSession = null;
    this.inflightVerifyAdmin = null;
    this.voiceBridge.disconnect();
    this.adminBridge.disconnect();
    await this.auth.logout();
    this.emitState();
  }

  /**
   * Cryptographically/live-verifies that the caller holds a currently valid Ely.by session
   * for an allowed admin UUID (not merely stale cached account metadata).
   * Single-flight deduplicated per account generation so parallel admin IPC calls never race on refresh.
   */
  async verifyAdminSession(): Promise<void> {
    const meta = this.tokenStore.getMeta();
    const account = meta.account;
    if (!account || account.type !== 'ely' || !account.uuid) {
      this.verifiedAdminSession = null;
      throw new Error('Админ-панель доступна только после входа через Ely.by');
    }
    const { isAdminAccount } = await import('../shared/constants');
    if (!isAdminAccount(account)) {
      this.verifiedAdminSession = null;
      throw new Error('Админ-панель доступна только для winxcy');
    }
    if (!this.tokenStore.getAccessToken()) {
      this.verifiedAdminSession = null;
      throw new Error('Токен сессии Ely.by отсутствует или истёк — войдите в Ely.by заново');
    }
    const now = Date.now();
    if (
      this.verifiedAdminSession &&
      this.verifiedAdminSession.uuid === account.uuid &&
      this.verifiedAdminSession.generation === meta.generation &&
      now - this.verifiedAdminSession.verifiedAtMs < 5 * 60 * 1000
    ) {
      return;
    }

    if (this.inflightVerifyAdmin && this.inflightVerifyAdmin.generation === meta.generation) {
      return this.inflightVerifyAdmin.promise;
    }

    const gen = meta.generation;
    const verifyPromise = (async () => {
      const status = await this.auth.ensureSessionForLaunch();
      if (status.status !== 'valid' || !isAdminAccount(status.account)) {
        this.verifiedAdminSession = null;
        throw new Error(
          status.status === 'invalid'
            ? status.reason
            : 'Для доступа к админ-действиям требуется подтверждённая онлайн-сессия Ely.by — войдите заново или проверьте сеть',
        );
      }
      const afterMeta = this.tokenStore.getMeta();
      if (afterMeta.generation !== gen || !afterMeta.account || afterMeta.account.uuid !== account.uuid) {
        this.verifiedAdminSession = null;
        throw new Error('Аккаунт изменился во время проверки сессии');
      }
      this.verifiedAdminSession = {
        uuid: account.uuid,
        generation: afterMeta.generation,
        verifiedAtMs: Date.now(),
      };
    })();

    this.inflightVerifyAdmin = { generation: gen, promise: verifyPromise };
    try {
      await verifyPromise;
    } finally {
      if (this.inflightVerifyAdmin?.promise === verifyPromise) {
        this.inflightVerifyAdmin = null;
      }
    }
  }

  async refreshSkin(): Promise<RefreshSkinResult> {
    const res = await this.auth.refreshSkinWithStatus(true);
    this.emitState();
    return res;
  }

  updateSettings(patch: Partial<LauncherSettings>): LauncherSettings {
    if (!patch || typeof patch !== 'object') {
      throw new Error('Некорректные параметры настроек');
    }
    const totalRamMb = Math.floor(os.totalmem() / (1024 * 1024));
    const maxSafeRam = memoryBudget(totalRamMb).maxMb;
    const next: LauncherSettings = { ...this.settings };

    if (patch.selectedProfileId !== undefined && patch.selectedProfileId !== this.settings.selectedProfileId) {
      throw new Error('Для смены профиля используйте selectProfile()');
    }

    if (patch.ramMb !== undefined) {
      if (typeof patch.ramMb !== 'number' || !Number.isFinite(patch.ramMb)) {
        throw new Error('Объём RAM должен быть конечным числом');
      }
      next.ramMb = Math.min(Math.max(Math.round(patch.ramMb), 2048), maxSafeRam);
      if (patch.graphicsPreset === undefined && next.ramMb !== this.settings.ramMb) {
        next.graphicsPreset = 'custom';
      }
    }

    if (patch.mirrorMode !== undefined) {
      const allowedModes: MirrorMode[] = ['auto', 'china', 'official'];
      if (!allowedModes.includes(patch.mirrorMode)) {
        throw new Error(`Недопустимый режим зеркал: ${String(patch.mirrorMode)}`);
      }
      next.mirrorMode = patch.mirrorMode;
    }

    if (patch.closeOnLaunch !== undefined) {
      if (typeof patch.closeOnLaunch !== 'boolean') throw new Error('closeOnLaunch должен быть boolean');
      next.closeOnLaunch = patch.closeOnLaunch;
    }
    if (patch.verifyBeforeLaunch !== undefined) {
      if (typeof patch.verifyBeforeLaunch !== 'boolean') throw new Error('verifyBeforeLaunch должен быть boolean');
      next.verifyBeforeLaunch = patch.verifyBeforeLaunch;
    }
    if (patch.hideToTrayOnLaunch !== undefined) {
      if (typeof patch.hideToTrayOnLaunch !== 'boolean') throw new Error('hideToTrayOnLaunch должен быть boolean');
      next.hideToTrayOnLaunch = patch.hideToTrayOnLaunch;
    }
    if (patch.quickPlayOnLaunch !== undefined) {
      if (typeof patch.quickPlayOnLaunch !== 'boolean') throw new Error('quickPlayOnLaunch должен быть boolean');
      next.quickPlayOnLaunch = patch.quickPlayOnLaunch;
    }
    if (patch.timeOfDayBackground !== undefined) {
      if (typeof patch.timeOfDayBackground !== 'boolean') throw new Error('timeOfDayBackground должен быть boolean');
      next.timeOfDayBackground = patch.timeOfDayBackground;
    }
    if (patch.fixedBackground !== undefined) {
      if (patch.fixedBackground !== 'day' && patch.fixedBackground !== 'night') {
        throw new Error('Неизвестная тема лаунчера');
      }
      next.fixedBackground = patch.fixedBackground;
    }
    if (patch.btTelemetryAutoSend !== undefined) {
      if (typeof patch.btTelemetryAutoSend !== 'boolean') throw new Error('btTelemetryAutoSend должен быть boolean');
      next.btTelemetryAutoSend = patch.btTelemetryAutoSend;
    }
    if (patch.weakPcAdviceDismissed !== undefined) {
      if (typeof patch.weakPcAdviceDismissed !== 'boolean') throw new Error('weakPcAdviceDismissed должен быть boolean');
      next.weakPcAdviceDismissed = patch.weakPcAdviceDismissed;
    }
    if (patch.keepVoiceBridgeOnLaunch !== undefined) {
      if (typeof patch.keepVoiceBridgeOnLaunch !== 'boolean') {
        throw new Error('keepVoiceBridgeOnLaunch должен быть boolean');
      }
      next.keepVoiceBridgeOnLaunch = patch.keepVoiceBridgeOnLaunch;
    }
    if (patch.graphicsPreset !== undefined) {
      const allowedPresets: GraphicsPresetSetting[] = ['low', 'balanced', 'shaders', 'custom'];
      if (!allowedPresets.includes(patch.graphicsPreset)) {
        throw new Error(`Недопустимый пресет графики: ${String(patch.graphicsPreset)}`);
      }
      next.graphicsPreset = patch.graphicsPreset;
    }

    if (patch.customJvmArgs !== undefined) {
      if (typeof patch.customJvmArgs !== 'string') {
        throw new Error('customJvmArgs должен быть строкой');
      }
      validateCustomJvmArgs(patch.customJvmArgs);
      next.customJvmArgs = patch.customJvmArgs;
    }

    if (patch.feedBaseUrls !== undefined) {
      if (!Array.isArray(patch.feedBaseUrls)) {
        throw new Error('feedBaseUrls должен быть массивом URL');
      }
      const validatedFeeds: string[] = [];
      for (const item of patch.feedBaseUrls) {
        if (typeof item !== 'string') throw new Error('Каждый URL фида должен быть строкой');
        const trimmed = item.trim();
        if (!trimmed || this.isPlaceholderFeed(trimmed)) continue;
        let parsed: URL;
        try {
          parsed = new URL(trimmed);
        } catch {
          throw new Error(`Некорректный URL фида: ${trimmed}`);
        }
        const isLocalDev =
          !this.opts.isPackaged &&
          parsed.protocol === 'http:' &&
          (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
        if (parsed.protocol !== 'https:' && !isLocalDev) {
          throw new Error(`URL фида должен использовать https:// (${trimmed})`);
        }
        validatedFeeds.push(trimmed);
      }
      if (validatedFeeds.length > 0) {
        next.feedBaseUrls = Array.from(new Set(validatedFeeds));
      }
    }

    // Only explicit preset choices change game files. Validate the whole form first.
    if (patch.graphicsPreset && patch.graphicsPreset !== 'custom') {
      const result = this.configureGraphics(patch.graphicsPreset);
      if (!result.ok) throw new Error(result.error || 'Не удалось настроить графику');
      if (patch.ramMb === undefined) next.ramMb = result.ramMb;
    }
    if (next.hideToTrayOnLaunch) next.closeOnLaunch = false;
    this.settings = next;
    this.net.setMode(next.mirrorMode);
    this.saveSettings();
    this.emitState();
    return { ...this.settings };
  }

  async applyGraphicsPreset(preset: GraphicsPreset): Promise<GraphicsPresetResult> {
    const result = this.configureGraphics(preset);
    if (result.ok) {
      this.settings = { ...this.settings, ramMb: result.ramMb, graphicsPreset: preset };
      this.saveSettings();
      this.emitState();
    }
    return result;
  }

  private configureGraphics(preset: GraphicsPreset): GraphicsPresetResult {
    if (preset !== 'low' && preset !== 'balanced' && preset !== 'shaders') {
      return {
        ok: false,
        ramMb: this.settings.ramMb,
        ssrdDistance: 48,
        error: `Неизвестный пресет графики: ${String(preset)}`,
      };
    }
    if (this.isBusy || this.applyingLauncherUpdate || this.currentGameProc) {
      return {
        ok: false,
        ramMb: this.settings.ramMb,
        ssrdDistance: presetSsrdDistance(preset),
        error: 'Закройте Minecraft и дождитесь завершения загрузок перед сменой пресета.',
      };
    }

    try {
      const totalRamMb = Math.floor(os.totalmem() / (1024 * 1024));
      const cpuThreads = Math.max(1, (os.cpus() || []).length);
      const ramMb = presetMemoryMb(totalRamMb, preset);
      const ssrdDistance = presetSsrdDistance(preset);

      const gameDir = this.getInstanceGameDir();
      if (this.activeManifest?.copyUserPrefsFrom) {
        const prevDir = path.join(this.opts.dataDir, 'instances', this.activeManifest.copyUserPrefsFrom);
        this.syncer.migrateUserPrefsIfNewInstance(prevDir, gameDir);
      }

      const displayRefreshHz = this.getDisplayRefreshRateHz();
      writeSsrdDistance(gameDir, ssrdDistance);
      const presetPatch = applyGraphicsPresetConfigs(gameDir, preset, {
        totalRamMb,
        cpuThreads,
        displayRefreshHz,
      });

      let shadersChanged: string | undefined;
      if (preset === 'low' || preset === 'balanced') {
        const hadActive = readActiveShader(gameDir) !== null;
        // Always ensure enableShaders=false even when shaderPack is empty (prevents Iris overhead)
        setActiveShader(gameDir, null);
        if (hadActive) {
          shadersChanged = 'disabled';
        }
      } else {
        const currentShader = readActiveShader(gameDir);
        if (!currentShader) {
          const shadersDir = assertNoSymlinkSegments(gameDir, ['shaderpacks']);
          if (fs.existsSync(shadersDir)) {
            const firstPack = fs
              .readdirSync(shadersDir)
              .filter((f) => !f.startsWith('.') && f.toLowerCase().endsWith('.zip'))
              .sort((a, b) => a.localeCompare(b))[0];
            if (firstPack) {
              setActiveShader(gameDir, firstPack);
              shadersChanged = firstPack;
            }
          }
        }
      }

      this.logger.info(
        'settings',
        `Применён пресет графики «${preset}»: RAM=${ramMb} МиБ, SSRD=${ssrdDistance}, maxFps=${presetPatch.maxFps}${displayRefreshHz ? ` (монитор ${displayRefreshHz} Гц)` : ''}${shadersChanged ? `, шейдеры=${shadersChanged}` : ''}${presetPatch.appliedAreas.length > 0 ? `, конфиги=${presetPatch.appliedAreas.join('; ')}` : ''}`,
      );
      return { ok: true, ramMb, ssrdDistance, maxFps: presetPatch.maxFps, shadersChanged };
    } catch (err) {
      return {
        ok: false,
        ramMb: this.settings.ramMb,
        ssrdDistance: presetSsrdDistance(preset),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async applyCrashQuickFix(
    fixId: CrashQuickFixId,
    targetRamMb?: number,
  ): Promise<{ ok: boolean; error?: string }> {
    if (this.isBusy || this.applyingLauncherUpdate || this.currentGameProc) {
      return { ok: false, error: 'Запуск, обновление или игра уже выполняются.' };
    }
    if (fixId === 'raise-ram') {
      const totalRamMb = Math.floor(os.totalmem() / (1024 * 1024));
      const maxSafeRam = memoryBudget(totalRamMb).upperMb;
      const desired =
        typeof targetRamMb === 'number' && Number.isFinite(targetRamMb)
          ? targetRamMb
          : Math.min(maxSafeRam, Math.max(this.settings.ramMb + 2048, 6144));
      const clamped = Math.min(Math.max(Math.round(desired), 2048), maxSafeRam);
      this.updateSettings({ ramMb: clamped, graphicsPreset: 'custom' });
      this.lastCrash = null;
      this.emitState();
      this.logger.info('orchestrator', `Быстрое исправление сбоя: RAM увеличена до ${clamped} МиБ.`);
      return { ok: true };
    }
    if (fixId === 'verify-files') {
      this.lastCrash = null;
      this.emitState();
      const res = await this.play({ forceVerify: true });
      return { ok: res.ok, error: res.error };
    }
    return { ok: false, error: `Неизвестное быстрое исправление: ${String(fixId)}` };
  }

  async selectProfile(profileId: string): Promise<AppBootstrapState> {
    if (this.isBusy || this.applyingLauncherUpdate || this.currentGameProc) {
      this.logger.warn('orchestrator', 'Переключение сборки заблокировано во время активной загрузки или игры.');
      return this.getBootstrapState();
    }
    this.selectionGeneration++;
    this.adminBridge.disconnect(true);
    this.voiceBridge.disconnect(true);
    this.settings.selectedProfileId = profileId;
    this.saveSettings();
    await this.checkForUpdates();
    await this.pingServer();
    return this.getBootstrapState();
  }

  async applyLauncherUpdate(
    openPathFn: (p: string) => Promise<string>,
    quitAppFn: () => void,
    confirmMacQuitFn?: (version: string) => Promise<boolean>,
  ): Promise<{ ok: boolean; message?: string; error?: string }> {
    if (this.isBusy || this.applyingLauncherUpdate || this.currentGameProc) {
      return { ok: false, error: 'Дождитесь завершения текущей загрузки или закройте Minecraft.' };
    }
    this.applyingLauncherUpdate = true;
    try {
      this.emitProgress({ stage: 'checking-update', message: 'Готовим обновление лаунчера…', percent: -1 });
      const res = await this.updater.downloadAndApplyUpdate(
        openPathFn,
        quitAppFn,
        (dl, tot, src) => {
          this.emitProgress({
            stage: 'checking-update',
            message: 'Загрузка обновления лаунчера…',
            detail: `Источник: ${src}`,
            percent: tot > 0 ? Math.round((dl / tot) * 100) : -1,
            bytesDownloaded: dl,
            bytesTotal: tot,
            source: src,
            cancellable: false,
          });
        },
        confirmMacQuitFn,
        (message, detail) => {
          this.emitProgress({
            stage: 'checking-update',
            message,
            detail,
            percent: 100,
            cancellable: false,
          });
        },
      );
      if (!res.ok) {
        this.emitProgress({
          stage: 'error',
          message: 'Не удалось обновить лаунчер',
          detail: res.error,
          percent: 0,
        });
      } else {
        this.emitProgress({
          stage: 'idle',
          message: 'Готов к запуску',
          percent: 0,
        });
      }
      return res;
    } catch (err) {
      const error = err instanceof Error ? err.message : 'Попробуйте ещё раз.';
      this.emitProgress({ stage: 'error', message: 'Не удалось обновить лаунчер', detail: error, percent: 0 });
      return { ok: false, error };
    } finally {
      this.applyingLauncherUpdate = false;
      this.emitState();
    }
  }

  async checkForUpdates(): Promise<AppBootstrapState> {
    if (this.isBusy) {
      return this.getBootstrapState();
    }
    const gen = this.selectionGeneration;
    const targetProfileId = this.settings.selectedProfileId;
    const feeds = this.getEffectiveFeeds();

    const [packResult, launcherResult] = await Promise.allSettled([
      this.manifestService.fetchPackBundle(feeds, targetProfileId, {
        allowCacheFallback: true,
      }),
      this.updater.checkForUpdate(feeds, this.opts.launcherManifestUrls ?? []),
    ]);

    if (gen !== this.selectionGeneration || this.isBusy) {
      return this.getBootstrapState();
    }

    if (packResult.status === 'fulfilled') {
      const bundle = packResult.value;
      this.channel = bundle.channel;
      this.activeManifest = bundle.manifest;
      this.activeManifestSha256 = bundle.profileRef.manifestSha256;
      this.activeEngineLock = bundle.engineLock;

      const installed = this.syncer.getInstalledManifest(bundle.manifest.instanceId);
      this.offlineModeBanner = bundle.fromCache
        ? installed
          ? `Сборка v${installed.version} установлена. Проверить обновления не удалось.`
          : 'Нет связи с сервером обновлений — для первой установки нужен интернет.'
        : null;

      this.updateDiff = computePackDiff(installed, bundle.manifest, bundle.fromCache);
    } else {
      const err = packResult.reason;
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn('orchestrator', `Проверка обновлений сборки: ${msg}`);
      if (err instanceof LauncherUpdateRequiredError) {
        this.offlineModeBanner = msg;
      } else {
        const installed = this.activeManifest
          ? this.syncer.getInstalledManifest(this.activeManifest.instanceId)
          : null;
        this.offlineModeBanner = installed
          ? `Сборка v${installed.version} установлена. Проверить обновления не удалось.`
          : 'Нет связи с сервером обновлений — для первой установки нужен интернет.';
      }
    }

    if (launcherResult.status === 'fulfilled') {
      this.launcherUpdate = launcherResult.value;
    }

    this.emitState();
    return this.getBootstrapState();
  }

  async pingServer(): Promise<ServerPingResult> {
    const gen = this.selectionGeneration;
    const srv = this.activeManifest?.server ?? DEFAULT_SERVER;
    const res = await pingMinecraftServer(srv.host, srv.port);
    if (gen === this.selectionGeneration) {
      this.serverPing = res;
      this.emitState();
    }
    return res;
  }

  async cancelLaunch(): Promise<void> {
    if (this.launchAbort) {
      this.logger.info('orchestrator', 'Запрошена отмена запуска пользователем.');
      this.emitProgress({
        ...this.progress,
        message: 'Отменяем загрузку…',
        cancellable: false,
      });
      this.launchAbort.abort();
    }
  }

  async killGame(): Promise<void> {
    const proc = this.currentGameProc;
    if (!proc) return;
    this.userKilledGame = true;
    this.logger.warn('orchestrator', 'Принудительное завершение процесса Minecraft.');
    try {
      proc.kill('SIGTERM');
    } catch {
      // ignore ESRCH
    }
    if (process.platform !== 'win32') {
      if (this.killEscalationTimer) clearTimeout(this.killEscalationTimer);
      this.killEscalationTimer = setTimeout(() => {
        this.killEscalationTimer = null;
        if (this.currentGameProc === proc && proc.exitCode === null && !proc.killed) {
          this.logger.warn('orchestrator', 'Minecraft не ответил на SIGTERM — отправляем SIGKILL.');
          try {
            proc.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      }, 4_000);
    }
  }

  clearCrash(): void {
    this.lastCrash = null;
    this.emitState();
  }

  async repairPack(): Promise<PlayResult> {
    return this.play({ forceVerify: true, skipLaunch: true });
  }

  async play(opts?: { forceVerify?: boolean; skipLaunch?: boolean }): Promise<PlayResult> {
    if (this.isBusy || this.applyingLauncherUpdate || this.currentGameProc) {
      return { ok: false, error: 'Запуск, обновление или игра уже выполняются.' };
    }

    this.isBusy = true;
    this.gameWindowReady = false;
    await this.content.abortAndWaitAllInstalls();
    this.lastCrash = null;
    this.launchAbort = new AbortController();
    const signal = this.launchAbort.signal;
    this.displacedMods = [];
    const checkAborted = () => {
      if (signal.aborted) {
        const abortErr = new Error('Загрузка отменена пользователем');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
    };

    try {
      // 1. Auth refresh / offline fallback
      this.emitProgress({
        stage: 'authenticating',
        message: 'Проверка сессии Ely.by…',
        percent: 5,
        cancellable: true,
      });

      const session = await this.auth.ensureSessionForLaunch();
      checkAborted();
      if (session.status === 'invalid') {
        if (session.sessionExpired) {
          this.isBusy = false;
          this.launchAbort = null;
          this.emitProgress({
            stage: 'idle',
            message: 'Сессия Ely.by истекла — выполните вход заново',
            percent: 0,
          });
          this.emitState();
          return { ok: false, sessionExpired: true, error: session.reason };
        }
        throw new Error(session.reason);
      }
      const startAuthGeneration = this.tokenStore.getMeta().generation;
      const account = session.account;
      const rawElyToken =
        session.status === 'valid' || session.status === 'offline-cached'
          ? session.accessToken
          : '';

      // 2. Fetch signed manifest (with verified offline cache fallback)
      this.emitProgress({
        stage: 'fetching-manifest',
        message: 'Проверка обновлений сборки…',
        percent: 12,
        cancellable: true,
      });

      const feeds = this.getEffectiveFeeds();
      const bundle = await this.manifestService.fetchPackBundle(
        feeds,
        this.settings.selectedProfileId,
        { signal, allowCacheFallback: true },
      );
      checkAborted();

      this.channel = bundle.channel;
      this.activeManifest = bundle.manifest;
      this.activeManifestSha256 = bundle.profileRef.manifestSha256;
      this.activeEngineLock = bundle.engineLock;
      const installedBefore = this.syncer.getInstalledManifest(bundle.manifest.instanceId);
      this.offlineModeBanner = bundle.fromCache
        ? installedBefore
          ? `Сборка v${installedBefore.version} установлена. Проверить обновления не удалось.`
          : 'Нет связи с сервером обновлений — для первой установки нужен интернет.'
        : null;

      const manifest = bundle.manifest;
      const gameDir = this.getInstanceGameDir(manifest.instanceId);

      // 3. Recover interrupted journal if any
      this.emitProgress({
        stage: 'recovering',
        message: 'Проверка целостности экземпляра…',
        percent: 15,
        cancellable: false,
      });
      this.syncer.recoverJournalIfNeeded(manifest.instanceId, gameDir);

      if (manifest.copyUserPrefsFrom) {
        const prevDir = path.join(this.opts.dataDir, 'instances', manifest.copyUserPrefsFrom);
        this.syncer.migrateUserPrefsIfNewInstance(prevDir, gameDir);
      }
      checkAborted();

      // 4. Ensure exact-arch Java runtime
      const java = await this.javaManager.ensureJava(manifest.javaMajor, bundle.engineLock, {
        signal,
        onProgress: (p) => this.emitProgress({ ...p, message: `Этап 1/4 · ${p.message}` }),
      });
      checkAborted();

      // 5. Ensure Vanilla Minecraft + Loader (pinned hashes in engineLock!)
      const resolvedVersion = await this.gameEngine.ensureMinecraftAndLoader(
        manifest.minecraft,
        manifest.loader,
        java.executable,
        {
          engineLock: bundle.engineLock,
          signal,
          onProgress: (p) => this.emitProgress({ ...p, message: `Этап 2/4 · ${p.message}` }),
        },
      );
      checkAborted();

      // 6. Sync managed mods & configs transactionally (honor verifyBeforeLaunch & repairPack forceVerify)
      const syncRes = await this.syncer.sync(
        manifest,
        bundle.profileRef.manifestSha256,
        gameDir,
        {
          signal,
          forceVerify: Boolean(opts?.forceVerify || this.settings.verifyBeforeLaunch),
          onProgress: (p) => this.emitProgress({ ...p, message: `Этап 3/4 · ${p.message}` }),
        },
      );
      this.displacedMods = syncRes.displacedMods;
      this.updateDiff = computePackDiff(manifest, manifest, bundle.fromCache);

      // Re-apply saved graphics preset SSRD distance after PackSyncer resets managed ssrd-common.toml (#28)
      const activePreset = this.settings.graphicsPreset;
      if (activePreset === 'low' || activePreset === 'balanced' || activePreset === 'shaders') {
        try {
          writeSsrdDistance(gameDir, presetSsrdDistance(activePreset));
        } catch (err) {
          this.logger.warn(
            'sync',
            `Не удалось применить ssrdDistance пресета ${activePreset}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      // One-time zero-visual-loss baseline tuning (Xaero, SoundPhysics, ParticleRain, LambDynLights)
      try {
        if (applyBaselineWeakPcTuningOnce(gameDir)) {
          this.logger.info('sync', 'Применены базовые оптимизации клиентских конфигов (Xaero / SoundPhysics / ParticleRain).');
        }
      } catch (err) {
        this.logger.warn(
          'sync',
          `Не удалось применить базовые оптимизации конфигов: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      // One-time automatic migration for existing <=8 GiB RAM / <=4-thread CPU hosts on `low` preset:
      // trims RAM 4 GB -> 3 GB (stops Windows 11 swapping), caps Sodium chunk builder threads to 1,
      // lowers RD 8 -> 6, and ensures Iris enableShaders=false.
      if (activePreset === 'low') {
        try {
          const totalRamMb = Math.floor(os.totalmem() / (1024 * 1024));
          const cpuThreads = Math.max(1, (os.cpus() || []).length);
          const displayRefreshHz = this.getDisplayRefreshRateHz();
          const ultra = isUltraWeakHardware({ totalRamMb, cpuThreads });
          if (
            ultra.isUltraWeak &&
            applyUltraWeakMigrationOnce(gameDir, { totalRamMb, cpuThreads, displayRefreshHz })
          ) {
            setActiveShader(gameDir, null);
            if (ultra.isTightRam && this.settings.ramMb >= 4096) {
              this.settings = { ...this.settings, ramMb: 3072 };
              this.saveSettings();
              this.emitState();
            }
            this.logger.info(
              'sync',
              `Применена авто-оптимизация для слабого ПК (${totalRamMb} МиБ RAM, ${cpuThreads} потоков): RAM=${this.settings.ramMb} МиБ, RD=6, Sodium chunk_builder_threads=${ultra.isLowThreadCpu ? 1 : 0}.`,
            );
          }
          const fpsCapRes = applyDisplayFpsCapOnce(gameDir, displayRefreshHz);
          if (fpsCapRes.applied) {
            this.logger.info(
              'sync',
              `Авто-лимит FPS по герцовке экрана (${displayRefreshHz} Гц): maxFps ${fpsCapRes.previousMaxFps ?? 'default'} -> ${fpsCapRes.targetMaxFps}.`,
            );
          }
          if (healSodiumRenderAheadLimit(gameDir)) {
            this.logger.info('sync', 'Sodium cpu_render_ahead_limit скорректирован 1 -> 2 (убирает glClientWaitSync на встройках Intel).');
          }
        } catch (err) {
          this.logger.warn(
            'sync',
            `Не удалось применить авто-оптимизацию для ≤8 ГБ / ≤4 потоков: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      try {
        const hostPort = `${manifest.server.host}:${manifest.server.port}`;
        const legacyHostPorts = [
          `${DEFAULT_SERVER.host}:${DEFAULT_SERVER.port}`,
          ...(installedBefore
            ? [`${installedBefore.server.host}:${installedBefore.server.port}`]
            : []),
        ];
        const renamed = ensureServerEntryName(
          path.join(gameDir, 'servers.dat'),
          hostPort,
          manifest.server.name,
          [],
          legacyHostPorts,
        );
        if (renamed) {
          this.logger.info('sync', `Обновлена запись сервера в servers.dat -> «${manifest.server.name}» (${hostPort})`);
        }
      } catch (err) {
        this.logger.warn('sync', `Не удалось обновить servers.dat: ${err instanceof Error ? err.message : String(err)}`);
      }
      checkAborted();

      if (opts?.skipLaunch) {
        this.emitProgress({
          stage: 'idle',
          message: `Проверка завершена (${syncRes.downloadedFiles} докачано)`,
          percent: 100,
        });
        this.isBusy = false;
        this.launchAbort = null;
        this.emitState();
        return { ok: true };
      }

      // 7. Preflight: authlib-injector only when ely-online
      this.emitProgress({
        stage: 'preflight',
        message: 'Подготовка авторизации и запуск JVM…',
        percent: 95,
        cancellable: true,
      });

      let authlibJarPath: string | undefined;
      let prefetchedMeta: string | null = null;
      const shouldPassElyToken = manifest.authMode === 'ely-online' && account.type === 'ely';
      if (shouldPassElyToken) {
        authlibJarPath = await this.gameEngine.ensureAuthlibInjector(bundle.engineLock, signal);
        const cachedMeta = this.auth.getCachedPrefetchedAuthlibMeta();
        if (cachedMeta) {
          prefetchedMeta = cachedMeta;
          // Refresh cached Ely.by Yggdrasil metadata asynchronously without blocking launch!
          if (session.status === 'valid') {
            this.auth.refreshPrefetchedAuthlibMeta().catch(() => {});
          }
        } else if (session.status === 'valid') {
          prefetchedMeta = await this.auth.refreshPrefetchedAuthlibMeta();
        }
      }
      checkAborted();

      // Ensure user did not log out or switch accounts while downloads ran (M7)
      const currentMeta = this.tokenStore.getMeta();
      if (currentMeta.generation !== startAuthGeneration || !currentMeta.account || currentMeta.account.uuid !== account.uuid) {
        throw new Error('Аккаунт был изменён или выполнен выход во время подготовки запуска.');
      }

      // 8. Spawn Minecraft JVM (never leak Ely token in offline-server / offline modes!)
      if (!this.settings.keepVoiceBridgeOnLaunch) {
        this.voiceBridge.disconnect();
      } else {
        this.logger.info('voice', 'Голосовой мост лаунчера оставлен подключённым на время игры (TCP-режим).');
      }
      this.userKilledGame = false;
      this.emitProgress({
        stage: 'launching',
        message: `Этап 4/4 · Запуск ${manifest.displayName}…`,
        detail: `${manifest.minecraft} · ${manifest.loader.type} ${manifest.loader.version}`,
        percent: 99,
        cancellable: false,
      });

      const quickPlayMultiplayer = this.settings.quickPlayOnLaunch
        ? `${manifest.server.host}:${manifest.server.port}`
        : undefined;

      const proc = await this.gameEngine.launchGame({
        manifest,
        resolvedVersion,
        gameDir,
        javaPath: java.executable,
        ramMb: this.settings.ramMb,
        account,
        accessToken: shouldPassElyToken ? rawElyToken : '0',
        authlibJarPath,
        prefetchedElyMetaBase64: prefetchedMeta,
        customJvmArgs: this.settings.customJvmArgs,
        quickPlayMultiplayer,
        onWindowReady: () => {
          this.gameWindowReady = true;
          this.emitProgress({
            stage: 'running',
            message: 'Игра запущена',
            detail: `${manifest.server.host}:${manifest.server.port}`,
            percent: 100,
          });
          if (this.opts.onGameStarted) {
            this.opts.onGameStarted({ ...this.settings });
          } else if (this.settings.closeOnLaunch) {
            this.opts.onCloseForLaunch?.();
          }
          this.emitState();
        },
        onExit: ({ code, signal: exitSignal, crashReportLocation }) => {
          if (this.killEscalationTimer) {
            clearTimeout(this.killEscalationTimer);
            this.killEscalationTimer = null;
          }
          const wasUserKill = this.userKilledGame;
          const startedAt = this.lastGameStartedAtMs;
          this.systemLoadMonitor.stop();
          this.userKilledGame = false;
          this.currentGameProc = null;
          this.gameWindowReady = false;
          this.isBusy = false;
          this.opts.onGameExited?.();

          const isAbnormalExit = !wasUserKill && ((code !== 0 && code !== null) || exitSignal !== null);
          if (isAbnormalExit) {
            const recentTail = this.logger
              .getRecent()
              .filter((e) => e.source === 'minecraft' || e.level === 'error')
              .slice(-40)
              .map((e) => e.text)
              .join('\n');
            let crashText = recentTail;
            if (crashReportLocation && fs.existsSync(crashReportLocation)) {
              try {
                crashText += '\n' + fs.readFileSync(crashReportLocation, 'utf8').slice(0, 4000);
              } catch {
                // ignore unreadable crash file
              }
            }
            const totalRamMb = Math.floor(os.totalmem() / (1024 * 1024));
            const diagnosis = diagnoseMinecraftCrash(code ?? -1, crashText, crashReportLocation, {
              signal: exitSignal,
              currentRamMb: this.settings.ramMb,
              recommendedRamMb: manifest.recommendedRamMb,
              totalRamMb,
            });
            this.lastCrash = diagnosis;
            this.emitProgress({
              stage: 'error',
              message: diagnosis.title,
              detail: diagnosis.probableCause,
              percent: 0,
            });
          } else {
            this.lastCrash = null;
            this.emitProgress({
              stage: 'idle',
              message: 'Готов к запуску',
              percent: 0,
            });
          }
          this.emitState();

          const sessionDurationMs = startedAt > 0 ? Date.now() - startedAt : 0;
          if (
            this.settings.btTelemetryAutoSend &&
            this.auth.getCurrentAccount()?.type === 'ely' &&
            (isAbnormalExit || sessionDurationMs >= 20_000) &&
            Date.now() - this.lastAutoDiagSentAtMs >= 60_000
          ) {
            this.lastAutoDiagSentAtMs = Date.now();
            this.submitDiagnosticsReport({
              trigger: isAbnormalExit ? 'crash' : 'auto-session',
              category: isAbnormalExit ? 'crash' : 'other',
              note: isAbnormalExit ? 'Автоматический краш-отчёт БТ' : 'Автоотправка БТ-телеметрии после сессии',
            }).catch(() => {});
          }
        },
      });

      this.currentGameProc = proc;
      this.lastGameStartedAtMs = Date.now();
      this.systemLoadMonitor.start(proc.pid, gameDir);
      this.launchAbort = null;
      this.emitProgress({
        stage: 'running',
        message: 'Открываем Minecraft…',
        detail: 'Загружаются моды',
        percent: -1,
      });
      this.emitState();
      return { ok: true };
    } catch (err) {
      const isCancelled = signal.aborted || (err instanceof Error && err.name === 'AbortError');
      this.currentGameProc = null;
      this.gameWindowReady = false;
      this.isBusy = false;
      this.launchAbort = null;

      if (isCancelled) {
        this.logger.info('orchestrator', 'Запуск отменён пользователем.');
        this.emitProgress({
          stage: 'idle',
          message: 'Загрузка отменена',
          percent: 0,
        });
        this.emitState();
        return { ok: false, cancelled: true };
      }

      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error('orchestrator', `Ошибка запуска: ${msg}`);
      this.emitProgress({
        stage: 'error',
        message: 'Не удалось запустить игру',
        detail: msg,
        percent: 0,
      });
      this.emitState();
      return { ok: false, error: msg };
    }
  }

  async getDiagnosticsPreview(): Promise<DiagPreviewInfo> {
    const gameDir = this.getInstanceGameDir();
    const account = this.auth.getCurrentAccount();
    const bluemapUrl = this.activeManifest?.server?.bluemapUrl ?? DEFAULT_SERVER.bluemapUrl;
    return buildDiagnosticsPreview({
      gameDir,
      settings: this.settings,
      lastCrash: this.lastCrash,
      account: account ? { type: account.type, username: account.username } : null,
      hasServerEndpoint: Boolean(bluemapUrl),
      liveSystemLoad: this.systemLoadMonitor.getLatestSnapshot(gameDir),
      displayRefreshHz: this.getDisplayRefreshRateHz(),
    });
  }

  async submitDiagnosticsReport(req: DiagSubmitRequest): Promise<DiagSubmitResult> {
    const gameDir = this.getInstanceGameDir();
    const bluemapUrl = this.activeManifest?.server?.bluemapUrl ?? DEFAULT_SERVER.bluemapUrl;
    const token = this.tokenStore.getAccessToken();
    const report = await collectDiagnosticsReport({
      gameDir,
      logger: this.logger,
      appVersion: this.opts.appVersion,
      settings: this.settings,
      manifest: this.activeManifest,
      lastCrash: this.lastCrash,
      trigger: req.trigger ?? (req.category === 'crash' ? 'crash' : 'manual'),
      category: req.category ?? 'other',
      note: req.note ?? '',
      sparkUrlOverride: req.sparkUrl,
      extraSecrets: token ? [token] : [],
      liveSystemLoad: this.systemLoadMonitor.getLatestSnapshot(gameDir),
      displayRefreshHz: this.getDisplayRefreshRateHz(),
    });
    return uploadDiagnosticsReport({
      bluemapUrl,
      auth: this.auth,
      logger: this.logger,
      report,
    });
  }

  exportDiagnostics(destZipPath: string): string {
    const gameDir = this.getInstanceGameDir();
    return this.logger.exportDiagnosticsZip(destZipPath, gameDir, {
      appVersion: this.opts.appVersion,
      platform: process.platform,
      arch: process.arch,
      settings: this.settings,
      activeProfile: this.activeManifest?.profileId,
      installedVersion: this.activeManifest?.version,
      minecraft: this.activeManifest?.minecraft,
      loader: this.activeManifest?.loader,
      accountType: this.auth.getCurrentAccount()?.type ?? 'none',
    });
  }
}
