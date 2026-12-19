import fs from 'fs';
import path from 'path';
import { AdminFilterCopyInput, AdminFilterCopyResult, AdminFilterFileType } from '../shared/types';
import { AppStore } from './store';
import { scanSharedAlbum } from './mediaScanner';

const JPG_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff', '.heic', '.heif']);
const RAW_EXTS = new Set(['.cr2', '.cr3', '.nef', '.arw', '.dng', '.raf', '.orf', '.rw2', '.pef', '.srw']);

function allowsExt(ext: string, fileType: AdminFilterFileType): boolean {
  const lower = ext.toLowerCase();
  if (fileType === 'jpg_only') return JPG_EXTS.has(lower);
  if (fileType === 'raw_only') return RAW_EXTS.has(lower);
  return JPG_EXTS.has(lower) || RAW_EXTS.has(lower);
}

export function parseCustomStems(rawText: string): string[] {
  const tokens = rawText
    .split(/[\r\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const stems = new Set<string>();
  for (const tok of tokens) {
    const base = path.basename(tok);
    const parsed = path.parse(base);
    const stem = (parsed.ext ? parsed.name : base).trim().toLowerCase();
    if (stem) stems.add(stem);
  }
  return Array.from(stems);
}

export async function resolveMatchedStems(
  store: AppStore,
  shareId: string | undefined,
  criteria: AdminFilterCopyInput['criteria'],
  customNamesText?: string
): Promise<string[]> {
  if (criteria === 'custom_names') {
    return parseCustomStems(customNamesText || '');
  }
  if (!shareId) return [];
  const share = store.getShareById(shareId);
  if (!share) return [];

  const scan = await scanSharedAlbum(share);
  const stems = new Set<string>();

  for (const item of scan.items) {
    const react = store.getReactionInfo(share.id, item.id);
    const comments = store.getComments(share.id, item.id);
    const rec = store.isRecommended(share.id, item.id);

    const matched =
      (criteria === 'hearted' && react.hearts > 0) ||
      (criteria === 'commented' && comments.length > 0) ||
      (criteria === 'recommended' && rec);

    if (matched) {
      stems.add(path.parse(item.name).name.toLowerCase());
    }
  }
  return Array.from(stems);
}

export async function copyFilteredPhotos(
  store: AppStore,
  input: AdminFilterCopyInput
): Promise<AdminFilterCopyResult> {
  const srcRoot = path.resolve(input.sourceFolder);
  const destRoot = path.resolve(input.destFolder);

  if (!fs.existsSync(srcRoot)) {
    throw new Error('Thư mục ảnh gốc không tồn tại.');
  }
  if (srcRoot.toLowerCase() === destRoot.toLowerCase()) {
    throw new Error('Thư mục lưu ảnh lọc phải khác thư mục ảnh gốc.');
  }

  fs.mkdirSync(destRoot, { recursive: true });

  const stems = await resolveMatchedStems(
    store,
    input.shareId,
    input.criteria,
    input.customNamesText
  );
  const stemSet = new Set(stems);

  if (stemSet.size === 0) {
    return {
      matchedStems: 0,
      copiedFiles: 0,
      skippedExisting: 0,
      missingNames: [],
      destFolder: destRoot,
    };
  }

  const foundStems = new Set<string>();
  let copiedFiles = 0;
  let skippedExisting = 0;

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
        if (abs.toLowerCase() !== destRoot.toLowerCase()) {
          walk(abs);
        }
        continue;
      }
      if (!entry.isFile()) continue;

      const parsed = path.parse(entry.name);
      const ext = parsed.ext.toLowerCase();
      if (!allowsExt(ext, input.fileType)) continue;

      const stem = parsed.name.toLowerCase();
      if (!stemSet.has(stem)) continue;

      foundStems.add(stem);
      const target = path.join(destRoot, entry.name);
      if (fs.existsSync(target)) {
        const s1 = fs.statSync(abs);
        const s2 = fs.statSync(target);
        if (s1.size === s2.size) {
          skippedExisting += 1;
          continue;
        }
        let idx = 2;
        let uniqueTarget = path.join(destRoot, `${parsed.name}_${idx}${parsed.ext}`);
        while (fs.existsSync(uniqueTarget)) {
          idx += 1;
          uniqueTarget = path.join(destRoot, `${parsed.name}_${idx}${parsed.ext}`);
        }
        fs.copyFileSync(abs, uniqueTarget);
        copiedFiles += 1;
      } else {
        fs.copyFileSync(abs, target);
        copiedFiles += 1;
      }
    }
  };

  walk(srcRoot);

  const missingNames = stems.filter((s) => !foundStems.has(s));

  return {
    matchedStems: stems.length,
    copiedFiles,
    skippedExisting,
    missingNames,
    destFolder: destRoot,
  };
}
