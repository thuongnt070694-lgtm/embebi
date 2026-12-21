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
  Image as ImageIcon,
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
  id: string;
  title: string;
  isActive: boolean;
  totalFiles: number;
  totalBytes: number;
  passwordProtected: boolean;
  downloadMode: string;
  coverVersion?: string;
}

interface PortalStatus {
  online: boolean;
  tunnelUrl: string | null;
  updatedAt?: string;
  studioName?: string;
  studioLogoDataUrl?: string | null;
  albums: PortalAlbumSummary[];
  storage?: string;
}

function getSlugFromLocation(): string {
  const match = window.location.pathname.match(/\/s\/([^/?#]+)/);
  if (match) return decodeURIComponent(match[1]);
  const params = new URLSearchParams(window.location.search);
  return params.get('s') || '';
}

function getFallbackTunnelFromLocation(): string | null {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('t');
  if (!raw) return null;
  try {
    const trimmed = raw.trim();
    if (/^https:\/\/[a-zA-Z0-9.-]+/.test(trimmed)) {
      return trimmed.replace(/\/+$/, '');
    }
    return null;
  } catch {
    return null;
  }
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

async function fetchJsonSafe<T = any>(
  url: string,
  init?: RequestInit
): Promise<{ ok: boolean; status: number; data: T | null; errorText?: string }> {
  const res = await fetch(url, init);
  const text = await res.text();
  try {
    const data = JSON.parse(text) as T;
    return { ok: res.ok, status: res.status, data };
  } catch {
    return {
      ok: false,
      status: res.status,
      data: null,
      errorText: `Máy chủ trả về dữ liệu không hợp lệ (HTTP ${res.status}).`,
    };
  }
}

function withAuthQuery(
  url: string,
  apiBase: string,
  unlockToken: string | null,
  viewerToken: string | null
): string {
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
  const fallbackTunnel = useMemo(() => getFallbackTunnelFromLocation(), []);

  const [apiBase, setApiBase] = useState<string>('');
  const apiBaseRef = useRef<string>('');

  const [portalStatus, setPortalStatus] = useState<PortalStatus | null>(null);
  const [branding, setBranding] = useState<{ studioName: string; studioLogoDataUrl: string | null }>({
    studioName: 'EMBEBI PHOTO',
    studioLogoDataUrl: null,
  });
  const [loadingPortal, setLoadingPortal] = useState(!isDirectAgentHost());
  const [portalError, setPortalError] = useState<string | null>(null);
  const [manualSlug, setManualSlug] = useState('');
  const [coverPreview, setCoverPreview] = useState<{ title: string; url: string; totalFiles: number } | null>(null);

  const [unlockToken, setUnlockToken] = useState<string | null>(() =>
    slug ? sessionStorage.getItem(`embebi_unlock_${slug}`) : null
  );
  const unlockTokenRef = useRef<string | null>(unlockToken);

  const [viewerToken, setViewerToken] = useState<string | null>(() =>
    localStorage.getItem('embebi_viewer_token')
  );
  const viewerTokenRef = useRef<string | null>(viewerToken);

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

  const getAuthHeaders = useCallback((): Record<string, string> => {
    const h: Record<string, string> = {};
    if (unlockTokenRef.current) h['X-Embebi-Unlock'] = unlockTokenRef.current;
    if (viewerTokenRef.current) h['X-Embebi-Viewer'] = viewerTokenRef.current;
    return h;
  }, []);

  const loadMeta = useCallback(
    async (baseUrl: string) => {
      if (!slug) {
        setLoadingMeta(false);
        return;
      }
      if (!isDirectAgentHost() && !baseUrl) {
        setLoadingMeta(false);
        return;
      }
      setLoadingMeta(true);
      try {
        const res = await fetchJsonSafe<PublicAlbumMeta & { error?: string }>(
          `${baseUrl}/api/s/${encodeURIComponent(slug)}/meta`,
          { headers: getAuthHeaders() }
        );
        if (!res.ok || !res.data) {
          setError(res.data?.error || res.errorText || 'Không thể mở album.');
          setMeta(null);
        } else {
          setMeta(res.data);
          setError(null);
        }
      } catch {
        setError('Không thể kết nối tới máy chia sẻ. Hãy kiểm tra người gửi còn mở app EMBEBI hay không.');
      } finally {
        setLoadingMeta(false);
      }
    },
    [slug, getAuthHeaders]
  );

  const loadPhotos = useCallback(
    async (offset: number, reset = false, activeFilter = filter) => {
      if (!slug) return;
      const base = apiBaseRef.current;
      if (!isDirectAgentHost() && !base) return;

      setLoadingPhotos(true);
      try {
        const res = await fetchJsonSafe<{
          items: PublicMediaItem[];
          total: number;
          viewerToken?: string;
          nextOffset: number | null;
        }>(
          `${base}/api/s/${encodeURIComponent(slug)}/photos?offset=${offset}&limit=60&filter=${activeFilter}`,
          { headers: getAuthHeaders() }
        );
        if (!res.ok || !res.data) return;

        const vTok = res.data.viewerToken || viewerTokenRef.current;
        if (res.data.viewerToken) {
          localStorage.setItem('embebi_viewer_token', res.data.viewerToken);
          viewerTokenRef.current = res.data.viewerToken;
          setViewerToken(res.data.viewerToken);
        }

        const mapped: PublicMediaItem[] = res.data.items.map((it) => ({
          ...it,
          thumbUrl: withAuthQuery(it.thumbUrl, base, unlockTokenRef.current, vTok),
          previewUrl: withAuthQuery(it.previewUrl, base, unlockTokenRef.current, vTok),
          downloadUrl: it.downloadUrl
            ? withAuthQuery(it.downloadUrl, base, unlockTokenRef.current, vTok)
            : null,
        }));
        setPhotos((prev) => (reset ? mapped : [...prev, ...mapped]));
        setNextOffset(res.data.nextOffset);
      } finally {
        setLoadingPhotos(false);
      }
    },
    [slug, filter, getAuthHeaders]
  );

  const resolvePortalAndInit = useCallback(async () => {
    if (isDirectAgentHost()) {
      apiBaseRef.current = '';
      setApiBase('');
      setLoadingPortal(false);
      fetchJsonSafe<{ studioName?: string; studioLogoDataUrl?: string | null }>('/api/public/branding')
        .then((r) => {
          if (r.ok && r.data) {
            setBranding({
              studioName: r.data.studioName || 'EMBEBI PHOTO',
              studioLogoDataUrl: r.data.studioLogoDataUrl || null,
            });
          }
        })
        .catch(() => {});
      if (slug) await loadMeta('');
      else setLoadingMeta(false);
      return;
    }

    setLoadingPortal(true);
    setPortalError(null);
    try {
      const res = await fetchJsonSafe<PortalStatus>(
        `/api/tunnel${slug ? `?slug=${encodeURIComponent(slug)}` : ''}`
      );
      if (!res.ok || !res.data) {
        if (fallbackTunnel) {
          apiBaseRef.current = fallbackTunnel;
          setApiBase(fallbackTunnel);
          setPortalStatus({ online: true, tunnelUrl: fallbackTunnel, albums: [] });
          if (slug) await loadMeta(fallbackTunnel);
          return;
        }
        setPortalError(res.errorText || 'Không thể kết nối máy chủ EMBEBI PHOTO.');
        setLoadingMeta(false);
        return;
      }

      const data = res.data;
      if ((!data.online || !data.tunnelUrl) && fallbackTunnel) {
        apiBaseRef.current = fallbackTunnel;
        setApiBase(fallbackTunnel);
        setPortalStatus({ ...data, online: true, tunnelUrl: fallbackTunnel });
        if (slug) await loadMeta(fallbackTunnel);
        return;
      }

      setPortalStatus(data);
      if (data.studioName || data.studioLogoDataUrl) {
        setBranding({
          studioName: data.studioName || 'EMBEBI PHOTO',
          studioLogoDataUrl: data.studioLogoDataUrl || null,
        });
      }
      if (data.online && data.tunnelUrl) {
        apiBaseRef.current = data.tunnelUrl;
        setApiBase(data.tunnelUrl);
        if (slug) await loadMeta(data.tunnelUrl);
      } else {
        apiBaseRef.current = '';
        setApiBase('');
        setLoadingMeta(false);
      }
    } catch {
      if (fallbackTunnel) {
        apiBaseRef.current = fallbackTunnel;
        setApiBase(fallbackTunnel);
        setPortalStatus({ online: true, tunnelUrl: fallbackTunnel, albums: [] });
        if (slug) await loadMeta(fallbackTunnel);
      } else {
        setPortalError('Không thể kết nối máy chủ EMBEBI PHOTO.');
        setLoadingMeta(false);
      }
    } finally {
      setLoadingPortal(false);
    }
  }, [slug, fallbackTunnel, loadMeta]);

  useEffect(() => {
    resolvePortalAndInit();
  }, [resolvePortalAndInit]);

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
    const base = apiBaseRef.current;
    fetchJsonSafe<{ comments: PhotoComment[] }>(
      `${base}/api/s/${encodeURIComponent(slug)}/comments/${activePhoto.id}`,
      { headers: getAuthHeaders() }
    )
      .then((r) => setComments(r.data?.comments || []))
      .catch(() => setComments([]));
  }, [activePhoto?.id, slug, meta?.policy.allowReactions, getAuthHeaders]);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setUnlocking(true);
    setPasswordError(null);
    const base = apiBaseRef.current;
    try {
      const res = await fetchJsonSafe<{ ok?: boolean; unlockToken?: string; error?: string }>(
        `${base}/api/s/${encodeURIComponent(slug)}/unlock`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password }),
        }
      );
      if (!res.ok || !res.data?.ok) {
        setPasswordError(res.data?.error || res.errorText || 'Mật khẩu không đúng.');
      } else {
        if (res.data.unlockToken) {
          sessionStorage.setItem(`embebi_unlock_${slug}`, res.data.unlockToken);
          unlockTokenRef.current = res.data.unlockToken;
          setUnlockToken(res.data.unlockToken);
        }
        await loadMeta(base);
      }
    } catch {
      setPasswordError('Lỗi kết nối tới máy chia sẻ.');
    } finally {
      setUnlocking(false);
    }
  };

  const toggleHeart = async (item: PublicMediaItem, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (!meta?.policy.allowReactions) return;
    const base = apiBaseRef.current;
    const res = await fetchJsonSafe<{ hearts: number; heartedByMe: boolean; viewerToken?: string }>(
      `${base}/api/s/${encodeURIComponent(slug)}/react/${item.id}`,
      { method: 'POST', headers: getAuthHeaders() }
    );
    if (!res.ok || !res.data) return;
    if (res.data.viewerToken) {
      localStorage.setItem('embebi_viewer_token', res.data.viewerToken);
      viewerTokenRef.current = res.data.viewerToken;
      setViewerToken(res.data.viewerToken);
    }
    const updated = res.data;
    setPhotos((prev) =>
      prev.map((p) => (p.id === item.id ? { ...p, hearts: updated.hearts, heartedByMe: updated.heartedByMe } : p))
    );
  };

  const handleSendComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePhoto || !commentText.trim()) return;
    setSendingComment(true);
    const base = apiBaseRef.current;
    try {
      if (commentAuthor.trim()) {
        localStorage.setItem('embebi_author', commentAuthor.trim());
      }
      const res = await fetchJsonSafe<{ comment: PhotoComment; commentsCount: number }>(
        `${base}/api/s/${encodeURIComponent(slug)}/comment/${activePhoto.id}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
          body: JSON.stringify({
            author: commentAuthor.trim() || 'Khách',
            text: commentText.trim(),
          }),
        }
      );
      if (res.ok && res.data) {
        const d = res.data;
        setComments((prev) => [...prev, d.comment]);
        setCommentText('');
        setPhotos((prev) =>
          prev.map((p) => (p.id === activePhoto.id ? { ...p, commentsCount: d.commentsCount } : p))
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
      if (coverPreview && e.key === 'Escape') {
        setCoverPreview(null);
        return;
      }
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
  }, [lightboxIdx, photos.length, coverPreview]);

  // Trang chủ EMBEBI PHOTO (khi khách xóa đuôi /s/... — chỉ hiển thị dạng Ô ảnh bìa, không mở vào album)
  if (!slug) {
    const tunnelOrigin = portalStatus?.tunnelUrl || (isDirectAgentHost() ? '' : '');
    return (
      <div className="container">
        <div className="portal-hero">
          {branding.studioLogoDataUrl ? (
            <img
              src={branding.studioLogoDataUrl}
              alt={branding.studioName}
              style={{
                width: 72,
                height: 72,
                borderRadius: 18,
                objectFit: 'cover',
                border: '1px solid var(--border)',
                marginBottom: 14,
                boxShadow: '0 12px 30px rgba(0,0,0,0.45)',
              }}
            />
          ) : (
            <div className="portal-logo">
              <Camera size={30} color="#fff" />
            </div>
          )}
          <h1>{branding.studioName}</h1>
          <p>
            Không gian trưng bày ảnh bìa Studio. Vui lòng mở đúng đường link riêng do Studio gửi để xem và tải toàn bộ
            album của bạn.
          </p>

          <div style={{ marginTop: 16, display: 'inline-flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center' }}>
            <span className={`pill ${portalStatus?.online ? 'online' : ''}`}>
              {loadingPortal
                ? 'Đang kiểm tra kết nối Studio...'
                : portalStatus?.online
                ? '● Studio đang trực tuyến'
                : '○ Studio đang ngoại tuyến'}
            </span>
            <button className="btn" onClick={() => resolvePortalAndInit()}>
              <RefreshCw size={14} /> Làm mới
            </button>
          </div>

          <form
            className="portal-search"
            onSubmit={(e) => {
              e.preventDefault();
              const cleaned = manualSlug.trim().replace(/^.*\/s\//, '').replace(/\/+$/, '');
              if (cleaned) window.location.href = `/s/${encodeURIComponent(cleaned)}`;
            }}
          >
            <input
              type="text"
              value={manualSlug}
              onChange={(e) => setManualSlug(e.target.value)}
              placeholder="Bạn có mã album riêng? Nhập mã để mở..."
            />
            <button className="btn btn-primary" type="submit">
              Mở album
            </button>
          </form>
        </div>

        {portalStatus?.albums && portalStatus.albums.length > 0 && (
          <div>
            <div style={{ textAlign: 'center', marginBottom: 18 }}>
              <span className="pill">
                <ImageIcon size={13} /> Bộ sưu tập ảnh bìa ({portalStatus.albums.length}) — Chỉ xem ảnh bìa
              </span>
            </div>

            <div className="showcase-wrap">
              {portalStatus.albums.map((album) => {
                const coverUrl =
                  portalStatus.online && tunnelOrigin !== null
                    ? `${tunnelOrigin}/api/public/cover/${encodeURIComponent(album.id)}?v=${encodeURIComponent(album.coverVersion || '')}`
                    : '';

                return (
                  <div
                    key={album.id}
                    className="cover-box"
                    onClick={() => {
                      if (coverUrl) {
                        setCoverPreview({
                          title: album.title,
                          url: coverUrl,
                          totalFiles: album.totalFiles,
                        });
                      }
                    }}
                  >
                    <div className="cover-media">
                      {coverUrl ? (
                        <img
                          src={coverUrl}
                          alt={album.title}
                          loading="lazy"
                          draggable={false}
                          onContextMenu={(e) => e.preventDefault()}
                          onError={(e) => {
                            (e.currentTarget as HTMLImageElement).style.display = 'none';
                          }}
                        />
                      ) : (
                        <div className="cover-fallback">
                          <ImageIcon size={28} />
                          <span>Studio đang ngoại tuyến</span>
                        </div>
                      )}
                      <span className="cover-tag">
                        {album.passwordProtected ? '🔒 Riêng tư • Ảnh bìa' : 'Ảnh bìa'}
                      </span>
                    </div>

                    <div className="cover-body">
                      <div style={{ minWidth: 0 }}>
                        <h3 title={album.title}>{album.title}</h3>
                        <small>
                          {album.totalFiles} ảnh • {album.isActive ? 'Đang chia sẻ riêng' : 'Tạm dừng'}
                        </small>
                      </div>
                      <span className="pill">
                        <Eye size={12} /> Bìa
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {coverPreview && (
          <div className="lightbox" onClick={() => setCoverPreview(null)} onContextMenu={(e) => e.preventDefault()}>
            <div className="lightbox-head" onClick={(e) => e.stopPropagation()}>
              <div>
                <strong style={{ fontSize: 15, display: 'block' }}>{coverPreview.title}</strong>
                <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                  Chế độ xem ảnh bìa ({coverPreview.totalFiles} ảnh trong album riêng) — Cần link riêng từ Studio để xem chi tiết
                </span>
              </div>
              <button className="btn" onClick={() => setCoverPreview(null)}>
                <X size={16} />
              </button>
            </div>
            <div className="lightbox-stage" onClick={(e) => e.stopPropagation()}>
              <img src={coverPreview.url} alt={coverPreview.title} draggable={false} />
            </div>
          </div>
        )}
      </div>
    );
  }

  if (loadingPortal || loadingMeta) {
    return (
      <div className="center-card">
        <h2>Đang tải album...</h2>
        <p style={{ color: 'var(--muted)' }}>Đang kết nối tới máy chia sẻ EMBEBI PHOTO.</p>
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
            'Máy tính chia sẻ EMBEBI PHOTO hiện đang tắt hoặc chưa bật Tunnel. Vui lòng thử lại sau ít phút.'}
        </p>
        <button className="btn btn-primary" style={{ marginTop: 12 }} onClick={() => resolvePortalAndInit()}>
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
        <button className="btn btn-primary" style={{ marginTop: 12 }} onClick={() => resolvePortalAndInit()}>
          <RefreshCw size={14} /> Thử lại
        </button>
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
        <Lock size={38} color="#ea580c" />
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
          <div className="brand-inline">
            {branding.studioLogoDataUrl ? (
              <img
                src={branding.studioLogoDataUrl}
                alt={branding.studioName}
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: 11,
                  objectFit: 'cover',
                  border: '1px solid var(--border)',
                  flexShrink: 0,
                }}
              />
            ) : (
              <div className="brand-badge">
                <Camera size={20} color="#fff" />
              </div>
            )}
            <div className="title-block">
              <h1>{meta.title}</h1>
              <div className="meta-row">
                <span style={{ fontWeight: 700, color: '#fb923c' }}>{branding.studioName}</span>
                <span>• {meta.totalFiles} tệp • {formatBytes(meta.totalBytes)}</span>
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
          <div className="tiles-wrap">
            {photos.map((item, idx) => {
              const isSelected = selectedIds.has(item.id);
              return (
                <div
                  key={item.id}
                  className={`photo-tile ${isSelected ? 'selected' : ''}`}
                  onClick={() => setLightboxIdx(idx)}
                  onContextMenu={viewOnly ? (e) => e.preventDefault() : undefined}
                >
                  <div className="photo-tile-media">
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
                          <span className="pill" style={{ background: 'rgba(245, 158, 11, 0.92)', color: '#fff', border: 'none' }}>
                            <Star size={11} fill="currentColor" />
                          </span>
                        )}
                        {item.commentsCount > 0 && (
                          <span className="pill" style={{ background: 'rgba(14, 165, 233, 0.92)', color: '#fff', border: 'none' }}>
                            💬 {item.commentsCount}
                          </span>
                        )}
                        {item.kind !== 'image' && (
                          <span className="pill" style={{ background: 'rgba(9,9,11,0.78)' }}>
                            {item.kind.toUpperCase()}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="photo-tile-foot">
                    <div className="photo-meta-text">
                      <span className="photo-name" title={item.name}>
                        {item.name}
                      </span>
                      <span className="photo-size">{formatBytes(item.sizeBytes)}</span>
                    </div>

                    <div style={{ display: 'flex', gap: 6 }}>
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
          <div style={{ textAlign: 'center', marginTop: 24 }}>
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
