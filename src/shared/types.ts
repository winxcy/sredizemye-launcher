export type LoaderType = 'neoforge' | 'fabric' | 'forge' | 'vanilla';
export type AuthMode = 'ely-online' | 'ely-offline-server' | 'offline';
export type MirrorMode = 'auto' | 'china' | 'official';
export type FilePolicy = 'managed' | 'seed-once';

export interface LoaderSpec {
  type: LoaderType;
  version: string; // e.g. "21.1.268" for neoforge, "0.16.10" for fabric, "" for vanilla
}

export interface ServerEndpoint {
  name: string;
  host: string;
  port: number;
  bluemapUrl?: string;
  adminBridgePublicKey?: string;
}

export interface PackFileEntry {
  path: string; // relative POSIX path inside gameDir (e.g. "mods/create-1.21.1-6.0.10.jar")
  policy: FilePolicy;
  size: number;
  sha256: string;
  sha1?: string;
  urls: string[]; // immutable HTTPS URLs (primary + optional mirrors)
}

export interface JavaArtifactSpec {
  major: number;
  version: string;
  arch: 'x64' | 'arm64';
  platform: 'win32' | 'darwin' | 'linux';
  archiveType: 'zip' | 'tar.gz';
  size: number;
  sha256: string;
  urls: string[]; // Adoptium primary + TUNA mirror
}

export interface AuthlibInjectorSpec {
  version: string;
  filename: string;
  size: number;
  sha256: string;
  urls: string[];
}

export interface EngineLock {
  schema: 1;
  generatedAt: string;
  minecraft: string;
  minecraftVersionJsonUrl?: string;
  minecraftVersionJsonSha1?: string;
  loader: LoaderSpec;
  loaderInstallerUrl?: string;
  loaderInstallerSha1?: string;
  javaMajor: number;
  javaRuntimes: Record<string, JavaArtifactSpec>; // keys: "win32-x64", "darwin-arm64", "linux-x64"
  authlibInjector: AuthlibInjectorSpec;
}

export interface PackManifest {
  schema: 1;
  packId: string;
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
  sequence: number;
  version: string;
  minLauncher: string;
  minecraft: string;
  loader: LoaderSpec;
  javaMajor: number;
  recommendedRamMb: number;
  authMode: AuthMode;
  server: ServerEndpoint;
  engineLockSha256: string;
  engineLockUrls: string[];
  userPreserved: string[];
  files: PackFileEntry[];
}

export interface ChannelProfileRef {
  profileId: string;
  displayName: string;
  subtitle?: string;
  minecraft: string;
  loader: LoaderSpec;
  version: string;
  sequence: number;
  announcement?: string;
  backgroundUrl?: string;
  backgroundVideoUrl?: string;
  wordmarkUrl?: string;
  server: ServerEndpoint;
  authMode: AuthMode;
  recommendedRamMb: number;
  manifestSha256: string;
  manifestUrls: string[];
}

export interface ChannelPointer {
  schema: 1;
  channel: string; // "stable"
  sequence: number;
  publishedAt: string;
  minLauncher: string;
  activeProfileId: string;
  profiles: ChannelProfileRef[];
}

export interface LauncherPlatformArtifact {
  url: string;
  mirrorUrls?: string[];
  size: number;
  sha256: string;
  installerType: 'nsis' | 'dmg' | 'appimage';
}

export interface LauncherReleaseManifest {
  schema: 1;
  version: string;
  publishedAt: string;
  notes: string;
  platforms: Record<string, LauncherPlatformArtifact>; // "win32-x64", "darwin-arm64", "linux-x64"
}

export interface AccountProfile {
  uuid: string; // dashed UUID (e.g. xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx)
  username: string;
  type: 'ely' | 'offline';
  lastValidatedAt?: string;
  skinHash?: string;
  capeHash?: string;
  skinModel: 'classic' | 'slim';
  skinDataUrl?: string;
  capeDataUrl?: string;
}

export type GraphicsPreset = 'economy' | 'low' | 'balanced' | 'quality' | 'shaders';
export type GraphicsPresetSetting = GraphicsPreset | 'custom';

export interface LauncherSettings {
  ramMb: number;
  mirrorMode: MirrorMode;
  selectedProfileId: string;
  closeOnLaunch: boolean;
  customJvmArgs: string;
  feedBaseUrls: string[];
  verifyBeforeLaunch: boolean;
  hideToTrayOnLaunch?: boolean;
  quickPlayOnLaunch?: boolean;
  reduceEffects?: boolean;
  graphicsPreset?: GraphicsPresetSetting;
  graphicsAuto?: boolean;
  createOptimized?: boolean;
  shaderChoice?: string;
  timeOfDayBackground?: boolean;
  fixedBackground?: 'day' | 'night';
  btTelemetryAutoSend?: boolean;
  weakPcAdviceDismissed?: boolean;
  keepVoiceBridgeOnLaunch?: boolean;
}

