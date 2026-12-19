import React, { useEffect, useState } from 'react';
import { CheckCircle2, Copy, FolderOpen, X } from 'lucide-react';
import type {
  AdminFilterCopyResult,
  AdminFilterCriteria,
  AdminFilterFileType,
  AdminMediaItem,
  SharedAlbum,
} from '../../shared/types';

interface Props {
  shares: SharedAlbum[];
  initialShare?: SharedAlbum | null;
  initialPhotos?: AdminMediaItem[];
  onClose: () => void;
  onToast: (msg: string) => void;
}

export function FilterModal({ shares, initialShare, initialPhotos, onClose, onToast }: Props) {
  const [selectedShareId, setSelectedShareId] = useState<string>(
    initialShare?.id || shares[0]?.id || ''
  );
  const [criteria, setCriteria] = useState<AdminFilterCriteria>('hearted');
  const [customNamesText, setCustomNamesText] = useState('');
  const [fileType, setFileType] = useState<AdminFilterFileType>('jpg_and_raw');
  const [sourceFolder, setSourceFolder] = useState<string>(
    initialShare?.folderPath || shares[0]?.folderPath || ''
  );
  const [destFolder, setDestFolder] = useState<string>('');
  const [photos, setPhotos] = useState<AdminMediaItem[]>(initialPhotos || []);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<AdminFilterCopyResult | null>(null);

  useEffect(() => {
    const share = shares.find((s) => s.id === selectedShareId);
    if (share && !initialShare) {
      setSourceFolder(share.folderPath);
    }
    if (selectedShareId && (!initialShare || initialShare.id !== selectedShareId || !initialPhotos)) {
      window.pixshare.listAdminAlbumPhotos(selectedShareId).then(setPhotos);
    }
  }, [selectedShareId, shares, initialShare, initialPhotos]);

  const heartedCount = photos.filter((p) => p.hearts > 0).length;
  const commentedCount = photos.filter((p) => p.commentsCount > 0).length;
  const recommendedCount = photos.filter((p) => p.recommended).length;
  const customCount = customNamesText
    .split(/[\r\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean).length;

  const currentMatchCount =
    criteria === 'hearted'
      ? heartedCount
      : criteria === 'commented'
      ? commentedCount
      : criteria === 'recommended'
      ? recommendedCount
      : customCount;

  const handleCopyNames = async () => {
    const stems = await window.pixshare.exportMatchedNames(
      criteria === 'custom_names' ? undefined : selectedShareId,
      criteria,
      customNamesText
    );
    if (!stems.length) {
      onToast('Không có ảnh nào khớp điều kiện để sao chép.');
      return;
    }
    await navigator.clipboard.writeText(stems.join(', '));
    onToast(`Đã sao chép ${stems.length} tên file vào clipboard (dán được vào Lightroom).`);
  };

  const handleRunFilter = async () => {
    if (!sourceFolder.trim() || !destFolder.trim()) {
      onToast('Vui lòng chọn đủ thư mục ảnh gốc và thư mục lưu ảnh lọc.');
      return;
    }
    setRunning(true);
    setResult(null);
    try {
      const res = await window.pixshare.copyFilteredFiles({
        shareId: criteria === 'custom_names' ? undefined : selectedShareId,
        criteria,
        customNamesText,
        fileType,
        sourceFolder: sourceFolder.trim(),
        destFolder: destFolder.trim(),
      });
      setResult(res);
      onToast(`Đã lọc xong: copy ${res.copiedFiles} tệp.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi khi lọc ảnh.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>Lọc ảnh theo yêu cầu trên máy tính</h3>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        <div className="modal-body">
          {!initialShare && shares.length > 0 && (
            <div className="field">
              <label>Chọn Album nguồn</label>
              <select
                value={selectedShareId}
                onChange={(e) => {
                  setSelectedShareId(e.target.value);
                  setResult(null);
                }}
              >
                {shares.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title} ({s.stats?.totalFiles ?? 0} ảnh)
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="field">
            <label>1. Loại ảnh cần lọc</label>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label
                className={`radio-card ${criteria === 'hearted' ? 'selected' : ''}`}
                onClick={() => setCriteria('hearted')}
              >
                <span>Khách đã thả tim</span>
                <strong>({heartedCount})</strong>
              </label>

              <label
                className={`radio-card ${criteria === 'commented' ? 'selected' : ''}`}
                onClick={() => setCriteria('commented')}
              >
                <span>Có bình luận / yêu cầu chỉnh sửa</span>
                <strong>({commentedCount})</strong>
              </label>

              <label
                className={`radio-card ${criteria === 'recommended' ? 'selected' : ''}`}
                onClick={() => setCriteria('recommended')}
              >
                <span>Photographer đã đề xuất (★)</span>
                <strong>({recommendedCount})</strong>
              </label>

              <label
                className={`radio-card ${criteria === 'custom_names' ? 'selected' : ''}`}
                onClick={() => setCriteria('custom_names')}
              >
                <span>Tự nhập danh sách tên file</span>
                <strong>({customCount})</strong>
              </label>
            </div>
          </div>

          {criteria === 'custom_names' && (
            <div className="field">
              <label>Danh sách tên ảnh (cách nhau bằng xuống dòng hoặc dấu phẩy)</label>
              <textarea
                rows={4}
                value={customNamesText}
                onChange={(e) => setCustomNamesText(e.target.value)}
                placeholder={'IMG_0012\nIMG_0045.JPG\nDSC_1099'}
              />
            </div>
          )}

          <div className="field">
            <label>2. Loại file cần copy ra thư mục mới</label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
              <button
                type="button"
                className={`btn btn-sm ${fileType === 'jpg_and_raw' ? 'btn-active' : ''}`}
                onClick={() => setFileType('jpg_and_raw')}
              >
                JPG + RAW
              </button>
              <button
                type="button"
                className={`btn btn-sm ${fileType === 'jpg_only' ? 'btn-active' : ''}`}
                onClick={() => setFileType('jpg_only')}
              >
                Chỉ JPG
              </button>
              <button
                type="button"
                className={`btn btn-sm ${fileType === 'raw_only' ? 'btn-active' : ''}`}
                onClick={() => setFileType('raw_only')}
              >
                Chỉ RAW
              </button>
            </div>
          </div>

          <div className="field">
            <label>3. Thư mục ảnh gốc (chứa JPG hoặc RAW gốc)</label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                value={sourceFolder}
                onChange={(e) => setSourceFolder(e.target.value)}
                placeholder="Chọn thư mục chứa file gốc..."
              />
              <button
                type="button"
                className="btn btn-sm"
                onClick={async () => {
                  const p = await window.pixshare.pickFolder();
                  if (p) setSourceFolder(p);
                }}
              >
                Chọn
              </button>
            </div>
          </div>

          <div className="field">
            <label>4. Thư mục lưu ảnh lọc</label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                value={destFolder}
                onChange={(e) => setDestFolder(e.target.value)}
                placeholder="Chọn thư mục đích để xuất ảnh đã lọc..."
              />
              <button
                type="button"
                className="btn btn-sm"
                onClick={async () => {
                  const p = await window.pixshare.pickFolder();
                  if (p) setDestFolder(p);
                }}
              >
                Chọn
              </button>
            </div>
          </div>

          {result && (
            <div
              style={{
                padding: 12,
                borderRadius: 10,
                background: 'rgba(16, 185, 129, 0.12)',
                border: '1px solid rgba(16, 185, 129, 0.35)',
                fontSize: 13,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, color: '#6ee7b7' }}>
                <CheckCircle2 size={16} /> Hoàn tất lọc ảnh!
              </div>
              <div>
                Khớp: <b>{result.matchedStems}</b> tên ảnh • Đã copy: <b>{result.copiedFiles}</b> tệp • Đã có sẵn:{' '}
                <b>{result.skippedExisting}</b>
              </div>
              {result.missingNames.length > 0 && (
                <div style={{ color: '#fcd34d', fontSize: 12 }}>
                  Không tìm thấy ({result.missingNames.length}): {result.missingNames.slice(0, 8).join(', ')}
                  {result.missingNames.length > 8 ? '...' : ''}
                </div>
              )}
              <div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => window.pixshare.openFolder(result.destFolder)}
                >
                  <FolderOpen size={13} /> Mở thư mục đã lọc
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="modal-foot" style={{ justifyContent: 'space-between' }}>
          <button type="button" className="btn btn-sm" onClick={handleCopyNames}>
            <Copy size={13} /> Copy tên file (Lightroom)
          </button>

          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn" onClick={onClose}>
              Đóng
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={running || currentMatchCount === 0}
              onClick={handleRunFilter}
            >
              {running ? 'Đang lọc & copy...' : `Lọc ${currentMatchCount} ảnh`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
