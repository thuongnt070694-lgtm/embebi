import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, powerSaveBlocker, shell, Tray } from 'electron';
import QRCode from 'qrcode';
import sharp from 'sharp';
import { AppStore } from './store';
import { invalidateScanCache, scanSharedAlbum } from './mediaScanner';
import { ThumbnailService } from './thumbnailer';
import { TunnelManager } from './tunnelManager';
import { AdminMediaServer, LocalShareServer } from './localServer';
import { copyFilteredPhotos, resolveMatchedStems } from './filterCopier';
import {
  AdminFilterCopyInput,
  AdminFilterCriteria,
  AdminMediaItem,
  AppSettings,
  CreateOrUpdateShareInput,
  VercelSyncStatus,
} from '../shared/types';

const TRAY_ICON_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAWUlEQVR42mNgGGjACMR/gfQ/EvE/IP4PxP9xqSUk8B8fX4iP/4FqkGUAUQL+o2E0Q9A0YBhAgGwgx28A7iD3Xwz4D8T/cakhJPCfECZKANmN/7Gx0TUAAA0aPhb4g78SAAAAAElFTkSuQmCC';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let isRestartingForUpdate = false;
let powerBlockerId: number | null = null;

function runNpmScript(scriptName: string, cwd: string): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    const cmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const child = spawn(cmd, ['run', scriptName], {
      cwd,
      windowsHide: true,
      shell: process.platform === 'win32',
    });
    let stderr = '';
    child.stderr?.on('data', (d) => {
      stderr += d.toString();
    });
    child.on('error', (err) => {
      resolve({ ok: false, error: err.message });
    });
    child.on('exit', (code) => {
      if (code === 0) resolve({ ok: true });
      else resolve({ ok: false, error: stderr.trim() || `Build failed (exit code ${code})` });
    });
  });
}

function syncPowerBlocker(tunnelState: string): void {
  const shouldKeepAwake = tunnelState === 'connected' || tunnelState === 'starting' || tunnelState === 'reconnecting';
  if (shouldKeepAwake && powerBlockerId === null) {
    powerBlockerId = powerSaveBlocker.start('prevent-app-suspension');
  } else if (!shouldKeepAwake && powerBlockerId !== null) {
    if (powerSaveBlocker.isStarted(powerBlockerId)) {
      powerSaveBlocker.stop(powerBlockerId);
    }
    powerBlockerId = null;
  }
}

let store: AppStore;
let thumbnailer: ThumbnailService;
let tunnelManager: TunnelManager;
let shareServer: LocalShareServer;
let adminServer: AdminMediaServer;
let vercelHeartbeatTimer: NodeJS.Timeout | null = null;
let vercelSyncStatus: VercelSyncStatus = {
  synced: false,
  portalUrl: 'https://embebi-two.vercel.app',
  storageMode: null,
  lastSyncedAt: null,
  error: null,
};

function broadcastVercelSync(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('vercel:syncStatusChanged', vercelSyncStatus);
  }
}

async function syncToVercelPortal(force = false): Promise<VercelSyncStatus> {
  const settings = store.getSettings();
  const portalUrl = (settings.vercelPortalUrl || '').trim().replace(/\/+$/, '');
  if (!portalUrl || (!settings.autoSyncVercel && !force)) {
    vercelSyncStatus = {
      synced: false,
      portalUrl,
      storageMode: null,
      lastSyncedAt: vercelSyncStatus.lastSyncedAt,
      error: !portalUrl ? 'Chưa cấu hình URL Vercel' : null,
    };
    broadcastVercelSync();
    return vercelSyncStatus;
  }

  const tunnel = tunnelManager.getStatus();
  const shares = store.listShares().map((s) => ({
    id: s.id,
    slug: s.slug,
    title: s.title,
    isActive: s.isActive,
    totalFiles: s.stats?.totalFiles ?? 0,
    totalBytes: s.stats?.totalBytes ?? 0,
    passwordProtected: s.policy.passwordProtected,
    downloadMode: s.policy.downloadMode,
    coverVersion: s.updatedAt,
  }));

  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (settings.vercelSyncSecret.trim()) {
      headers.Authorization = `Bearer ${settings.vercelSyncSecret.trim()}`;
    }
    const res = await fetch(`${portalUrl}/api/tunnel`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        tunnelUrl: tunnel.publicUrl || '',
        online: tunnel.state === 'connected' && Boolean(tunnel.publicUrl),
        studioName: settings.studioName || 'EMBEBI PHOTO',
        studioLogoDataUrl: settings.studioLogoDataUrl || null,
        albums: shares,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      storage?: 'redis' | 'memory';
      error?: string;
    };
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    vercelSyncStatus = {
      synced: true,
      portalUrl,
      storageMode: data.storage || null,
      lastSyncedAt: new Date().toISOString(),
      error: null,
    };
  } catch (err) {
    vercelSyncStatus = {
      synced: false,
      portalUrl,
      storageMode: null,
      lastSyncedAt: vercelSyncStatus.lastSyncedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  broadcastVercelSync();
  return vercelSyncStatus;
}

function broadcastShares(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('shares:updated', store.listShares());
  }
  syncToVercelPortal().catch(() => {});
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 980,
    minHeight: 650,
    title: 'EMBEBI',
    backgroundColor: '#0f0f11',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);

  const devUrl = process.env.VITE_HOST_DEV_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(app.getAppPath(), 'dist-host', 'index.html'));
  }

  mainWindow.on('close', (event) => {
    const settings = store.getSettings();
    if (!isQuitting && settings.minimizeToTrayOnClose) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });
}