export interface WeakPcAdvice {
  recommendedPreset: 'low' | 'economy';
  reason: string;
  gpuName?: string;
  totalRamMb: number;
}

export type LaunchStage =
  | 'idle'
  | 'recovering'
  | 'checking-update'
  | 'authenticating'
  | 'fetching-manifest'
  | 'ensuring-java'
  | 'installing-minecraft'
  | 'installing-loader'
  | 'syncing-pack'
  | 'preflight'
  | 'launching'
  | 'running'
  | 'error';

export type LaunchDestination = 'menu' | 'server';

export interface LaunchProgress {
  /** Start of the current launch/repair, independent of renderer and workspace changes. */
  startedAt?: number;
  repair?: boolean;
  stopping?: boolean;
  destination?: LaunchDestination;
  stage: LaunchStage;
  message: string;
  detail?: string;
  percent: number; // 0..100, -1 for indeterminate
  bytesDownloaded?: number;
  bytesTotal?: number;
  speedBps?: number;
  /** Last progress report for a transfer which is still incomplete. */
  transferAt?: number;
  source?: string; // e.g. "Modrinth", "BMCLAPI", "Adoptium", "TUNA", "Кэш"
  cancellable?: boolean;
}

export interface RunStanding {
  name: string;
  daily: boolean;
  metres: number;
  score: number;
  stars: number;
  self: boolean;
  friend: boolean;
}

export type RunBoard = { day: string; entries: RunStanding[]; hasFriends: boolean } | { error: string };

export interface FriendsSnapshot {
  updatedAt: number;
  friends: Array<{ uuid: string; name: string; badge: string }>;
}

export interface ServerPingResult {
  playerCountKnown?: boolean;
  online: boolean;
  playersOnline: number;
  playersMax: number;
  version?: string;
  /** Main process matches UUIDs locally. Never send the public roster across IPC. */
  friendsOnline?: Array<{ name: string; badge: string }>;
  friendStatus?: 'complete' | 'partial' | 'not-synced' | 'empty';
  /** Minecraft status Ping/Pong round trip, absent if no matching Pong arrived. */
  latencyMs?: number;
  checkedAt: string;
  error?: string;
}

/** Short-lived SLP evidence in the main process. Never exposed via preload. */
export interface ServerProbe extends Omit<ServerPingResult, 'friendStatus' | 'friendsOnline'> {
  sampleIds?: string[];
}

export type CrashQuickFixId = 'raise-ram' | 'verify-files';

export interface CrashQuickFix {
  id: CrashQuickFixId;
  label: string;
  targetRamMb?: number;
}

export interface CrashDiagnosis {
  exitCode: number;
  title: string;
  probableCause: string;
  suggestion: string;
  crashFile?: string;
  occurredAt: string;
  quickFix?: CrashQuickFix;
}

export interface GraphicsPresetResult {
  ok: boolean;
  ramMb: number;
  maxFps?: number;
  shadersChanged?: string;
  error?: string;
}

export interface ScreenshotItem {
  filename: string;
  sizeBytes: number;
  mtimeMs: number;
}

export type ScreenshotTransfer = 'copy' | 'move' | 'import';
export interface ScreenshotTransferResult {
  completed: number;
  failed: number;
  firstError?: string;
  cancelled?: boolean;
  added?: string[];
  skipped?: string[];
}

export interface PackChange {
  path: string;
  kind: 'added' | 'updated' | 'removed';
  size?: number;
}

export interface PackUpdateDiff {
  /** Manifest differences only. A player's own files and local cache are not inspected. */
  changes?: PackChange[];
  available: boolean;
  offlineCached: boolean;
  currentSequence: number;
  latestSequence: number;
  currentVersion: string;
  latestVersion: string;
  addedMods: string[];
  removedMods: string[];
  updatedMods: string[];
  loaderChanged: boolean;
  minecraftChanged: boolean;
  announcement?: string;
}

export interface LauncherUpdateInfo {
  available: boolean;
  currentVersion: string;
  latestVersion: string;
  notes?: string;
  size?: number;
  installerType?: 'nsis' | 'dmg' | 'appimage';
  error?: string;
}

export interface LoginRequest {
  username: string;
  password: string;
  totpToken?: string;
}

export interface LoginResult {
  ok: boolean;
  requires2FA?: boolean;
  error?: string;
  account?: AccountProfile;
}

