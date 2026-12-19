import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  AdminBridgeState,
  AdminPublishRequest,
  AdminSecretsPatch,
  AdminServerModEntry,
  AppBootstrapState,
  ContentDownloadProgress,
  ContentKind,
  CrashQuickFixId,
  DiagSubmitRequest,
  GraphicsPreset,
  LauncherSettings,
  LaunchProgress,
  LoginRequest,
  MapViewBounds,
  MapViewState,
  ModrinthSearchRequest,
  SredizemyeApi,
  VoiceBridgeState,
} from '../shared/types';

const api: SredizemyeApi = {
  getBootstrapState: () => ipcRenderer.invoke('launcher:getBootstrapState'),
  loginEly: (req: LoginRequest) => ipcRenderer.invoke('launcher:loginEly', req),
  loginOffline: (username: string) => ipcRenderer.invoke('launcher:loginOffline', username),
  logout: () => ipcRenderer.invoke('launcher:logout'),
  refreshSkin: () => ipcRenderer.invoke('launcher:refreshSkin'),
  updateSettings: (patch: Partial<LauncherSettings>) => ipcRenderer.invoke('launcher:updateSettings', patch),
  selectProfile: (profileId: string) => ipcRenderer.invoke('launcher:selectProfile', profileId),
  checkForUpdates: () => ipcRenderer.invoke('launcher:checkForUpdates'),
  runnerBoard: (replay) => ipcRenderer.invoke('launcher:runnerBoard', replay),
  pingServer: () => ipcRenderer.invoke('launcher:pingServer'),
  play: (destination) => ipcRenderer.invoke('launcher:play', destination),
  cancelLaunch: () => ipcRenderer.invoke('launcher:cancelLaunch'),
  killGame: () => ipcRenderer.invoke('launcher:killGame'),
  clearCrash: () => ipcRenderer.invoke('launcher:clearCrash'),
  applyCrashQuickFix: (fixId: CrashQuickFixId, targetRamMb?: number) =>
    ipcRenderer.invoke('launcher:applyCrashQuickFix', fixId, targetRamMb),
  getGraphicsStatus: () => ipcRenderer.invoke('launcher:getGraphicsStatus'),
  restoreGraphics: () => ipcRenderer.invoke('launcher:restoreGraphics'),
  applyGraphicsPreset: (preset: GraphicsPreset) =>
    ipcRenderer.invoke('launcher:applyGraphicsPreset', preset),
  listScreenshots: (profileId?: string) => ipcRenderer.invoke('launcher:listScreenshots', profileId),
  screenshotBytes: (item, variant, profileId) => ipcRenderer.invoke('launcher:screenshotBytes', item, variant, profileId),
  showScreenshot: (item, profileId) => ipcRenderer.invoke('launcher:showScreenshot', item, profileId),
  dragScreenshots: (items, profileId) => ipcRenderer.invoke('launcher:dragScreenshots', items, profileId),
  transferScreenshots: (mode, items, profileId) => ipcRenderer.invoke('launcher:transferScreenshots', mode, items, profileId),
  importDroppedScreenshots: (files, profileId) => {
    // Only native drop events supply File objects backed by real files. Page
    // code never supplies a path to the import handler or reads a local path.
    const paths = files.map(file => webUtils.getPathForFile(file)).filter(Boolean);
    if (!paths.length) return Promise.reject(new Error('Перетащите файлы из папки на компьютере'));
    return ipcRenderer.invoke('launcher:importDroppedScreenshots', paths, profileId);
  },
  copyScreenshotToClipboard: (item, profileId) =>
    ipcRenderer.invoke('launcher:copyScreenshotToClipboard', item, profileId),
  openScreenshot: (item, profileId) =>
    ipcRenderer.invoke('launcher:openScreenshot', item, profileId),
  repairPack: () => ipcRenderer.invoke('launcher:repairPack'),
  applyLauncherUpdate: () => ipcRenderer.invoke('launcher:applyLauncherUpdate'),
  exportDiagnostics: () => ipcRenderer.invoke('launcher:exportDiagnostics'),
  getDiagnosticsPreview: () => ipcRenderer.invoke('launcher:getDiagnosticsPreview'),
  submitDiagnosticsReport: (req: DiagSubmitRequest) =>
    ipcRenderer.invoke('launcher:submitDiagnosticsReport', req),
  openExternal: (url: string) => ipcRenderer.invoke('launcher:openExternal', url),
  openInstanceFolder: () => ipcRenderer.invoke('launcher:openInstanceFolder'),
  openScreenshotsFolder: (profileId) => ipcRenderer.invoke('launcher:openScreenshotsFolder', profileId),
  contentSearch: (req: ModrinthSearchRequest) => ipcRenderer.invoke('launcher:contentSearch', req),
  contentListInstalled: () => ipcRenderer.invoke('launcher:contentListInstalled'),
  contentInstall: (req: { kind: ContentKind; projectId: string; expectedInstanceId?: string }) =>
    ipcRenderer.invoke('launcher:contentInstall', req),
  contentRemove: (req: { kind: ContentKind; filename: string; expectedInstanceId?: string }) =>
    ipcRenderer.invoke('launcher:contentRemove', req),
  contentSetShader: (filename: string | null, expectedInstanceId?: string) =>
    ipcRenderer.invoke('launcher:contentSetShader', filename, expectedInstanceId),
  contentToggleResourcePack: (req: {
    filename: string;
    enabled: boolean;
    expectedInstanceId?: string;
  }) => ipcRenderer.invoke('launcher:contentToggleResourcePack', req),
  openMapView: (bounds: MapViewBounds) => ipcRenderer.invoke('launcher:openMapView', bounds),
  setMapViewBounds: (bounds: MapViewBounds) => ipcRenderer.invoke('launcher:setMapViewBounds', bounds),
  setMapViewVisible: (visible: boolean) => ipcRenderer.invoke('launcher:setMapViewVisible', visible),
  reloadMapView: () => ipcRenderer.invoke('launcher:reloadMapView'),
  closeMapView: () => ipcRenderer.invoke('launcher:closeMapView'),
  voiceConnect: () => ipcRenderer.invoke('launcher:voiceConnect'),
  voiceDisconnect: () => ipcRenderer.invoke('launcher:voiceDisconnect'),
  voiceJoinGroup: (groupId: string) => ipcRenderer.invoke('launcher:voiceJoinGroup', groupId),
  voiceLeaveGroup: () => ipcRenderer.invoke('launcher:voiceLeaveGroup'),
  voiceSendPcm: (pcm: Uint8Array) => ipcRenderer.send('launcher:voiceSendPcm', pcm),
  voiceFlush: () => ipcRenderer.send('launcher:voiceFlush'),
  voiceRequestMicAccess: () => ipcRenderer.invoke('launcher:voiceRequestMicAccess'),
  adminGetSecretsStatus: () => ipcRenderer.invoke('launcher:adminGetSecretsStatus'),
  adminSaveSecrets: (patch: AdminSecretsPatch) => ipcRenderer.invoke('launcher:adminSaveSecrets', patch),
  adminTestGithub: () => ipcRenderer.invoke('launcher:adminTestGithub'),
  adminTestPterodactyl: () => ipcRenderer.invoke('launcher:adminTestPterodactyl'),
  adminConnectBridge: (expectedProfileId?: string) => ipcRenderer.invoke('launcher:adminConnectBridge', expectedProfileId),
  adminDisconnectBridge: () => ipcRenderer.invoke('launcher:adminDisconnectBridge'),
  adminRefreshSnapshot: (expectedProfileId?: string) => ipcRenderer.invoke('launcher:adminRefreshSnapshot', expectedProfileId),
  adminBanPlayer: (req: { name?: string; uuid?: string; reason?: string; expectedProfileId?: string }) =>
    ipcRenderer.invoke('launcher:adminBanPlayer', req),
  adminUnbanPlayer: (req: { name?: string; uuid?: string; expectedProfileId?: string }) =>
    ipcRenderer.invoke('launcher:adminUnbanPlayer', req),
  adminKickPlayer: (req: { name: string; reason?: string; expectedProfileId?: string }) =>
    ipcRenderer.invoke('launcher:adminKickPlayer', req),
  adminSetWhitelist: (req: { enabled?: boolean; addName?: string; removeName?: string; expectedProfileId?: string }) =>
    ipcRenderer.invoke('launcher:adminSetWhitelist', req),
  adminSetOp: (req: { name: string; op: boolean; expectedProfileId?: string }) =>
    ipcRenderer.invoke('launcher:adminSetOp', req),
  adminBroadcast: (message: string, expectedProfileId?: string) =>
    ipcRenderer.invoke('launcher:adminBroadcast', message, expectedProfileId),
  adminRunCommand: (command: string, expectedProfileId?: string) =>
    ipcRenderer.invoke('launcher:adminRunCommand', command, expectedProfileId),
  adminLogsTail: (lines?: number, expectedProfileId?: string) =>
    ipcRenderer.invoke('launcher:adminLogsTail', lines, expectedProfileId),
  adminStopServer: (expectedProfileId?: string, force?: boolean) =>
    ipcRenderer.invoke('launcher:adminStopServer', expectedProfileId, force),
  adminListServerMods: (expectedProfileId?: string) => ipcRenderer.invoke('launcher:adminListServerMods', expectedProfileId),
  adminDeleteServerMod: (filename: string, expectedProfileId?: string) =>
    ipcRenderer.invoke('launcher:adminDeleteServerMod', filename, expectedProfileId),
  adminUploadServerMod: (expectedProfileId?: string) => ipcRenderer.invoke('launcher:adminUploadServerMod', expectedProfileId),
  adminLoadRemotePack: (profileId?: string) =>
    ipcRenderer.invoke('launcher:adminLoadRemotePack', profileId),
  adminPlanModSync: (serverMods: AdminServerModEntry[], profileId?: string) =>
    ipcRenderer.invoke('launcher:adminPlanModSync', serverMods, profileId),
  adminSearchModrinthMods: (query: string, profileId?: string) =>
    ipcRenderer.invoke('launcher:adminSearchModrinthMods', query, profileId),
  adminInstallModrinthModEverywhere: (
    projectId: string,
    profileId?: string,
  ) =>
    ipcRenderer.invoke(
      'launcher:adminInstallModrinthModEverywhere',
      projectId,
      profileId,
    ),
  adminPublishChanges: (req: AdminPublishRequest) => ipcRenderer.invoke('launcher:adminPublishChanges', req),
  adminGetWorkflows: () => ipcRenderer.invoke('launcher:adminGetWorkflows'),
  adminPickMediaFile: (kind: 'image' | 'video' | 'wordmark') =>
    ipcRenderer.invoke('launcher:adminPickMediaFile', kind),
  adminPteroResources: () => ipcRenderer.invoke('launcher:adminPteroResources'),
  adminPteroPower: (signal: 'start' | 'restart' | 'stop' | 'kill') =>
    ipcRenderer.invoke('launcher:adminPteroPower', signal),
  adminPteroListBackups: () => ipcRenderer.invoke('launcher:adminPteroListBackups'),
  adminPteroCreateBackup: (name?: string) => ipcRenderer.invoke('launcher:adminPteroCreateBackup', name),
  adminListDiagReports: (limit?: number, expectedProfileId?: string) =>
    ipcRenderer.invoke('launcher:adminListDiagReports', limit, expectedProfileId),
  adminGetDiagReport: (id: string, expectedProfileId?: string) =>
    ipcRenderer.invoke('launcher:adminGetDiagReport', id, expectedProfileId),
  adminDeleteDiagReport: (id: string, expectedProfileId?: string) =>
    ipcRenderer.invoke('launcher:adminDeleteDiagReport', id, expectedProfileId),
  adminSaveDiagFile: (opts: { filename: string; content: string; format: 'md' | 'json' }) =>
    ipcRenderer.invoke('launcher:adminSaveDiagFile', opts),
  getRecentLogs: (after) => ipcRenderer.invoke('launcher:getRecentLogs', after),
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowToggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
  getWindowMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  onWindowStateChanged: (cb: (state: { maximized: boolean }) => void) => {
    const handler = (_ev: Electron.IpcRendererEvent, data: { maximized: boolean }) => cb(data);
    ipcRenderer.on('window:stateChanged', handler);
    return () => ipcRenderer.removeListener('window:stateChanged', handler);
  },
  onProgress: (cb: (progress: LaunchProgress) => void) => {
    const handler = (_ev: Electron.IpcRendererEvent, data: LaunchProgress) => cb(data);
    ipcRenderer.on('launcher:progress', handler);
    return () => ipcRenderer.removeListener('launcher:progress', handler);
  },
  onStateChanged: (cb: (state: AppBootstrapState) => void) => {
    const handler = (_ev: Electron.IpcRendererEvent, data: AppBootstrapState) => cb(data);
    ipcRenderer.on('launcher:stateChanged', handler);
    return () => ipcRenderer.removeListener('launcher:stateChanged', handler);
  },
  onMapState: (cb: (state: MapViewState) => void) => {
    const handler = (_ev: Electron.IpcRendererEvent, data: MapViewState) => cb(data);
    ipcRenderer.on('launcher:mapState', handler);
    return () => ipcRenderer.removeListener('launcher:mapState', handler);
  },
  onVoiceState: (cb: (state: VoiceBridgeState) => void) => {
    const handler = (_ev: Electron.IpcRendererEvent, data: VoiceBridgeState) => cb(data);
    ipcRenderer.on('launcher:voiceState', handler);
    return () => ipcRenderer.removeListener('launcher:voiceState', handler);
  },
  onVoiceAudio: (cb: (senderUuid: string, pcm: Uint8Array) => void) => {
    const handler = (_ev: Electron.IpcRendererEvent, senderUuid: string, pcm: Uint8Array) =>
      cb(senderUuid, pcm);
    ipcRenderer.on('launcher:voiceAudio', handler);
    return () => ipcRenderer.removeListener('launcher:voiceAudio', handler);
  },
  onContentProgress: (cb: (p: ContentDownloadProgress) => void) => {
    const handler = (_ev: Electron.IpcRendererEvent, data: ContentDownloadProgress) => cb(data);
    ipcRenderer.on('launcher:contentProgress', handler);
    return () => ipcRenderer.removeListener('launcher:contentProgress', handler);
  },
  onAdminState: (cb: (state: AdminBridgeState) => void) => {
    const handler = (_ev: Electron.IpcRendererEvent, data: AdminBridgeState) => cb(data);
    ipcRenderer.on('launcher:adminState', handler);
    return () => ipcRenderer.removeListener('launcher:adminState', handler);
  },
};

contextBridge.exposeInMainWorld('sredizemye', api);
