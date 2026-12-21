import fs from 'fs';
import path from 'path';
import http from 'http';
import crypto from 'crypto';
import express, { Request, Response } from 'express';
import archiver from 'archiver';
import { AppStore, hashPassword } from './store';
import { scanSharedAlbum } from './mediaScanner';
import { ThumbnailService } from './thumbnailer';
import { PublicAlbumMeta, PublicMediaItem, SharedAlbum } from '../shared/types';

function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = decodeURIComponent(part.slice(idx + 1).trim());
    result[k] = v;
  }
  return result;
}

function isExpired(share: SharedAlbum): boolean {
  if (!share.policy.expiresAt) return false;
  const ts = Date.parse(share.policy.expiresAt);
  return !Number.isNaN(ts) && Date.now() > ts;
}

function safeDownloadFilename(name: string): string {
  return name.replace(/["\\/\r\n]/g, '_');
}

export class LocalShareServer {
  private server: http.Server | null = null;
  private app = express();

  constructor(
    private store: AppStore,
    private thumbnailer: ThumbnailService,
    private galleryDistDir: string,
    private onStatsUpdated?: () => void
  ) {
    this.setupRoutes();
  }

  private signValue(payload: string): string {
    const sig = crypto.createHmac('sha256', this.store.getSecret()).update(payload).digest('hex');
    return `${payload}.${sig}`;
  }

  private verifySignedValue(token: string | undefined, expectedPrefix: string): boolean {
    if (!token) return false;
    const lastDot = token.lastIndexOf('.');
    if (lastDot <= 0) return false;
    const payload = token.slice(0, lastDot);
    const sig = token.slice(lastDot + 1);
    if (!payload.startsWith(expectedPrefix)) return false;
    const expectedSig = crypto.createHmac('sha256', this.store.getSecret()).update(payload).digest('hex');
    try {
      return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig));
    } catch {
      return false;
    }
  }

  private isUnlocked(req: Request, share: SharedAlbum): boolean {
    if (!share.policy.passwordProtected || !share.policy.passwordHash) return true;
    const cookies = parseCookies(req);
    const headerVal = typeof req.headers['x-embebi-unlock'] === 'string' ? req.headers['x-embebi-unlock'] : undefined;
    const queryVal = typeof req.query.unlock === 'string' ? req.query.unlock : undefined;
    const tokenVal = headerVal || queryVal || cookies[`pixshare_unlock_${share.id}`];
    const expectedPrefix = `${share.id}:${share.policy.passwordHash.slice(0, 12)}:`;
    return this.verifySignedValue(tokenVal, expectedPrefix);
  }

  private getOrSetViewerToken(req: Request, res: Response): string {
    const cookies = parseCookies(req);
    const headerVal = typeof req.headers['x-embebi-viewer'] === 'string' ? req.headers['x-embebi-viewer'] : undefined;
    const queryVal = typeof req.query.viewer === 'string' ? req.query.viewer : undefined;
    const existing = headerVal || queryVal || cookies['pixshare_viewer'];
    if (existing && /^[a-f0-9]{16,40}$/.test(existing)) {
      res.setHeader('X-Embebi-Viewer', existing);
      return existing;
    }
    const created = crypto.randomBytes(12).toString('hex');
    res.cookie('pixshare_viewer', created, {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: 365 * 24 * 3600 * 1000,
    });
    res.setHeader('X-Embebi-Viewer', created);
    return created;
  }

  private resolveAccessibleShare(
    req: Request,
    res: Response,
    slug: string,
    requireUnlocked = true
  ): SharedAlbum | null {
    const share = this.store.getShareBySlug(slug);
    if (!share) {
      res.status(404).json({ error: 'Không tìm thấy album chia sẻ.' });
      return null;
    }
    if (!share.isActive) {
      res.status(403).json({ error: 'Chủ album đang tạm dừng chia sẻ liên kết này.' });
      return null;
    }
    if (isExpired(share)) {
      res.status(410).json({ error: 'Liên kết chia sẻ đã hết hạn.' });
      return null;
    }
    if (requireUnlocked && !this.isUnlocked(req, share)) {
      res.status(401).json({ error: 'Album được bảo vệ bằng mật khẩu.' });
      return null;
    }
    return share;
  }

  private setupRoutes(): void {
    this.app.use((req, res, next) => {
      const origin = req.headers.origin;
      if (origin) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
      } else {
        res.setHeader('Access-Control-Allow-Origin', '*');
      }
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Embebi-Unlock, X-Embebi-Viewer');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Embebi-Viewer');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
      next();
    });

    this.app.use(express.json({ limit: '2mb' }));
    this.app.use(express.urlencoded({ extended: true, limit: '2mb' }));

    this.app.get('/health', (_req, res) => {
      res.json({ ok: true, service: 'embebi' });
    });

    this.app.get('/api/public/branding', (_req, res) => {
      const settings = this.store.getSettings();
      res.json({
        studioName: settings.studioName || 'EMBEBI PHOTO',
        studioLogoDataUrl: settings.studioLogoDataUrl || null,
      });
    });

    // Public cover thumbnail for homepage showcase (cover-only, never exposes album photos or slug)
    this.app.get('/api/public/cover/:idOrSlug', async (req, res) => {
      const key = req.params.idOrSlug;
      const share = this.store.getShareById(key) || this.store.getShareBySlug(key);
      if (!share || !share.isActive || isExpired(share)) {
        res.status(404).end();
        return;
      }
      if (share.coverCustomPath && fs.existsSync(share.coverCustomPath)) {
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Cache-Control', 'public, max-age=60, must-revalidate');
        res.send(fs.readFileSync(share.coverCustomPath));
        return;
      }
      const scan = await scanSharedAlbum(share);
      const visible = scan.items.filter((i) => !this.store.isHidden(share.id, i.id));
      const chosen =
        (share.coverMediaId && !this.store.isHidden(share.id, share.coverMediaId) && scan.byId.get(share.coverMediaId)) ||
        (visible[0] ? scan.byId.get(visible[0].id) : undefined);
      if (!chosen) {
        res.status(404).end();
        return;
      }
      try {
        const buf = await this.thumbnailer.getImageVariant(share.id, chosen, 'thumb');
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Cache-Control', 'public, max-age=60, must-revalidate');
        res.send(buf);
      } catch {
        res.status(500).end();
      }
    });

    // Public album metadata
    this.app.get('/api/s/:slug/meta', async (req, res) => {
      const share = this.store.getShareBySlug(req.params.slug);
      if (!share) {
        res.status(404).json({ error: 'Liên kết không tồn tại hoặc đã bị xóa.' });
        return;
      }

      const expired = isExpired(share);
      const paused = !share.isActive;
      const unlocked = this.isUnlocked(req, share);

      let totalFiles = share.stats?.totalFiles ?? 0;
      let totalBytes = share.stats?.totalBytes ?? 0;
      if (!paused && !expired && unlocked) {
        const scan = await scanSharedAlbum(share);
        const visibleItems = scan.items.filter((i) => !this.store.isHidden(share.id, i.id));
        totalFiles = visibleItems.length;
        totalBytes = visibleItems.reduce((acc, i) => acc + i.sizeBytes, 0);
        this.store.incrementViewCount(share.id);
        this.store.updateStats(share.id, { totalFiles: scan.items.length, totalBytes: scan.totalBytes });
        this.onStatsUpdated?.();
      }

      const watermarkActive = Boolean(
        share.policy.watermarkText.trim() &&
          (share.policy.watermarkOnPreview || share.policy.downloadMode === 'view_only')
      );

      const meta: PublicAlbumMeta = {
        slug: share.slug,
        title: share.title,
        requiresPassword: share.policy.passwordProtected,
        unlocked,
        expired,
        paused,
        totalFiles,
        totalBytes,
        policy: {
          downloadMode: share.policy.downloadMode,
          qualityMode: share.policy.qualityMode,
          watermarkActive,
          allowReactions: share.policy.allowReactions,
          directLimitCount: share.policy.directLimitCount,
          directLimitMB: share.policy.directLimitMB,
          expiresAt: share.policy.expiresAt,
        },
      };
      res.json(meta);
    });

    // Unlock password
    this.app.post('/api/s/:slug/unlock', (req, res) => {
      const share = this.resolveAccessibleShare(req, res, req.params.slug, false);
      if (!share) return;

      if (!share.policy.passwordProtected || !share.policy.passwordHash) {
        res.json({ ok: true });
        return;
      }

      const password = String(req.body?.password || '').trim();
      if (!password || hashPassword(password) !== share.policy.passwordHash) {
        res.status(401).json({ error: 'Mật khẩu không chính xác.' });
        return;
      }

      const payload = `${share.id}:${share.policy.passwordHash.slice(0, 12)}:${Date.now()}`;
      const signed = this.signValue(payload);
      res.cookie(`pixshare_unlock_${share.id}`, signed, {
        httpOnly: true,
        sameSite: 'lax',
        maxAge: 7 * 24 * 3600 * 1000,
      });
      res.json({ ok: true, unlockToken: signed });
    });

    // List paginated photos (excludes hidden items)
    this.app.get('/api/s/:slug/photos', async (req, res) => {
      const share = this.resolveAccessibleShare(req, res, req.params.slug, true);
      if (!share) return;

      const viewerToken = this.getOrSetViewerToken(req, res);
      const offset = Math.max(0, Number(req.query.offset) || 0);
      const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 60));
      const filter = String(req.query.filter || 'all');

      const scan = await scanSharedAlbum(share);
      const base = `/api/s/${encodeURIComponent(share.slug)}`;
      const allowDownload = share.policy.downloadMode !== 'view_only';

      let mapped: PublicMediaItem[] = scan.items
        .filter((item) => !this.store.isHidden(share.id, item.id))
        .map((item) => {
          const react = this.store.getReactionInfo(share.id, item.id, viewerToken);
          const comments = this.store.getComments(share.id, item.id);
          const recommended = this.store.isRecommended(share.id, item.id);
          return {
            id: item.id,
            name: item.name,
            kind: item.kind,
            ext: item.ext,
            mimeType: item.mimeType,
            sizeBytes: item.sizeBytes,
            takenAt: item.takenAt,
            hearts: react.hearts,
            heartedByMe: react.heartedByMe,
            commentsCount: comments.length,
            recommended,
            thumbUrl: `${base}/thumb/${item.id}`,
            previewUrl: `${base}/preview/${item.id}`,
            downloadUrl: allowDownload ? `${base}/download/${item.id}` : null,
          };
        });

      if (filter === 'hearted') {
        mapped = mapped.filter((m) => m.heartedByMe || m.hearts > 0);
      } else if (filter === 'commented') {
        mapped = mapped.filter((m) => m.commentsCount > 0);
      } else if (filter === 'recommended') {
        mapped = mapped.filter((m) => m.recommended);
      }

      const total = mapped.length;
      const items = mapped.slice(offset, offset + limit);
      res.json({
        items,
        total,
        viewerToken,
        nextOffset: offset + items.length < total ? offset + items.length : null,
      });
    });

    // Thumbnail (480px)
    this.app.get('/api/s/:slug/thumb/:mediaId', async (req, res) => {
      const share = this.resolveAccessibleShare(req, res, req.params.slug, true);
      if (!share) return;
      if (this.store.isHidden(share.id, req.params.mediaId)) {
        res.status(404).end();
        return;
      }

      const scan = await scanSharedAlbum(share);
      const item = scan.byId.get(req.params.mediaId);
      if (!item) {
        res.status(404).end();
        return;
      }

      try {
        const buf = await this.thumbnailer.getImageVariant(share.id, item, 'thumb');
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Cache-Control', 'private, max-age=3600');
        res.send(buf);
      } catch {
        res.status(500).end();
      }
    });

    // Preview (1600px, optional watermark)
    this.app.get('/api/s/:slug/preview/:mediaId', async (req, res) => {
      const share = this.resolveAccessibleShare(req, res, req.params.slug, true);
      if (!share) return;
      if (this.store.isHidden(share.id, req.params.mediaId)) {
        res.status(404).end();
        return;
      }

      const scan = await scanSharedAlbum(share);
      const item = scan.byId.get(req.params.mediaId);
      if (!item) {
        res.status(404).end();
        return;
      }

      const wmText =
        share.policy.watermarkOnPreview || share.policy.downloadMode === 'view_only'
          ? share.policy.watermarkText
          : '';

      try {
        const buf = await this.thumbnailer.getImageVariant(share.id, item, 'preview', wmText);
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Cache-Control', 'private, max-age=600');
        res.send(buf);
      } catch {
        res.status(500).end();
      }
    });

    // Inline video stream
    this.app.get('/api/s/:slug/video/:mediaId', async (req, res) => {
      const share = this.resolveAccessibleShare(req, res, req.params.slug, true);
      if (!share) return;
      if (this.store.isHidden(share.id, req.params.mediaId)) {
        res.status(404).end();
        return;
      }

      const scan = await scanSharedAlbum(share);
      const item = scan.byId.get(req.params.mediaId);
      if (!item || item.kind !== 'video' || !fs.existsSync(item.absolutePath)) {
        res.status(404).end();
        return;
      }
      res.sendFile(item.absolutePath);
    });

    // Single-file download (strictly enforced by SharePolicy)
    this.app.get('/api/s/:slug/download/:mediaId', async (req, res) => {
      const share = this.resolveAccessibleShare(req, res, req.params.slug, true);
      if (!share) return;

      if (share.policy.downloadMode === 'view_only') {
        res.status(403).json({ error: 'Album này chỉ cho phép xem, không cho phép tải xuống.' });
        return;
      }
      if (this.store.isHidden(share.id, req.params.mediaId)) {
        res.status(404).json({ error: 'Ảnh không tồn tại.' });
        return;
      }

      const scan = await scanSharedAlbum(share);
      const item = scan.byId.get(req.params.mediaId);
      if (!item || !fs.existsSync(item.absolutePath)) {
        res.status(404).json({ error: 'Không tìm thấy tệp ảnh.' });
        return;
      }

      this.store.incrementDownloadCount(share.id, 1);
      this.onStatsUpdated?.();

      if (share.policy.qualityMode === 'web' && item.kind !== 'video') {
        try {
          const wmText = share.policy.watermarkOnPreview ? share.policy.watermarkText : '';
          const buf = await this.thumbnailer.getImageVariant(share.id, item, 'web', wmText);
          const outName = safeDownloadFilename(`${path.parse(item.name).name}.jpg`);
          res.setHeader('Content-Type', 'image/jpeg');
          res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
          res.send(buf);
          return;
        } catch {
          res.status(500).json({ error: 'Không thể tạo bản tải nhẹ.' });
          return;
        }
      }

      const outName = safeDownloadFilename(item.name);
      res.download(item.absolutePath, outName);
    });

    // Multi-file or full-album ZIP stream
    this.app.post('/api/s/:slug/download-zip', async (req, res) => {
      const share = this.resolveAccessibleShare(req, res, req.params.slug, true);
      if (!share) return;

      if (share.policy.downloadMode === 'view_only' || share.policy.downloadMode === 'single_only') {
        res.status(403).json({ error: 'Album này không cho phép tải nhiều ảnh cùng lúc.' });
        return;
      }

      const mode = req.body?.mode === 'all' ? 'all' : 'selected';
      if (mode === 'all' && share.policy.downloadMode !== 'all') {
        res.status(403).json({ error: 'Album này không bật chế độ tải toàn bộ.' });
        return;
      }

      const scan = await scanSharedAlbum(share);
      let targets = scan.items
        .filter((i) => !this.store.isHidden(share.id, i.id))
        .map((i) => scan.byId.get(i.id)!)
        .filter(Boolean);

      if (mode === 'selected') {
        let rawIds = req.body?.ids;
        if (typeof rawIds === 'string') {
          try {
            rawIds = JSON.parse(rawIds);
          } catch {
            rawIds = rawIds.split(',').filter(Boolean);
          }
        }
        const ids: string[] = Array.isArray(rawIds) ? rawIds.map(String) : [];
        const idSet = new Set(ids);
        targets = targets.filter((t) => idSet.has(t.id));
      }

      if (targets.length === 0) {
        res.status(400).json({ error: 'Chưa chọn ảnh nào để tải.' });
        return;
      }

      const zipName = safeDownloadFilename(`${share.slug}-${targets.length}-photos.zip`);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${zipName}"`);

      const archive = archiver('zip', { zlib: { level: 0 } });
      archive.on('error', (err) => {
        if (!res.headersSent) {
          res.status(500).json({ error: err.message });
        } else {
          res.end();
        }
      });

      archive.pipe(res);

      const usedNames = new Set<string>();
      for (const item of targets) {
        if (!fs.existsSync(item.absolutePath)) continue;
        let entryName = item.name;
        if (usedNames.has(entryName)) {
          const parsed = path.parse(item.name);
          let idx = 2;
          while (usedNames.has(`${parsed.name}_${idx}${parsed.ext}`)) idx += 1;
          entryName = `${parsed.name}_${idx}${parsed.ext}`;
        }
        usedNames.add(entryName);

        if (share.policy.qualityMode === 'web' && item.kind !== 'video') {
          const wmText = share.policy.watermarkOnPreview ? share.policy.watermarkText : '';
          const buf = await this.thumbnailer.getImageVariant(share.id, item, 'web', wmText);
          const jpgName = `${path.parse(entryName).name}.jpg`;
          archive.append(buf, { name: jpgName });
        } else {
          archive.file(item.absolutePath, { name: entryName });
        }
      }

      this.store.incrementDownloadCount(share.id, targets.length);
      this.onStatsUpdated?.();
      await archive.finalize();
    });

    // Heart reaction toggle
    this.app.post('/api/s/:slug/react/:mediaId', (req, res) => {
      const share = this.resolveAccessibleShare(req, res, req.params.slug, true);
      if (!share) return;
      if (!share.policy.allowReactions) {
        res.status(403).json({ error: 'Album này tắt tính năng thả tim.' });
        return;
      }
      const viewerToken = this.getOrSetViewerToken(req, res);
      const updated = this.store.toggleReaction(share.id, req.params.mediaId, viewerToken);
      this.onStatsUpdated?.();
      res.json({ ...updated, viewerToken });
    });

    // List & add comments (edit requests)
    this.app.get('/api/s/:slug/comments/:mediaId', (req, res) => {
      const share = this.resolveAccessibleShare(req, res, req.params.slug, true);
      if (!share) return;
      const comments = this.store.getComments(share.id, req.params.mediaId);
      res.json({ comments });
    });

    this.app.post('/api/s/:slug/comment/:mediaId', (req, res) => {
      const share = this.resolveAccessibleShare(req, res, req.params.slug, true);
      if (!share) return;
      if (!share.policy.allowReactions) {
        res.status(403).json({ error: 'Album này tắt tính năng bình luận.' });
        return;
      }
      const text = String(req.body?.text || '').trim();
      const author = String(req.body?.author || 'Khách').trim();
      if (!text) {
        res.status(400).json({ error: 'Vui lòng nhập nội dung ghi chú.' });
        return;
      }
      const comment = this.store.addComment(share.id, req.params.mediaId, author, text);
      this.onStatsUpdated?.();
      res.json({ comment, commentsCount: this.store.getComments(share.id, req.params.mediaId).length });
    });

    // Serve Web Gallery SPA
    if (fs.existsSync(this.galleryDistDir)) {
      this.app.use(express.static(this.galleryDistDir));
      this.app.get(['/', '/s/:slug', '/s/:slug/*'], (_req, res) => {
        const indexFile = path.join(this.galleryDistDir, 'index.html');
        if (fs.existsSync(indexFile)) {
          res.sendFile(indexFile);
        } else {
          res.status(503).send('Web Gallery chưa được build.');
        }
      });
    } else {
      this.app.get('*', (_req, res) => {
        res.status(503).send('Web Gallery chưa sẵn sàng. Vui lòng chạy build:gallery.');
      });
    }
  }

  start(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.server) {
        resolve();
        return;
      }
      this.server = this.app.listen(port, '127.0.0.1', () => {
        resolve();
      });
      this.server.on('error', reject);
    });
  }

  stop(): Promise<void> {
    return new Promise((resolve) => {
      if (!this.server) {
        resolve();
        return;
      }
      this.server.closeAllConnections?.();
      this.server.close(() => {
        this.server = null;
        resolve();
      });
    });
  }
}

