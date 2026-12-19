import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import mime from 'mime-types';
import exifr from 'exifr';
import { MediaItem, SharedAlbum } from '../shared/types';

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.tif', '.tiff', '.heic', '.heif']);
const RAW_EXTS = new Set(['.cr2', '.cr3', '.nef', '.arw', '.dng', '.raf', '.orf', '.rw2', '.pef', '.srw']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.avi', '.webm']);

function classifyExt(ext: string): 'image' | 'raw' | 'video' | null {
  const lower = ext.toLowerCase();
  if (IMAGE_EXTS.has(lower)) return 'image';
  if (RAW_EXTS.has(lower)) return 'raw';
  if (VIDEO_EXTS.has(lower)) return 'video';
  return null;
}

function makeMediaId(relativePath: string): string {
  return crypto.createHash('sha1').update(relativePath.replace(/\\/g, '/')).digest('hex').slice(0, 14);
}

export interface ScanResult {
  items: MediaItem[];
  totalBytes: number;
  byId: Map<string, MediaItem & { absolutePath: string }>;
}

const scanCache = new Map<string, { timestamp: number; signature: string; result: ScanResult }>();

export function invalidateScanCache(shareId?: string): void {
  if (!shareId) {
    scanCache.clear();
    return;
  }
  scanCache.delete(shareId);
}

export async function scanSharedAlbum(share: SharedAlbum, force = false): Promise<ScanResult> {
  const sig = `${share.folderPath}|${share.policy.includeSubfolders}|${share.policy.includeRaw}|${share.policy.includeVideo}`;
  const cached = scanCache.get(share.id);
  if (!force && cached && cached.signature === sig && Date.now() - cached.timestamp < 10_000) {
    return cached.result;
  }

  const root = path.resolve(share.folderPath);
  if (!fs.existsSync(root)) {
    const empty: ScanResult = { items: [], totalBytes: 0, byId: new Map() };
    return empty;
  }

  const files: { abs: string; rel: string; kind: 'image' | 'raw' | 'video'; ext: string; stat: fs.Stats }[] = [];

  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (share.policy.includeSubfolders) {
          walk(abs);
        }
        continue;
      }
      if (!entry.isFile()) continue;

      const ext = path.extname(entry.name).toLowerCase();
      const kind = classifyExt(ext);
      if (!kind) continue;
      if (kind === 'raw' && !share.policy.includeRaw) continue;
      if (kind === 'video' && !share.policy.includeVideo) continue;

      try {
        const stat = fs.statSync(abs);
        const rel = path.relative(root, abs).replace(/\\/g, '/');
        files.push({ abs, rel, kind, ext, stat });
      } catch {
        // Ignore unreadable file
      }
    }
  };

  walk(root);
  files.sort((a, b) => a.rel.localeCompare(b.rel, undefined, { numeric: true, sensitivity: 'base' }));

  const items: MediaItem[] = [];
  const byId = new Map<string, MediaItem & { absolutePath: string }>();
  let totalBytes = 0;

  // Read lightweight EXIF DateTimeOriginal in small batches for reasonable performance
  for (const f of files) {
    const id = makeMediaId(f.rel);
    let takenAt: string | null = null;

    if (f.kind === 'image' || f.kind === 'raw') {
      try {
        const parsed = await exifr.parse(f.abs, {
          pick: ['DateTimeOriginal', 'CreateDate'],
        });
        const dt = parsed?.DateTimeOriginal || parsed?.CreateDate;
        if (dt instanceof Date && !Number.isNaN(dt.getTime())) {
          takenAt = dt.toISOString();
        }
      } catch {
        // Ignore EXIF errors
      }
    }

    const mimeType =
      (mime.lookup(f.ext) || (f.kind === 'video' ? 'video/mp4' : 'application/octet-stream')).toString();

    const item: MediaItem = {
      id,
      name: path.basename(f.abs),
      relativePath: f.rel,
      kind: f.kind,
      ext: f.ext,
      mimeType,
      sizeBytes: f.stat.size,
      mtimeMs: f.stat.mtimeMs,
      takenAt,
      hearts: 0,
    };

    totalBytes += f.stat.size;
    items.push(item);
    byId.set(id, { ...item, absolutePath: f.abs });
  }

  const result: ScanResult = { items, totalBytes, byId };
  scanCache.set(share.id, { timestamp: Date.now(), signature: sig, result });
  return result;
}
