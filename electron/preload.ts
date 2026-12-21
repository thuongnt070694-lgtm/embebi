import { contextBridge, ipcRenderer } from 'electron';
import {
  AdminFilterCopyInput,
  AdminFilterCopyResult,
  AdminFilterCriteria,
  AdminMediaItem,
  AppSettings,
  CreateOrUpdateShareInput,
  SharedAlbum,
  TunnelStatus,
  VercelSyncStatus,
} from '../shared/types';

export interface PixShareHostAPI {
  listShares: () => Promise<SharedAlbum[]>;
  upsertShare: (input: CreateOrUpdateShareInput) => Promise<SharedAlbum>;
  deleteShare: (id: string) => Promise<void>;
  rescanShare: (id: string) => Promise<SharedAlbum | null>;
  generateQr: (url: string) => Promise<string>;
  openFolder: (folderPath: string) => Promise<void>;
  pickFolder: () => Promise<string | null>;
  pickCloudflaredBinary: () => Promise<string | null>;
  getSettings: () => Promise<AppSettings>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  getTunnelStatus: () => Promise<TunnelStatus>;
  getTunnelLogs: () => Promise<string[]>;
  clearTunnelLogs: () => Promise<void>;
  startTunnel: (forceNew?: boolean) => Promise<void>;
  stopTunnel: () => Promise<void>;
  downloadCloudflared: () => Promise<string>;
  openExternal: (url: string) => Promise<void>;
  canRebuildFromSource: () => Promise<boolean>;
  reloadUiAfterBuild: () => Promise<{ ok: boolean; error?: string }>;
  rebuildAndRestartApp: () => Promise<{ ok: boolean; error?: string }>;
  getVercelSyncStatus: () => Promise<VercelSyncStatus>;
  syncVercelNow: () => Promise<VercelSyncStatus>;

  // Admin album management & filtering
  getAdminBaseUrl: () => Promise<string>;
  listAdminAlbumPhotos: (shareId: string) => Promise<AdminMediaItem[]>;
  toggleAdminRecommended: (shareId: string, mediaId: string) => Promise<boolean>;
  toggleAdminHidden: (shareId: string, mediaId: string) => Promise<boolean>;
  setAdminCover: (shareId: string, mediaId: string) => Promise<void>;
  pickCustomCover: (shareId: string) => Promise<boolean>;
  pickAndSetLogo: () => Promise<AppSettings | null>;
  clearStudioLogo: () => Promise<AppSettings>;
  copyFilteredFiles: (input: AdminFilterCopyInput) => Promise<AdminFilterCopyResult>;
  exportMatchedNames: (
    shareId: string | undefined,
    criteria: AdminFilterCriteria,
    customNamesText?: string
  ) => Promise<string[]>;
  showFileInFolder: (shareId: string, mediaId: string) => Promise<void>;

  onTunnelStatus: (cb: (status: TunnelStatus) => void) => () => void;
  onTunnelLogs: (cb: (logs: string[]) => void) => () => void;
  onSharesUpdated: (cb: (shares: SharedAlbum[]) => void) => () => void;
  onVercelSyncStatus: (cb: (status: VercelSyncStatus) => void) => () => void;
}

const api: PixShareHostAPI = {
  listShares: () => ipcRenderer.invoke('shares:list'),
  upsertShare: (input) => ipcRenderer.invoke('shares:upsert', input),
  deleteShare: (id) => ipcRenderer.invoke('shares:delete', id),
  rescanShare: (id) => ipcRenderer.invoke('shares:rescan', id),
  generateQr: (url) => ipcRenderer.invoke('shares:qr', url),
  openFolder: (folderPath) => ipcRenderer.invoke('shares:openFolder', folderPath),
  pickFolder: () => ipcRenderer.invoke('dialog:pickFolder'),
  pickCloudflaredBinary: () => ipcRenderer.invoke('dialog:pickCloudflared'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  getTunnelStatus: () => ipcRenderer.invoke('tunnel:status'),
  getTunnelLogs: () => ipcRenderer.invoke('tunnel:logs'),
  clearTunnelLogs: () => ipcRenderer.invoke('tunnel:clearLogs'),
  startTunnel: (forceNew) => ipcRenderer.invoke('tunnel:start', forceNew),
  stopTunnel: () => ipcRenderer.invoke('tunnel:stop'),
  downloadCloudflared: () => ipcRenderer.invoke('tunnel:downloadBinary'),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  canRebuildFromSource: () => ipcRenderer.invoke('app:canRebuildFromSource'),
  reloadUiAfterBuild: () => ipcRenderer.invoke('app:reloadUiOnly'),
  rebuildAndRestartApp: () => ipcRenderer.invoke('app:rebuildAndRestart'),
  getVercelSyncStatus: () => ipcRenderer.invoke('vercel:syncStatus'),
  syncVercelNow: () => ipcRenderer.invoke('vercel:syncNow'),

  getAdminBaseUrl: () => ipcRenderer.invoke('admin:baseUrl'),
  listAdminAlbumPhotos: (shareId) => ipcRenderer.invoke('admin:listAlbumPhotos', shareId),
  toggleAdminRecommended: (shareId, mediaId) => ipcRenderer.invoke('admin:toggleRecommended', shareId, mediaId),
  toggleAdminHidden: (shareId, mediaId) => ipcRenderer.invoke('admin:toggleHidden', shareId, mediaId),
  setAdminCover: (shareId, mediaId) => ipcRenderer.invoke('admin:setCover', shareId, mediaId),
  pickCustomCover: (shareId) => ipcRenderer.invoke('admin:pickCustomCover', shareId),
  pickAndSetLogo: () => ipcRenderer.invoke('admin:pickAndSetLogo'),
  clearStudioLogo: () => ipcRenderer.invoke('admin:clearLogo'),
  copyFilteredFiles: (input) => ipcRenderer.invoke('admin:copyFiltered', input),
  exportMatchedNames: (shareId, criteria, customNamesText) =>
    ipcRenderer.invoke('admin:exportNames', shareId, criteria, customNamesText),
  showFileInFolder: (shareId, mediaId) => ipcRenderer.invoke('admin:showFileInFolder', shareId, mediaId),

  onTunnelStatus: (cb) => {
    const handler = (_: unknown, status: TunnelStatus) => cb(status);
    ipcRenderer.on('tunnel:statusChanged', handler);
    return () => ipcRenderer.removeListener('tunnel:statusChanged', handler);
  },
  onTunnelLogs: (cb) => {
    const handler = (_: unknown, logs: string[]) => cb(logs);
    ipcRenderer.on('tunnel:logsChanged', handler);
    return () => ipcRenderer.removeListener('tunnel:logsChanged', handler);
  },
  onSharesUpdated: (cb) => {
    const handler = (_: unknown, shares: SharedAlbum[]) => cb(shares);
    ipcRenderer.on('shares:updated', handler);
    return () => ipcRenderer.removeListener('shares:updated', handler);
  },
  onVercelSyncStatus: (cb) => {
    const handler = (_: unknown, status: VercelSyncStatus) => cb(status);
    ipcRenderer.on('vercel:syncStatusChanged', handler);
    return () => ipcRenderer.removeListener('vercel:syncStatusChanged', handler);
  },
};

contextBridge.exposeInMainWorld('pixshare', api);