/**
 * Isolated loopback HTTP server strictly for the Electron Admin UI (never exposed via Tunnel).
 */
export class AdminMediaServer {
  private server: http.Server | null = null;
  private app = express();
  private port = 0;

  constructor(private store: AppStore, private thumbnailer: ThumbnailService) {
    this.setupRoutes();
  }

  private setupRoutes(): void {
    this.app.get('/admin/cover/:shareId', async (req, res) => {
      const share = this.store.getShareById(req.params.shareId);
      if (!share) {
        res.status(404).end();
        return;
      }
      if (share.coverCustomPath && fs.existsSync(share.coverCustomPath)) {
        res.setHeader('Content-Type', 'image/jpeg');
        res.send(fs.readFileSync(share.coverCustomPath));
        return;
      }
      const scan = await scanSharedAlbum(share);
      const chosen =
        (share.coverMediaId && scan.byId.get(share.coverMediaId)) ||
        (scan.items[0] ? scan.byId.get(scan.items[0].id) : undefined);
      if (!chosen) {
        res.status(404).end();
        return;
      }
      try {
        const buf = await this.thumbnailer.getImageVariant(share.id, chosen, 'thumb');
        res.setHeader('Content-Type', 'image/jpeg');
        res.send(buf);
      } catch {
        res.status(500).end();
      }
    });

    this.app.get('/admin/thumb/:shareId/:mediaId', async (req, res) => {
      const share = this.store.getShareById(req.params.shareId);
      if (!share) {
        res.status(404).end();
        return;
      }
      const scan = await scanSharedAlbum(share);
      const item = scan.byId.get(req.params.mediaId);
      if (!item) {
        res.status(404).end();
        return;
      }
      try {
        const buf = await this.thumbnailer.getImageVariant(share.id, item, 'thumb');
        res.setHeader('Content-Type', 'image/jpeg');
        res.send(buf);
      } catch {
        res.status(500).end();
      }
    });

    this.app.get('/admin/preview/:shareId/:mediaId', async (req, res) => {
      const share = this.store.getShareById(req.params.shareId);
      if (!share) {
        res.status(404).end();
        return;
      }
      const scan = await scanSharedAlbum(share);
      const item = scan.byId.get(req.params.mediaId);
      if (!item) {
        res.status(404).end();
        return;
      }
      try {
        const buf = await this.thumbnailer.getImageVariant(share.id, item, 'preview');
        res.setHeader('Content-Type', 'image/jpeg');
        res.send(buf);
      } catch {
        res.status(500).end();
      }
    });

    this.app.get('/admin/video/:shareId/:mediaId', async (req, res) => {
      const share = this.store.getShareById(req.params.shareId);
      if (!share) {
        res.status(404).end();
        return;
      }
      const scan = await scanSharedAlbum(share);
      const item = scan.byId.get(req.params.mediaId);
      if (!item || !fs.existsSync(item.absolutePath)) {
        res.status(404).end();
        return;
      }
      res.sendFile(item.absolutePath);
    });
  }

  start(): Promise<number> {
    return new Promise((resolve, reject) => {
      if (this.server && this.port > 0) {
        resolve(this.port);
        return;
      }
      this.server = this.app.listen(0, '127.0.0.1', () => {
        const addr = this.server?.address();
        if (addr && typeof addr === 'object') {
          this.port = addr.port;
          resolve(this.port);
        } else {
          reject(new Error('Could not bind admin media port'));
        }
      });
      this.server.on('error', reject);
    });
  }

  getBaseUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  stop(): Promise<void> {
    return new Promise((resolve) => {
      if (!this.server) {
        resolve();
        return;
      }
      this.server.closeAllConnections?.();
      this.server.close(() => {
        this.server = null;
        this.port = 0;
        resolve();
      });
    });
  }
}
