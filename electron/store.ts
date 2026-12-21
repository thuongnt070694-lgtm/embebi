import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { app } from 'electron';
import { AppSettings, CreateOrUpdateShareInput, PhotoComment, SharedAlbum } from '../shared/types';

export interface ReactionMap {
  [shareId: string]: {
    [mediaId: string]: {
      hearts: number;
      clientTokens: string[];
    };
  };
}

export interface CommentMap {
  [shareId: string]: {
    [mediaId: string]: PhotoComment[];
  };
}

interface StoreData {
  secret: string;
  settings: AppSettings;
  shares: SharedAlbum[];
  reactions: ReactionMap;
  comments: CommentMap;
  recommended: { [shareId: string]: string[] };
  hidden: { [shareId: string]: string[] };
}

const DEFAULT_SETTINGS: AppSettings = {
  port: 47890,
  tunnelMode: 'quick',
  namedTunnelToken: '',
  namedTunnelDomain: '',
  minimizeToTrayOnClose: true,
  autoStartTunnel: true,
  customCloudflaredPath: '',
  vercelPortalUrl: 'https://embebi-two.vercel.app',
  vercelSyncSecret: '',
  autoSyncVercel: true,
  studioName: 'EMBEBI PHOTO',
  studioLogoDataUrl: null,
};

export function hashPassword(password: string): string {
  return crypto.createHash('sha256').update(password).digest('hex');
}

function slugify(input: string): string {
  const normalized = input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || crypto.randomBytes(4).toString('hex');
}

export class AppStore {
  private filePath: string;
  private data: StoreData;

  constructor() {
    const userData = app.getPath('userData');
    fs.mkdirSync(userData, { recursive: true });
    this.filePath = path.join(userData, 'pixshare-config.json');
    if (!fs.existsSync(this.filePath)) {
      const legacyPath = path.join(app.getPath('appData'), 'pixshare-agent', 'pixshare-config.json');
      if (fs.existsSync(legacyPath)) {
        try {
          fs.copyFileSync(legacyPath, this.filePath);
        } catch {
          // Ignore migration failure
        }
      }
    }
    this.data = this.load();
  }

  private load(): StoreData {
    if (fs.existsSync(this.filePath)) {
      try {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<StoreData>;
        return {
          secret: parsed.secret || crypto.randomBytes(32).toString('hex'),
          settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
          shares: Array.isArray(parsed.shares) ? parsed.shares : [],
          reactions: parsed.reactions || {},
          comments: parsed.comments || {},
          recommended: parsed.recommended || {},
          hidden: parsed.hidden || {},
        };
      } catch {
        // Fallback to clean state if JSON corrupted
      }
    }
    const fresh: StoreData = {
      secret: crypto.randomBytes(32).toString('hex'),
      settings: { ...DEFAULT_SETTINGS },
      shares: [],
      reactions: {},
      comments: {},
      recommended: {},
      hidden: {},
    };
    this.saveData(fresh);
    return fresh;
  }

