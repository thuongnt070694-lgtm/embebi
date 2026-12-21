import React, { useEffect, useMemo, useState } from 'react';
import {
  Camera,
  Copy,
  ExternalLink,
  Filter,
  FolderOpen,
  FolderPlus,
  Heart,
  Image as ImageIcon,
  Lock,
  MessageSquare,
  Pause,
  Play,
  QrCode,
  RefreshCw,
  RotateCcw,
  Settings,
  Share2,
  Shield,
  SlidersHorizontal,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AdminMediaItem,
  AppSettings,
  CreateOrUpdateShareInput,
  DownloadMode,
  QualityMode,
  SharedAlbum,
  TunnelStatus,
  VercelSyncStatus,
} from '../shared/types';
import type { PixShareHostAPI } from '../electron/preload';
import { AlbumManageView } from './components/AlbumManageView';
import { CoverPickerModal } from './components/CoverPickerModal';
import { FilterModal } from './components/FilterModal';

declare global {
  interface Window {
    pixshare: PixShareHostAPI;
  }
}

type SidebarPage = 'live' | 'interactions' | 'settings' | 'logs';
type ShareSort = 'recent' | 'name_asc' | 'most_files';

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let idx = 0;
  while (v >= 1024 && idx < units.length - 1) {
    v /= 1024;
    idx += 1;
  }
  return `${v.toFixed(v >= 10 || idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function downloadModeLabel(mode: DownloadMode): string {
  switch (mode) {
    case 'view_only':
      return 'Chỉ cho xem (Khóa tải)';
    case 'single_only':
      return 'Chỉ tải từng tấm';
    case 'multi_select':
      return 'Tải từng tấm + Chọn nhiều';
    case 'all':
      return 'Đầy đủ (Từng tấm + Chọn nhiều + Cả album)';
  }
}

function tunnelStateText(s: TunnelStatus['state']): string {
  switch (s) {
    case 'connected':
      return 'Đã kết nối, đường truyền ổn định';
    case 'starting':
      return 'Đang mở Quick Tunnel...';
    case 'downloading_binary':
      return 'Đang tải cloudflared...';
    case 'reconnecting':
      return 'Đang kết nối lại...';
    case 'error':
      return 'Lỗi kết nối Tunnel';
    default:
      return 'Tunnel đang tắt';
  }
}

interface ShareFormState {
  id?: string;
  title: string;
  slug: string;
  folderPath: string;
  isActive: boolean;
  downloadMode: DownloadMode;
  qualityMode: QualityMode;
  watermarkText: string;
  watermarkOnPreview: boolean;
  passwordProtected: boolean;
  password: string;
  clearPassword: boolean;
  expiresAt: string;
  includeSubfolders: boolean;
  includeRaw: boolean;
  includeVideo: boolean;
  allowReactions: boolean;
  directLimitCount: number;
  directLimitMB: number;
}

function emptyShareForm(): ShareFormState {
  return {
    title: '',
    slug: '',
    folderPath: '',
    isActive: true,
    downloadMode: 'multi_select',
    qualityMode: 'original',
    watermarkText: '',
    watermarkOnPreview: false,
    passwordProtected: false,
    password: '',
    clearPassword: false,
    expiresAt: '',
    includeSubfolders: false,
    includeRaw: false,
    includeVideo: true,
    allowReactions: true,
    directLimitCount: 10,
    directLimitMB: 100,
  };
}

function toFormState(share: SharedAlbum): ShareFormState {
  return {
    id: share.id,
    title: share.title,
    slug: share.slug,
    folderPath: share.folderPath,
    isActive: share.isActive,
    downloadMode: share.policy.downloadMode,
    qualityMode: share.policy.qualityMode,
    watermarkText: share.policy.watermarkText,
    watermarkOnPreview: share.policy.watermarkOnPreview,
    passwordProtected: share.policy.passwordProtected,
    password: '',
    clearPassword: false,
    expiresAt: share.policy.expiresAt ? share.policy.expiresAt.slice(0, 16) : '',
    includeSubfolders: share.policy.includeSubfolders,
    includeRaw: share.policy.includeRaw,
    includeVideo: share.policy.includeVideo,
    allowReactions: share.policy.allowReactions,
    directLimitCount: share.policy.directLimitCount,
    directLimitMB: share.policy.directLimitMB,
  };
}

export default function App() {
  const [shares, setShares] = useState<SharedAlbum[]>([]);
  const [tunnel, setTunnel] = useState<TunnelStatus | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [vercelSync, setVercelSync] = useState<VercelSyncStatus | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [adminBaseUrl, setAdminBaseUrl] = useState<string>('');
  const [canRebuild, setCanRebuild] = useState(false);
  const [reloadingAction, setReloadingAction] = useState<'ui' | 'full' | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [page, setPage] = useState<SidebarPage>('live');
  const [managingShareId, setManagingShareId] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [shareSort, setShareSort] = useState<ShareSort>('recent');
  const [onlyInteracted, setOnlyInteracted] = useState(false);

  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [form, setForm] = useState<ShareFormState>(emptyShareForm());
  const [savingShare, setSavingShare] = useState(false);

  const [filterModalState, setFilterModalState] = useState<{
    open: boolean;
    share?: SharedAlbum | null;
    photos?: AdminMediaItem[];
  }>({ open: false });

  const [coverModalState, setCoverModalState] = useState<{
    open: boolean;
    share: SharedAlbum | null;
    photos?: AdminMediaItem[];
  }>({ open: false, share: null });

  const [qrModal, setQrModal] = useState<{ title: string; url: string; dataUrl: string } | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3000);
  };

  useEffect(() => {
    const api = window.pixshare;
    Promise.all([
      api.listShares(),
      api.getTunnelStatus(),
      api.getSettings(),
      api.getTunnelLogs(),
      api.getAdminBaseUrl(),
      api.canRebuildFromSource(),
      api.getVercelSyncStatus(),
    ]).then(([s, t, cfg, l, adminUrl, rebuildable, vs]) => {
      setShares(s);
      setTunnel(t);
      setSettings(cfg);
      setLogs(l);
      setAdminBaseUrl(adminUrl);
      setCanRebuild(rebuildable);
      setVercelSync(vs);
    });

    const unsub1 = api.onTunnelStatus(setTunnel);
    const unsub2 = api.onTunnelLogs(setLogs);
    const unsub3 = api.onSharesUpdated(setShares);
    const unsub4 = api.onVercelSyncStatus(setVercelSync);
    return () => {
      unsub1();
      unsub2();
      unsub3();
      unsub4();
    };
  }, []);

  const basePublicUrl = tunnel?.publicUrl || tunnel?.localUrl || 'http://127.0.0.1:47890';
  const vercelBase =
    settings?.autoSyncVercel && settings?.vercelPortalUrl?.trim()
      ? settings.vercelPortalUrl.trim().replace(/\/+$/, '')
      : '';
  const getDirectShareUrl = (share: SharedAlbum) => `${basePublicUrl}/s/${share.slug}`;
  const getShareUrl = (share: SharedAlbum) => {
    if (!vercelBase) return getDirectShareUrl(share);
    const clean = `${vercelBase}/s/${share.slug}`;
    if (vercelSync?.storageMode !== 'redis' && tunnel?.publicUrl) {
      return `${clean}?t=${encodeURIComponent(tunnel.publicUrl)}`;
    }
    return clean;
  };

  const copyLink = async (url: string) => {
    await navigator.clipboard.writeText(url);
    showToast('Đã sao chép liên kết chia sẻ!');
  };

  const openQr = async (share: SharedAlbum) => {
    const url = getShareUrl(share);
    const dataUrl = await window.pixshare.generateQr(url);
    setQrModal({ title: share.title, url, dataUrl });
  };

  const openNewShare = async () => {
    const picked = await window.pixshare.pickFolder();
    const fresh = emptyShareForm();
    if (picked) {
      fresh.folderPath = picked;
      const parts = picked.split(/[\\/]/).filter(Boolean);
      fresh.title = parts[parts.length - 1] || 'Album mới';
    }
    setForm(fresh);
    setShareModalOpen(true);
  };

  const handleSaveShare = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.folderPath.trim()) {
      showToast('Vui lòng chọn thư mục cần chia sẻ.');
      return;
    }
    setSavingShare(true);
    try {
      const payload: CreateOrUpdateShareInput = {
        id: form.id,
        title: form.title.trim() || 'Album chia sẻ',
        slug: form.slug.trim() || undefined,
        folderPath: form.folderPath.trim(),
        isActive: form.isActive,
        policy: {
          downloadMode: form.downloadMode,
          qualityMode: form.qualityMode,
          watermarkText: form.watermarkText.trim(),
          watermarkOnPreview: form.watermarkOnPreview,
          passwordProtected: form.passwordProtected,
          password: form.password,
          clearPassword: form.clearPassword,
          expiresAt: form.expiresAt ? new Date(form.expiresAt).toISOString() : null,
          includeSubfolders: form.includeSubfolders,
          includeRaw: form.includeRaw,
          includeVideo: form.includeVideo,
          allowReactions: form.allowReactions,
          directLimitCount: Number(form.directLimitCount) || 10,
          directLimitMB: Number(form.directLimitMB) || 100,
        },
      };
      await window.pixshare.upsertShare(payload);
      setShareModalOpen(false);
      showToast('Đã lưu và quét thư mục thành công!');
    } finally {
      setSavingShare(false);
    }
  };

  const toggleActive = async (share: SharedAlbum) => {
    await window.pixshare.upsertShare({
      id: share.id,
      title: share.title,
      slug: share.slug,
      folderPath: share.folderPath,
      isActive: !share.isActive,
      policy: { ...share.policy },
    });
    showToast(share.isActive ? 'Đã tạm dừng chia sẻ album.' : 'Đã bật lại chia sẻ album.');
  };

  const handleDelete = async (share: SharedAlbum) => {
    if (!confirm(`Xóa cấu hình chia sẻ "${share.title}"? (File gốc trên máy vẫn giữ nguyên)`)) {
      return;
    }
    await window.pixshare.deleteShare(share.id);
    if (managingShareId === share.id) setManagingShareId(null);
    showToast('Đã xóa album khỏi danh sách chia sẻ.');
  };

  const handleReloadUi = async () => {
    setReloadingAction('ui');
    showToast('Đang cập nhật giao diện (khách vẫn xem bình thường, giữ nguyên link)...');
    try {
      const res = await window.pixshare.reloadUiAfterBuild();
      if (!res.ok) {
        showToast(`Lỗi build giao diện: ${res.error || 'Không xác định'}`);
      }
    } finally {
      setReloadingAction(null);
    }
  };

  const handleRebuildAndRestart = async () => {
    setReloadingAction('full');
    showToast('Đang build code mới & khởi động lại app (vẫn giữ nguyên link Tunnel cho khách)...');
    try {
      const res = await window.pixshare.rebuildAndRestartApp();
      if (!res.ok) {
        showToast(`Lỗi build code: ${res.error || 'Không xác định'}`);
        setReloadingAction(null);
      }
    } catch {
      setReloadingAction(null);
    }
  };

  const displayedShares = useMemo(() => {
    let list = [...shares];
    if (onlyInteracted) {
      list = list.filter(
        (s) => (s.stats?.totalHearts ?? 0) > 0 || (s.stats?.totalComments ?? 0) > 0
      );
    }
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      list = list.filter(
        (s) =>
          s.title.toLowerCase().includes(q) ||
          s.slug.toLowerCase().includes(q) ||
          s.folderPath.toLowerCase().includes(q)
      );
    }
    list.sort((a, b) => {
      if (shareSort === 'name_asc') return a.title.localeCompare(b.title);
      if (shareSort === 'most_files') return (b.stats?.totalFiles ?? 0) - (a.stats?.totalFiles ?? 0);
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    });
    return list;
  }, [shares, onlyInteracted, searchQuery, shareSort]);

  const managingShare = shares.find((s) => s.id === managingShareId) || null;

  const totalInteractions = useMemo(
    () =>
      shares.reduce(
        (acc, s) => acc + (s.stats?.totalHearts ?? 0) + (s.stats?.totalComments ?? 0),
        0
      ),
    [shares]
  );

  return (
    <div className="app-shell">
      {/* Sidebar trái giống Shotpik Agent */}
      <aside className="sidebar">
        <div
          className="brand"
          style={{ cursor: 'pointer' }}
          onClick={async () => {
            const updated = await window.pixshare.pickAndSetLogo();
            if (updated) {
              setSettings(updated);
              showToast('Đã cập nhật logo trang chính & đồng bộ lên web!');
            }
          }}
          title="Bấm để đổi logo trang chính (Admin & Web EMBEBI PHOTO)"
        >
          {settings?.studioLogoDataUrl ? (
            <img
              src={settings.studioLogoDataUrl}
              alt="Logo"
              style={{
                width: 38,
                height: 38,
                borderRadius: 10,
                objectFit: 'cover',
                border: '1px solid var(--border)',
                flexShrink: 0,
              }}
            />
          ) : (
            <div className="brand-logo">
              <Camera size={18} />
            </div>
          )}
          <div style={{ minWidth: 0 }}>
            <h1 style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {settings?.studioName || 'EMBEBI'}
            </h1>
            <span>Bấm để đổi Logo</span>
          </div>
        </div>

        <div className="nav-group">
          <div className="nav-label">Kết nối & Chia sẻ</div>
          <button
            className={`nav-item ${page === 'live' && !managingShare ? 'active' : ''}`}
            onClick={() => {
              setPage('live');
              setManagingShareId(null);
            }}
          >
            <span className="nav-left">
              <Share2 size={16} /> Phát ảnh trực tiếp
            </span>
            <span className="count-pill">{shares.length}</span>
          </button>

          <button
            className={`nav-item ${page === 'interactions' ? 'active' : ''}`}
            onClick={() => {
              setPage('interactions');
              setManagingShareId(null);
            }}
          >
            <span className="nav-left">
              <Heart size={16} /> Ảnh khách tương tác
            </span>
            {totalInteractions > 0 && <span className="count-pill">{totalInteractions}</span>}
          </button>

          <button
            className="nav-item"
            onClick={() => setFilterModalState({ open: true, share: managingShare || null })}
          >
            <span className="nav-left">
              <Filter size={16} /> Lọc ảnh theo yêu cầu
            </span>
          </button>
        </div>

        <div className="nav-group">
          <div className="nav-label">Hệ thống</div>
          <button
            className={`nav-item ${page === 'settings' ? 'active' : ''}`}
            onClick={() => {
              setPage('settings');
              setManagingShareId(null);
            }}
          >
            <span className="nav-left">
              <Settings size={16} /> Cài đặt Tunnel
            </span>
          </button>

          <button
            className={`nav-item ${page === 'logs' ? 'active' : ''}`}
            onClick={() => {
              setPage('logs');
              setManagingShareId(null);
            }}
          >
            <span className="nav-left">
              <Terminal size={16} /> Nhật ký kết nối
            </span>
          </button>
        </div>

        <div className="sidebar-footer">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className={`dot ${tunnel?.state || 'stopped'}`} />
            <strong style={{ fontSize: 12 }}>
              {tunnel?.state === 'connected' ? 'Tunnel Trực tuyến' : 'Tunnel Ngoại tuyến'}
            </strong>
          </div>
          {canRebuild && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
              <button
                className="btn btn-sm btn-primary"
                disabled={reloadingAction !== null}
                onClick={handleRebuildAndRestart}
                title="Build lại code mới và tự khởi động lại Electron mà KHÔNG làm đổi link Quick Tunnel của khách"
              >
                <RefreshCw size={12} />
                {reloadingAction === 'full' ? 'Đang nạp code mới...' : 'Nạp code mới & Reload'}
              </button>
              <button
                className="btn btn-sm"
                disabled={reloadingAction !== null}
                onClick={handleReloadUi}
                title="Chỉ build & reload giao diện Admin/Web Gallery (0 giây gián đoạn)"
              >
                <RotateCcw size={12} />
                {reloadingAction === 'ui' ? 'Đang reload UI...' : 'Reload nhanh UI (0s)'}
              </button>
            </div>
          )}
          <div style={{ color: 'var(--muted)', fontSize: 11 }}>
            Đóng cửa sổ sẽ ẩn xuống khay hệ thống để khách vẫn xem được.
          </div>
          <div style={{ color: '#71717a', fontSize: 11 }}>Phiên bản EMBEBI 0.2.0</div>
        </div>
      </aside>

      {/* Vùng làm việc chính */}
      <main className="workspace">
        {managingShare ? (
          <AlbumManageView
            share={managingShare}
            shareUrl={getShareUrl(managingShare)}
            adminBaseUrl={adminBaseUrl}
            onBack={() => setManagingShareId(null)}
            onEditPolicy={() => {
              setForm(toFormState(managingShare));
              setShareModalOpen(true);
            }}
            onCopyLink={() => copyLink(getShareUrl(managingShare))}
            onOpenQr={() => openQr(managingShare)}
            onOpenCoverPicker={(photos) =>
              setCoverModalState({ open: true, share: managingShare, photos })
            }
            onOpenFilterModal={(photos) =>
              setFilterModalState({ open: true, share: managingShare, photos })
            }
            onToast={showToast}
          />
        ) : page === 'live' ? (
          <>
            <header className="hero-header">
              <h2>Phát ảnh trực tiếp trên EMBEBI</h2>
              <p>
                Ảnh trong thư mục trên máy được phát thẳng ra đường link chia sẻ, không cần upload lên cloud. Đóng cửa
                sổ sẽ tự chạy ngầm dưới System Tray để khách xem ảnh liên tục.
              </p>

              <div className="status-pills">
                <div className="status-chip">
                  <span className={`dot ${tunnel?.state || 'stopped'}`} />
                  <span>{tunnel ? tunnelStateText(tunnel.state) : '...'}</span>
                </div>

                {tunnel?.publicUrl ? (
                  <>
                    <span className="url-chip" title={tunnel.publicUrl}>
                      {tunnel.publicUrl}
                    </span>
                    <button className="btn btn-sm" onClick={() => copyLink(tunnel.publicUrl!)}>
                      <Copy size={13} /> Copy link gốc
                    </button>
                  </>
                ) : (
                  <span className="url-chip">{tunnel?.localUrl || 'http://127.0.0.1:47890'}</span>
                )}

                {tunnel?.state === 'connected' ||
                tunnel?.state === 'starting' ||
                tunnel?.state === 'reconnecting' ? (
                  <>
                    <button
                      className="btn btn-sm"
                      onClick={() => window.pixshare.startTunnel(true)}
                      title="Tạo một link Quick Tunnel mới hoàn toàn"
                    >
                      <RotateCcw size={13} /> Đổi link Tunnel
                    </button>
                    <button className="btn btn-sm btn-danger" onClick={() => window.pixshare.stopTunnel()}>
                      <Pause size={13} /> Dừng
                    </button>
                  </>
                ) : (
                  <button className="btn btn-sm btn-primary" onClick={() => window.pixshare.startTunnel(false)}>
                    <Play size={13} /> Bật Tunnel
                  </button>
                )}

                {canRebuild && (
                  <button
                    className="btn btn-sm btn-primary"
                    disabled={reloadingAction !== null}
                    onClick={handleRebuildAndRestart}
                    title="Build lại code mới và nạp lại app (giữ nguyên link Tunnel cũ cho khách)"
                  >
                    <RefreshCw size={13} />
                    {reloadingAction === 'full' ? 'Đang nạp...' : 'Nạp code mới (Giữ link)'}
                  </button>
                )}

                {vercelBase && (
                  <button
                    className="btn btn-sm"
                    onClick={async () => {
                      const st = await window.pixshare.syncVercelNow();
                      setVercelSync(st);
                      showToast(
                        st.synced
                          ? `Đã đồng bộ link lên Vercel (${st.storageMode === 'redis' ? 'Redis bền vững' : 'Memory'})`
                          : `Lỗi đồng bộ Vercel: ${st.error || 'Chưa rõ'}`
                      );
                    }}
                    title={
                      vercelSync?.synced
                        ? `Đã đồng bộ lên ${vercelBase} (${vercelSync.storageMode || ''})`
                        : vercelSync?.error || 'Đồng bộ link lên Vercel ngay'
                    }
                  >
                    <span
                      className={`dot ${vercelSync?.synced ? 'connected' : 'error'}`}
                      style={{ width: 7, height: 7 }}
                    />
                    Vercel {vercelSync?.synced ? 'OK' : 'Sync'}
                  </button>
                )}
              </div>

              {tunnel?.errorMessage && (
                <div
                  style={{
                    marginTop: 12,
                    padding: '10px 14px',
                    borderRadius: 10,
                    background: 'rgba(239,68,68,0.12)',
                    border: '1px solid rgba(239,68,68,0.4)',
                    color: '#fecaca',
                    fontSize: 13,
                  }}
                >
                  {tunnel.errorMessage}
                </div>
              )}
            </header>

            <div className="toolbar-row">
              <div className="toolbar-left">
                <h3 style={{ margin: 0, fontSize: 17 }}>Thư mục đã kết nối</h3>
                <span className="count-pill">{displayedShares.length}</span>
              </div>

              <div className="toolbar-right">
                <button
                  className={`btn btn-sm ${onlyInteracted ? 'btn-active' : ''}`}
                  onClick={() => setOnlyInteracted(!onlyInteracted)}
                >
                  <Heart size={13} /> Ảnh khách đã tương tác
                </button>

                <select
                  className="select-sm"
                  value={shareSort}
                  onChange={(e) => setShareSort(e.target.value as ShareSort)}
                >
                  <option value="recent">Sắp xếp: Mới thêm gần đây</option>
                  <option value="name_asc">Sắp xếp: Tên A → Z</option>
                  <option value="most_files">Sắp xếp: Nhiều ảnh nhất</option>
                </select>

                <input
                  type="text"
                  className="input-sm"
                  style={{ width: 190 }}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Tìm theo tên hoặc slug..."
                />

                <button className="btn btn-primary" onClick={openNewShare}>
                  <FolderPlus size={15} /> Thêm thư mục
                </button>
              </div>
            </div>

            {displayedShares.length === 0 ? (
              <div className="empty-state">
                <FolderPlus size={40} color="#ea580c" />
                <h3>{onlyInteracted ? 'Chưa có thư mục nào có tương tác mới' : 'Chưa có thư mục nào được gắn'}</h3>
                <p style={{ color: 'var(--muted)', fontSize: 13, marginBottom: 16 }}>
                  Chọn thư mục ảnh trên máy tính, cài đặt quyền xem/tải và gửi link cho khách hàng.
                </p>
                {!onlyInteracted && (
                  <button className="btn btn-primary" onClick={openNewShare}>
                    <FolderPlus size={15} /> Thêm thư mục đầu tiên
                  </button>
                )}
              </div>
            ) : (
              <div className="folder-grid">
                {displayedShares.map((share) => {
                  const shareUrl = getShareUrl(share);
                  const coverUrl = adminBaseUrl
                    ? `${adminBaseUrl}/admin/cover/${encodeURIComponent(share.id)}?v=${encodeURIComponent(share.updatedAt)}`
                    : '';

                  return (
                    <div key={share.id} className="folder-card">
                      <div className="folder-card-head">
                        {coverUrl ? (
                          <img
                            className="folder-thumb"
                            src={coverUrl}
                            alt={share.title}
                            onError={(e) => {
                              (e.currentTarget as HTMLImageElement).style.display = 'none';
                            }}
                          />
                        ) : (
                          <div className="folder-thumb-placeholder">
                            <ImageIcon size={24} />
                          </div>
                        )}

                        <div className="folder-meta">
                          <div className="folder-title-row">
                            <h3>{share.title}</h3>
                            <span className={`badge ${share.isActive ? 'ok' : 'off'}`}>
                              {share.isActive ? 'Đang mở' : 'Tạm dừng'}
                            </span>
                          </div>

                          <div className="folder-sub">
                            {share.stats?.totalFiles ?? 0} ảnh • {formatBytes(share.stats?.totalBytes ?? 0)}
                          </div>
                          <div className="folder-sub" title={share.folderPath}>
                            {share.folderPath}
                          </div>

                          <div className="badge-row">
                            <span className="badge">
                              <Shield size={11} /> {downloadModeLabel(share.policy.downloadMode)}
                            </span>
                            {share.policy.passwordProtected && (
                              <span className="badge warn">
                                <Lock size={11} /> Mật khẩu
                              </span>
                            )}
                            {(share.stats?.totalHearts ?? 0) > 0 && (
                              <span className="badge">♥ {share.stats?.totalHearts}</span>
                            )}
                            {(share.stats?.totalComments ?? 0) > 0 && (
                              <span className="badge">💬 {share.stats?.totalComments}</span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="folder-card-bottom">
                        <div className="link-preview">
                          <small>
                            Xem: {share.stats?.viewCount ?? 0} • Tải: {share.stats?.downloadCount ?? 0}
                          </small>
                          <span title={shareUrl}>{shareUrl}</span>
                        </div>

                        <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                          <button className="btn btn-sm" onClick={() => copyLink(shareUrl)} title="Copy link khách">
                            <Copy size={13} />
                          </button>
                          <button className="btn btn-sm" onClick={() => openQr(share)} title="Mã QR">
                            <QrCode size={13} />
                          </button>
                          <button
                            className="btn btn-sm btn-primary"
                            onClick={() => setManagingShareId(share.id)}
                          >
                            Quản lý album
                          </button>
                        </div>
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            className="btn btn-sm"
                            onClick={() => {
                              setForm(toFormState(share));
                              setShareModalOpen(true);
                            }}
                          >
                            <SlidersHorizontal size={12} /> Điều kiện
                          </button>
                          <button className="btn btn-sm" onClick={() => toggleActive(share)}>
                            {share.isActive ? 'Tạm dừng' : 'Mở lại'}
                          </button>
                          <button
                            className="btn btn-sm"
                            onClick={() => setCoverModalState({ open: true, share })}
                          >
                            <ImageIcon size={12} /> Ảnh bìa
                          </button>
                          <button
                            className="btn btn-sm"
                            onClick={() => setFilterModalState({ open: true, share })}
                          >
                            <Filter size={12} /> Lọc file
                          </button>
                          <button
                            className="btn btn-sm"
                            onClick={() => window.pixshare.openExternal(shareUrl)}
                            title="Mở thử trên trình duyệt"
                          >
                            <ExternalLink size={12} />
                          </button>
                          <button
                            className="btn btn-sm"
                            onClick={() => window.pixshare.openFolder(share.folderPath)}
                            title="Mở thư mục gốc"
                          >
                            <FolderOpen size={12} />
                          </button>
                        </div>

                        <button className="btn btn-sm btn-danger" onClick={() => handleDelete(share)}>
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        ) : page === 'interactions' ? (
          <div>
            <header className="hero-header">
              <h2>Ảnh khách đã tương tác</h2>
              <p>
                Theo dõi các album có khách thả tim hoặc gửi bình luận yêu cầu chỉnh sửa, mở nhanh để lọc file ra thư mục
                làm hậu kỳ.
              </p>
            </header>

            <div className="folder-grid">
              {shares.map((share) => (
                <div key={share.id} className="folder-card">
                  <div className="folder-title-row">
                    <h3>{share.title}</h3>
                    <span className="badge">{share.stats?.totalFiles ?? 0} ảnh</span>
                  </div>
                  <div className="badge-row">
                    <span className="badge">
                      <Heart size={12} color="#f43f5e" /> {share.stats?.totalHearts ?? 0} ảnh được thả tim
                    </span>
                    <span className="badge">
                      <MessageSquare size={12} color="#38bdf8" /> {share.stats?.totalComments ?? 0} bình luận
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      className="btn btn-sm btn-primary"
                      onClick={() => {
                        setPage('live');
                        setManagingShareId(share.id);
                      }}
                    >
                      Xem chi tiết trong Quản lý album
                    </button>
                    <button
                      className="btn btn-sm"
                      onClick={() => setFilterModalState({ open: true, share })}
                    >
                      <Filter size={13} /> Lọc & Copy ảnh
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : page === 'settings' && settings ? (
          <div style={{ maxWidth: 640 }}>
            <header className="hero-header">
              <h2>Cài đặt Kết nối & Tunnel</h2>
              <p>Cấu hình chế độ Quick Tunnel tức thì hoặc Named Tunnel cố định bằng tên miền riêng.</p>
            </header>

            <div className="folder-card">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', paddingBottom: 10, borderBottom: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  {settings.studioLogoDataUrl ? (
                    <img
                      src={settings.studioLogoDataUrl}
                      alt="Studio Logo"
                      style={{
                        width: 56,
                        height: 56,
                        borderRadius: 14,
                        objectFit: 'cover',
                        border: '1px solid var(--border)',
                      }}
                    />
                  ) : (
                    <div className="brand-logo" style={{ width: 56, height: 56, borderRadius: 14 }}>
                      <Camera size={24} />
                    </div>
                  )}
                  <div>
                    <strong style={{ fontSize: 14, display: 'block' }}>Logo trang chính (PM & Web EMBEBI PHOTO)</strong>
                    <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                      Hiển thị trên phần mềm và trang chủ {settings.vercelPortalUrl || 'Vercel'}
                    </span>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={async () => {
                      const updated = await window.pixshare.pickAndSetLogo();
                      if (updated) {
                        setSettings(updated);
                        showToast('Đã cập nhật Logo trang chính!');
                      }
                    }}
                  >
                    <ImageIcon size={13} /> Chọn ảnh Logo
                  </button>
                  {settings.studioLogoDataUrl && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={async () => {
                        const updated = await window.pixshare.clearStudioLogo();
                        setSettings(updated);
                        showToast('Đã khôi phục logo mặc định.');
                      }}
                    >
                      Xóa logo
                    </button>
                  )}
                </div>
              </div>

              <div className="field">
                <label>Tên hiển thị trang chính</label>
                <input
                  type="text"
                  value={settings.studioName || 'EMBEBI PHOTO'}
                  onChange={(e) => setSettings({ ...settings, studioName: e.target.value })}
                  placeholder="EMBEBI PHOTO"
                />
              </div>

              <div className="field">
                <label>Chế độ Tunnel</label>
                <select
                  value={settings.tunnelMode}
                  onChange={(e) =>
                    setSettings({ ...settings, tunnelMode: e.target.value as 'quick' | 'named' })
                  }
                >
                  <option value="quick">Quick Tunnel tức thì (Plug & Play — trycloudflare.com)</option>
                  <option value="named">Named Tunnel cố định (Dùng Token Cloudflare Zero Trust)</option>
                </select>
              </div>

              {settings.tunnelMode === 'named' && (
                <>
                  <div className="field">
                    <label>Cloudflare Tunnel Token</label>
                    <input
                      type="password"
                      value={settings.namedTunnelToken}
                      onChange={(e) => setSettings({ ...settings, namedTunnelToken: e.target.value })}
                      placeholder="eyJhIjoi..."
                    />
                  </div>
                  <div className="field">
                    <label>Tên miền cố định đã trỏ vào Tunnel</label>
                    <input
                      type="text"
                      value={settings.namedTunnelDomain}
                      onChange={(e) => setSettings({ ...settings, namedTunnelDomain: e.target.value })}
                      placeholder="https://share.domaincuaban.com"
                    />
                  </div>
                </>
              )}

              <div className="row-2">
                <div className="field">
                  <label>Cổng Local HTTP Server</label>
                  <input
                    type="number"
                    value={settings.port}
                    onChange={(e) => setSettings({ ...settings, port: Number(e.target.value) || 47890 })}
                  />
                </div>
                <div className="field">
                  <label>Đường dẫn cloudflared.exe</label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      type="text"
                      value={settings.customCloudflaredPath}
                      onChange={(e) => setSettings({ ...settings, customCloudflaredPath: e.target.value })}
                      placeholder="Tự động tải nếu trống"
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={async () => {
                        const p = await window.pixshare.pickCloudflaredBinary();
                        if (p) setSettings({ ...settings, customCloudflaredPath: p });
                      }}
                    >
                      Chọn
                    </button>
                  </div>
                </div>
              </div>

              <label className="check-row">
                <input
                  type="checkbox"
                  checked={settings.autoStartTunnel}
                  onChange={(e) => setSettings({ ...settings, autoStartTunnel: e.target.checked })}
                />
                Tự động bật Tunnel khi khởi động ứng dụng
              </label>

              <label className="check-row">
                <input
                  type="checkbox"
                  checked={settings.minimizeToTrayOnClose}
                  onChange={(e) => setSettings({ ...settings, minimizeToTrayOnClose: e.target.checked })}
                />
                Thu nhỏ xuống System Tray khi bấm đóng (giữ app chạy ngầm để khách xem tiếp)
              </label>

              <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '4px 0' }} />

              <div className="field">
                <label>Link Vercel Portal cố định (gửi khách không bị đổi domain)</label>
                <input
                  type="text"
                  value={settings.vercelPortalUrl}
                  onChange={(e) => setSettings({ ...settings, vercelPortalUrl: e.target.value })}
                  placeholder="https://embebi-two.vercel.app"
                />
              </div>

              <div className="field">
                <label>Mã bí mật đồng bộ Vercel (EMBEBI_AGENT_SECRET — để trống nếu chưa đặt trên Vercel)</label>
                <input
                  type="password"
                  value={settings.vercelSyncSecret}
                  onChange={(e) => setSettings({ ...settings, vercelSyncSecret: e.target.value })}
                  placeholder="Tùy chọn"
                />
              </div>

              <label className="check-row">
                <input
                  type="checkbox"
                  checked={settings.autoSyncVercel}
                  onChange={(e) => setSettings({ ...settings, autoSyncVercel: e.target.checked })}
                />
                Tự động đồng bộ URL Tunnel lên Vercel khi kết nối & dùng link Vercel làm link chia sẻ chính
              </label>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button
                  className="btn btn-primary"
                  onClick={async () => {
                    await window.pixshare.updateSettings(settings);
                    showToast('Đã lưu cài đặt. Đang áp dụng...');
                  }}
                >
                  Lưu cài đặt
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div>
            <header className="hero-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h2>Nhật ký kết nối Cloudflare Tunnel</h2>
                <p style={{ marginBottom: 0 }}>Theo dõi tiến trình cloudflared và trạng thái đường truyền.</p>
              </div>
              <button className="btn btn-sm" onClick={() => window.pixshare.clearTunnelLogs()}>
                Xóa log
              </button>
            </header>
            <div className="logs-box">{logs.length ? logs.join('\n') : 'Chưa có log.'}</div>
          </div>
        )}
      </main>

      {/* Modal tạo / sửa Share Policy */}
      {shareModalOpen && (
        <div className="modal-backdrop">
          <form className="modal" onSubmit={handleSaveShare}>
            <div className="modal-head">
              <h3>{form.id ? 'Tùy chỉnh album & điều kiện chia sẻ' : 'Thêm thư mục chia sẻ mới'}</h3>
              <button type="button" className="btn btn-sm" onClick={() => setShareModalOpen(false)}>
                <X size={14} />
              </button>
            </div>

            <div className="modal-body">
              <div className="field">
                <label>Thư mục ảnh / video trên máy</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="text"
                    value={form.folderPath}
                    onChange={(e) => setForm({ ...form, folderPath: e.target.value })}
                    placeholder="D:\AnhSuKien\..."
                    required
                  />
                  <button
                    type="button"
                    className="btn"
                    onClick={async () => {
                      const picked = await window.pixshare.pickFolder();
                      if (picked) setForm({ ...form, folderPath: picked });
                    }}
                  >
                    Chọn...
                  </button>
                </div>
              </div>

              <div className="row-2">
                <div className="field">
                  <label>Tên Album hiển thị</label>
                  <input
                    type="text"
                    value={form.title}
                    onChange={(e) => setForm({ ...form, title: e.target.value })}
                    placeholder="VD: Thôi nôi Em Bé Bí"
                  />
                </div>
                <div className="field">
                  <label>Đường dẫn ngắn (/s/...)</label>
                  <input
                    type="text"
                    value={form.slug}
                    onChange={(e) => setForm({ ...form, slug: e.target.value })}
                    placeholder="Tự tạo từ tên nếu để trống"
                  />
                </div>
              </div>

              <div className="row-2">
                <div className="field">
                  <label>Điều kiện tải xuống (Share Policy)</label>
                  <select
                    value={form.downloadMode}
                    onChange={(e) => setForm({ ...form, downloadMode: e.target.value as DownloadMode })}
                  >
                    <option value="view_only">Chỉ cho xem (Khóa mọi nút & API tải)</option>
                    <option value="single_only">Chỉ cho tải từng tấm</option>
                    <option value="multi_select">Cho tải từng tấm + Tích chọn nhiều tấm</option>
                    <option value="all">Đầy đủ (Từng tấm + Chọn nhiều + Cả album)</option>
                  </select>
                </div>

                <div className="field">
                  <label>Chất lượng file khi tải</label>
                  <select
                    value={form.qualityMode}
                    onChange={(e) => setForm({ ...form, qualityMode: e.target.value as QualityMode })}
                    disabled={form.downloadMode === 'view_only'}
                  >
                    <option value="original">Ảnh gốc (Original)</option>
                    <option value="web">Bản nhẹ tối đa 2048px (Web JPG)</option>
                  </select>
                </div>
              </div>

              <div className="row-2">
                <div className="field">
                  <label>Ngưỡng ưu tiên tải từng tấm (số ảnh tối đa)</label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={form.directLimitCount}
                    onChange={(e) => setForm({ ...form, directLimitCount: Number(e.target.value) })}
                  />
                </div>
                <div className="field">
                  <label>Ngưỡng dung lượng tải từng tấm (MB — vượt ngưỡng dùng ZIP)</label>
                  <input
                    type="number"
                    min={5}
                    max={2000}
                    value={form.directLimitMB}
                    onChange={(e) => setForm({ ...form, directLimitMB: Number(e.target.value) })}
                  />
                </div>
              </div>

              <div className="row-2">
                <div className="field">
                  <label>Watermark chữ khi xem (tùy chọn)</label>
                  <input
                    type="text"
                    value={form.watermarkText}
                    onChange={(e) => setForm({ ...form, watermarkText: e.target.value })}
                    placeholder="VD: © EMBEBI Studio"
                  />
                </div>
                <div className="field">
                  <label>Thời hạn hết hạn link (để trống = vĩnh viễn)</label>
                  <input
                    type="datetime-local"
                    value={form.expiresAt}
                    onChange={(e) => setForm({ ...form, expiresAt: e.target.value })}
                  />
                </div>
              </div>

              <div className="field">
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={form.passwordProtected}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        passwordProtected: e.target.checked,
                        clearPassword: !e.target.checked,
                      })
                    }
                  />
                  Bảo vệ album bằng mật khẩu
                </label>
                {form.passwordProtected && (
                  <input
                    type="password"
                    value={form.password}
                    onChange={(e) => setForm({ ...form, password: e.target.value })}
                    placeholder={form.id ? 'Nhập mật khẩu mới (để trống để giữ mật khẩu cũ)' : 'Nhập mật khẩu cho khách'}
                  />
                )}
              </div>

              <div className="row-2">
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={form.watermarkOnPreview}
                    onChange={(e) => setForm({ ...form, watermarkOnPreview: e.target.checked })}
                  />
                  Luôn đóng Watermark trên ảnh xem trước
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={form.allowReactions}
                    onChange={(e) => setForm({ ...form, allowReactions: e.target.checked })}
                  />
                  Cho phép khách thả tim & gửi bình luận
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={form.includeSubfolders}
                    onChange={(e) => setForm({ ...form, includeSubfolders: e.target.checked })}
                  />
                  Quét cả thư mục con
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={form.includeVideo}
                    onChange={(e) => setForm({ ...form, includeVideo: e.target.checked })}
                  />
                  Bao gồm Video (.mp4, .mov)
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={form.includeRaw}
                    onChange={(e) => setForm({ ...form, includeRaw: e.target.checked })}
                  />
                  Bao gồm file RAW (.CR2/.NEF/.ARW/.DNG)
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={form.isActive}
                    onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
                  />
                  Kích hoạt chia sẻ ngay
                </label>
              </div>
            </div>

            <div className="modal-foot">
              <button type="button" className="btn" onClick={() => setShareModalOpen(false)}>
                Hủy
              </button>
              <button type="submit" className="btn btn-primary" disabled={savingShare}>
                {savingShare ? 'Đang quét ảnh...' : 'Lưu cấu hình'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Lọc ảnh trên máy tính giống Hình 4 */}
      {filterModalState.open && (
        <FilterModal
          shares={shares}
          initialShare={filterModalState.share}
          initialPhotos={filterModalState.photos}
          onClose={() => setFilterModalState({ open: false })}
          onToast={showToast}
        />
      )}

      {/* Modal Chọn ảnh bìa album */}
      {coverModalState.open && coverModalState.share && (
        <CoverPickerModal
          share={coverModalState.share}
          initialPhotos={coverModalState.photos}
          onClose={() => setCoverModalState({ open: false, share: null })}
          onUpdated={showToast}
        />
      )}

      {/* Modal QR Code */}
      {qrModal && (
        <div className="modal-backdrop" onClick={() => setQrModal(null)}>
          <div className="modal" style={{ maxWidth: 380 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>Quét QR để mở trên điện thoại</h3>
              <button className="btn btn-sm" onClick={() => setQrModal(null)}>
                <X size={14} />
              </button>
            </div>
            <div className="modal-body" style={{ alignItems: 'center', textAlign: 'center' }}>
              <strong style={{ fontSize: 15 }}>{qrModal.title}</strong>
              <img src={qrModal.dataUrl} alt="QR" style={{ width: 240, height: 240, borderRadius: 12 }} />
              <div className="url-chip" style={{ maxWidth: '100%' }}>
                {qrModal.url}
              </div>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