function createTray(): void {
  const icon = nativeImage.createFromDataURL(TRAY_ICON_DATA_URL);
  tray = new Tray(icon);
  tray.setToolTip('EMBEBI - Đang chạy ngầm');
  const resetCmdPath = path.join(app.getAppPath(), 'reset_CDM.bat');
  const hasResetCmd = !app.isPackaged && fs.existsSync(resetCmdPath);

  const menu = Menu.buildFromTemplate([
    {
      label: 'Mở EMBEBI',
      click: () => {
        mainWindow?.show();
        mainWindow?.focus();
      },
    },
    ...(hasResetCmd
      ? [
          {
            label: 'Chạy reset_CDM (Mở cửa sổ CMD)',
            click: async () => {
              isRestartingForUpdate = true;
              isQuitting = true;
              tunnelManager.detachForRestart();
              syncPowerBlocker('stopped');
              await shareServer.stop();
              await adminServer.stop();
              app.releaseSingleInstanceLock();
              spawn('cmd.exe', ['/c', 'start', '""', resetCmdPath], {
                detached: true,
                stdio: 'ignore',
              }).unref();
              app.exit(0);
            },
          },
        ]
      : []),
    {
      label: 'Đổi link Quick Tunnel mới',
      click: () => {
        tunnelManager.start(store.getSettings(), true).catch(() => {});
      },
    },
    { type: 'separator' },
    {
      label: 'Thoát hoàn toàn',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.on('double-click', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
}

function registerIpc(): void {
  ipcMain.handle('shares:list', () => store.listShares());

  ipcMain.handle('shares:upsert', async (_evt, input: CreateOrUpdateShareInput) => {
    const share = store.upsertShare(input);
    invalidateScanCache(share.id);
    const scan = await scanSharedAlbum(share, true);
    store.updateStats(share.id, {
      totalFiles: scan.items.length,
      totalBytes: scan.totalBytes,
    });
    const updated = store.getShareById(share.id)!;
    broadcastShares();
    return updated;
  });

  ipcMain.handle('shares:delete', (_evt, id: string) => {
    invalidateScanCache(id);
    thumbnailer.clearShareCache(id);
    store.deleteShare(id);
    broadcastShares();
  });

  ipcMain.handle('shares:rescan', async (_evt, id: string) => {
    const share = store.getShareById(id);
    if (!share) return null;
    invalidateScanCache(id);
    const scan = await scanSharedAlbum(share, true);
    store.updateStats(id, {
      totalFiles: scan.items.length,
      totalBytes: scan.totalBytes,
    });
    const updated = store.getShareById(id)!;
    broadcastShares();
    return updated;
  });

  ipcMain.handle('shares:qr', async (_evt, url: string) => {
    return QRCode.toDataURL(url, {
      width: 320,
      margin: 2,
      color: { dark: '#09090b', light: '#ffffff' },
    });
  });

  ipcMain.handle('shares:openFolder', async (_evt, folderPath: string) => {
    await shell.openPath(folderPath);
  });

  ipcMain.handle('dialog:pickFolder', async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Chọn thư mục ảnh/video',
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('dialog:pickCloudflared', async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Chọn tệp cloudflared.exe',
      filters: [{ name: 'Executable', extensions: ['exe', '*'] }],
      properties: ['openFile'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('settings:get', () => store.getSettings());

  ipcMain.handle('settings:update', async (_evt, patch: Partial<AppSettings>) => {
    const prev = store.getSettings();
    const next = store.updateSettings(patch);
    if (prev.port !== next.port) {
      await shareServer.stop();
      await shareServer.start(next.port);
    }
    syncToVercelPortal().catch(() => {});
    return next;
  });

  ipcMain.handle('tunnel:status', () => tunnelManager.getStatus());
  ipcMain.handle('tunnel:logs', () => tunnelManager.getLogs());
  ipcMain.handle('tunnel:clearLogs', () => tunnelManager.clearLogs());
  ipcMain.handle('tunnel:start', async (_evt, forceNew?: boolean) => {
    await tunnelManager.start(store.getSettings(), Boolean(forceNew));
  });
  ipcMain.handle('tunnel:stop', () => {
    tunnelManager.stop();
  });
  ipcMain.handle('tunnel:downloadBinary', async () => {
    return tunnelManager.ensureBinary(store.getSettings().customCloudflaredPath);
  });
  ipcMain.handle('shell:openExternal', async (_evt, url: string) => {
    if (/^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
    }
  });

  ipcMain.handle('app:canRebuildFromSource', () => {
    return !app.isPackaged && fs.existsSync(path.join(app.getAppPath(), 'package.json'));
  });

  ipcMain.handle('app:reloadUiOnly', async () => {
    const rootDir = app.getAppPath();
    if (!app.isPackaged && fs.existsSync(path.join(rootDir, 'package.json'))) {
      const r1 = await runNpmScript('build:host', rootDir);
      if (!r1.ok) return r1;
      const r2 = await runNpmScript('build:gallery', rootDir);
      if (!r2.ok) return r2;
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.reloadIgnoringCache();
    }
    return { ok: true };
  });

  ipcMain.handle('app:rebuildAndRestart', async () => {
    const rootDir = app.getAppPath();
    if (!app.isPackaged && fs.existsSync(path.join(rootDir, 'package.json'))) {
      const built = await runNpmScript('build', rootDir);
      if (!built.ok) return built;
    }
    isRestartingForUpdate = true;
    isQuitting = true;
    tunnelManager.detachForRestart();
    syncPowerBlocker('stopped');
    await shareServer.stop();
    await adminServer.stop();
    app.releaseSingleInstanceLock();
    app.relaunch();
    app.exit(0);
    return { ok: true };
  });

  ipcMain.handle('vercel:syncStatus', () => vercelSyncStatus);
  ipcMain.handle('vercel:syncNow', () => syncToVercelPortal(true));

  // Admin handlers
  ipcMain.handle('admin:baseUrl', () => adminServer.getBaseUrl());

  ipcMain.handle('admin:listAlbumPhotos', async (_evt, shareId: string): Promise<AdminMediaItem[]> => {
    const share = store.getShareById(shareId);
    if (!share) return [];
    const scan = await scanSharedAlbum(share);
    const adminBase = adminServer.getBaseUrl();
    return scan.items.map((item) => {
      const react = store.getReactionInfo(share.id, item.id);
      const comments = store.getComments(share.id, item.id);
      return {
        ...item,
        hearts: react.hearts,
        commentsCount: comments.length,
        comments,
        recommended: store.isRecommended(share.id, item.id),
        hidden: store.isHidden(share.id, item.id),
        thumbUrl: `${adminBase}/admin/thumb/${encodeURIComponent(share.id)}/${item.id}`,
        previewUrl: `${adminBase}/admin/preview/${encodeURIComponent(share.id)}/${item.id}`,
      };
    });
  });

  ipcMain.handle('admin:toggleRecommended', (_evt, shareId: string, mediaId: string) => {
    const next = store.toggleRecommended(shareId, mediaId);
    broadcastShares();
    return next;
  });

  ipcMain.handle('admin:toggleHidden', (_evt, shareId: string, mediaId: string) => {
    const next = store.toggleHidden(shareId, mediaId);
    broadcastShares();
    return next;
  });

  ipcMain.handle('admin:setCover', (_evt, shareId: string, mediaId: string) => {
    store.setCoverMediaId(shareId, mediaId);
    broadcastShares();
  });

  ipcMain.handle('admin:pickCustomCover', async (_evt, shareId: string) => {
    if (!mainWindow) return false;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Chọn ảnh bìa từ máy tính',
      filters: [{ name: 'Hình ảnh', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
      properties: ['openFile'],
    });
    if (res.canceled || res.filePaths.length === 0) return false;
    const srcPath = res.filePaths[0];
    const coversDir = path.join(app.getPath('userData'), 'covers');
    fs.mkdirSync(coversDir, { recursive: true });
    const destPath = path.join(coversDir, `${shareId}.jpg`);
    await sharp(srcPath, { failOn: 'none' })
      .rotate()
      .resize({ width: 960, height: 960, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 86, mozjpeg: true })
      .toFile(destPath);
    store.setCustomCoverPath(shareId, destPath);
    broadcastShares();
    return true;
  });

  ipcMain.handle('admin:pickAndSetLogo', async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Chọn logo trang chính (PNG, JPG, WebP, SVG)',
      filters: [{ name: 'Logo ảnh', extensions: ['png', 'jpg', 'jpeg', 'webp', 'svg'] }],
      properties: ['openFile'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const srcPath = res.filePaths[0];
    const buf = await sharp(srcPath, { failOn: 'none' })
      .rotate()
      .resize({ width: 256, height: 256, fit: 'inside', withoutEnlargement: true })
      .png({ compressionLevel: 9 })
      .toBuffer();
    const dataUrl = `data:image/png;base64,${buf.toString('base64')}`;
    const next = store.updateSettings({ studioLogoDataUrl: dataUrl });
    syncToVercelPortal().catch(() => {});
    return next;
  });

  ipcMain.handle('admin:clearLogo', () => {
    const next = store.updateSettings({ studioLogoDataUrl: null });
    syncToVercelPortal().catch(() => {});
    return next;
  });

  ipcMain.handle('admin:copyFiltered', async (_evt, input: AdminFilterCopyInput) => {
    return copyFilteredPhotos(store, input);
  });

  ipcMain.handle(
    'admin:exportNames',
    async (_evt, shareId: string | undefined, criteria: AdminFilterCriteria, customNamesText?: string) => {
      return resolveMatchedStems(store, shareId, criteria, customNamesText);
    }
  );

  ipcMain.handle('admin:showFileInFolder', async (_evt, shareId: string, mediaId: string) => {
    const share = store.getShareById(shareId);
    if (!share) return;
    const scan = await scanSharedAlbum(share);
    const item = scan.byId.get(mediaId);
    if (item) {
      shell.showItemInFolder(item.absolutePath);
    }
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (!mainWindow.isVisible()) mainWindow.show();
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    store = new AppStore();
    thumbnailer = new ThumbnailService();
    const galleryDist = path.join(app.getAppPath(), 'dist-gallery');
    shareServer = new LocalShareServer(store, thumbnailer, galleryDist, broadcastShares);
    adminServer = new AdminMediaServer(store, thumbnailer);

    const settings = store.getSettings();
    await shareServer.start(settings.port);
    await adminServer.start();

    tunnelManager = new TunnelManager(settings);
    let prevTunnelUrl: string | null = null;
    let prevTunnelState = '';
    tunnelManager.on('status', (status) => {
      syncPowerBlocker(status.state);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('tunnel:statusChanged', status);
      }
      if (status.publicUrl !== prevTunnelUrl || status.state !== prevTunnelState) {
        prevTunnelUrl = status.publicUrl;
        prevTunnelState = status.state;
        syncToVercelPortal().catch(() => {});
      }
    });

    vercelHeartbeatTimer = setInterval(() => {
      if (tunnelManager.getStatus().state === 'connected') {
        syncToVercelPortal().catch(() => {});
      }
    }, 25_000);
    tunnelManager.on('logs', (logs) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('tunnel:logsChanged', logs);
      }
    });

    registerIpc();
    createWindow();
    createTray();

    if (settings.autoStartTunnel) {
      tunnelManager.start(settings).catch(() => {});
    }
  });

  app.on('before-quit', async () => {
    isQuitting = true;
    if (vercelHeartbeatTimer) {
      clearInterval(vercelHeartbeatTimer);
      vercelHeartbeatTimer = null;
    }
    syncPowerBlocker('stopped');
    if (isRestartingForUpdate) {
      tunnelManager?.detachForRestart();
    } else {
      tunnelManager?.stop();
    }
    await shareServer?.stop();
    await adminServer?.stop();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !store?.getSettings().minimizeToTrayOnClose) {
      app.quit();
    }
  });
}
