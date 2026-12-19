import fs from 'fs';
import path from 'path';
import https from 'https';
import { EventEmitter } from 'events';
import { spawn, execFileSync } from 'child_process';
import { app } from 'electron';
import { AppSettings, TunnelMode, TunnelStatus } from '../shared/types';

const CLOUDFLARED_URLS = [
  'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe',
];

interface PersistedTunnelState {
  pid: number;
  port: number;
  mode: TunnelMode;
  publicUrl: string | null;
  logPath: string;
  startedAt: string;
}

export class TunnelManager extends EventEmitter {
  private status: TunnelStatus;
  private logs: string[] = [];
  private manualStop = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private tailTimer: NodeJS.Timeout | null = null;
  private aliveTimer: NodeJS.Timeout | null = null;
  private lastSettings: AppSettings | null = null;
  private reconnectAttempt = 0;
  private activePid: number | null = null;
  private logOffset = 0;
  private stateFilePath: string;
  private logFilePath: string;

  constructor(initialSettings: AppSettings) {
    super();
    const userData = app.getPath('userData');
    fs.mkdirSync(userData, { recursive: true });
    this.stateFilePath = path.join(userData, 'cloudflared-tunnel.json');
    this.logFilePath = path.join(userData, 'cloudflared.log');

    const binPath = this.resolveBinaryPath(initialSettings.customCloudflaredPath);
    this.status = {
      mode: initialSettings.tunnelMode,
      state: 'stopped',
      publicUrl: null,
      localUrl: `http://127.0.0.1:${initialSettings.port}`,
      binaryAvailable: Boolean(binPath),
      binaryPath: binPath,
      errorMessage: null,
      lastUpdatedAt: new Date().toISOString(),
    };
  }

  getStatus(): TunnelStatus {
    return { ...this.status };
  }

  getLogs(): string[] {
    return [...this.logs];
  }

  clearLogs(): void {
    this.logs = [];
    this.emit('logs', this.getLogs());
  }

  private pushLog(line: string): void {
    const clean = line.trim();
    if (!clean) return;
    const stamped = clean.startsWith('[') ? clean : `[${new Date().toLocaleTimeString('vi-VN')}] ${clean}`;
    this.logs.push(stamped);
    if (this.logs.length > 300) {
      this.logs = this.logs.slice(-300);
    }
    this.emit('logs', this.getLogs());
  }

  private updateStatus(patch: Partial<TunnelStatus>): void {
    this.status = {
      ...this.status,
      ...patch,
      lastUpdatedAt: new Date().toISOString(),
    };
    this.emit('status', this.getStatus());
  }

  private getManagedBinPath(): string {
    const dir = path.join(app.getPath('userData'), 'bin');
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
  }

  resolveBinaryPath(customPath?: string): string | null {
    if (customPath && customPath.trim() && fs.existsSync(customPath.trim())) {
      return customPath.trim();
    }
    const managed = this.getManagedBinPath();
    if (fs.existsSync(managed)) {
      return managed;
    }
    const legacyManaged = path.join(
      app.getPath('appData'),
      'pixshare-agent',
      'bin',
      process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'
    );
    if (fs.existsSync(legacyManaged)) {
      return legacyManaged;
    }
    const bundled = path.join(process.resourcesPath || '', 'bin', 'cloudflared.exe');
    if (bundled && fs.existsSync(bundled)) {
      return bundled;
    }
    try {
      const cmd = process.platform === 'win32' ? 'where' : 'which';
      const out = execFileSync(cmd, ['cloudflared'], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
      const first = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (first && fs.existsSync(first)) return first;
    } catch {
      // Not on PATH
    }
    return null;
  }

  async ensureBinary(customPath?: string): Promise<string> {
    const existing = this.resolveBinaryPath(customPath);
    if (existing) {
      this.updateStatus({ binaryAvailable: true, binaryPath: existing });
      return existing;
    }

    const dest = this.getManagedBinPath();
    this.updateStatus({ state: 'downloading_binary', errorMessage: null });
    this.pushLog('Đang tải cloudflared.exe chính thức từ GitHub Releases...');

    const tmpDest = `${dest}.tmp`;
    await this.downloadWithRedirects(CLOUDFLARED_URLS[0], tmpDest);
    fs.renameSync(tmpDest, dest);

    this.pushLog(`Đã tải xong cloudflared tại: ${dest}`);
    this.updateStatus({ binaryAvailable: true, binaryPath: dest });
    return dest;
  }

  private downloadWithRedirects(url: string, destPath: string, depth = 0): Promise<void> {
    if (depth > 8) {
      return Promise.reject(new Error('Quá nhiều chuyển hướng khi tải cloudflared'));
    }
    return new Promise((resolve, reject) => {
      https
        .get(url, { headers: { 'User-Agent': 'EMBEBI/0.2' } }, (res) => {
          if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            this.downloadWithRedirects(res.headers.location, destPath, depth + 1)
              .then(resolve)
              .catch(reject);
            return;
          }
          if (res.statusCode !== 200) {
            res.resume();
            reject(new Error(`Tải cloudflared thất bại (HTTP ${res.statusCode})`));
            return;
          }
          const file = fs.createWriteStream(destPath);
          res.pipe(file);
          file.on('finish', () => {
            file.close(() => resolve());
          });
          file.on('error', (err) => {
            fs.rmSync(destPath, { force: true });
            reject(err);
          });
        })
        .on('error', (err) => {
          fs.rmSync(destPath, { force: true });
          reject(err);
        });
    });
  }

