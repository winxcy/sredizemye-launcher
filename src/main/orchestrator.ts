import { isGraphicsPreset, presetFps } from '../shared/graphics';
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
  LauncherSettings,
  LauncherUpdateInfo,
  LaunchProgress,
  LaunchDestination,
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
import { DownloadRate } from '../shared/download-rate';
import { computePackDiff, type FetchedPackBundle, LauncherUpdateRequiredError, ManifestSecurityError, ManifestService } from './sync/manifest';
import { PackSyncer } from './sync/pack-syncer';
import { packForSession, sharedPack } from './sync/replay-mod';
import { ensureServerEntryName } from './sync/servers-dat';
import { JavaRuntimeManager } from './runtime/java-manager';
import { validateCustomJvmArgs, XmclGameEngine } from './runtime/xmcl-engine';
import { runnerBoard } from './runner-board';
import { readFriends, statusForLauncher } from './friends';
import { pingMinecraftServer } from './network/server-ping';
import { Ed25519LauncherUpdater } from './updater/ed25519-updater';
import { VoiceBridgeClient } from './voice/voice-bridge-client';
import { ModrinthContentManager } from './content/modrinth-content';
import { evaluateWeakPcHardware, isUltraWeakHardware } from './content/graphics-presets';
import { GraphicsProfile } from './content/graphics-profile';
import { AdminSecretsStore } from './admin/admin-secrets';
import { AdminBridgeClient } from './admin/admin-bridge-client';
import { AdminGitHubPublisher } from './admin/admin-github-publisher';
import { PterodactylClient } from './admin/pterodactyl-client';
import {
  buildDiagnosticsPreview,
  collectDiagnosticsReport,
  readClientPerfTelemetry,
  detectPhysicalGpus,
} from './diag/diagnostics-collector';
import { uploadDiagnosticsReport } from './diag/diag-uploader';
import { summarizeGame } from './diag/game-summary';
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
  localDevFeed?: string;
  launcherManifestUrls?: string[];
  onCloseForLaunch?: () => void;
  onGameStarted?: (settings: LauncherSettings) => void;
  onGameExited?: () => void;
  getWindowMaximized?: () => boolean;
  getDisplayRefreshRateHz?: () => number | undefined;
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
  private serverPing: {key:string; result:ServerPingResult} | null = null;
  private pendingPing?: { key: string; promise: Promise<ServerPingResult> };
  private pendingUpdate?: { key: string; promise: Promise<AppBootstrapState> };
  private launchContext?: Pick<LaunchProgress, 'startedAt' | 'repair' | 'destination'>;
  private offlineModeBanner: string | null = null;
  private packProblem?: AppBootstrapState['packProblem'];
  private displacedMods: string[] = [];
  private lastCrash: CrashDiagnosis | null = null;
  private detectedWeakPcAdvice: WeakPcAdvice | null = null;
  private hardwareDetection?: Promise<void>;
  private graphicsWarning?: string;

  private progress: LaunchProgress = {
    stage: 'idle',
    message: 'Готов к запуску',
    percent: 0,
  };

  private currentGameProc: ChildProcess | null = null;
  private lastGameStartedAtMs = 0;
  private lastSession?: AppBootstrapState['lastSession'];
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
    if (!this.opts.isPackaged && this.opts.localDevFeed) raw.push(this.opts.localDevFeed);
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
        const saved = JSON.parse(fs.readFileSync(this.settingsPath, 'utf8')) as Partial<LauncherSettings>;
        const cleanedSavedFeeds = Array.isArray(saved.feedBaseUrls)
          ? saved.feedBaseUrls.filter((u) => typeof u === 'string' && !this.isPlaceholderFeed(u))
          : [];
        return {
          ...defaults,
          ...saved,
          graphicsAuto: typeof saved.graphicsAuto === 'boolean' ? saved.graphicsAuto : defaults.graphicsAuto,
          createOptimized: saved.createOptimized === true,
          graphicsPreset: isGraphicsPreset(saved.graphicsPreset) || saved.graphicsPreset === 'custom'
            ? saved.graphicsPreset : defaults.graphicsPreset,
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
      this.activeManifest = sharedPack(cachedManifest);
      this.activeManifestSha256 = ref.manifestSha256;
      this.activeEngineLock = this.manifestService.getCachedEngineLock(cachedManifest.engineLockSha256);
      const installed = this.syncer.getInstalledManifest(cachedManifest.instanceId);
      this.updateDiff = computePackDiff(installed && sharedPack(installed), this.activeManifest, true);
    }
  }

  startBackgroundPolling(): void {
    if (this.pollTimer || this.startPollTimer) return;
    this.startPollTimer = setTimeout(() => {
      this.startPollTimer = null;
      this.checkForUpdates().catch(() => {});
      this.hardwareDetection ??= this.detectWeakPcHardwareAsync();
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
    if (p.stage === 'idle' || p.stage === 'error') this.launchContext = undefined;
    if (this.launchContext) p = { ...p, ...this.launchContext };
    if (this.launchAbort?.signal.aborted && p.stage !== 'idle' && p.stage !== 'error') return;
    const now = Date.now();
    if (p.bytesDownloaded !== undefined && p.percent < 100 && (!p.bytesTotal || p.bytesDownloaded < p.bytesTotal)) {
      p = { ...p, transferAt: now };
    }
    const changed = this.progress.cancellable !== p.cancellable ||
      (this.progress.percent < 0) !== (p.percent < 0) || (this.progress.message !== p.message && p.percent < 0);
    this.progress = p;
    const isTerminalOrStageChange =
      changed || p.stage !== this.lastProgressStage || p.percent >= 100 || p.stage === 'idle' || p.stage === 'running' || p.stage === 'error';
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

  screenshotGameDir(profileId?: string): string {
    if (profileId !== undefined && profileId !== this.activeManifest?.profileId) {
      throw new Error('Сезон изменился. Откройте галерею заново.');
    }
    return this.getInstanceGameDir();
  }

  private async detectWeakPcHardwareAsync(): Promise<void> {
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
        this.logger.info('hardware', advice.reason + ' · ' + advice.recommendedPreset);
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
      lastSession: this.lastSession,
      isGameRunning: this.currentGameProc !== null,
      isGameWindowReady: this.gameWindowReady,
      isWindowMaximized: this.opts.getWindowMaximized?.() ?? false,
      serverPing: this.serverPing && this.serverPing.key===this.serverScope() ? this.serverPing.result : null,
      offlineModeBanner: this.offlineModeBanner,
      packProblem: this.packProblem,
      displacedMods: [...this.displacedMods],
      lastCrash: this.lastCrash,
      weakPcAdvice:
        this.detectedWeakPcAdvice &&
        this.settings.graphicsPreset !== 'economy' &&
        this.settings.graphicsPreset !== this.detectedWeakPcAdvice.recommendedPreset &&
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
    if (res.ok) {
      this.lastSession = undefined;
      this.serverPing = null;
    }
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
    if (res.ok) {
      this.lastSession = undefined;
      this.serverPing = null;
    }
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
    this.lastSession = undefined;
    this.serverPing = null;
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
      if (!isGraphicsPreset(patch.graphicsPreset) && patch.graphicsPreset !== 'custom') {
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

    for (const key of ['graphicsAuto', 'createOptimized', 'reduceEffects'] as const) {
      if (patch[key] !== undefined) {
        if (typeof patch[key] !== 'boolean') throw new Error('Некорректное значение ' + key);
        next[key] = patch[key];
      }
    }
    if (patch.shaderChoice !== undefined && (patch.graphicsPreset !== 'shaders' || typeof patch.shaderChoice !== 'string')) {
      throw new Error('Выберите пакет шейдеров.');
    }
    if (patch.graphicsAuto === undefined && (patch.graphicsPreset || next.graphicsPreset !== this.settings.graphicsPreset)) {
      next.graphicsAuto = false;
    }
    if (next.hideToTrayOnLaunch) next.closeOnLaunch = false;
    const preset = isGraphicsPreset(patch.graphicsPreset) ? patch.graphicsPreset : undefined;
    if (preset || Boolean(next.createOptimized) !== Boolean(this.settings.createOptimized)) {
      this.assertGraphicsUnlocked();
      if (preset && patch.ramMb === undefined) next.ramMb = presetMemoryMb(totalRamMb, preset);
      const gameDir = this.getInstanceGameDir();
      if (this.activeManifest?.copyUserPrefsFrom) {
        const prevDir = path.join(this.opts.dataDir, 'instances', this.activeManifest.copyUserPrefsFrom);
        this.syncer.migrateUserPrefsIfNewInstance(prevDir, gameDir);
      }
      this.graphicsProfile(gameDir).apply(this.settings, next, this.commitSettings, {
        createOnly: !preset, shaderChoice: patch.shaderChoice,
      });
      this.graphicsWarning = undefined;
    } else {
      this.commitSettings(next);
    }
    this.net.setMode(next.mirrorMode);
    this.emitState();
    return { ...this.settings };
  }

  private commitSettings = (next: LauncherSettings) => {
    const previous = this.settings;
    this.settings = next;
    try { this.saveSettings(); }
    catch (error) {
      this.settings = previous;
      throw error;
    }
  };

  private assertGraphicsUnlocked() {
    if (this.isBusy || this.applyingLauncherUpdate || this.currentGameProc) {
      throw new Error('Закройте Minecraft и дождитесь завершения загрузок перед сменой пресета.');
    }
  }

  private graphicsProfile(gameDir = this.getInstanceGameDir()) {
    const hw = {
      totalRamMb: Math.floor(os.totalmem() / (1024 * 1024)),
      cpuThreads: Math.max(1, os.cpus().length),
      displayRefreshHz: this.getDisplayRefreshRateHz(),
    };
    const fallback = this.detectedWeakPcAdvice?.recommendedPreset ??
      (isUltraWeakHardware(hw).isUltraWeak ? 'economy' : 'balanced');
    return new GraphicsProfile(gameDir, path.dirname(this.settingsPath), hw, fallback);
  }

  getGraphicsStatus() {
    const status = this.graphicsProfile().status(this.settings);
    return { ...status, warning: status.warning ?? this.graphicsWarning };
  }

  restoreGraphics() {
    this.assertGraphicsUnlocked();
    this.graphicsProfile().restore(this.settings, this.commitSettings);
    this.graphicsWarning = undefined;
    this.emitState();
    return { ...this.settings };
  }

  async applyGraphicsPreset(preset: GraphicsPreset): Promise<GraphicsPresetResult> {
    try {
      if (!isGraphicsPreset(preset)) throw new Error('Неизвестный пресет графики');
      const before = this.getGraphicsStatus();
      const { ramMb } = this.updateSettings({ graphicsPreset: preset });
      const active = preset === 'shaders' ? before.selectedShader : null;
      return {
        ok: true, ramMb, maxFps: presetFps(preset, before.cpuThreads, before.displayHz),
        shadersChanged: before.activeShader === active ? undefined : active ?? 'disabled',
      };
    } catch (err) {
      return { ok: false, ramMb: this.settings.ramMb, error: err instanceof Error ? err.message : String(err) };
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
    this.lastSession = undefined;
    this.serverPing = null;
    this.adminBridge.disconnect(true);
    this.voiceBridge.disconnect(true);
    this.settings.selectedProfileId = profileId;
    this.saveSettings();
    await this.checkForUpdates();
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
      const rate = new DownloadRate();
      const res = await this.updater.downloadAndApplyUpdate(
        openPathFn,
        quitAppFn,
        (dl, tot, src, received) => {
          this.emitProgress({
            stage: 'checking-update',
            message: 'Загрузка обновления лаунчера…',
            detail: `Источник: ${src}`,
            percent: tot > 0 ? Math.min(99, Math.floor((dl / tot) * 100)) : -1,
            speedBps: rate.record(received),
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
    if (this.isBusy || this.applyingLauncherUpdate) return this.getBootstrapState();
    const key = JSON.stringify([this.selectionGeneration, this.getEffectiveFeeds(), this.settings.mirrorMode]);
    if (this.pendingUpdate?.key === key) return this.pendingUpdate.promise;
    const promise = this.refreshUpdates();
    this.pendingUpdate = { key, promise };
    try { return await promise; }
    finally { if (this.pendingUpdate?.promise === promise) this.pendingUpdate = undefined; }
  }

  private adoptPack(bundle: FetchedPackBundle): PackManifest | null {
    const { manifest, channel, profileRef, engineLock, fromCache } = bundle;
    const prior = this.activeManifest?.server ?? DEFAULT_SERVER;
    const next = manifest.server;
    if (prior.host !== next.host || prior.port !== next.port ||
        this.activeManifest?.instanceId !== manifest.instanceId || this.activeManifest.profileId !== manifest.profileId) {
      this.serverPing = null;
      this.lastSession = undefined;
    }
    this.channel = channel;
    this.activeManifest = sharedPack(manifest);
    this.activeManifestSha256 = profileRef.manifestSha256;
    this.activeEngineLock = engineLock;
    const installed = this.syncer.getInstalledManifest(manifest.instanceId);
    this.packProblem = undefined;
    this.offlineModeBanner = fromCache ? this.offlineMessage(installed) : null;
    this.updateDiff = computePackDiff(installed && sharedPack(installed), this.activeManifest, fromCache);
    return installed;
  }

  private offlineMessage(installed: PackManifest | null): string {
    return installed
      ? `Сборка v${installed.version} установлена. Проверить обновления не удалось.`
      : 'Нет связи с сервером обновлений — для первой установки нужен интернет.';
  }

  private async refreshUpdates(): Promise<AppBootstrapState> {
    const gen = this.selectionGeneration;
    const profileId = this.settings.selectedProfileId;
    const mode = this.settings.mirrorMode;
    const feeds = this.getEffectiveFeeds();
    const isCurrent = () => gen === this.selectionGeneration && !this.isBusy && !this.applyingLauncherUpdate &&
      mode === this.settings.mirrorMode && JSON.stringify(feeds) === JSON.stringify(this.getEffectiveFeeds());

    // A slow installer mirror must not delay the verified pack, or vice versa.
    const pack = this.manifestService.fetchPackBundle(feeds, profileId, { allowCacheFallback: true }).then(
      bundle => {
        if (!isCurrent()) return;
        this.adoptPack(bundle);
        this.emitState();
      },
      err => {
        if (!isCurrent()) return;
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn('orchestrator', `Проверка обновлений сборки: ${msg}`);
        const installed = this.activeManifest ? this.syncer.getInstalledManifest(this.activeManifest.instanceId) : null;
        this.packProblem = err instanceof LauncherUpdateRequiredError ? 'launcher-required'
          : err instanceof ManifestSecurityError ? 'verification' : undefined;
        this.offlineModeBanner = this.packProblem ? msg : this.offlineMessage(installed);
        this.emitState();
      },
    );
    const launcher = this.updater.checkForUpdate(feeds, this.opts.launcherManifestUrls ?? []).then(
      result => {
        if (!isCurrent()) return;
        const notify = this.launcherUpdate?.available || result.available;
        this.launcherUpdate = result;
        if (notify) this.emitState();
      },
      err => this.logger.warn('updater', `Не удалось проверить обновление лаунчера: ${String(err)}`),
    );
    await Promise.all([pack, launcher]);
    return this.getBootstrapState();
  }

  async runnerBoard(replay?: string) {
    if (replay !== undefined && (this.isBusy || this.applyingLauncherUpdate || this.currentGameProc)) {
      return { error: 'Во время запуска Minecraft отправка недоступна.' };
    }
    return runnerBoard(this.activeManifest?.server ?? DEFAULT_SERVER, this.auth, this.getFriends(), replay);
  }

  getFriends() {
    const profile = this.activeManifest;
    const account = this.auth.getCurrentAccount();
    if (!account || !profile || profile.profileId !== this.settings.selectedProfileId) return null;
    return readFriends(this.getInstanceGameDir(profile.instanceId), account.uuid, profile.profileId, profile.server);
  }

  // Results, including in-flight probes, belong to this one login and instance.
  private serverScope() {
    const profile=this.activeManifest;
    const server=profile?.server??DEFAULT_SERVER;
    const meta=this.tokenStore.getMeta();
    return JSON.stringify([this.selectionGeneration,profile?.profileId,profile?.instanceId,
      this.settings.selectedProfileId,meta.account?.uuid,meta.generation,server.host,server.port]);
  }

  async pingServer(): Promise<ServerPingResult> {
    const srv = this.activeManifest?.server ?? DEFAULT_SERVER;
    const account = this.auth.getCurrentAccount()?.uuid;
    const key = this.serverScope();
    if (this.pendingPing?.key === key) return this.pendingPing.promise;
    const isCurrent = () => key===this.serverScope();
    const promise = pingMinecraftServer(srv.host, srv.port).then(probe =>
      statusForLauncher(probe, isCurrent() && account && probe.online ? this.getFriends() : undefined));
    this.pendingPing = { key, promise };
    try {
      const res = await promise;
      if (isCurrent()) {
        // The requester already receives the result. Avoid resending the pack, skin and cape on each ping.
        this.serverPing = {key,result:res};
      }
      return res;
    } finally {
      if (this.pendingPing?.promise === promise) this.pendingPing = undefined;
    }
  }

  async cancelLaunch(): Promise<void> {
    if (this.launchAbort && !this.launchAbort.signal.aborted) {
      this.logger.info('orchestrator', 'Запрошена отмена запуска пользователем.');
      this.emitProgress({
        stage: this.progress.stage,
        percent: -1,
        message: 'Отменяем загрузку…',
        cancellable: false,
      });
      this.launchAbort.abort();
    }
  }

  async killGame(): Promise<void> {
    const proc = this.currentGameProc;
    if (!proc || this.userKilledGame || proc.exitCode !== null || proc.signalCode !== null) return;
    const previous = this.progress;
    this.userKilledGame = true;
    this.emitProgress({ stage: 'running', message: 'Завершаем Minecraft…', percent: -1, stopping: true });
    this.logger.warn('orchestrator', 'Принудительное завершение процесса Minecraft.');
    const send = (signal: NodeJS.Signals) => {
      if (this.currentGameProc !== proc || proc.exitCode !== null || proc.signalCode !== null) return true;
      try {
        if (proc.kill(signal)) return true;
      } catch {
        // Restore the available controls if the OS refuses the signal.
      }
      if (this.currentGameProc !== proc) return true;
      this.userKilledGame = false;
      this.logger.error('orchestrator', `Не удалось отправить ${signal} процессу Minecraft.`);
      this.emitProgress(previous);
      return false;
    };
    if (!send('SIGTERM')) throw new Error('Не удалось завершить Minecraft');
    if (process.platform !== 'win32' && this.currentGameProc === proc) {
      if (this.killEscalationTimer) clearTimeout(this.killEscalationTimer);
      this.killEscalationTimer = setTimeout(() => {
        this.killEscalationTimer = null;
        // ChildProcess.killed only means the first signal was sent.
        if (this.currentGameProc === proc && proc.exitCode === null && proc.signalCode === null) {
          this.logger.warn('orchestrator', 'Minecraft не ответил на SIGTERM — отправляем SIGKILL.');
          send('SIGKILL');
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

  async play(opts?: { forceVerify?: boolean; skipLaunch?: boolean; destination?: LaunchDestination }): Promise<PlayResult> {
    if (this.isBusy || this.applyingLauncherUpdate || this.currentGameProc) {
      return { ok: false, error: 'Запуск, обновление или игра уже выполняются.' };
    }

    this.selectionGeneration++; // Ignore background checks started before this launch.
    this.isBusy = true;
    this.gameWindowReady = false;
    const destination = opts?.destination ?? (this.settings.quickPlayOnLaunch ? 'server' : 'menu');
    this.launchContext = { startedAt: Date.now(), repair: Boolean(opts?.skipLaunch), destination };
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
      this.emitProgress({ stage: 'authenticating', message: 'Подготовка файлов…', percent: -1, cancellable: true });
      await this.content.abortAndWaitAllInstalls();
      checkAborted();
      // 1. Auth refresh / offline fallback
      this.emitProgress({
        stage: 'authenticating',
        message: 'Проверка сессии Ely.by…',
        percent: -1,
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
        percent: -1,
        cancellable: true,
      });

      const feeds = this.getEffectiveFeeds();
      const bundle = await this.manifestService.fetchPackBundle(
        feeds,
        this.settings.selectedProfileId,
        { signal, allowCacheFallback: true },
      );
      checkAborted();

      const installedBefore = this.adoptPack(bundle);
      // Sync the session-specific file list even for repair and warm launches.
      // PackSyncer removes a previously managed Replay Mod before a different user plays.
      const manifest = packForSession(bundle.manifest, session);
      const gameDir = this.getInstanceGameDir(manifest.instanceId);

      // 3. Recover interrupted journal if any
      this.emitProgress({
        stage: 'recovering',
        message: 'Проверка целостности экземпляра…',
        percent: -1,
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
        onProgress: (p) => this.emitProgress(p),
      });
      checkAborted();

      // 5. Ensure Vanilla Minecraft + Loader (pinned hashes in engineLock!)
      this.emitProgress({ stage: 'installing-minecraft', message: 'Проверка Minecraft…', percent: -1, cancellable: true });
      const resolvedVersion = await this.gameEngine.ensureMinecraftAndLoader(
        manifest.minecraft,
        manifest.loader,
        java.executable,
        {
          engineLock: bundle.engineLock,
          signal,
          onProgress: (p) => this.emitProgress(p),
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
          onProgress: (p) => this.emitProgress(p),
        },
      );
      this.displacedMods = syncRes.displacedMods;
      this.updateDiff = computePackDiff(manifest, manifest, bundle.fromCache);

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

      // Config seeds arrive during sync. Complete only newly available files on later launches.
      try {
        if (!fs.existsSync(path.join(gameDir, 'options.txt')) || this.settings.graphicsAuto) {
          await (this.hardwareDetection ??= this.detectWeakPcHardwareAsync());
        }
        checkAborted();
        this.graphicsProfile(gameDir).prepareForLaunch(this.settings, this.commitSettings);
        this.graphicsWarning = undefined;
      } catch (err) {
        checkAborted();
        this.graphicsWarning = 'Не удалось применить графику. ' + (err instanceof Error ? err.message : String(err));
        this.logger.warn('sync', this.graphicsWarning);
      }
      checkAborted();

      // 7. Preflight: authlib-injector only when ely-online
      this.emitProgress({
        stage: 'preflight',
        message: 'Подготовка авторизации и запуск JVM…',
        percent: -1,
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
        message: `Запуск ${manifest.displayName}…`,
        detail: `${manifest.minecraft} · ${manifest.loader.type} ${manifest.loader.version}`,
        percent: -1,
        cancellable: false,
      });

      const quickPlayMultiplayer = destination === 'server'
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
        onStartup: detail => {
          if (!this.gameWindowReady && this.currentGameProc && !this.userKilledGame) {
            this.emitProgress({ stage: 'running', message: 'Открываем Minecraft…', detail, percent: -1 });
          }
        },
        onWindowReady: () => {
          if (this.userKilledGame || this.gameWindowReady) return;
          this.gameWindowReady = true;
          this.emitProgress({
            stage: 'running',
            message: 'Игра запущена',
            detail: quickPlayMultiplayer,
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
          this.serverPing = null;
          this.gameWindowReady = false;
          this.isBusy = false;
          this.opts.onGameExited?.();

          const isAbnormalExit = !wasUserKill && ((code !== 0 && code !== null) || exitSignal !== null);
          if (!isAbnormalExit && this.auth.getCurrentAccount()?.uuid === account.uuid) {
            this.lastSession = summarizeGame(readClientPerfTelemetry(gameDir), startedAt);
          }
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

      this.lastSession = undefined;
      this.currentGameProc = proc;
      this.lastGameStartedAtMs = Date.now();
      this.systemLoadMonitor.start(proc.pid, gameDir);
      this.launchAbort = null;
      this.emitProgress({
        stage: 'running',
        message: 'Открываем Minecraft…',
        detail: 'Запускается Java',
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
      if (err instanceof ManifestSecurityError) {
        this.packProblem = err instanceof LauncherUpdateRequiredError ? 'launcher-required' : 'verification';
        this.offlineModeBanner = msg;
      }
      this.logger.error('orchestrator', `Ошибка запуска: ${msg}`);
      this.emitProgress({
        stage: 'error',
        message: opts?.skipLaunch ? 'Не удалось восстановить сборку' : 'Не удалось запустить игру',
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
    try {
      const { differences } = this.getGraphicsStatus();
      if (differences.length) report.meta.graphicsDifferences = differences;
    } catch {
      // A broken preset history must not prevent submitting a diagnostic report.
    }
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
