import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Camera,
  Check,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  Heart,
  Lock,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldAlert,
  Star,
  X,
} from 'lucide-react';
import type { DownloadMode, PhotoComment, PublicAlbumMeta, PublicMediaItem } from '../../shared/types';

interface PortalAlbumSummary {
  slug: string;
  title: string;
  isActive: boolean;
  totalFiles: number;
  totalBytes: number;
  passwordProtected: boolean;
  downloadMode: string;
}

interface PortalStatus {
  online: boolean;
  tunnelUrl: string | null;
  updatedAt?: string;
  albums: PortalAlbumSummary[];
  storage?: string;
}

function getSlugFromLocation(): string {
  const match = window.location.pathname.match(/\/s\/([^/?#]+)/);
  if (match) return decodeURIComponent(match[1]);
  const params = new URLSearchParams(window.location.search);
  return params.get('s') || '';
}

function isDirectAgentHost(): boolean {
  const host = window.location.hostname;
  return host === '127.0.0.1' || host === 'localhost' || host.endsWith('.trycloudflare.com');
}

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

function modeText(mode: DownloadMode): string {
  switch (mode) {
    case 'view_only':
      return 'Chỉ cho xem';
    case 'single_only':
      return 'Cho tải từng tấm';
    case 'multi_select':
      return 'Tải từng tấm hoặc tích chọn nhiều';
    case 'all':
      return 'Cho tải từng tấm, nhiều tấm & cả album';
  }
}

function withAuthQuery(url: string, apiBase: string, unlockToken: string | null, viewerToken: string | null): string {
  const full = url.startsWith('http') ? url : `${apiBase}${url}`;
  const params = new URLSearchParams();
  if (unlockToken) params.set('unlock', unlockToken);
  if (viewerToken) params.set('viewer', viewerToken);
  const qs = params.toString();
  if (!qs) return full;
  return `${full}${full.includes('?') ? '&' : '?'}${qs}`;
}

function triggerSingleDownload(url: string, filename: string) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

function submitZipDownload(
  apiBase: string,
  slug: string,
  mode: 'selected' | 'all',
  ids: string[],
  unlockToken: string | null
) {
  const actionUrl = withAuthQuery(
    `/api/s/${encodeURIComponent(slug)}/download-zip`,
    apiBase,
    unlockToken,
    null
  );
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = actionUrl;
  form.style.display = 'none';

  const modeInput = document.createElement('input');
  modeInput.type = 'hidden';
  modeInput.name = 'mode';
  modeInput.value = mode;
  form.appendChild(modeInput);

  if (mode === 'selected') {
    const idsInput = document.createElement('input');
    idsInput.type = 'hidden';
    idsInput.name = 'ids';
    idsInput.value = JSON.stringify(ids);
    form.appendChild(idsInput);
  }

  document.body.appendChild(form);
  form.submit();
  document.body.removeChild(form);
}

export default function App() {
  const slug = useMemo(() => getSlugFromLocation(), []);
  const [apiBase, setApiBase] = useState<string>(isDirectAgentHost() ? '' : '');
  const [portalStatus, setPortalStatus] = useState<PortalStatus | null>(null);
  const [loadingPortal, setLoadingPortal] = useState(!isDirectAgentHost());
  const [portalError, setPortalError] = useState<string | null>(null);
  const [manualSlug, setManualSlug] = useState('');

  const [unlockToken, setUnlockToken] = useState<string | null>(() =>
    slug ? sessionStorage.getItem(`embebi_unlock_${slug}`) : null
  );
  const [viewerToken, setViewerToken] = useState<string | null>(() =>
    localStorage.getItem('embebi_viewer_token')
  );

  const [meta, setMeta] = useState<PublicAlbumMeta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMeta, setLoadingMeta] = useState(Boolean(slug));

  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);

  const [photos, setPhotos] = useState<PublicMediaItem[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(0);
  const [loadingPhotos, setLoadingPhotos] = useState(false);
  const [filter, setFilter] = useState<'all' | 'hearted' | 'commented' | 'recommended'>('all');

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const lastSelectedIdxRef = useRef<number | null>(null);

  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [comments, setComments] = useState<PhotoComment[]>([]);
  const [commentAuthor, setCommentAuthor] = useState(() => localStorage.getItem('embebi_author') || '');
  const [commentText, setCommentText] = useState('');
  const [sendingComment, setSendingComment] = useState(false);

  const [batchStatus, setBatchStatus] = useState<{
    running: boolean;
    done: number;
    total: number;
  } | null>(null);
  const cancelBatchRef = useRef(false);

  const authHeaders = useCallback((): Record<string, string> => {
    const h: Record<string, string> = {};
    if (unlockToken) h['X-Embebi-Unlock'] = unlockToken;
    if (viewerToken) h['X-Embebi-Viewer'] = viewerToken;
    return h;
  }, [unlockToken, viewerToken]);

  const resolvePortal = useCallback(async (): Promise<string | null> => {
    if (isDirectAgentHost()) {
      setApiBase('');
      setLoadingPortal(false);
      return '';
    }
    setLoadingPortal(true);
    setPortalError(null);
    try {
      const res = await fetch(`/api/tunnel${slug ? `?slug=${encodeURIComponent(slug)}` : ''}`);
      const data = (await res.json()) as PortalStatus;
      setPortalStatus(data);
      if (!data.online || !data.tunnelUrl) {
        setApiBase('');
        return null;
      }
      setApiBase(data.tunnelUrl);
      return data.tunnelUrl;
    } catch {
      setPortalError('Không thể kết nối máy chủ điều phối EMBEBI.');
      return null;
    } finally {
      setLoadingPortal(false);
    }
  }, [slug]);

  const loadMeta = useCallback(
    async (baseOverride?: string) => {
      if (!slug) {
        setLoadingMeta(false);
        return;
      }
      setLoadingMeta(true);
      try {
        const base = baseOverride !== undefined ? baseOverride : apiBase;
        if (!isDirectAgentHost() && !base) {
          setLoadingMeta(false);
          return;
        }
        const res = await fetch(`${base}/api/s/${encodeURIComponent(slug)}/meta`, {
          headers: authHeaders(),
        });
        const data = await res.json();
        if (!res.ok) {
          setError(data.error || 'Không thể mở album.');
          setMeta(null);
        } else {
          setMeta(data as PublicAlbumMeta);
          setError(null);
        }
      } catch {
        setError('Không thể kết nối tới máy chia sẻ. Hãy kiểm tra người gửi còn mở app EMBEBI hay không.');
      } finally {
        setLoadingMeta(false);
      }
    },
    [slug, apiBase, authHeaders]
  );

  useEffect(() => {
    resolvePortal().then((resolvedBase) => {
      if (slug && resolvedBase !== null) {
        loadMeta(resolvedBase);
      } else if (slug && isDirectAgentHost()) {
        loadMeta('');
      } else {
        setLoadingMeta(false);
      }
    });
  }, [slug, resolvePortal, loadMeta]);

  const loadPhotos = useCallback(
    async (offset: number, reset = false, activeFilter = filter) => {
      if (!slug) return;
      setLoadingPhotos(true);
      try {
        const res = await fetch(
          `${apiBase}/api/s/${encodeURIComponent(slug)}/photos?offset=${offset}&limit=60&filter=${activeFilter}`,
          { headers: authHeaders() }
        );
        if (!res.ok) return;
        const data = await res.json();
        if (data.viewerToken) {
          localStorage.setItem('embebi_viewer_token', data.viewerToken);
          setViewerToken(data.viewerToken);
        }
        const mapped: PublicMediaItem[] = (data.items as PublicMediaItem[]).map((it) => ({
          ...it,
          thumbUrl: withAuthQuery(it.thumbUrl, apiBase, unlockToken, data.viewerToken || viewerToken),
          previewUrl: withAuthQuery(it.previewUrl, apiBase, unlockToken, data.viewerToken || viewerToken),
          downloadUrl: it.downloadUrl
            ? withAuthQuery(it.downloadUrl, apiBase, unlockToken, data.viewerToken || viewerToken)
            : null,
        }));
        setPhotos((prev) => (reset ? mapped : [...prev, ...mapped]));
        setNextOffset(data.nextOffset);
      } finally {
        setLoadingPhotos(false);
      }
    },
    [slug, apiBase, filter, authHeaders, unlockToken, viewerToken]
  );

  useEffect(() => {
    if (meta && meta.unlocked && !meta.paused && !meta.expired) {
      setPhotos([]);
      setNextOffset(0);
      loadPhotos(0, true, filter);
    }
  }, [meta, filter, loadPhotos]);

  const activePhoto = lightboxIdx !== null ? photos[lightboxIdx] : null;

  useEffect(() => {
    if (!activePhoto || !meta?.policy.allowReactions) {
      setComments([]);
      return;
    }
    fetch(`${apiBase}/api/s/${encodeURIComponent(slug)}/comments/${activePhoto.id}`, {
      headers: authHeaders(),
    })
      .then((r) => (r.ok ? r.json() : { comments: [] }))
      .then((d) => setComments(d.comments || []))
      .catch(() => setComments([]));
  }, [activePhoto?.id, slug, apiBase, meta?.policy.allowReactions, authHeaders]);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setUnlocking(true);
    setPasswordError(null);
    try {
      const res = await fetch(`${apiBase}/api/s/${encodeURIComponent(slug)}/unlock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPasswordError(data.error || 'Mật khẩu không đúng.');
      } else {
        if (data.unlockToken) {
          sessionStorage.setItem(`embebi_unlock_${slug}`, data.unlockToken);
          setUnlockToken(data.unlockToken);
        }
        await loadMeta();
      }
    } catch {
      setPasswordError('Lỗi kết nối.');
    } finally {
      setUnlocking(false);
    }
  };

  const toggleHeart = async (item: PublicMediaItem, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (!meta?.policy.allowReactions) return;
    const res = await fetch(`${apiBase}/api/s/${encodeURIComponent(slug)}/react/${item.id}`, {
      method: 'POST',
      headers: authHeaders(),
    });
    if (!res.ok) return;
    const updated = await res.json();
    if (updated.viewerToken) {
      localStorage.setItem('embebi_viewer_token', updated.viewerToken);
      setViewerToken(updated.viewerToken);
    }
    setPhotos((prev) =>
      prev.map((p) => (p.id === item.id ? { ...p, hearts: updated.hearts, heartedByMe: updated.heartedByMe } : p))
    );
  };

  const handleSendComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePhoto || !commentText.trim()) return;
    setSendingComment(true);
    try {
      if (commentAuthor.trim()) {
        localStorage.setItem('embebi_author', commentAuthor.trim());
      }
      const res = await fetch(`${apiBase}/api/s/${encodeURIComponent(slug)}/comment/${activePhoto.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          author: commentAuthor.trim() || 'Khách',
          text: commentText.trim(),
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setComments((prev) => [...prev, data.comment]);
        setCommentText('');
        setPhotos((prev) =>
          prev.map((p) => (p.id === activePhoto.id ? { ...p, commentsCount: data.commentsCount } : p))
        );
      }
    } finally {
      setSendingComment(false);
    }
  };

  const canMultiSelect =
    meta?.policy.downloadMode === 'multi_select' || meta?.policy.downloadMode === 'all';
  const canDownloadAny = meta && meta.policy.downloadMode !== 'view_only';

  const toggleSelect = (idx: number, item: PublicMediaItem, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!canMultiSelect) return;

    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (e.shiftKey && lastSelectedIdxRef.current !== null) {
        const start = Math.min(lastSelectedIdxRef.current, idx);
        const end = Math.max(lastSelectedIdxRef.current, idx);
        for (let i = start; i <= end; i += 1) {
          if (photos[i]) next.add(photos[i].id);
        }
      } else {
        if (next.has(item.id)) next.delete(item.id);
        else next.add(item.id);
        lastSelectedIdxRef.current = idx;
      }
      return next;
    });
  };

  const selectedItems = useMemo(
    () => photos.filter((p) => selectedIds.has(p.id)),
    [photos, selectedIds]
  );

  const selectedBytes = useMemo(
    () => selectedItems.reduce((acc, p) => acc + p.sizeBytes, 0),
    [selectedItems]
  );

  const directEvaluation = useMemo(() => {
    if (!meta) return { allowDirect: true, reason: '' };
    const maxCount = meta.policy.directLimitCount;
    const maxBytes = meta.policy.directLimitMB * 1024 * 1024;
    const hasHeavyMedia = selectedItems.some(
      (i) => i.kind === 'video' || i.kind === 'raw' || i.sizeBytes > 35 * 1024 * 1024
    );

    if (selectedItems.length > maxCount) {
      return {
        allowDirect: false,
        reason: `Đã chọn ${selectedItems.length} tấm (vượt ngưỡng tải lẻ ${maxCount} tấm) — dùng gói .ZIP để tải ổn định.`,
      };
    }
    if (selectedBytes > maxBytes) {
      return {
        allowDirect: false,
        reason: `Tổng dung lượng ${formatBytes(selectedBytes)} (vượt ${meta.policy.directLimitMB} MB) — dùng gói .ZIP.`,
      };
    }
    if (hasHeavyMedia && selectedItems.length > 1) {
      return {
        allowDirect: false,
        reason: 'Có chứa file Video/RAW dung lượng lớn — hệ thống gom thành gói .ZIP.',
      };
    }
    return { allowDirect: true, reason: '' };
  }, [meta, selectedItems, selectedBytes]);

  const startSequentialDirectDownload = async () => {
    if (!selectedItems.length) return;
    cancelBatchRef.current = false;
    setBatchStatus({ running: true, done: 0, total: selectedItems.length });

    for (let i = 0; i < selectedItems.length; i += 1) {
      if (cancelBatchRef.current) break;
      const item = selectedItems[i];
      if (item.downloadUrl) {
        triggerSingleDownload(item.downloadUrl, item.name);
      }
      setBatchStatus({ running: true, done: i + 1, total: selectedItems.length });
      if (i < selectedItems.length - 1) {
        await new Promise((r) => setTimeout(r, 750));
      }
    }
    setBatchStatus(null);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (lightboxIdx === null) return;
      if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'TEXTAREA') {
        return;
      }
      if (e.key === 'Escape') setLightboxIdx(null);
      if (e.key === 'ArrowRight') {
        setLightboxIdx((i) => (i !== null && i < photos.length - 1 ? i + 1 : i));
      }
      if (e.key === 'ArrowLeft') {
        setLightboxIdx((i) => (i !== null && i > 0 ? i - 1 : i));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxIdx, photos.length]);

  // Landing page on Vercel when visiting "/" without an album slug
  if (!slug) {
    return (
      <div className="container" style={{ maxWidth: 820, paddingTop: 48 }}>
        <div style={{ textAlign: 'center', marginBottom: 32 }}>
          <div
            style={{
              width: 56,
              height: 56,
              borderRadius: 16,
              background: 'linear-gradient(135deg, #ea580c, #f97316)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              marginBottom: 14,
            }}
          >
            <Camera size={28} color="#fff" />
          </div>
          <h1 style={{ margin: 0, fontSize: 28 }}>EMBEBI Photo Portal</h1>
          <p style={{ color: 'var(--muted)', marginTop: 8 }}>
            Cổng xem và tải ảnh trực tiếp từ máy tính Studio.
          </p>

          <div style={{ marginTop: 14, display: 'inline-flex', gap: 10, alignItems: 'center' }}>
            <span className="pill">
              {loadingPortal
                ? 'Đang kiểm tra kết nối Studio...'
                : portalStatus?.online
                ? '🟢 Studio đang trực tuyến'
                : '🟠 Studio đang ngoại tuyến'}
            </span>
            <button className="btn" onClick={() => resolvePortal()}>
              <RefreshCw size={14} /> Làm mới
            </button>
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            const cleaned = manualSlug.trim().replace(/^.*\/s\//, '').replace(/\/+$/, '');
            if (cleaned) window.location.href = `/s/${encodeURIComponent(cleaned)}`;
          }}
          style={{ display: 'flex', gap: 8, marginBottom: 26 }}
        >
          <input
            type="text"
            value={manualSlug}
            onChange={(e) => setManualSlug(e.target.value)}
            placeholder="Nhập mã album (ví dụ: auto-tmv) để mở nhanh..."
            style={{
              flex: 1,
              padding: '11px 14px',
              borderRadius: 10,
              border: '1px solid var(--border)',
              background: 'var(--panel)',
              color: 'var(--text)',
            }}
          />
          <button className="btn btn-primary" type="submit">
            Mở album
          </button>
        </form>

        {portalStatus?.albums && portalStatus.albums.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <h3 style={{ margin: '0 0 4px', fontSize: 15, color: 'var(--muted)' }}>
              Album đã đồng bộ ({portalStatus.albums.length})
            </h3>
            {portalStatus.albums.map((a) => (
              <a
                key={a.slug}
                href={`/s/${encodeURIComponent(a.slug)}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '14px 16px',
                  borderRadius: 12,
                  background: 'var(--panel)',
                  border: '1px solid var(--border)',
                  color: 'var(--text)',
                  textDecoration: 'none',
                }}
              >
                <div>
                  <strong style={{ fontSize: 15 }}>{a.title}</strong>
                  <div style={{ fontSize: 12.5, color: 'var(--muted)', marginTop: 4 }}>
                    /s/{a.slug} • {a.totalFiles} tệp • {formatBytes(a.totalBytes)}
                    {a.passwordProtected ? ' • Có mật khẩu' : ''}
                  </div>
                </div>
                <span className="pill">{a.isActive ? 'Mở album →' : 'Tạm dừng'}</span>
              </a>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (loadingPortal || loadingMeta) {
    return (
      <div className="center-card">
        <h2>Đang tải album...</h2>
        <p style={{ color: 'var(--muted)' }}>Đang kết nối tới máy chia sẻ EMBEBI.</p>
      </div>
    );
  }

  if (!isDirectAgentHost() && (!portalStatus?.online || !portalStatus?.tunnelUrl)) {
    return (
      <div className="center-card">
        <ShieldAlert size={40} color="#f59e0b" />
        <h2>Studio đang ngoại tuyến</h2>
        <p style={{ color: 'var(--muted)' }}>
          {portalError ||
            'Máy tính chia sẻ EMBEBI hiện đang tắt hoặc chưa bật Tunnel. Vui lòng thử lại sau ít phút.'}
        </p>
        <button
          className="btn btn-primary"
          style={{ marginTop: 12 }}
          onClick={() =>
            resolvePortal().then((b) => {
              if (b !== null) loadMeta(b);
            })
          }
        >
          <RefreshCw size={14} /> Thử kết nối lại
        </button>
      </div>
    );
  }

  if (error || !meta) {
    return (
      <div className="center-card">
        <ShieldAlert size={40} color="#f59e0b" />
        <h2>Không thể mở album</h2>
        <p style={{ color: 'var(--muted)' }}>{error || 'Liên kết không hợp lệ.'}</p>
      </div>
    );
  }

  if (meta.paused) {
    return (
      <div className="center-card">
        <ShieldAlert size={40} color="#f59e0b" />
        <h2>{meta.title}</h2>
        <p style={{ color: 'var(--muted)' }}>Chủ album đang tạm dừng chia sẻ liên kết này.</p>
      </div>
    );
  }

  if (meta.expired) {
    return (
      <div className="center-card">
        <ShieldAlert size={40} color="#ef4444" />
        <h2>{meta.title}</h2>
        <p style={{ color: 'var(--muted)' }}>Liên kết chia sẻ đã hết hạn truy cập.</p>
      </div>
    );
  }

  if (meta.requiresPassword && !meta.unlocked) {
    return (
      <form className="center-card" onSubmit={handleUnlock}>
        <Lock size={38} color="#6366f1" />
        <h2>{meta.title}</h2>
        <p style={{ color: 'var(--muted)', fontSize: 13 }}>
          Album này được bảo vệ bằng mật khẩu. Vui lòng nhập mật khẩu để xem ảnh.
        </p>
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Nhập mật khẩu album..."
          autoFocus
        />
        {passwordError && (
          <p style={{ color: '#fca5a5', fontSize: 13, margin: '0 0 10px' }}>{passwordError}</p>
        )}
        <button className="btn btn-primary" style={{ width: '100%' }} disabled={unlocking}>
          {unlocking ? 'Đang kiểm tra...' : 'Mở khóa album'}
        </button>
      </form>
    );
  }

  const viewOnly = meta.policy.downloadMode === 'view_only';

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="title-block">
            <h1>{meta.title}</h1>
            <div className="meta-row">
              <span>{meta.totalFiles} tệp • {formatBytes(meta.totalBytes)}</span>
              <span className={`pill ${viewOnly ? 'viewonly' : ''}`}>
                {viewOnly ? <Eye size={12} /> : <Download size={12} />}
                {modeText(meta.policy.downloadMode)}
              </span>
              {meta.policy.qualityMode === 'web' && !viewOnly && (
                <span className="pill">Bản nén nhẹ (Web)</span>
              )}
              {meta.policy.watermarkActive && <span className="pill">Có Watermark</span>}
            </div>
          </div>

          <div className="toolbar">
            <button
              className={`btn ${filter === 'all' ? 'btn-active' : ''}`}
              onClick={() => setFilter('all')}
            >
              Tất cả
            </button>
            <button
              className={`btn ${filter === 'recommended' ? 'btn-active' : ''}`}
              onClick={() => setFilter('recommended')}
            >
              <Star size={14} /> Đề xuất
            </button>
            {meta.policy.allowReactions && (
              <>
                <button
                  className={`btn ${filter === 'hearted' ? 'btn-active' : ''}`}
                  onClick={() => setFilter('hearted')}
                >
                  <Heart size={14} /> Đã thả tim
                </button>
                <button
                  className={`btn ${filter === 'commented' ? 'btn-active' : ''}`}
                  onClick={() => setFilter('commented')}
                >
                  <MessageSquare size={14} /> Có ghi chú
                </button>
              </>
            )}

            {canMultiSelect && photos.length > 0 && (
              <button
                className="btn"
                onClick={() => {
                  if (selectedIds.size === photos.length) {
                    setSelectedIds(new Set());
                  } else {
                    setSelectedIds(new Set(photos.map((p) => p.id)));
                  }
                }}
              >
                <CheckSquare size={14} />
                {selectedIds.size === photos.length ? 'Bỏ chọn tất cả' : 'Chọn tất cả'}
              </button>
            )}

            {meta.policy.downloadMode === 'all' && meta.totalFiles > 0 && (
              <button
                className="btn btn-primary"
                onClick={() => submitZipDownload(apiBase, slug, 'all', [], unlockToken)}
              >
                <Archive size={14} /> Tải cả album (.ZIP)
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="container">
        {photos.length === 0 && !loadingPhotos ? (
          <div className="center-card">
            <h3>Không có ảnh nào</h3>
            <p style={{ color: 'var(--muted)' }}>Không có ảnh khớp bộ lọc hiện tại.</p>
          </div>
        ) : (
          <div className="grid">
            {photos.map((item, idx) => {
              const isSelected = selectedIds.has(item.id);
              return (
                <div
                  key={item.id}
                  className={`photo-card ${isSelected ? 'selected' : ''}`}
                  onClick={() => setLightboxIdx(idx)}
                  onContextMenu={viewOnly ? (e) => e.preventDefault() : undefined}
                >
                  <img src={item.thumbUrl} alt={item.name} loading="lazy" draggable={false} />

                  <div className="card-overlay-top">
                    {canMultiSelect ? (
                      <button
                        type="button"
                        className={`checkbox-btn ${isSelected ? 'checked' : ''}`}
                        onClick={(e) => toggleSelect(idx, item, e)}
                        title="Tích chọn ảnh này (Shift+Click để chọn dải)"
                      >
                        {isSelected && <Check size={16} strokeWidth={3} />}
                      </button>
                    ) : (
                      <span />
                    )}

                    <div style={{ display: 'flex', gap: 4 }}>
                      {item.recommended && (
                        <span className="pill" style={{ background: 'rgba(245, 158, 11, 0.9)', color: '#fff', border: 'none' }}>
                          <Star size={11} fill="currentColor" />
                        </span>
                      )}
                      {item.commentsCount > 0 && (
                        <span className="pill" style={{ background: 'rgba(14, 165, 233, 0.9)', color: '#fff', border: 'none' }}>
                          💬 {item.commentsCount}
                        </span>
                      )}
                      {item.kind !== 'image' && (
                        <span className="pill" style={{ background: 'rgba(9,9,11,0.72)' }}>
                          {item.kind.toUpperCase()}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="card-overlay-bottom">
                    <span className="photo-name" title={item.name}>
                      {item.name}
                    </span>

                    <div style={{ display: 'flex', gap: 5 }}>
                      {meta.policy.allowReactions && (
                        <button
                          type="button"
                          className={`icon-btn ${item.heartedByMe ? 'hearted' : ''}`}
                          onClick={(e) => toggleHeart(item, e)}
                          title="Thả tim"
                        >
                          <Heart size={15} fill={item.heartedByMe ? 'currentColor' : 'none'} />
                        </button>
                      )}

                      {canDownloadAny && item.downloadUrl && (
                        <a
                          href={item.downloadUrl}
                          download={item.name}
                          className="icon-btn"
                          onClick={(e) => e.stopPropagation()}
                          title="Tải ảnh này về máy"
                        >
                          <Download size={15} />
                        </a>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {nextOffset !== null && (
          <div style={{ textAlign: 'center', marginTop: 22 }}>
            <button
              className="btn"
              disabled={loadingPhotos}
              onClick={() => loadPhotos(nextOffset, false, filter)}
            >
              {loadingPhotos ? 'Đang tải thêm...' : 'Xem thêm ảnh'}
            </button>
          </div>
        )}
      </main>

      {/* Thanh hành động thông minh khi tích chọn nhiều ảnh */}
      {canMultiSelect && selectedItems.length > 0 && (
        <div className="action-bar">
          <div className="action-info">
            <strong>
              Đã chọn {selectedItems.length} tấm ({formatBytes(selectedBytes)})
            </strong>
            <span>
              {batchStatus?.running
                ? `Đang tải từng ảnh: ${batchStatus.done}/${batchStatus.total}...`
                : directEvaluation.allowDirect
                ? 'Ưu tiên tải từng tấm để lưu thẳng vào điện thoại.'
                : directEvaluation.reason}
            </span>
          </div>

          <div className="action-buttons">
            {batchStatus?.running ? (
              <button
                className="btn"
                onClick={() => {
                  cancelBatchRef.current = true;
                  setBatchStatus(null);
                }}
              >
                Dừng tải
              </button>
            ) : (
              <>
                {directEvaluation.allowDirect && (
                  <button className="btn btn-primary" onClick={startSequentialDirectDownload}>
                    <Download size={15} /> Tải từng tấm ({selectedItems.length})
                  </button>
                )}

                <button
                  className={`btn ${!directEvaluation.allowDirect ? 'btn-primary' : ''}`}
                  onClick={() =>
                    submitZipDownload(
                      apiBase,
                      slug,
                      'selected',
                      selectedItems.map((i) => i.id),
                      unlockToken
                    )
                  }
                >
                  <Archive size={15} /> Tải gói .ZIP ({selectedItems.length})
                </button>

                <button className="btn" onClick={() => setSelectedIds(new Set())}>
                  <X size={15} /> Bỏ chọn
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Lightbox xem chi tiết + gửi ghi chú yêu cầu chỉnh sửa */}
      {activePhoto && lightboxIdx !== null && (
        <div className="lightbox" onContextMenu={viewOnly ? (e) => e.preventDefault() : undefined}>
          <div className="lightbox-head">
            <div style={{ minWidth: 0 }}>
              <strong style={{ fontSize: 14, display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {activePhoto.name}
              </strong>
              <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                {lightboxIdx + 1} / {photos.length} • {formatBytes(activePhoto.sizeBytes)}
              </span>
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              {meta.policy.allowReactions && (
                <button
                  className={`btn ${activePhoto.heartedByMe ? 'btn-active' : ''}`}
                  onClick={() => toggleHeart(activePhoto)}
                >
                  <Heart size={15} fill={activePhoto.heartedByMe ? '#f43f5e' : 'none'} color={activePhoto.heartedByMe ? '#f43f5e' : 'currentColor'} />
                  {activePhoto.hearts > 0 ? activePhoto.hearts : 'Thích'}
                </button>
              )}

              {canDownloadAny && activePhoto.downloadUrl && (
                <a
                  href={activePhoto.downloadUrl}
                  download={activePhoto.name}
                  className="btn btn-primary"
                >
                  <Download size={15} /> Tải ảnh này
                </a>
              )}

              <button className="btn" onClick={() => setLightboxIdx(null)}>
                <X size={16} />
              </button>
            </div>
          </div>

          <div className="lightbox-body">
            <div className="lightbox-stage">
              {activePhoto.kind === 'video' ? (
                <video
                  src={withAuthQuery(
                    `/api/s/${encodeURIComponent(slug)}/video/${activePhoto.id}`,
                    apiBase,
                    unlockToken,
                    viewerToken
                  )}
                  controls
                  controlsList={viewOnly ? 'nodownload' : undefined}
                  autoPlay
                />
              ) : (
                <img src={activePhoto.previewUrl} alt={activePhoto.name} draggable={false} />
              )}

              {lightboxIdx > 0 && (
                <button className="nav-arrow left" onClick={() => setLightboxIdx(lightboxIdx - 1)}>
                  <ChevronLeft size={24} />
                </button>
              )}
              {lightboxIdx < photos.length - 1 && (
                <button className="nav-arrow right" onClick={() => setLightboxIdx(lightboxIdx + 1)}>
                  <ChevronRight size={24} />
                </button>
              )}
            </div>

            {meta.policy.allowReactions && (
              <aside className="lightbox-comments">
                <strong style={{ fontSize: 13.5 }}>Ghi chú / Yêu cầu sửa ({comments.length})</strong>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {comments.length === 0 ? (
                    <span style={{ fontSize: 12.5, color: 'var(--muted)' }}>
                      Chưa có ghi chú nào. Nhập yêu cầu chỉnh sửa cho photographer bên dưới.
                    </span>
                  ) : (
                    comments.map((c) => (
                      <div key={c.id} className="comment-item">
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
                          <strong>{c.author}</strong>
                          <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                            {new Date(c.createdAt).toLocaleTimeString('vi-VN')}
                          </span>
                        </div>
                        <div>{c.text}</div>
                      </div>
                    ))
                  )}
                </div>

                <form className="comment-form" onSubmit={handleSendComment}>
                  <input
                    type="text"
                    value={commentAuthor}
                    onChange={(e) => setCommentAuthor(e.target.value)}
                    placeholder="Tên của bạn (tùy chọn)..."
                  />
                  <textarea
                    rows={2}
                    value={commentText}
                    onChange={(e) => setCommentText(e.target.value)}
                    placeholder="VD: Chỉnh sáng thêm chút giúp mình nhé..."
                  />
                  <button className="btn btn-primary" disabled={sendingComment || !commentText.trim()}>
                    <Send size={14} /> {sendingComment ? 'Đang gửi...' : 'Gửi ghi chú'}
                  </button>
                </form>
              </aside>
            )}
          </div>
        </div>
      )}
    </>
  );
}
