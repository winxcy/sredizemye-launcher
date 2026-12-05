import { contextBridge, ipcRenderer } from 'electron';
import type {
  AppBootstrapState,
  ContentDownloadProgress,
  ContentKind,
  LauncherSettings,
  LaunchProgress,
  LogEntry,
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
  pingServer: () => ipcRenderer.invoke('launcher:pingServer'),
  play: () => ipcRenderer.invoke('launcher:play'),
  cancelLaunch: () => ipcRenderer.invoke('launcher:cancelLaunch'),
  killGame: () => ipcRenderer.invoke('launcher:killGame'),
  clearCrash: () => ipcRenderer.invoke('launcher:clearCrash'),
  repairPack: () => ipcRenderer.invoke('launcher:repairPack'),
  applyLauncherUpdate: () => ipcRenderer.invoke('launcher:applyLauncherUpdate'),
  exportDiagnostics: () => ipcRenderer.invoke('launcher:exportDiagnostics'),
  openExternal: (url: string) => ipcRenderer.invoke('launcher:openExternal', url),
  openInstanceFolder: () => ipcRenderer.invoke('launcher:openInstanceFolder'),
  openScreenshotsFolder: () => ipcRenderer.invoke('launcher:openScreenshotsFolder'),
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
  getRecentLogs: () => ipcRenderer.invoke('launcher:getRecentLogs'),
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowToggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  onProgress: (cb: (progress: LaunchProgress) => void) => {
    const handler = (_ev: Electron.IpcRendererEvent, data: LaunchProgress) => cb(data);
    ipcRenderer.on('launcher:progress', handler);
    return () => ipcRenderer.removeListener('launcher:progress', handler);
  },
  onLog: (cb: (entry: LogEntry) => void) => {
    const handler = (_ev: Electron.IpcRendererEvent, data: LogEntry) => cb(data);
    ipcRenderer.on('launcher:log', handler);
    return () => ipcRenderer.removeListener('launcher:log', handler);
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
};

contextBridge.exposeInMainWorld('sredizemye', api);
