import React, { useEffect, useState } from 'react';
import { Check, FolderOpen, Image as ImageIcon, X } from 'lucide-react';
import type { AdminMediaItem, SharedAlbum } from '../../shared/types';

interface Props {
  share: SharedAlbum;
  initialPhotos?: AdminMediaItem[];
  onClose: () => void;
  onUpdated: (msg: string) => void;
}

export function CoverPickerModal({ share, initialPhotos, onClose, onUpdated }: Props) {
  const [photos, setPhotos] = useState<AdminMediaItem[]>(initialPhotos || []);
  const [loading, setLoading] = useState(!initialPhotos);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!initialPhotos) {
      setLoading(true);
      window.pixshare
        .listAdminAlbumPhotos(share.id)
        .then(setPhotos)
        .finally(() => setLoading(false));
    }
  }, [share.id, initialPhotos]);

  const handleSelectAlbumPhoto = async (mediaId: string, name: string) => {
    setSaving(true);
    try {
      await window.pixshare.setAdminCover(share.id, mediaId);
      onUpdated(`Đã đặt "${name}" làm ảnh bìa cho album "${share.title}".`);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handlePickFromPc = async () => {
    setSaving(true);
    try {
      const ok = await window.pixshare.pickCustomCover(share.id);
      if (ok) {
        onUpdated(`Đã cập nhật ảnh bìa tùy chỉnh cho album "${share.title}".`);
        onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 780 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h3>Chọn ảnh bìa cho album "{share.title}"</h3>
            <span style={{ fontSize: 12, color: 'var(--muted)' }}>
              Chọn 1 ảnh trong album hoặc tải 1 ảnh bất kỳ từ máy tính làm ảnh bìa hiển thị trên web.
            </span>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        <div className="modal-body">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13, color: 'var(--muted)' }}>
              Bấm trực tiếp vào tấm ảnh bên dưới để đặt làm ảnh bìa:
            </span>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={saving}
              onClick={handlePickFromPc}
            >
              <FolderOpen size={14} /> Chọn ảnh khác từ máy tính...
            </button>
          </div>

          {loading ? (
            <div style={{ padding: 36, textAlign: 'center', color: 'var(--muted)' }}>Đang tải danh sách ảnh...</div>
          ) : photos.length === 0 ? (
            <div className="empty-state" style={{ padding: 30 }}>
              <ImageIcon size={28} color="#a1a1aa" />
              <p style={{ color: 'var(--muted)', marginBottom: 0 }}>
                Album chưa có ảnh nào. Bạn vẫn có thể bấm "Chọn ảnh khác từ máy tính..." ở trên.
              </p>
            </div>
          ) : (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(145px, 1fr))',
                gap: 10,
                maxHeight: '55vh',
                overflowY: 'auto',
                paddingRight: 4,
              }}
            >
              {photos
                .filter((p) => p.kind !== 'video')
                .map((item) => {
                  const isCurrent = share.coverMediaId === item.id && !share.coverCustomPath;
                  return (
                    <div
                      key={item.id}
                      onClick={() => !saving && handleSelectAlbumPhoto(item.id, item.name)}
                      style={{
                        position: 'relative',
                        borderRadius: 10,
                        overflow: 'hidden',
                        border: isCurrent ? '2px solid var(--accent)' : '1px solid var(--border)',
                        cursor: saving ? 'wait' : 'pointer',
                        background: '#101014',
                      }}
                    >
                      <img
                        src={item.thumbUrl}
                        alt={item.name}
                        loading="lazy"
                        style={{ width: '100%', aspectRatio: '4 / 3', objectFit: 'cover', display: 'block' }}
                      />
                      {isCurrent && (
                        <span
                          style={{
                            position: 'absolute',
                            top: 6,
                            right: 6,
                            background: 'var(--accent)',
                            color: '#fff',
                            borderRadius: 999,
                            padding: '2px 7px',
                            fontSize: 10.5,
                            fontWeight: 700,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3,
                          }}
                        >
                          <Check size={11} /> Đang chọn
                        </span>
                      )}
                      <div
                        style={{
                          padding: '5px 7px',
                          fontSize: 11,
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          color: '#d4d4d8',
                        }}
                      >
                        {item.name}
                      </div>
                    </div>
                  );
                })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
