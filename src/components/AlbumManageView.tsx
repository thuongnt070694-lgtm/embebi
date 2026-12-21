import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Filter,
  FolderOpen,
  Heart,
  Image as ImageIcon,
  Lock,
  MessageSquare,
  QrCode,
  RefreshCw,
  Send,
  SlidersHorizontal,
  Star,
  X,
} from 'lucide-react';
import type { AdminMediaItem, SharedAlbum } from '../../shared/types';

interface Props {
  share: SharedAlbum;
  shareUrl: string;
  adminBaseUrl: string;
  onBack: () => void;
  onEditPolicy: () => void;
  onCopyLink: () => void;
  onOpenQr: () => void;
  onOpenCoverPicker: (photos: AdminMediaItem[]) => void;
  onOpenFilterModal: (photos: AdminMediaItem[]) => void;
  onToast: (msg: string) => void;
}

type AdminTab = 'all' | 'video' | 'hearted' | 'commented' | 'recommended' | 'hidden';
type AdminSort = 'name_asc' | 'name_desc' | 'hearts_desc' | 'comments_desc';

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function AlbumManageView({
  share,
  shareUrl,
  adminBaseUrl,
  onBack,
  onEditPolicy,
  onCopyLink,
  onOpenQr,
  onOpenCoverPicker,
  onOpenFilterModal,
  onToast,
}: Props) {
  const [photos, setPhotos] = useState<AdminMediaItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<AdminTab>('all');
  const [sort, setSort] = useState<AdminSort>('name_asc');
  const [query, setQuery] = useState('');
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);

  const loadPhotos = useCallback(async () => {
    setLoading(true);
    try {
      const list = await window.pixshare.listAdminAlbumPhotos(share.id);
      setPhotos(list);
    } finally {
      setLoading(false);
    }
  }, [share.id]);

  useEffect(() => {
    loadPhotos();
  }, [loadPhotos]);

  const counts = useMemo(() => {
    return {
      all: photos.length,
      video: photos.filter((p) => p.kind === 'video').length,
      hearted: photos.filter((p) => p.hearts > 0).length,
      commented: photos.filter((p) => p.commentsCount > 0).length,
      recommended: photos.filter((p) => p.recommended).length,
      hidden: photos.filter((p) => p.hidden).length,
    };
  }, [photos]);

  const filtered = useMemo(() => {
    let list = [...photos];
    if (tab === 'video') list = list.filter((p) => p.kind === 'video');
    if (tab === 'hearted') list = list.filter((p) => p.hearts > 0);
    if (tab === 'commented') list = list.filter((p) => p.commentsCount > 0);
    if (tab === 'recommended') list = list.filter((p) => p.recommended);
    if (tab === 'hidden') list = list.filter((p) => p.hidden);

    if (query.trim()) {
      const q = query.trim().toLowerCase();
      list = list.filter((p) => p.name.toLowerCase().includes(q));
    }

    list.sort((a, b) => {
      if (sort === 'name_desc') {
        return b.name.localeCompare(a.name, undefined, { numeric: true });
      }
      if (sort === 'hearts_desc') {
        return b.hearts - a.hearts || a.name.localeCompare(b.name, undefined, { numeric: true });
      }
      if (sort === 'comments_desc') {
        return b.commentsCount - a.commentsCount || a.name.localeCompare(b.name, undefined, { numeric: true });
      }
      return a.name.localeCompare(b.name, undefined, { numeric: true });
    });

    return list;
  }, [photos, tab, query, sort]);

  const handleToggleRec = async (item: AdminMediaItem, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const next = await window.pixshare.toggleAdminRecommended(share.id, item.id);
    setPhotos((prev) => prev.map((p) => (p.id === item.id ? { ...p, recommended: next } : p)));
  };

  const handleToggleHidden = async (item: AdminMediaItem, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const next = await window.pixshare.toggleAdminHidden(share.id, item.id);
    setPhotos((prev) => prev.map((p) => (p.id === item.id ? { ...p, hidden: next } : p)));
    onToast(next ? `Đã ẩn "${item.name}" khỏi link của khách.` : `Đã hiện lại "${item.name}" cho khách.`);
  };

  const handleSetCover = async (item: AdminMediaItem, e?: React.MouseEvent) => {
    e?.stopPropagation();
    await window.pixshare.setAdminCover(share.id, item.id);
    onToast(`Đã đặt "${item.name}" làm ảnh bìa album.`);
  };

  const handleCopyFilteredNames = async () => {
    if (!filtered.length) {
      onToast('Không có ảnh nào trong danh sách đang lọc.');
      return;
    }
    const stems = filtered.map((p) => p.name.replace(/\.[^.]+$/, ''));
    await navigator.clipboard.writeText(stems.join(', '));
    onToast(`Đã copy ${stems.length} tên ảnh (dán thẳng vào khung Search trong Lightroom).`);
  };

  const coverUrl = adminBaseUrl
    ? `${adminBaseUrl}/admin/cover/${encodeURIComponent(share.id)}?v=${encodeURIComponent(share.updatedAt)}`
    : '';

  const activePhoto = lightboxIdx !== null ? filtered[lightboxIdx] : null;

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <button className="btn btn-sm" onClick={onBack}>
          <ArrowLeft size={14} /> Quay về trang quản lý
        </button>
        <span style={{ fontSize: 12, color: 'var(--muted)' }}>{share.folderPath}</span>
      </div>

      {/* Banner bìa Album giống Hình 3 */}
      <div className="manage-banner">
        {coverUrl && <img className="manage-banner-bg" src={coverUrl} alt="" />}
        <div className="manage-banner-grad" />

        <div className="manage-banner-content">
          <div>
            <h2>{share.title}</h2>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 8, fontSize: 13 }}>
              <span className={`badge ${share.isActive ? 'ok' : 'off'}`}>
                {share.isActive ? 'Khách đang xem được' : 'Đang tạm dừng'}
              </span>
              {share.policy.passwordProtected && (
                <span className="badge warn">
                  <Lock size={12} /> Có mật khẩu
                </span>
              )}
              <span className="badge">{photos.length} tệp</span>
              <span className="badge">Xem: {share.stats?.viewCount ?? 0}</span>
              <span className="badge">Tải: {share.stats?.downloadCount ?? 0}</span>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button className="btn" onClick={() => onOpenCoverPicker(photos)}>
              <ImageIcon size={14} /> Thay đổi ảnh bìa
            </button>
            <button className="btn" onClick={onEditPolicy}>
              <SlidersHorizontal size={14} /> Tùy chỉnh album
            </button>
            <button className="btn" onClick={onOpenQr}>
              <QrCode size={14} /> Mã QR
            </button>
            <button className="btn btn-primary" onClick={onCopyLink}>
              <Send size={14} /> Gửi album (Copy link)
            </button>
          </div>
        </div>
      </div>

      {/* Thanh filter & công cụ Admin giống Hình 3 */}
      <div className="manage-subbar">
        <div className="tab-pills">
          <button className={`btn btn-sm ${tab === 'all' ? 'btn-active' : ''}`} onClick={() => setTab('all')}>
            Tất cả ({counts.all})
          </button>
          <button className={`btn btn-sm ${tab === 'video' ? 'btn-active' : ''}`} onClick={() => setTab('video')}>
            Video ({counts.video})
          </button>
          <button className={`btn btn-sm ${tab === 'hearted' ? 'btn-active' : ''}`} onClick={() => setTab('hearted')}>
            <Heart size={13} color="#f43f5e" /> Thả tim ({counts.hearted})
          </button>
          <button
            className={`btn btn-sm ${tab === 'commented' ? 'btn-active' : ''}`}
            onClick={() => setTab('commented')}
          >
            <MessageSquare size={13} color="#38bdf8" /> Bình luận ({counts.commented})
          </button>
          <button
            className={`btn btn-sm ${tab === 'recommended' ? 'btn-active' : ''}`}
            onClick={() => setTab('recommended')}
          >
            <Star size={13} color="#f59e0b" /> Đề xuất ({counts.recommended})
          </button>
          <button className={`btn btn-sm ${tab === 'hidden' ? 'btn-active' : ''}`} onClick={() => setTab('hidden')}>
            <EyeOff size={13} /> Đã ẩn ({counts.hidden})
          </button>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <input
            type="text"
            className="input-sm"
            style={{ width: 170 }}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Tìm tên ảnh..."
          />

          <select
            className="select-sm"
            value={sort}
            onChange={(e) => setSort(e.target.value as AdminSort)}
          >
            <option value="name_asc">Tên A → Z</option>
            <option value="name_desc">Tên Z → A</option>
            <option value="hearts_desc">Nhiều tim nhất</option>
            <option value="comments_desc">Có bình luận trước</option>
          </select>

          <button className="btn btn-sm btn-primary" onClick={() => onOpenFilterModal(photos)}>
            <Filter size={13} /> Lọc file ra thư mục
          </button>

          <button className="btn btn-sm" onClick={handleCopyFilteredNames}>
            <Copy size={13} /> Xuất tên file
          </button>

          <button
            className="btn btn-sm"
            onClick={async () => {
              await window.pixshare.rescanShare(share.id);
              await loadPhotos();
              onToast('Đã cập nhật lại danh sách ảnh từ thư mục.');
            }}
          >
            <RefreshCw size={13} /> Cập nhật album
          </button>
        </div>
      </div>

      {/* Lưới ảnh quản lý */}
      {loading ? (
        <div style={{ padding: 40, textAlign: 'center', color: 'var(--muted)' }}>Đang tải danh sách ảnh...</div>
      ) : filtered.length === 0 ? (
        <div className="empty-state" style={{ marginTop: 16 }}>
          <p style={{ margin: 0, color: 'var(--muted)' }}>Không có ảnh nào khớp điều kiện đang chọn.</p>
        </div>
      ) : (
        <div className="admin-photo-grid">
          {filtered.map((item, idx) => (
            <div
              key={item.id}
              className={`admin-photo-card ${item.hidden ? 'is-hidden' : ''}`}
              onClick={() => setLightboxIdx(idx)}
            >
              <img className="admin-photo-thumb" src={item.thumbUrl} alt={item.name} loading="lazy" />

              <div className="admin-photo-top">
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    className={`mini-icon-btn ${item.recommended ? 'star-on' : ''}`}
                    title="Đánh dấu đề xuất cho khách"
                    onClick={(e) => handleToggleRec(item, e)}
                  >
                    <Star size={14} fill={item.recommended ? 'currentColor' : 'none'} />
                  </button>
                  <button
                    type="button"
                    className={`mini-icon-btn ${item.hidden ? 'hide-on' : ''}`}
                    title={item.hidden ? 'Hiện lại cho khách' : 'Ẩn ảnh này khỏi link khách'}
                    onClick={(e) => handleToggleHidden(item, e)}
                  >
                    {item.hidden ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                  <button
                    type="button"
                    className={`mini-icon-btn ${share.coverMediaId === item.id && !share.coverCustomPath ? 'star-on' : ''}`}
                    title="Đặt làm ảnh bìa album"
                    onClick={(e) => handleSetCover(item, e)}
                  >
                    <ImageIcon size={14} />
                  </button>
                </div>

                <div style={{ display: 'flex', gap: 4 }}>
                  {item.hearts > 0 && (
                    <span className="badge" style={{ background: 'rgba(244,63,94,0.88)', color: '#fff', border: 'none' }}>
                      ♥ {item.hearts}
                    </span>
                  )}
                  {item.commentsCount > 0 && (
                    <span className="badge" style={{ background: 'rgba(14,165,233,0.9)', color: '#fff', border: 'none' }}>
                      💬 {item.commentsCount}
                    </span>
                  )}
                </div>
              </div>

              <div className="admin-photo-foot">
                <span className="admin-photo-name" title={item.name}>
                  {item.name}
                </span>
                <button
                  type="button"
                  className="mini-icon-btn"
                  title="Mở vị trí file trên máy"
                  onClick={(e) => {
                    e.stopPropagation();
                    window.pixshare.showFileInFolder(share.id, item.id);
                  }}
                >
                  <FolderOpen size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Lightbox Admin xem ảnh + ghi chú/bình luận khách */}
      {activePhoto && lightboxIdx !== null && (
        <div className="modal-backdrop" onClick={() => setLightboxIdx(null)}>
          <div
            className="modal"
            style={{ maxWidth: 980, height: '86vh' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <div>
                <h3>{activePhoto.name}</h3>
                <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                  {lightboxIdx + 1} / {filtered.length} • {formatBytes(activePhoto.sizeBytes)} • Tim: {activePhoto.hearts}
                </span>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn btn-sm" onClick={() => handleToggleRec(activePhoto)}>
                  <Star size={13} color={activePhoto.recommended ? '#f59e0b' : 'currentColor'} />
                  {activePhoto.recommended ? 'Bỏ đề xuất' : 'Đề xuất'}
                </button>
                <button className="btn btn-sm" onClick={() => handleToggleHidden(activePhoto)}>
                  {activePhoto.hidden ? 'Hiện cho khách' : 'Ẩn khỏi khách'}
                </button>
                <button
                  className="btn btn-sm"
                  onClick={() => window.pixshare.showFileInFolder(share.id, activePhoto.id)}
                >
                  <FolderOpen size={13} /> Mở file gốc
                </button>
                <button className="btn btn-sm" onClick={() => setLightboxIdx(null)}>
                  <X size={14} />
                </button>
              </div>
            </div>

            <div style={{ flex: 1, display: 'grid', gridTemplateColumns: '1fr 290px', minHeight: 0 }}>
              <div
                style={{
                  position: 'relative',
                  background: '#09090b',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: 12,
                  minHeight: 0,
                }}
              >
                {activePhoto.kind === 'video' ? (
                  <video
                    src={`${adminBaseUrl}/admin/video/${encodeURIComponent(share.id)}/${activePhoto.id}`}
                    controls
                    style={{ maxWidth: '100%', maxHeight: '100%' }}
                  />
                ) : (
                  <img
                    src={activePhoto.previewUrl}
                    alt={activePhoto.name}
                    style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
                  />
                )}

                {lightboxIdx > 0 && (
                  <button
                    className="btn btn-sm"
                    style={{ position: 'absolute', left: 12 }}
                    onClick={() => setLightboxIdx(lightboxIdx - 1)}
                  >
                    <ChevronLeft size={18} />
                  </button>
                )}
                {lightboxIdx < filtered.length - 1 && (
                  <button
                    className="btn btn-sm"
                    style={{ position: 'absolute', right: 12 }}
                    onClick={() => setLightboxIdx(lightboxIdx + 1)}
                  >
                    <ChevronRight size={18} />
                  </button>
                )}
              </div>

              <div
                style={{
                  borderLeft: '1px solid var(--border)',
                  padding: 14,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                  overflowY: 'auto',
                }}
              >
                <strong style={{ fontSize: 13 }}>Ghi chú / Yêu cầu từ khách ({activePhoto.comments.length})</strong>
                {activePhoto.comments.length === 0 ? (
                  <p style={{ fontSize: 12.5, color: 'var(--muted)' }}>Chưa có bình luận nào cho ảnh này.</p>
                ) : (
                  activePhoto.comments.map((c) => (
                    <div
                      key={c.id}
                      style={{
                        padding: 10,
                        borderRadius: 9,
                        background: '#121216',
                        border: '1px solid var(--border)',
                        fontSize: 12.5,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                        <strong>{c.author}</strong>
                        <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                          {new Date(c.createdAt).toLocaleString('vi-VN')}
                        </span>
                      </div>
                      <div style={{ color: '#e4e4e7' }}>{c.text}</div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