export interface LogEntry {
  ts: string;
  level: 'info' | 'warn' | 'error' | 'game';
  source: string;
  text: string;
}

export interface SessionMinute {
  at: number;
  partial: boolean;
  fps: number;
  low?: number;
  ping?: number;
  mspt?: number;
  tps?: number;
}

export interface GameSummary {
  avgFps: number;
  minutes: SessionMinute[];
}

export interface AppBootstrapState {
  lastSession?: GameSummary;
  appVersion: string;
  platform: NodeJS.Platform;
  arch: string;
  totalRamMb: number;
  account: AccountProfile | null;
  settings: LauncherSettings;
  channel: ChannelPointer | null;
  activeManifest: PackManifest | null;
  installedVersion: string | null;
  installedSequence: number;
  updateDiff: PackUpdateDiff | null;
  launcherUpdate: LauncherUpdateInfo | null;
  progress: LaunchProgress;
  isGameRunning: boolean;
  isGameWindowReady: boolean;
  isWindowMaximized?: boolean;
  serverPing: ServerPingResult | null;
  offlineModeBanner: string | null;
  packProblem?: 'launcher-required' | 'verification';
  displacedMods: string[];
  lastCrash?: CrashDiagnosis | null;
  weakPcAdvice?: WeakPcAdvice | null;
}

export interface PlayResult {
  ok: boolean;
  error?: string;
  cancelled?: boolean;
  sessionExpired?: boolean;
}

export interface RefreshSkinResult {
  ok: boolean;
  fromCache?: boolean;
  account: AccountProfile | null;
  error?: string;
}

export interface MapViewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MapViewState {
  loading: boolean;
  url?: string;
  error?: string | null;
}

export interface VoiceGroupMember {
  uuid: string;
  name: string;
}

export interface VoiceGroupInfo {
  id: string;
  name: string;
  groupType: 'NORMAL' | 'OPEN' | 'ISOLATED';
  hasPassword: boolean;
  members: VoiceGroupMember[];
}

export interface VoiceBridgeState {
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  error?: string | null;
  joinedGroupId: string | null;
  groups: VoiceGroupInfo[];
}

export type ContentKind = 'shader' | 'resourcepack';
export type ModrinthSortIndex = 'downloads' | 'relevance' | 'updated';

export interface ModrinthSearchHit {
  projectId: string;
  slug: string;
  title: string;
  description: string;
  author: string;
  iconUrl?: string;
  downloads: number;
  categories: string[];
  projectUrl: string;
}

export interface ModrinthSearchRequest {
  kind: ContentKind;
  query?: string;
  index?: ModrinthSortIndex;
  offset?: number;
  limit?: number;
}

export interface ModrinthSearchResult {
  ok: boolean;
  hits: ModrinthSearchHit[];
  totalHits: number;
  offset: number;
  limit: number;
  error?: string;
}

export interface InstalledContentItem {
  kind: ContentKind;
  filename: string;
  title: string;
  size: number;
  active: boolean;
  managed: boolean;
  isDirectory?: boolean;
  projectId?: string;
  slug?: string;
  versionId?: string;
  versionNumber?: string;
  iconUrl?: string;
  author?: string;
  installedAt?: string;
}

export interface InstalledContentState {
  instanceId: string;
  shaders: InstalledContentItem[];
  resourcepacks: InstalledContentItem[];
  hasIrisMod: boolean;
  minecraftVersion: string;
  activeInstalls: ContentDownloadProgress[];
}

export interface ContentDownloadProgress {
  kind: ContentKind;
  projectId: string;
  instanceId: string;
  status: 'downloading' | 'done' | 'error';
  filename?: string;
  percent: number;
  downloaded: number;
  total: number;
  error?: string;
}

export interface ContentMutationResult {
  ok: boolean;
  error?: string;
  warning?: string;
  installed?: InstalledContentState;
  installedFilename?: string;
}

export interface AdminSecretsStatus {
  hasGithubToken: boolean;
  githubRepo: string;
  hasPterodactylKey: boolean;
  pterodactylUrl: string;
  pterodactylServerId: string;
  cipherAvailable: boolean;
  persisted: boolean;
  persistenceWarning?: string | null;
}

export interface AdminSecretsPatch {
  githubToken?: string | null;
  githubRepo?: string;
  pterodactylApiKey?: string | null;
  pterodactylUrl?: string;
  pterodactylServerId?: string;
}

export interface AdminServerMetrics {
  tps: number;
  mspt: number;
  ramUsedMb: number;
  ramMaxMb: number;
  uptimeSeconds: number;
  onlineCount: number;
  maxPlayers: number;
  whitelistEnabled: boolean;
  motd: string;
  mcVersion: string;
}

