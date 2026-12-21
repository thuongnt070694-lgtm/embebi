export type DownloadMode =
  | 'view_only'      // Chỉ cho xem, khóa mọi tải xuống
  | 'single_only'    // Chỉ cho tải từng tấm
  | 'multi_select'   // Cho tải từng tấm + tích chọn nhiều tấm
  | 'all';           // Đầy đủ: từng tấm + tích chọn nhiều + tải cả album

export type QualityMode =
  | 'original'       // File gốc
  | 'web';           // Bản nén nhẹ (max 2048px JPEG)

export type TunnelMode = 'quick' | 'named';

export interface SharePolicy {
  downloadMode: DownloadMode;
  qualityMode: QualityMode;
  watermarkText: string;        // Nếu có text và view_only hoặc watermarkOnPreview=true sẽ đóng watermark trên ảnh preview
  watermarkOnPreview: boolean;
  passwordProtected: boolean;
  passwordHash?: string;        // SHA-256 (chỉ lưu ở server/store, không gửi cho viewer)
  expiresAt: string | null;     // ISO timestamp hoặc null
  includeSubfolders: boolean;
  includeRaw: boolean;
  includeVideo: boolean;
  allowReactions: boolean;      // Cho phép khách thả tim / bình luận yêu cầu sửa
  directLimitCount: number;     // Số lượng ảnh tối đa để tải từng tấm (mặc định 10)
  directLimitMB: number;        // Tổng dung lượng tối đa (MB) để tải từng tấm (mặc định 100)
}

export interface SharedAlbum {
  id: string;
  slug: string;                 // Đường dẫn ngắn /s/<slug>
  title: string;
  folderPath: string;
  coverMediaId?: string | null;
  coverCustomPath?: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  policy: SharePolicy;
  stats?: {
    totalFiles: number;
    totalBytes: number;
    viewCount: number;
    downloadCount: number;
    totalHearts?: number;
    totalComments?: number;
    totalRecommended?: number;
  };
}

export interface CreateOrUpdateShareInput {
  id?: string;
  title: string;
  slug?: string;
  folderPath: string;
  coverMediaId?: string | null;
  isActive: boolean;
  policy: Omit<SharePolicy, 'passwordHash'> & {
    password?: string;          // Plain password khi tạo/đổi; bỏ trống nếu giữ nguyên hoặc không đặt
    clearPassword?: boolean;
  };
}

export interface PhotoComment {
  id: string;
  author: string;
  text: string;
  createdAt: string;
}

export interface MediaItem {
  id: string;                   // Stable hash từ relativePath
  name: string;
  relativePath: string;
  kind: 'image' | 'raw' | 'video';
  ext: string;
  mimeType: string;
  sizeBytes: number;
  mtimeMs: number;
  takenAt: string | null;
  width?: number;
  height?: number;
  hearts: number;
}

export interface AdminMediaItem extends MediaItem {
  hearts: number;
  commentsCount: number;
  comments: PhotoComment[];
  recommended: boolean;
  hidden: boolean;
  thumbUrl: string;
  previewUrl: string;
}

export type AdminFilterCriteria = 'hearted' | 'commented' | 'recommended' | 'custom_names';
export type AdminFilterFileType = 'jpg_and_raw' | 'jpg_only' | 'raw_only';

export interface AdminFilterCopyInput {
  shareId?: string;
  criteria: AdminFilterCriteria;
  customNamesText?: string;
  fileType: AdminFilterFileType;
  sourceFolder: string;
  destFolder: string;
}

export interface AdminFilterCopyResult {
  matchedStems: number;
  copiedFiles: number;
  skippedExisting: number;
  missingNames: string[];
  destFolder: string;
}

export interface TunnelStatus {
  mode: TunnelMode;
  state: 'stopped' | 'downloading_binary' | 'starting' | 'connected' | 'reconnecting' | 'error';
  publicUrl: string | null;
  localUrl: string | null;
  binaryAvailable: boolean;
  binaryPath: string | null;
  errorMessage: string | null;
  lastUpdatedAt: string;
}

export interface AppSettings {
  port: number;
  tunnelMode: TunnelMode;
  namedTunnelToken: string;
  namedTunnelDomain: string;    // vd: https://share.domain.com
  minimizeToTrayOnClose: boolean;
  autoStartTunnel: boolean;
  customCloudflaredPath: string;
  vercelPortalUrl: string;      // vd: https://embebi-two.vercel.app
  vercelSyncSecret: string;     // Khớp với EMBEBI_AGENT_SECRET trên Vercel (nếu đặt)
  autoSyncVercel: boolean;
  studioName: string;
  studioLogoDataUrl: string | null;
}

export interface VercelSyncStatus {
  synced: boolean;
  portalUrl: string;
  storageMode: 'redis' | 'memory' | null;
  lastSyncedAt: string | null;
  error: string | null;
}

export interface PublicAlbumMeta {
  slug: string;
  title: string;
  requiresPassword: boolean;
  unlocked: boolean;
  expired: boolean;
  paused: boolean;
  totalFiles: number;
  totalBytes: number;
  policy: {
    downloadMode: DownloadMode;
    qualityMode: QualityMode;
    watermarkActive: boolean;
    allowReactions: boolean;
    directLimitCount: number;
    directLimitMB: number;
    expiresAt: string | null;
  };
}

export interface PublicMediaItem {
  id: string;
  name: string;
  kind: 'image' | 'raw' | 'video';
  ext: string;
  mimeType: string;
  sizeBytes: number;
  takenAt: string | null;
  hearts: number;
  heartedByMe: boolean;
  commentsCount: number;
  recommended: boolean;
  thumbUrl: string;
  previewUrl: string;
  downloadUrl: string | null;
}
