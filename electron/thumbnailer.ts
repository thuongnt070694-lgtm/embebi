import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { app } from 'electron';
import sharp from 'sharp';
import exifr from 'exifr';
import { MediaItem } from '../shared/types';

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildWatermarkSvg(width: number, height: number, text: string): Buffer {
  const safeText = escapeXml(text.slice(0, 60));
  const fontSize = Math.max(20, Math.round(Math.min(width, height) * 0.045));
  const svg = `
  <svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <pattern id="wm" width="${Math.max(260, fontSize * 9)}" height="${Math.max(160, fontSize * 5)}" patternUnits="userSpaceOnUse" patternTransform="rotate(-28)">
        <text x="20" y="${fontSize + 20}" fill="rgba(255,255,255,0.34)" stroke="rgba(0,0,0,0.28)" stroke-width="1" font-family="Segoe UI, Arial, sans-serif" font-weight="700" font-size="${fontSize}">
          ${safeText}
        </text>
      </pattern>
    </defs>
    <rect width="100%" height="100%" fill="url(#wm)" />
  </svg>`;
  return Buffer.from(svg);
}

function makeVideoPlaceholderSvg(name: string): Buffer {
  const safeName = escapeXml(name.slice(0, 28));
  const svg = `
  <svg width="480" height="360" xmlns="http://www.w3.org/2000/svg">
    <rect width="480" height="360" fill="#18181b" />
    <circle cx="240" cy="165" r="44" fill="rgba(255,255,255,0.14)" stroke="rgba(255,255,255,0.5)" stroke-width="3"/>
    <polygon points="228,143 228,187 264,165" fill="#ffffff"/>
    <text x="240" y="255" text-anchor="middle" fill="#e4e4e7" font-family="Segoe UI, Arial, sans-serif" font-size="16" font-weight="600">VIDEO • ${safeName}</text>
  </svg>`;
  return Buffer.from(svg);
}

function makeRawPlaceholderSvg(name: string, ext: string): Buffer {
  const safeName = escapeXml(name.slice(0, 26));
  const safeExt = escapeXml(ext.toUpperCase().replace('.', ''));
  const svg = `
  <svg width="480" height="360" xmlns="http://www.w3.org/2000/svg">
    <rect width="480" height="360" fill="#1e293b" />
    <rect x="175" y="105" width="130" height="60" rx="10" fill="rgba(56,189,248,0.2)" stroke="#38bdf8" stroke-width="2"/>
    <text x="240" y="143" text-anchor="middle" fill="#e0f2fe" font-family="Segoe UI, Arial, sans-serif" font-size="22" font-weight="700">${safeExt}</text>
    <text x="240" y="215" text-anchor="middle" fill="#cbd5e1" font-family="Segoe UI, Arial, sans-serif" font-size="15">${safeName}</text>
  </svg>`;
  return Buffer.from(svg);
}

export class ThumbnailService {
  private cacheRoot: string;

  constructor() {
    this.cacheRoot = path.join(app.getPath('userData'), 'thumb-cache');
    fs.mkdirSync(this.cacheRoot, { recursive: true });
  }

  private getCachePath(
    shareId: string,
    item: MediaItem,
    variant: 'thumb' | 'preview' | 'web',
    watermarkText: string
  ): string {
    const wmKey = watermarkText
      ? crypto.createHash('sha1').update(watermarkText).digest('hex').slice(0, 8)
      : 'nowm';
    const fileKey = `${item.id}_${Math.round(item.mtimeMs)}_${variant}_${wmKey}.jpg`;
    const dir = path.join(this.cacheRoot, shareId);
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, fileKey);
  }

  private async extractSourceBuffer(absPath: string, item: MediaItem): Promise<Buffer | string> {
    if (item.kind === 'raw') {
      try {
        const embedded = await exifr.thumbnail(absPath);
        if (embedded && embedded.length > 0) {
          return Buffer.from(embedded);
        }
      } catch {
        // Fallback below
      }
      return makeRawPlaceholderSvg(item.name, item.ext);
    }

    if (item.kind === 'video') {
      return makeVideoPlaceholderSvg(item.name);
    }

    return absPath;
  }

  async getImageVariant(
    shareId: string,
    item: MediaItem & { absolutePath: string },
    variant: 'thumb' | 'preview' | 'web',
    watermarkText = ''
  ): Promise<Buffer> {
    const effectiveWm = variant === 'thumb' ? '' : watermarkText.trim();
    const cacheFile = this.getCachePath(shareId, item, variant, effectiveWm);

    if (fs.existsSync(cacheFile)) {
      return fs.readFileSync(cacheFile);
    }

    const maxSide = variant === 'thumb' ? 480 : variant === 'preview' ? 1600 : 2048;
    const quality = variant === 'thumb' ? 78 : variant === 'preview' ? 84 : 88;
    const source = await this.extractSourceBuffer(item.absolutePath, item);

    let pipeline = sharp(source, { failOn: 'none' })
      .rotate()
      .resize({
        width: maxSide,
        height: maxSide,
        fit: 'inside',
        withoutEnlargement: true,
      });

    if (effectiveWm) {
      const baseBuffer = await pipeline.jpeg({ quality, mozjpeg: true }).toBuffer();
      const meta = await sharp(baseBuffer).metadata();
      const w = meta.width || 800;
      const h = meta.height || 600;
      const wmSvg = buildWatermarkSvg(w, h, effectiveWm);
      const result = await sharp(baseBuffer)
        .composite([{ input: wmSvg, blend: 'over' }])
        .jpeg({ quality, mozjpeg: true })
        .toBuffer();
      fs.writeFileSync(cacheFile, result);
      return result;
    }

    const result = await pipeline.jpeg({ quality, mozjpeg: true }).toBuffer();
    fs.writeFileSync(cacheFile, result);
    return result;
  }

  clearShareCache(shareId: string): void {
    const dir = path.join(this.cacheRoot, shareId);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}