export interface AdminOnlinePlayer {
  uuid: string;
  name: string;
  pingMs: number;
  dimension: string;
  x: number;
  y: number;
  z: number;
  health: number;
  gameMode: string;
  op: boolean;
}

export interface AdminPlayerRecord {
  uuid: string;
  name: string;
  online: boolean;
  banned: boolean;
  banReason: string | null;
  whitelisted: boolean;
  op: boolean;
  firstSeenMs: number;
  lastSeenMs: number;
  joinCount: number;
  totalPlaySeconds: number;
  pingMs: number | null;
  dimension: string | null;
}

export interface AdminServerSnapshot {
  capturedAt: string;
  metrics: AdminServerMetrics;
  onlinePlayers: AdminOnlinePlayer[];
  players: AdminPlayerRecord[];
  recentLogs: string[];
}

export interface AdminSecretsSaveResult {
  ok: boolean;
  status: AdminSecretsStatus;
  error?: string;
}

export interface AdminBridgeState {
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  error?: string | null;
  targetProfileId?: string | null;
  snapshot: AdminServerSnapshot | null;
}

export interface AdminServerModEntry {
  filename: string;
  size: number;
  modifiedMs: number;
  sha1: string;
  sha256: string;
}

export interface AdminModSyncItem {
  filename: string;
  path: string;
  size: number;
  sha1: string;
  sha256: string;
  urls: string[];
  source: 'modrinth' | 'custom' | 'client-only' | 'server-only';
  title?: string;
  projectId?: string;
  clientSide?: string;
}

export interface AdminModSyncPlan {
  metadata?: Record<string, import('./mod-compatibility').ModMetadata>;
  profileId?: string;
  toAdd: AdminModSyncItem[];
  toRemove: AdminModSyncItem[];
  serverOnlySkipped: AdminModSyncItem[];
  clientOnlyKept: AdminModSyncItem[];
  nonModrinthCustom: AdminModSyncItem[];
  unchangedCount: number;
  resultingFiles: PackFileEntry[];
}

export interface AdminModrinthModHit {
  projectId: string;
  slug: string;
  title: string;
  description: string;
  author: string;
  iconUrl?: string;
  downloads: number;
  clientSide?: string;
  serverSide?: string;
}

export interface AdminPackEditableConfig {
  profileId: string;
  version: string;
  minLauncher: string;
  displayName: string;
  subtitle: string;
  announcement: string;
  changelog: string[];
  backgroundUrl: string;
  backgroundVideoUrl: string;
  wordmarkUrl: string;
  serverName: string;
  serverHost: string;
  serverPort: number;
  bluemapUrl: string;
  recommendedRamMb: number;
  minecraft: string;
  loaderType: LoaderType;
  loaderVersion: string;
  modsCount: number;
}

export interface AdminWorkflowRunInfo {
  id: number;
  name: string;
  workflowFile: string;
  status: string;
  conclusion: string | null;
  htmlUrl: string;
  createdAt: string;
  headBranch: string;
  headSha: string;
}

export interface AdminRemotePackState {
  ok: boolean;
  error?: string;
  baseRevisionSha?: string;
  config?: AdminPackEditableConfig;
  currentMods?: PackFileEntry[];
  workflows?: AdminWorkflowRunInfo[];
}

export interface AdminPublishRequest {
  expectedBaseSha?: string;
  profileId?: string;
  version?: string;
  minLauncher?: string;
  displayName?: string;
  subtitle?: string;
  announcement?: string;
  changelog?: string[];
  backgroundUrl?: string;
  backgroundVideoUrl?: string;
  wordmarkUrl?: string;
  serverName?: string;
  serverHost?: string;
  serverPort?: number;
  bluemapUrl?: string;
  recommendedRamMb?: number;
  backgroundFileHandle?: string | null;
  backgroundVideoFileHandle?: string | null;
  wordmarkFileHandle?: string | null;
  updatedMods?: PackFileEntry[];
  commitMessage?: string;
}

export interface AdminPublishResult {
  compatibility?: import('./mod-compatibility').CompatibilityReport;
  ok: boolean;
  error?: string;
  commitSha?: string;
  commitUrl?: string;
  actionsUrl?: string;
  publishedConfig?: AdminPackEditableConfig;
}

export interface AdminPterodactylResources {
  state: string;
  cpuPercent: number;
  memoryBytes: number;
  diskBytes: number;
  uptimeMs: number;
}

export interface AdminPterodactylBackup {
  uuid: string;
  name: string;
  bytes: number;
  isSuccessful: boolean;
  createdAt: string;
}

