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
  skinModel: 'classic' | 'slim';
  skinDataUrl?: string;
  capeDataUrl?: string;
}

export interface LauncherSettings {
  ramMb: number;
  mirrorMode: MirrorMode;
  selectedProfileId: string;
  closeOnLaunch: boolean;
  customJvmArgs: string;
  feedBaseUrls: string[];
  verifyBeforeLaunch: boolean;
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

export interface LaunchProgress {
  stage: LaunchStage;
  message: string;
  detail?: string;
  percent: number; // 0..100, -1 for indeterminate
  bytesDownloaded?: number;
  bytesTotal?: number;
  speedBps?: number;
  source?: string; // e.g. "Modrinth", "BMCLAPI", "Adoptium", "TUNA", "Кэш"
  cancellable?: boolean;
}

export interface ServerPlayerSample {
  name: string;
  id: string;
}

export interface ServerPingResult {
  online: boolean;
  playersOnline: number;
  playersMax: number;
  playersSample?: ServerPlayerSample[];
  version?: string;
  motd?: string;
  latencyMs?: number;
  checkedAt: string;
  error?: string;
}

export interface CrashDiagnosis {
  exitCode: number;
  title: string;
  probableCause: string;
  suggestion: string;
  crashFile?: string;
  occurredAt: string;
}

export interface PackUpdateDiff {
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

export interface AppBootstrapState {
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
  serverPing: ServerPingResult | null;
  offlineModeBanner: string | null;
  displacedMods: string[];
  lastCrash?: CrashDiagnosis | null;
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

export interface SredizemyeApi {
  getBootstrapState: () => Promise<AppBootstrapState>;
  loginEly: (req: LoginRequest) => Promise<LoginResult>;
  loginOffline: (username: string) => Promise<LoginResult>;
  logout: () => Promise<void>;
  refreshSkin: () => Promise<RefreshSkinResult>;
  updateSettings: (patch: Partial<LauncherSettings>) => Promise<LauncherSettings>;
  selectProfile: (profileId: string) => Promise<AppBootstrapState>;
  checkForUpdates: () => Promise<AppBootstrapState>;
  pingServer: () => Promise<ServerPingResult>;
  play: () => Promise<PlayResult>;
  cancelLaunch: () => Promise<void>;
  killGame: () => Promise<void>;
  clearCrash: () => Promise<void>;
  repairPack: () => Promise<PlayResult>;
  applyLauncherUpdate: () => Promise<{ ok: boolean; message?: string; error?: string }>;
  exportDiagnostics: () => Promise<{ ok: boolean; path?: string; error?: string }>;
  openExternal: (url: string) => Promise<void>;
  openInstanceFolder: () => Promise<void>;
  openScreenshotsFolder: () => Promise<void>;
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
  getRecentLogs: () => Promise<LogEntry[]>;
  windowMinimize: () => Promise<void>;
  windowToggleMaximize: () => Promise<boolean>;
  windowClose: () => Promise<void>;
  onProgress: (cb: (progress: LaunchProgress) => void) => () => void;
  onLog: (cb: (entry: LogEntry) => void) => () => void;
  onStateChanged: (cb: (state: AppBootstrapState) => void) => () => void;
  onMapState: (cb: (state: MapViewState) => void) => () => void;
  onVoiceState: (cb: (state: VoiceBridgeState) => void) => () => void;
  onVoiceAudio: (cb: (senderUuid: string, pcm: Uint8Array) => void) => () => void;
  onContentProgress: (cb: (p: ContentDownloadProgress) => void) => () => void;
}
