import { Readable } from 'node:stream';

export const config = {
  api: {
    bodyParser: false,
  },
};

const SUPABASE_MEDIA_BASE = 'https://wkxfjnpgzyujuwcjnmsv.supabase.co/functions/v1/netchat-media';
const CF_MEDIA_BASE = process.env.NETCHAT_CF_MEDIA_URL || 'https://netchat-media-api.netchat-media-api.workers.dev';
const VERCEL_SAFE_PROXY_BYTES = 4 * 1024 * 1024; // Keep under Vercel 4.5 MB function payload limit

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, Range, X-Chat-Id, X-Message-Id, X-Media-Type, X-File-Name, X-Checksum-SHA256',
  'Access-Control-Max-Age': '86400',
};

function setCors(res) {
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    res.setHeader(k, v);
  }
}

async function readRawBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return Buffer.from(req.body);
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function resolveSubPath(req, isShortMediaAlias = false) {
  const urlObj = new URL(req.url, `https://${req.headers.host || 'netchatx.vercel.app'}`);
  let rawPath = urlObj.searchParams.get('__path') || '';
  if (!rawPath) {
    rawPath = urlObj.pathname
      .replace(/^\/api\/netchat-media\/?/, '')
      .replace(/^\/api\/media\/?/, '');
  }
  rawPath = rawPath.replace(/^\/+/, '');

  const forwardParams = new URLSearchParams(urlObj.searchParams);
  forwardParams.delete('__path');
  const qs = forwardParams.toString();

  let normalized = rawPath ? `/${rawPath}` : '/health';
  if (isShortMediaAlias && normalized !== '/health' && !normalized.startsWith('/v1/media/')) {
    normalized = `/v1/media${normalized}`;
  }
  return qs ? `${normalized}?${qs}` : normalized;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 4500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal, redirect: 'manual' });
  } finally {
    clearTimeout(timer);
  }
}

function buildForwardHeaders(req) {
  const out = {};
  const allowList = [
    'authorization',
    'content-type',
    'accept',
    'range',
    'x-chat-id',
    'x-message-id',
    'x-media-type',
    'x-file-name',
    'x-checksum-sha256',
  ];
  for (const key of allowList) {
    if (req.headers[key]) out[key] = req.headers[key];
  }
  return out;
}

