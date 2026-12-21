import type { IncomingMessage, ServerResponse } from 'http';

export interface RegistryAlbumSummary {
  id?: string;
  slug: string;
  title: string;
  isActive: boolean;
  totalFiles: number;
  totalBytes: number;
  passwordProtected: boolean;
  downloadMode: string;
  coverVersion?: string;
}

export interface TunnelRegistryRecord {
  tunnelUrl: string;
  online: boolean;
  updatedAt: string;
  studioName?: string;
  studioLogoDataUrl?: string | null;
  albums: RegistryAlbumSummary[];
}

// In-memory fallback (used when KV / Upstash Redis env vars are not yet added on Vercel)
const globalState = globalThis as unknown as {
  __embebiRegistry?: TunnelRegistryRecord;
};

function getKvConfig(): { url: string; token: string } | null {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) return { url: url.replace(/\/+$/, ''), token };
  return null;
}

async function kvGet(key: string): Promise<TunnelRegistryRecord | null> {
  const cfg = getKvConfig();
  if (!cfg) return globalState.__embebiRegistry || null;
  const res = await fetch(`${cfg.url}/get/${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${cfg.token}` },
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { result?: string | null };
  if (!data.result) return null;
  try {
    return JSON.parse(data.result) as TunnelRegistryRecord;
  } catch {
    return null;
  }
}

async function kvSet(key: string, value: TunnelRegistryRecord): Promise<void> {
  globalState.__embebiRegistry = value;
  const cfg = getKvConfig();
  if (!cfg) return;
  await fetch(cfg.url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(['SET', key, JSON.stringify(value)]),
  });
}

function readJsonBody(req: IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(Buffer.from(c)));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf-8').trim();
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

const REGISTRY_KEY = 'embebi:registry:v1';

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  const kvConfigured = Boolean(getKvConfig());

  if (req.method === 'POST') {
    const requiredSecret = process.env.EMBEBI_AGENT_SECRET?.trim();
    if (requiredSecret) {
      const auth = req.headers.authorization || '';
      if (auth !== `Bearer ${requiredSecret}`) {
        sendJson(res, 401, { error: 'Unauthorized agent secret' });
        return;
      }
    }

    try {
      const body = await readJsonBody(req);
      const tunnelUrl = String(body.tunnelUrl || '').trim().replace(/\/+$/, '');
      const online = Boolean(body.online && tunnelUrl);
      const albums: RegistryAlbumSummary[] = Array.isArray(body.albums) ? body.albums : [];
      const studioName = typeof body.studioName === 'string' && body.studioName.trim()
        ? body.studioName.trim().slice(0, 60)
        : 'EMBEBI PHOTO';
      const studioLogoDataUrl =
        typeof body.studioLogoDataUrl === 'string' && body.studioLogoDataUrl.startsWith('data:image/')
          ? body.studioLogoDataUrl.slice(0, 200_000)
          : null;

      const record: TunnelRegistryRecord = {
        tunnelUrl,
        online,
        updatedAt: new Date().toISOString(),
        studioName,
        studioLogoDataUrl,
        albums,
      };
      await kvSet(REGISTRY_KEY, record);
      sendJson(res, 200, { ok: true, storage: kvConfigured ? 'redis' : 'memory', record });
    } catch {
      sendJson(res, 400, { error: 'Invalid JSON payload' });
    }
    return;
  }

  if (req.method === 'GET') {
    const reqUrl = new URL(req.url || '/', 'http://localhost');
    const slug = reqUrl.searchParams.get('slug')?.trim() || '';
    const record = await kvGet(REGISTRY_KEY);

    if (!record) {
      sendJson(res, 200, {
        online: false,
        tunnelUrl: null,
        albums: [],
        album: null,
        storage: kvConfigured ? 'redis' : 'memory',
      });
      return;
    }

    // Consider stale if no heartbeat for > 15 minutes
    const ageMs = Date.now() - Date.parse(record.updatedAt);
    const isFresh = !Number.isNaN(ageMs) && ageMs < 15 * 60 * 1000;
    const online = Boolean(record.online && record.tunnelUrl && isFresh);
    const album = slug
      ? record.albums.find((a) => a.slug.toLowerCase() === slug.toLowerCase()) || null
      : null;

    const publicAlbums = record.albums.map((a) => ({
      id: a.id || a.slug,
      title: a.title,
      isActive: a.isActive,
      totalFiles: a.totalFiles,
      totalBytes: a.totalBytes,
      passwordProtected: a.passwordProtected,
      downloadMode: a.downloadMode,
      coverVersion: a.coverVersion || '',
    }));

    sendJson(res, 200, {
      online,
      tunnelUrl: online ? record.tunnelUrl : null,
      updatedAt: record.updatedAt,
      studioName: record.studioName || 'EMBEBI PHOTO',
      studioLogoDataUrl: record.studioLogoDataUrl || null,
      albums: slug ? [] : publicAlbums,
      album: album ? { title: album.title, isActive: album.isActive } : null,
      storage: kvConfigured ? 'redis' : 'memory',
    });
    return;
  }

  sendJson(res, 405, { error: 'Method not allowed' });
}
