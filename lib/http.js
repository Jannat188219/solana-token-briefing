// Minimal request/response helpers shared by the Vercel functions and the local server.

const buckets = new Map(); // ip -> { tokens, ts }
const RATE = { capacity: 40, refillPerSec: 40 / 60 }; // ~40 requests/min per IP, burst 40

export function clientIp(req) {
  const xf = req.headers?.['x-forwarded-for'];
  const ip = (Array.isArray(xf) ? xf[0] : xf || '').split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';
  return ip;
}

/** Per-IP token bucket protecting the shared API key. Returns seconds to wait, or 0. */
export function rateLimit(req, cost = 1) {
  const ip = clientIp(req);
  const now = Date.now() / 1000;
  const b = buckets.get(ip) || { tokens: RATE.capacity, ts: now };
  b.tokens = Math.min(RATE.capacity, b.tokens + (now - b.ts) * RATE.refillPerSec);
  b.ts = now;
  if (b.tokens < cost) { buckets.set(ip, b); return Math.ceil((cost - b.tokens) / RATE.refillPerSec); }
  b.tokens -= cost;
  buckets.set(ip, b);
  if (buckets.size > 5000) buckets.delete(buckets.keys().next().value);
  return 0;
}

export function getQuery(req) {
  if (req.query && typeof req.query === 'object') return req.query;
  const u = new URL(req.url, 'http://localhost');
  return Object.fromEntries(u.searchParams.entries());
}

export function sendJson(res, status, body, { cacheSeconds = 0 } = {}) {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (status === 200 && cacheSeconds > 0) {
    res.setHeader('Cache-Control', `public, max-age=0, s-maxage=${cacheSeconds}, stale-while-revalidate=${cacheSeconds * 2}`);
  } else {
    res.setHeader('Cache-Control', 'no-store');
  }
  res.end(payload);
}

export function sendError(res, err) {
  const status = Number(err?.status) || 500;
  const code = err?.code || 'server_error';
  const message = status >= 500 && !err?.code ? 'Something went wrong on the server.' : (err?.message || 'Error');
  if (status === 429) res.setHeader('Retry-After', String(err.retryAfter || 30));
  sendJson(res, status, { error: { code, message, retryAfter: status === 429 ? (err.retryAfter || 30) : undefined } });
}

/** Wrap a handler with method check, per-IP rate limiting and safe error output. */
export function handler(fn, { cost = 1 } = {}) {
  return async (req, res) => {
    try {
      if (req.method && req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        return sendJson(res, 405, { error: { code: 'method_not_allowed', message: 'Use GET.' } });
      }
      const wait = rateLimit(req, cost);
      if (wait > 0) return sendError(res, { status: 429, code: 'rate_limited_local', message: 'Too many requests from your connection. Please wait a moment.', retryAfter: wait });
      await fn(req, res, getQuery(req));
    } catch (e) {
      // Never log request headers or env. Log only a short, key-free description.
      if (!e?.code) console.error('[server]', e?.name || 'Error', String(e?.message || '').slice(0, 200));
      sendError(res, e);
    }
  };
}