export async function proxyMediaRequest(req, res, { isShortMediaAlias = false } = {}) {
  setCors(res);

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const subPathAndQs = resolveSubPath(req, isShortMediaAlias);
  const publicOrigin = `https://${req.headers.host || 'netchatx.vercel.app'}`;
  const hasBody = !['GET', 'HEAD', 'OPTIONS', 'DELETE'].includes((req.method || 'GET').toUpperCase());
  const rawBody = hasBody ? await readRawBody(req) : undefined;
  const forwardHeaders = buildForwardHeaders(req);

  // Health check reports Vercel proxy + active upstream status
  if (subPathAndQs === '/health' || subPathAndQs === '/') {
    let supabaseUp = false;
    let cfUp = false;
    let cfHealth = null;
    try {
      const sRes = await fetchWithTimeout(`${SUPABASE_MEDIA_BASE}/health`, {}, 2000);
      supabaseUp = sRes.ok;
    } catch {}
    try {
      const cRes = await fetchWithTimeout(`${CF_MEDIA_BASE}/health`, {}, 3500);
      if (cRes.ok) {
        cfUp = true;
        cfHealth = await cRes.json().catch(() => null);
      }
    } catch {}

    res.status(200).json({
      status: supabaseUp || cfUp ? 'healthy' : 'degraded',
      service: 'netchat-media-vercel-proxy',
      activeBackend: supabaseUp ? 'SUPABASE_STORAGE' : (cfHealth?.provider || 'CLOUDFLARE_KV'),
      supabaseActive: supabaseUp,
      cloudflareActive: cfUp,
      proxyOrigin: publicOrigin,
    });
    return;
  }

  // Try Cloudflare KV backend (active 24/7) and Supabase (when active)
  // Prefer active Cloudflare Worker for signed PUTs/DLs, with Supabase try when reachable
  const targets = [CF_MEDIA_BASE, SUPABASE_MEDIA_BASE];
  let upstreamRes = null;
  let usedBase = CF_MEDIA_BASE;

  for (const base of targets) {
    try {
      const candidate = await fetchWithTimeout(
        `${base}${subPathAndQs}`,
        {
          method: req.method,
          headers: forwardHeaders,
          body: rawBody && rawBody.length > 0 ? rawBody : undefined,
        },
        base === SUPABASE_MEDIA_BASE ? 3000 : 25000
      );
      if (candidate.status >= 500 || candidate.status === 540) continue;
      upstreamRes = candidate;
      usedBase = base;
      break;
    } catch {
      // Upstream DNS/network error -> try next backend
    }
  }

  if (!upstreamRes) {
    res.status(502).json({ error: 'All media storage backends are temporarily unreachable.' });
    return;
  }

  // Rewrite upload-url & mediaUrl so clients get Netchat's Vercel domain (works on every ISP)
  const contentType = upstreamRes.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const text = await upstreamRes.text();
    try {
      const json = JSON.parse(text);
      if (json.mediaUrl && typeof json.mediaUrl === 'string' && json.mediaUrl.startsWith('/v1/media/')) {
        json.mediaUrl = `${publicOrigin}/api/media${json.mediaUrl.replace(/^\/v1\/media/, '')}`;
      }
      if (json.avatarUrl && typeof json.avatarUrl === 'string' && json.avatarUrl.startsWith('/v1/media/')) {
        json.avatarUrl = `${publicOrigin}/api/media${json.avatarUrl.replace(/^\/v1\/media/, '')}`;
      }
      if (json.downloadUrl && typeof json.downloadUrl === 'string' && json.downloadUrl.startsWith(CF_MEDIA_BASE)) {
        const tail = json.downloadUrl.slice(CF_MEDIA_BASE.length);
        json.directDownloadUrl = json.downloadUrl;
        json.downloadUrl = tail.startsWith('/v1/media/')
          ? `${publicOrigin}/api/media${tail.slice('/v1/media'.length)}`
          : `${publicOrigin}/api/netchat-media${tail}`;
      }
      // For <= 4 MB files, also proxy the signed PUT through Vercel so phones don't even resolve workers.dev
      if (json.uploadUrl && typeof json.uploadUrl === 'string' && json.uploadUrl.startsWith(CF_MEDIA_BASE)) {
        let declaredSize = 0;
        try {
          declaredSize = Number(JSON.parse(rawBody?.toString('utf8') || '{}')?.fileSizeBytes || 0);
        } catch {}
        if (declaredSize > 0 && declaredSize <= VERCEL_SAFE_PROXY_BYTES) {
          json.uploadUrl = json.uploadUrl.replace(CF_MEDIA_BASE, `${publicOrigin}/api/netchat-media`);
        }
      }
      // Route 3 MiB chunk PUTs through Vercel so mobile ISPs never hit workers.dev DNS blocks
      if (json.chunkPutBaseUrl && typeof json.chunkPutBaseUrl === 'string' && json.chunkPutBaseUrl.startsWith(CF_MEDIA_BASE)) {
        json.directChunkPutBaseUrl = json.chunkPutBaseUrl;
        json.chunkPutBaseUrl = json.chunkPutBaseUrl.replace(CF_MEDIA_BASE, `${publicOrigin}/api/netchat-media`);
      }
      res.status(upstreamRes.status).json(json);
      return;
    } catch {
      res.status(upstreamRes.status).send(text);
      return;
    }
  }

  // Pass redirects cleanly
  if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
    const loc = upstreamRes.headers.get('location');
    if (loc) res.setHeader('Location', loc);
    res.status(upstreamRes.status).end();
    return;
  }

  // For >4 MB full GETs (without Range), redirect to direct signed Worker URL so Vercel 4.5MB limit never truncates videos
  const hasRangeHeader = Boolean(req.headers.range);
  const contentLen = parseInt(upstreamRes.headers.get('content-length') || '0', 10);
  if (req.method === 'GET' && !hasRangeHeader && contentLen > VERCEL_SAFE_PROXY_BYTES && usedBase === CF_MEDIA_BASE && subPathAndQs.startsWith('/v1/media/')) {
    try {
      const jsonCheck = await fetchWithTimeout(
        `${CF_MEDIA_BASE}${subPathAndQs}`,
        { method: 'GET', headers: { ...forwardHeaders, Accept: 'application/json' } },
        5000
      );
      if (jsonCheck.ok) {
        const dJson = await jsonCheck.json().catch(() => null);
        if (dJson?.downloadUrl) {
          res.setHeader('Location', dJson.downloadUrl);
          res.status(307).end();
          return;
        }
      }
    } catch {}
  }

  if (contentType) res.setHeader('Content-Type', contentType);
  for (const hName of ['accept-ranges', 'content-range', 'content-length', 'content-disposition', 'cache-control']) {
    const val = upstreamRes.headers.get(hName);
    if (val) res.setHeader(hName, val);
  }

  if (req.method === 'HEAD' || !upstreamRes.body) {
    res.status(upstreamRes.status).end();
    return;
  }

  res.status(upstreamRes.status);
  Readable.fromWeb(upstreamRes.body).pipe(res);
}

export default async function handler(req, res) {
  return proxyMediaRequest(req, res, { isShortMediaAlias: false });
}