export type DiagReportTrigger = 'manual' | 'crash' | 'auto-session';
export type DiagReportCategory =
  | 'low-fps'
  | 'stutters'
  | 'crash'
  | 'slow-load'
  | 'contraptions'
  | 'other';

export interface DiagHardwareGpu {
  name: string;
  driverVersion?: string;
  vramMb?: number;
}

export interface DiagHardwareInfo {
  platform: string;
  release: string;
  arch: string;
  cpuModel: string;
  cpuCores: number;
  cpuSpeedMhz: number;
  ramTotalMb: number;
  ramFreeMb: number;
  ramAllocatedMb: number;
  gpus: DiagHardwareGpu[];
  primaryGpu: string;
  physicalGpusSummary: string;
  displayRefreshHz?: number;
}

export interface DiagTimelinePoint {
  partial?: boolean;
  gcPauseMs?: number;
  pingMs?: number;
  serverSamples?: number;
  serverTps?: number;
  serverMspt?: number;
  tsMs: number;
  avgFps: number;
  onePercentLowFps: number;
  stutter100ms: number;
  heapUsedMb: number;
  entityCount: number;
  particleCount: number;
  dimension: string;
}

export type DiagBottleneckKind =
  | 'ram-swap'
  | 'gpu'
  | 'cpu-all-core'
  | 'cpu-render-thread'
  | 'gc'
  | 'balanced'
  | 'unknown';

export interface DiagBackgroundApp {
  name: string;
  ramMb: number;
  cpuPct?: number;
}

export interface DiagSystemLoadPoint {
  tsMs: number;
  sysCpuPct: number;
  mcCpuPct: number;
  gpuPct: number;
  vramUsedMb: number;
  sysRamUsedMb: number;
  sysRamPct: number;
  mcRssMb: number;
}

export interface DiagSystemLoadSnapshot {
  schema: 1;
  startedAtMs: number;
  endedAtMs: number;
  durationSec: number;
  sampleCount: number;
  sysCpuAvgPct: number;
  sysCpuPeakPct: number;
  mcCpuAvgPct: number;
  mcCpuPeakPct: number;
  gpuAvgPct: number;
  gpuPeakPct: number;
  gpuTempPeakC: number;
  vramPeakMb: number;
  sysRamTotalMb: number;
  sysRamUsedAvgMb: number;
  sysRamUsedPeakMb: number;
  sysRamPeakPct: number;
  sysRamMinFreeMb: number;
  mcRssAvgMb: number;
  mcRssPeakMb: number;
  topBackgroundApps: DiagBackgroundApp[];
  timeline: DiagSystemLoadPoint[];
}

export interface DiagPerformanceSnapshot {
  schema?: number;
  capturedAtMs?: number;
  sessionStartedAtMs?: number;
  sessionDurationSec?: number;
  firstWorldJoinMs?: number;
  avgFps: number;
  sessionAvgFps?: number;
  currentFps?: number;
  onePercentLowFps: number;
  zeroPointOneLowFps?: number;
  p50FrameMs?: number;
  p95FrameMs?: number;
  p99FrameMs: number;
  p999FrameMs?: number;
  maxFrameMs?: number;
  sampledFrames?: number;
  totalFrames?: number;
  stutter50msCount?: number;
  stutter100msCount: number;
  stutter250msCount?: number;
  gcNames?: string;
  gcPauseCount?: number;
  gcPauseMs: number;
  heapUsedMb?: number;
  heapCommittedMb?: number;
  heapMaxMb?: number;
  peakHeapMb: number;
  nonHeapUsedMb?: number;
  directBufferMb?: number;
  gpuRenderer: string;
  gpuVendor?: string;
  openGlVersion?: string;
  cpuInfo?: string;
  javaVersion?: string;
  loadedModCount?: number;
  sparkLoaded?: boolean;
  irisLoaded?: boolean;
  sodiumLoaded?: boolean;
  windowWidth?: number;
  windowHeight?: number;
  fullscreen?: boolean;
  vsync?: boolean;
  maxFpsLimit?: number;
  renderDistance: number;
  simulationDistance?: number;
  entityDistanceScaling?: number;
  graphicsMode?: string;
  particlesSetting?: string;
  cloudStatus?: string;
  mipmapLevels?: number;
  biomeBlendRadius?: number;
  shaderPack: string;
  shadersEnabled?: boolean;
  inWorld?: boolean;
  dimension: string;
  biome?: string;
  chunkX?: number;
  chunkZ?: number;
  playerY?: number;
  entityCount: number;
  particleCount: number;
  renderedSections?: number;
  serverPingMs?: number;
  sparkUrl?: string;
  sparkAtMs?: number;
  timeline?: DiagTimelinePoint[];
}

