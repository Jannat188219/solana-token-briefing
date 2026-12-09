// Server-side CoinGecko API client. The API key is read from the environment
// on the server only. It is never logged, never returned to the browser, and
// never written to disk.

const PRO_BASE = 'https://pro-api.coingecko.com/api/v3';
const DEMO_BASE = 'https://api.coingecko.com/api/v3';
const TIMEOUT_MS = 12000;
const MAX_CACHE_ENTRIES = 500;

export class UpstreamError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    Object.assign(this, extra);
  }
}

export function getConfig(env = process.env) {
  // The .env.example placeholders ("your_..._here") count as not configured.
  const clean = v => { const t = String(v || '').trim(); return /^your_.*_here$/i.test(t) ? '' : t; };
  const pro = clean(env.COINGECKO_API_KEY);
  const demo = clean(env.COINGECKO_DEMO_API_KEY);
  if (pro) return { plan: 'pro', base: PRO_BASE, header: 'x-cg-pro-api-key', key: pro };
  if (demo) return { plan: 'demo', base: DEMO_BASE, header: 'x-cg-demo-api-key', key: demo };
  return { plan: 'none', base: null, header: null, key: null };
}

// ---- tiny TTL cache with in-flight de-duplication ---------------------------
const cache = new Map(); // key -> { exp, value }
const inflight = new Map();

function cacheGet(k) {
  const hit = cache.get(k);
  if (!hit) return undefined;
  if (Date.now() > hit.exp) { cache.delete(k); return undefined; }
  return hit.value;
}
function cacheSet(k, value, ttlMs) {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const first = cache.keys().next().value;
    cache.delete(first);
  }
  cache.set(k, { exp: Date.now() + ttlMs, value });
}
export function clearCache() { cache.clear(); inflight.clear(); }

// Allow tests to inject fetch.
let fetchImpl = (...a) => globalThis.fetch(...a);
export function setFetch(fn) { fetchImpl = fn; }

function redact(text, key) {
  if (!key || typeof text !== 'string') return text;
  return text.split(key).join('[redacted]');
}

/**
 * GET a CoinGecko path (e.g. "/onchain/networks/solana/tokens/<mint>").
 * Returns parsed JSON. Throws UpstreamError with a stable `code`.
 */
export async function cgGet(path, { ttl = 30000, env = process.env } = {}) {
  const cfg = getConfig(env);
  if (!cfg.key) {
    // Visitor-facing text. The technical detail is only in /api/health.
    throw new UpstreamError(503, 'not_configured', 'Live data is temporarily unavailable. Please try again soon.');
  }
  if (typeof path !== 'string' || !path.startsWith('/') || path.includes('..')) {
    throw new UpstreamError(400, 'bad_path', 'Invalid upstream path.');
  }
  // Local testing aid: STB_SIMULATE_429=1 makes every upstream call look rate-limited.
  if (env.STB_SIMULATE_429 === '1') {
    throw new UpstreamError(429, 'rate_limited', 'CoinGecko API rate limit reached. Please retry shortly.', { retryAfter: 20 });
  }
  const cacheKey = cfg.plan + ' ' + path;
  const cached = cacheGet(cacheKey);
  if (cached !== undefined) return cached;
  if (inflight.has(cacheKey)) return inflight.get(cacheKey);

  const p = (async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    let res;
    try {
      res = await fetchImpl(cfg.base + path, {
        headers: { [cfg.header]: cfg.key, accept: 'application/json' },
        signal: ctrl.signal,
      });
    } catch (e) {
      const timedOut = e && e.name === 'AbortError';
      throw new UpstreamError(timedOut ? 504 : 502, timedOut ? 'timeout' : 'network',
        timedOut ? 'CoinGecko API did not respond in time.' : 'Could not reach CoinGecko API.');
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 429) {
      const ra = Number(res.headers.get('retry-after')) || 30;
      throw new UpstreamError(429, 'rate_limited', 'CoinGecko API rate limit reached. Please retry shortly.', { retryAfter: ra });
    }
    if (res.status === 404) throw new UpstreamError(404, 'not_found', 'Not found on CoinGecko.');
    if (res.status === 401 || res.status === 403) {
      throw new UpstreamError(res.status, 'plan_required',
        'This CoinGecko endpoint is not available with the configured API key or plan.');
    }
    if (res.status === 400) {
      let msg = 'CoinGecko rejected the request.';
      try { const j = await res.json(); msg = redact(j?.status?.error_message || j?.error || msg, cfg.key); } catch {}
      throw new UpstreamError(400, 'bad_request', String(msg).slice(0, 200));
    }
    if (!res.ok) throw new UpstreamError(502, 'upstream_error', `CoinGecko API returned ${res.status}.`);
    let json;
    try { json = await res.json(); } catch { throw new UpstreamError(502, 'bad_json', 'CoinGecko API returned an unreadable response.'); }
    cacheSet(cacheKey, json, ttl);
    return json;
  })();
  inflight.set(cacheKey, p);
  try { return await p; } finally { inflight.delete(cacheKey); }
}

/** Like cgGet but never throws: returns { ok, data } or { ok:false, error }. */
export async function cgTry(path, opts) {
  try { return { ok: true, data: await cgGet(path, opts) }; }
  catch (e) {
    return { ok: false, error: { status: e.status || 500, code: e.code || 'error', message: e.message || 'Unknown error', retryAfter: e.retryAfter } };
  }
}