  private isPidAlive(pid: number): boolean {
    if (!pid || pid <= 0) return false;
    try {
      process.kill(pid, 0);
    } catch {
      return false;
    }
    if (process.platform === 'win32') {
      try {
        const out = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
          encoding: 'utf-8',
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'ignore'],
        });
        return out.toLowerCase().includes('cloudflared');
      } catch {
        return true;
      }
    }
    return true;
  }

  private killPid(pid: number): void {
    if (!pid || pid <= 0) return;
    try {
      if (process.platform === 'win32') {
        execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
      } else {
        process.kill(pid, 'SIGTERM');
      }
    } catch {
      // Already exited
    }
  }

  private readPersistedState(): PersistedTunnelState | null {
    if (!fs.existsSync(this.stateFilePath)) return null;
    try {
      return JSON.parse(fs.readFileSync(this.stateFilePath, 'utf-8')) as PersistedTunnelState;
    } catch {
      return null;
    }
  }

  private writePersistedState(state: PersistedTunnelState): void {
    try {
      fs.writeFileSync(this.stateFilePath, JSON.stringify(state, null, 2), 'utf-8');
    } catch {
      // Ignore
    }
  }

  private clearPersistedState(): void {
    try {
      if (fs.existsSync(this.stateFilePath)) fs.unlinkSync(this.stateFilePath);
    } catch {
      // Ignore
    }
  }

  private stopWatchers(): void {
    if (this.tailTimer) {
      clearInterval(this.tailTimer);
      this.tailTimer = null;
    }
    if (this.aliveTimer) {
      clearInterval(this.aliveTimer);
      this.aliveTimer = null;
    }
  }

  private processLogText(text: string, settings: AppSettings): void {
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      this.pushLog(line);

      if (settings.tunnelMode === 'quick') {
        const match = line.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
        if (match && this.status.publicUrl !== match[0]) {
          this.reconnectAttempt = 0;
          this.updateStatus({
            state: 'connected',
            publicUrl: match[0],
            errorMessage: null,
          });
          const saved = this.readPersistedState();
          if (saved && saved.pid === this.activePid) {
            this.writePersistedState({ ...saved, publicUrl: match[0] });
          }
          this.pushLog(`Tunnel sẵn sàng: ${match[0]}`);
        }
      } else if (line.includes('Registered tunnel connection')) {
        this.reconnectAttempt = 0;
        const domain = settings.namedTunnelDomain.trim() || null;
        this.updateStatus({
          state: 'connected',
          publicUrl: domain,
          errorMessage: null,
        });
        const saved = this.readPersistedState();
        if (saved && saved.pid === this.activePid) {
          this.writePersistedState({ ...saved, publicUrl: domain });
        }
      }
    }
  }

  private startWatchers(pid: number, settings: AppSettings): void {
    this.stopWatchers();
    this.activePid = pid;

    // Poll log file for new bytes
    this.tailTimer = setInterval(() => {
      if (!fs.existsSync(this.logFilePath)) return;
      try {
        const stat = fs.statSync(this.logFilePath);
        if (stat.size <= this.logOffset) return;
        const fd = fs.openSync(this.logFilePath, 'r');
        try {
          const len = stat.size - this.logOffset;
          const buf = Buffer.alloc(len);
          fs.readSync(fd, buf, 0, len, this.logOffset);
          this.logOffset = stat.size;
          this.processLogText(buf.toString('utf-8'), settings);
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        // Ignore read race
      }
    }, 400);

    // Watch if cloudflared PID stays alive
    this.aliveTimer = setInterval(() => {
      if (this.activePid !== pid) return;
      if (!this.isPidAlive(pid)) {
        this.pushLog('Tiến trình cloudflared đã dừng.');
        this.activePid = null;
        this.stopWatchers();
        this.clearPersistedState();
        if (this.manualStop) {
          this.updateStatus({ state: 'stopped', publicUrl: null });
        } else {
          this.scheduleReconnect();
        }
      }
    }, 2500);
  }

  async start(settings: AppSettings, forceNew = false): Promise<void> {
    this.lastSettings = { ...settings };
    this.manualStop = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const localUrl = `http://127.0.0.1:${settings.port}`;

    // Try re-attaching to an existing detached cloudflared process so Quick Tunnel link never changes on app reload!
    if (!forceNew) {
      const saved = this.readPersistedState();
      if (
        saved &&
        saved.port === settings.port &&
        saved.mode === settings.tunnelMode &&
        this.isPidAlive(saved.pid)
      ) {
        this.logOffset = 0;
        if (fs.existsSync(this.logFilePath)) {
          try {
            const existingText = fs.readFileSync(this.logFilePath, 'utf-8');
            this.logOffset = Buffer.byteLength(existingText, 'utf-8');
            this.processLogText(existingText, settings);
          } catch {
            // Ignore
          }
        }
        this.updateStatus({
          mode: settings.tunnelMode,
          localUrl,
          publicUrl: saved.publicUrl || this.status.publicUrl,
          state: saved.publicUrl ? 'connected' : 'starting',
          errorMessage: null,
        });
        this.pushLog(
          `Đã nhận lại Tunnel đang chạy (PID ${saved.pid}) — giữ nguyên link: ${saved.publicUrl || 'đang lấy...'}`
        );
        this.startWatchers(saved.pid, settings);
        return;
      }
    }

    // Stop any previous cloudflared before starting fresh
    this.stopWatchers();
    const oldSaved = this.readPersistedState();
    if (this.activePid) {
      this.killPid(this.activePid);
      this.activePid = null;
    } else if (oldSaved && this.isPidAlive(oldSaved.pid)) {
      this.killPid(oldSaved.pid);
    }
    this.clearPersistedState();

    this.updateStatus({
      mode: settings.tunnelMode,
      localUrl,
      publicUrl: null,
      errorMessage: null,
      state: 'starting',
    });

    if (settings.tunnelMode === 'named' && !settings.namedTunnelToken.trim()) {
      const msg = 'Chưa nhập Cloudflare Named Tunnel Token trong Cài đặt.';
      this.pushLog(msg);
      this.updateStatus({ state: 'error', errorMessage: msg });
      return;
    }

    let binPath: string;
    try {
      binPath = await this.ensureBinary(settings.customCloudflaredPath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.pushLog(`Lỗi chuẩn bị cloudflared: ${msg}`);
      this.updateStatus({ state: 'error', errorMessage: msg });
      return;
    }

    const args =
      settings.tunnelMode === 'named'
        ? ['tunnel', '--no-autoupdate', 'run', '--token', settings.namedTunnelToken.trim()]
        : ['tunnel', '--no-autoupdate', '--url', localUrl];

    this.pushLog(
      settings.tunnelMode === 'named'
        ? 'Đang khởi động Named Tunnel cố định...'
        : `Đang mở Quick Tunnel mới tới ${localUrl}...`
    );

    fs.writeFileSync(this.logFilePath, '', 'utf-8');
    this.logOffset = 0;
    const outFd = fs.openSync(this.logFilePath, 'a');

    let procPid: number | undefined;
    try {
      const proc = spawn(binPath, args, {
        detached: true,
        windowsHide: true,
        stdio: ['ignore', outFd, outFd],
      });
      procPid = proc.pid;
      proc.unref();
    } finally {
      fs.closeSync(outFd);
    }

    if (!procPid) {
      const msg = 'Không thể khởi chạy tiến trình cloudflared.';
      this.pushLog(msg);
      this.updateStatus({ state: 'error', errorMessage: msg });
      return;
    }

    this.writePersistedState({
      pid: procPid,
      port: settings.port,
      mode: settings.tunnelMode,
      publicUrl: null,
      logPath: this.logFilePath,
      startedAt: new Date().toISOString(),
    });

    this.startWatchers(procPid, settings);
  }

  private scheduleReconnect(): void {
    if (this.manualStop || !this.lastSettings) return;
    this.reconnectAttempt += 1;
    const delayMs = Math.min(30_000, 3000 * this.reconnectAttempt);
    this.updateStatus({
      state: 'reconnecting',
      publicUrl: null,
      errorMessage: `Mất kết nối tunnel, thử lại sau ${Math.round(delayMs / 1000)}s...`,
    });
    this.reconnectTimer = setTimeout(() => {
      if (!this.manualStop && this.lastSettings) {
        this.start(this.lastSettings, true).catch(() => {});
      }
    }, delayMs);
  }

  /**
   * Stops local watchers while keeping cloudflared alive across Electron restarts.
   */
  detachForRestart(): void {
    this.manualStop = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopWatchers();
  }

  stop(): void {
    this.manualStop = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopWatchers();
    const saved = this.readPersistedState();
    if (this.activePid) {
      this.killPid(this.activePid);
      this.activePid = null;
    } else if (saved && this.isPidAlive(saved.pid)) {
      this.killPid(saved.pid);
    }
    this.clearPersistedState();
    this.pushLog('Đã dừng Tunnel.');
    this.updateStatus({ state: 'stopped', publicUrl: null, errorMessage: null });
  }
}