export interface DiagLogSignature {
  level: 'ERROR' | 'WARN';
  count: number;
  sample: string;
}

export interface DiagLogsSnapshot {
  errorCount: number;
  warnCount: number;
  topSignatures: DiagLogSignature[];
  startupTimings: string[];
  mcLatestTail: string;
  launcherTail: string;
}

export interface DiagCrashSnapshot {
  hasCrash: boolean;
  exitCode?: number;
  title?: string;
  probableCause?: string;
  crashFile?: string;
  occurredAt?: string;
  crashReportText?: string;
  hsErrText?: string;
}

export interface DiagReportPayload {
  schema: 1;
  createdAt: string;
  trigger: DiagReportTrigger;
  category: DiagReportCategory;
  note: string;
  sparkUrl: string;
  meta: {
    appVersion: string;
    packVersion: string;
    profileId: string;
    instanceId: string;
    minecraft: string;
    loader: string;
    graphicsPreset: string;
    graphicsDifferences?: string[];
    customJvmArgs: string;
    activeShader: string;
  };
  hardware: DiagHardwareInfo;
  performance: DiagPerformanceSnapshot | null;
  systemLoad?: DiagSystemLoadSnapshot | null;
  configs: Record<string, string>;
  crash: DiagCrashSnapshot;
  logs: DiagLogsSnapshot;
}

export interface DiagReportSummary {
  id: string;
  receivedAtMs: number;
  username: string;
  uuid: string;
  trigger: DiagReportTrigger | string;
  category: DiagReportCategory | string;
  note: string;
  appVersion: string;
  packVersion: string;
  profileId: string;
  platform: string;
  arch: string;
  cpuModel: string;
  cpuCores: number;
  gpuRenderer: string;
  physicalGpus: string;
  ramTotalMb: number;
  ramAllocatedMb: number;
  graphicsPreset: string;
  shaderPack: string;
  avgFps: number;
  onePercentLowFps: number;
  p99FrameMs: number;
  stutter100msCount: number;
  gcPauseMs: number;
  peakHeapMb: number;
  entityCount: number;
  particleCount: number;
  renderDistance: number;
  dimension: string;
  hasCrash: boolean;
  crashCause: string;
  sparkUrl: string;
  errorCount: number;
  warnCount: number;
  sizeBytes: number;
}

export interface DiagPreviewInfo {
  timeline?: DiagTimelinePoint[];
  canUpload: boolean;
  cannotUploadReason?: string;
  username: string | null;
  hardware: DiagHardwareInfo;
  hasTelemetry: boolean;
  avgFps: number | null;
  onePercentLowFps: number | null;
  gpuRenderer: string | null;
  shaderPack: string | null;
  sparkUrl: string | null;
  hasSystemLoad?: boolean;
  sysCpuAvgPct?: number | null;
  gpuAvgPct?: number | null;
  mcRssPeakMb?: number | null;
  sysRamPeakPct?: number | null;
  hasCrash: boolean;
  crashCause: string | null;
  errorCount: number;
  warnCount: number;
}

export interface DiagSubmitRequest {
  category: DiagReportCategory;
  note: string;
  sparkUrl?: string;
  trigger?: DiagReportTrigger;
}

export interface DiagSubmitResult {
  ok: boolean;
  reportId?: string;
  receivedAtMs?: number;
  sizeBytes?: number;
  error?: string;
}

