import { contextBridge, ipcRenderer } from 'electron';
import type {
  AppBootstrapState,
  LauncherSettings,
  LaunchProgress,
  LogEntry,
  LoginRequest,
  MapViewBounds,
  MapViewState,
  SredizemyeApi,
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
  openMapView: (bounds: MapViewBounds) => ipcRenderer.invoke('launcher:openMapView', bounds),
  setMapViewBounds: (bounds: MapViewBounds) => ipcRenderer.invoke('launcher:setMapViewBounds', bounds),
  setMapViewVisible: (visible: boolean) => ipcRenderer.invoke('launcher:setMapViewVisible', visible),
  reloadMapView: () => ipcRenderer.invoke('launcher:reloadMapView'),
  closeMapView: () => ipcRenderer.invoke('launcher:closeMapView'),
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
};

contextBridge.exposeInMainWorld('sredizemye', api);