  private saveData(data: StoreData = this.data): void {
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tmp, this.filePath);
  }

  getSecret(): string {
    return this.data.secret;
  }

  getSettings(): AppSettings {
    return { ...this.data.settings };
  }

  updateSettings(partial: Partial<AppSettings>): AppSettings {
    this.data.settings = { ...this.data.settings, ...partial };
    this.saveData();
    return this.getSettings();
  }

  private withDerivedStats(share: SharedAlbum): SharedAlbum {
    const reactObj = this.data.reactions[share.id] || {};
    let totalHearts = 0;
    for (const k of Object.keys(reactObj)) {
      if ((reactObj[k]?.hearts || 0) > 0) totalHearts += 1;
    }

    const commObj = this.data.comments[share.id] || {};
    let totalComments = 0;
    for (const k of Object.keys(commObj)) {
      totalComments += commObj[k]?.length || 0;
    }

    const totalRecommended = (this.data.recommended[share.id] || []).length;

    return {
      ...share,
      policy: { ...share.policy },
      stats: {
        totalFiles: share.stats?.totalFiles ?? 0,
        totalBytes: share.stats?.totalBytes ?? 0,
        viewCount: share.stats?.viewCount ?? 0,
        downloadCount: share.stats?.downloadCount ?? 0,
        totalHearts,
        totalComments,
        totalRecommended,
      },
    };
  }

  listShares(): SharedAlbum[] {
    return this.data.shares.map((s) => this.withDerivedStats(s));
  }

  getShareById(id: string): SharedAlbum | undefined {
    const found = this.data.shares.find((s) => s.id === id);
    return found ? this.withDerivedStats(found) : undefined;
  }

  getShareBySlug(slug: string): SharedAlbum | undefined {
    const found = this.data.shares.find((s) => s.slug.toLowerCase() === slug.toLowerCase());
    return found ? this.withDerivedStats(found) : undefined;
  }

  private getMutableShare(id: string): SharedAlbum | undefined {
    return this.data.shares.find((s) => s.id === id);
  }

  private makeUniqueSlug(desired: string, ignoreId?: string): string {
    const base = slugify(desired);
    let candidate = base;
    let counter = 2;
    while (
      this.data.shares.some(
        (s) => s.slug.toLowerCase() === candidate.toLowerCase() && s.id !== ignoreId
      )
    ) {
      candidate = `${base}-${counter}`;
      counter += 1;
    }
    return candidate;
  }

  upsertShare(input: CreateOrUpdateShareInput): SharedAlbum {
    const now = new Date().toISOString();
    const existing = input.id ? this.getMutableShare(input.id) : undefined;
    const desiredSlug = input.slug?.trim() || input.title || path.basename(input.folderPath);
    const slug = this.makeUniqueSlug(desiredSlug, existing?.id);

    let passwordHash = existing?.policy.passwordHash;
    let passwordProtected = input.policy.passwordProtected;

    if (input.policy.clearPassword || !passwordProtected) {
      passwordHash = undefined;
      passwordProtected = false;
    } else if (input.policy.password && input.policy.password.trim().length > 0) {
      passwordHash = hashPassword(input.policy.password.trim());
      passwordProtected = true;
    } else if (passwordProtected && !passwordHash) {
      passwordProtected = false;
    }

    const share: SharedAlbum = {
      id: existing?.id || crypto.randomUUID(),
      slug,
      title: input.title.trim() || path.basename(input.folderPath) || 'Album chia sẻ',
      folderPath: path.resolve(input.folderPath),
      coverMediaId: input.coverMediaId !== undefined ? input.coverMediaId : existing?.coverMediaId ?? null,
      coverCustomPath: existing?.coverCustomPath ?? null,
      isActive: input.isActive,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      policy: {
        downloadMode: input.policy.downloadMode,
        qualityMode: input.policy.qualityMode,
        watermarkText: input.policy.watermarkText || '',
        watermarkOnPreview: Boolean(input.policy.watermarkOnPreview),
        passwordProtected,
        passwordHash,
        expiresAt: input.policy.expiresAt || null,
        includeSubfolders: Boolean(input.policy.includeSubfolders),
        includeRaw: Boolean(input.policy.includeRaw),
        includeVideo: Boolean(input.policy.includeVideo),
        allowReactions: Boolean(input.policy.allowReactions),
        directLimitCount: Math.max(1, Number(input.policy.directLimitCount) || 10),
        directLimitMB: Math.max(5, Number(input.policy.directLimitMB) || 100),
      },
      stats: existing?.stats || {
        totalFiles: 0,
        totalBytes: 0,
        viewCount: 0,
        downloadCount: 0,
      },
    };

    if (existing) {
      const idx = this.data.shares.findIndex((s) => s.id === existing.id);
      this.data.shares[idx] = share;
    } else {
      this.data.shares.unshift(share);
    }
    this.saveData();
    return this.withDerivedStats(share);
  }

  deleteShare(id: string): void {
    this.data.shares = this.data.shares.filter((s) => s.id !== id);
    delete this.data.reactions[id];
    delete this.data.comments[id];
    delete this.data.recommended[id];
    delete this.data.hidden[id];
    this.saveData();
  }

  setCoverMediaId(id: string, mediaId: string | null): void {
    const share = this.getMutableShare(id);
    if (!share) return;
    share.coverMediaId = mediaId;
    share.coverCustomPath = null;
    share.updatedAt = new Date().toISOString();
    this.saveData();
  }

  setCustomCoverPath(id: string, coverPath: string | null): void {
    const share = this.getMutableShare(id);
    if (!share) return;
    share.coverCustomPath = coverPath;
    share.coverMediaId = null;
    share.updatedAt = new Date().toISOString();
    this.saveData();
  }

  updateStats(id: string, patch: Partial<NonNullable<SharedAlbum['stats']>>): void {
    const share = this.getMutableShare(id);
    if (!share) return;
    share.stats = {
      totalFiles: share.stats?.totalFiles ?? 0,
      totalBytes: share.stats?.totalBytes ?? 0,
      viewCount: share.stats?.viewCount ?? 0,
      downloadCount: share.stats?.downloadCount ?? 0,
      ...patch,
    };
    this.saveData();
  }

  incrementViewCount(id: string): void {
    const share = this.getMutableShare(id);
    if (!share) return;
    const current = share.stats?.viewCount ?? 0;
    this.updateStats(id, { viewCount: current + 1 });
  }

  incrementDownloadCount(id: string, delta = 1): void {
    const share = this.getMutableShare(id);
    if (!share) return;
    const current = share.stats?.downloadCount ?? 0;
    this.updateStats(id, { downloadCount: current + delta });
  }

  toggleReaction(shareId: string, mediaId: string, clientToken: string): { hearts: number; heartedByMe: boolean } {
    if (!this.data.reactions[shareId]) this.data.reactions[shareId] = {};
    if (!this.data.reactions[shareId][mediaId]) {
      this.data.reactions[shareId][mediaId] = { hearts: 0, clientTokens: [] };
    }
    const entry = this.data.reactions[shareId][mediaId];
    const idx = entry.clientTokens.indexOf(clientToken);
    let heartedByMe: boolean;
    if (idx >= 0) {
      entry.clientTokens.splice(idx, 1);
      heartedByMe = false;
    } else {
      entry.clientTokens.push(clientToken);
      heartedByMe = true;
    }
    entry.hearts = entry.clientTokens.length;
    this.saveData();
    return { hearts: entry.hearts, heartedByMe };
  }

  getReactionInfo(shareId: string, mediaId: string, clientToken?: string): { hearts: number; heartedByMe: boolean } {
    const entry = this.data.reactions[shareId]?.[mediaId];
    if (!entry) return { hearts: 0, heartedByMe: false };
    return {
      hearts: entry.hearts,
      heartedByMe: clientToken ? entry.clientTokens.includes(clientToken) : false,
    };
  }

  getComments(shareId: string, mediaId: string): PhotoComment[] {
    return [...(this.data.comments[shareId]?.[mediaId] || [])];
  }

  addComment(shareId: string, mediaId: string, author: string, text: string): PhotoComment {
    if (!this.data.comments[shareId]) this.data.comments[shareId] = {};
    if (!this.data.comments[shareId][mediaId]) this.data.comments[shareId][mediaId] = [];
    const comment: PhotoComment = {
      id: crypto.randomUUID(),
      author: author.trim() || 'Khách',
      text: text.trim().slice(0, 500),
      createdAt: new Date().toISOString(),
    };
    this.data.comments[shareId][mediaId].push(comment);
    this.saveData();
    return comment;
  }

  isRecommended(shareId: string, mediaId: string): boolean {
    return (this.data.recommended[shareId] || []).includes(mediaId);
  }

  toggleRecommended(shareId: string, mediaId: string): boolean {
    if (!this.data.recommended[shareId]) this.data.recommended[shareId] = [];
    const arr = this.data.recommended[shareId];
    const idx = arr.indexOf(mediaId);
    let next: boolean;
    if (idx >= 0) {
      arr.splice(idx, 1);
      next = false;
    } else {
      arr.push(mediaId);
      next = true;
    }
    this.saveData();
    return next;
  }

  isHidden(shareId: string, mediaId: string): boolean {
    return (this.data.hidden[shareId] || []).includes(mediaId);
  }

  toggleHidden(shareId: string, mediaId: string): boolean {
    if (!this.data.hidden[shareId]) this.data.hidden[shareId] = [];
    const arr = this.data.hidden[shareId];
    const idx = arr.indexOf(mediaId);
    let next: boolean;
    if (idx >= 0) {
      arr.splice(idx, 1);
      next = false;
    } else {
      arr.push(mediaId);
      next = true;
    }
    this.saveData();
    return next;
  }
}