export interface SredizemyeApi {
  getBootstrapState: () => Promise<AppBootstrapState>;
  loginEly: (req: LoginRequest) => Promise<LoginResult>;
  loginOffline: (username: string) => Promise<LoginResult>;
  logout: () => Promise<void>;
  refreshSkin: () => Promise<RefreshSkinResult>;
  updateSettings: (patch: Partial<LauncherSettings>) => Promise<LauncherSettings>;
  selectProfile: (profileId: string) => Promise<AppBootstrapState>;
  checkForUpdates: () => Promise<AppBootstrapState>;
  runnerBoard: (replay?: string) => Promise<RunBoard>;
  pingServer: () => Promise<ServerPingResult>;
  play: (destination?: LaunchDestination) => Promise<PlayResult>;
  cancelLaunch: () => Promise<void>;
  killGame: () => Promise<void>;
  clearCrash: () => Promise<void>;
  applyCrashQuickFix: (
    fixId: CrashQuickFixId,
    targetRamMb?: number,
  ) => Promise<{ ok: boolean; error?: string }>;
  getGraphicsStatus: () => Promise<import('./graphics').GraphicsStatus>;
  restoreGraphics: () => Promise<LauncherSettings>;
  applyGraphicsPreset: (preset: GraphicsPreset) => Promise<GraphicsPresetResult>;
  listScreenshots: (profileId?: string) => Promise<ScreenshotItem[]>;
  screenshotBytes: (item: ScreenshotItem, variant: 'original' | 'thumbnail', profileId?: string) => Promise<Uint8Array>;
  showScreenshot: (item: ScreenshotItem, profileId?: string) => Promise<void>;
  dragScreenshots: (items: ScreenshotItem[], profileId?: string) => Promise<void>;
  transferScreenshots: (mode: ScreenshotTransfer, items: ScreenshotItem[], profileId?: string) => Promise<ScreenshotTransferResult>;
  importDroppedScreenshots: (files: File[], profileId?: string) => Promise<ScreenshotTransferResult>;
  copyScreenshotToClipboard: (
    item: ScreenshotItem,
    profileId?: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  openScreenshot: (
    item: ScreenshotItem,
    profileId?: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  repairPack: () => Promise<PlayResult>;
  applyLauncherUpdate: () => Promise<{ ok: boolean; message?: string; error?: string }>;
  exportDiagnostics: () => Promise<{ ok: boolean; path?: string; error?: string }>;
  getDiagnosticsPreview: () => Promise<DiagPreviewInfo>;
  submitDiagnosticsReport: (req: DiagSubmitRequest) => Promise<DiagSubmitResult>;
  openExternal: (url: string) => Promise<void>;
  openInstanceFolder: () => Promise<void>;
  openScreenshotsFolder: (profileId?: string) => Promise<void>;
  contentSearch: (req: ModrinthSearchRequest) => Promise<ModrinthSearchResult>;
  contentListInstalled: () => Promise<InstalledContentState>;
  contentInstall: (req: {
    kind: ContentKind;
    projectId: string;
    expectedInstanceId?: string;
  }) => Promise<ContentMutationResult>;
  contentRemove: (req: {
    kind: ContentKind;
    filename: string;
    expectedInstanceId?: string;
  }) => Promise<ContentMutationResult>;
  contentSetShader: (
    filename: string | null,
    expectedInstanceId?: string,
  ) => Promise<ContentMutationResult>;
  contentToggleResourcePack: (req: {
    filename: string;
    enabled: boolean;
    expectedInstanceId?: string;
  }) => Promise<ContentMutationResult>;
  openMapView: (bounds: MapViewBounds) => Promise<{ ok: boolean; error?: string }>;
  setMapViewBounds: (bounds: MapViewBounds) => Promise<void>;
  setMapViewVisible: (visible: boolean) => Promise<void>;
  reloadMapView: () => Promise<void>;
  closeMapView: () => Promise<void>;
  voiceConnect: () => Promise<{ ok: boolean; error?: string }>;
  voiceDisconnect: () => Promise<void>;
  voiceJoinGroup: (groupId: string) => Promise<{ ok: boolean; error?: string }>;
  voiceLeaveGroup: () => Promise<void>;
  voiceSendPcm: (pcm: Uint8Array) => void;
  voiceFlush: () => void;
  voiceRequestMicAccess: () => Promise<boolean>;
  adminGetSecretsStatus: () => Promise<AdminSecretsStatus>;
  adminSaveSecrets: (patch: AdminSecretsPatch) => Promise<AdminSecretsSaveResult>;
  adminTestGithub: () => Promise<{ ok: boolean; error?: string; repo?: string; canPush?: boolean }>;
  adminTestPterodactyl: () => Promise<{ ok: boolean; error?: string; resources?: AdminPterodactylResources }>;
  adminConnectBridge: (expectedProfileId?: string) => Promise<{ ok: boolean; error?: string }>;
  adminDisconnectBridge: () => Promise<void>;
  adminRefreshSnapshot: (expectedProfileId?: string) => Promise<{ ok: boolean; error?: string; snapshot?: AdminServerSnapshot }>;
  adminBanPlayer: (req: { name?: string; uuid?: string; reason?: string; expectedProfileId?: string }) => Promise<{ ok: boolean; error?: string; output?: string[] }>;
  adminUnbanPlayer: (req: { name?: string; uuid?: string; expectedProfileId?: string }) => Promise<{ ok: boolean; error?: string; output?: string[] }>;
  adminKickPlayer: (req: { name: string; reason?: string; expectedProfileId?: string }) => Promise<{ ok: boolean; error?: string; output?: string[] }>;
  adminSetWhitelist: (req: { enabled?: boolean; addName?: string; removeName?: string; expectedProfileId?: string }) => Promise<{ ok: boolean; error?: string; output?: string[] }>;
  adminSetOp: (req: { name: string; op: boolean; expectedProfileId?: string }) => Promise<{ ok: boolean; error?: string; output?: string[] }>;
  adminBroadcast: (message: string, expectedProfileId?: string) => Promise<{ ok: boolean; error?: string; output?: string[] }>;
  adminRunCommand: (command: string, expectedProfileId?: string) => Promise<{ ok: boolean; error?: string; output?: string[] }>;
  adminLogsTail: (lines?: number, expectedProfileId?: string) => Promise<{ ok: boolean; error?: string; lines?: string[] }>;
  adminStopServer: (expectedProfileId?: string, force?: boolean) => Promise<{ ok: boolean; error?: string }>;
  adminListServerMods: (expectedProfileId?: string) => Promise<{ ok: boolean; error?: string; mods?: AdminServerModEntry[] }>;
  adminDeleteServerMod: (filename: string, expectedProfileId?: string) => Promise<{ ok: boolean; error?: string; mods?: AdminServerModEntry[] }>;
  adminUploadServerMod: (expectedProfileId?: string) => Promise<{ ok: boolean; error?: string; warning?: string; canceled?: boolean; filename?: string; sha1?: string; sha256?: string; size?: number; mods?: AdminServerModEntry[]; downloadUrl?: string }>;
  adminLoadRemotePack: (profileId?: string) => Promise<AdminRemotePackState>;
  adminPlanModSync: (serverMods: AdminServerModEntry[], profileId?: string) => Promise<{ ok: boolean; error?: string; plan?: AdminModSyncPlan }>;
  adminSearchModrinthMods: (query: string, profileId?: string) => Promise<{ ok: boolean; error?: string; hits?: AdminModrinthModHit[] }>;
  adminInstallModrinthModEverywhere: (projectId: string, profileId?: string) => Promise<{ ok: boolean; error?: string; filename?: string; clientSide?: string; entry?: PackFileEntry; mods?: AdminServerModEntry[] }>;
  adminPublishChanges: (req: AdminPublishRequest) => Promise<AdminPublishResult>;
  adminGetWorkflows: () => Promise<{ ok: boolean; error?: string; runs?: AdminWorkflowRunInfo[] }>;
  adminPickMediaFile: (kind: 'image' | 'video' | 'wordmark') => Promise<{ ok?: boolean; canceled?: boolean; handle?: string; name?: string; size?: number; error?: string }>;
  adminPteroResources: () => Promise<{ ok: boolean; error?: string; resources?: AdminPterodactylResources }>;
  adminPteroPower: (signal: 'start' | 'restart' | 'stop' | 'kill') => Promise<{ ok: boolean; error?: string }>;
  adminPteroListBackups: () => Promise<{ ok: boolean; error?: string; backups?: AdminPterodactylBackup[] }>;
  adminPteroCreateBackup: (name?: string) => Promise<{ ok: boolean; error?: string; backup?: AdminPterodactylBackup }>;
  adminListDiagReports: (
    limit?: number,
    expectedProfileId?: string,
  ) => Promise<{ ok: boolean; error?: string; reports?: DiagReportSummary[]; totalCount?: number }>;
  adminGetDiagReport: (
    id: string,
    expectedProfileId?: string,
  ) => Promise<{ ok: boolean; error?: string; summary?: DiagReportSummary; report?: DiagReportPayload }>;
  adminDeleteDiagReport: (
    id: string,
    expectedProfileId?: string,
  ) => Promise<{ ok: boolean; error?: string; reports?: DiagReportSummary[]; totalCount?: number }>;
  adminSaveDiagFile: (opts: {
    filename: string;
    content: string;
    format: 'md' | 'json';
  }) => Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }>;
  getRecentLogs: (after?: number) => Promise<{ cursor: number; entries: LogEntry[] }>;
  windowMinimize: () => Promise<void>;
  windowToggleMaximize: () => Promise<boolean>;
  getWindowMaximized: () => Promise<boolean>;
  windowClose: () => Promise<void>;
  onWindowStateChanged: (cb: (state: { maximized: boolean }) => void) => () => void;
  onProgress: (cb: (progress: LaunchProgress) => void) => () => void;
  onStateChanged: (cb: (state: AppBootstrapState) => void) => () => void;
  onMapState: (cb: (state: MapViewState) => void) => () => void;
  onVoiceState: (cb: (state: VoiceBridgeState) => void) => () => void;
  onVoiceAudio: (cb: (senderUuid: string, pcm: Uint8Array) => void) => () => void;
  onContentProgress: (cb: (p: ContentDownloadProgress) => void) => () => void;
  onAdminState: (cb: (state: AdminBridgeState) => void) => () => void;
}
