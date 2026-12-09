// Local development server. Serves /public and the same /api handlers that
// Vercel runs in production. Usage: npm run dev  (reads .env if present)
import http from 'node:http';
import { readFileSync, existsSync, statSync, createReadStream } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

// Load .env without overriding variables that are already set. Values are never printed.
const envFile = join(root, '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    const v = m[2].replace(/^['"]|['"]$/g, '');
    if (!(m[1] in process.env) && v) process.env[m[1]] = v;
  }
}

const routes = {
  '/api/briefing': () => import('./api/briefing.js'),
  '/api/chart': () => import('./api/chart.js'),
  '/api/search': () => import('./api/search.js'),
  '/api/wallet': () => import('./api/wallet.js'),
  '/api/card': () => import('./api/card.js'),
  '/api/health': () => import('./api/health.js'),
  '/api/share': () => import('./api/share.js'),
};

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json' };
const pub = join(root, 'public');

// Same security headers as production (kept in vercel.json).
const SECURITY_HEADERS = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8')).headers[0].headers;

const server = http.createServer(async (req, res) => {
  for (const h of SECURITY_HEADERS) res.setHeader(h.key, h.value);
  const url = new URL(req.url, 'http://localhost');
  let path = url.pathname;
  // Same rewrite as vercel.json: /t/<mint> -> /api/share?address=<mint>
  const t = path.match(/^\/t\/([^/]+)\/?$/);
  if (t) { req.url = `/api/share?address=${encodeURIComponent(decodeURIComponent(t[1]))}`; path = '/api/share'; }
  if (routes[path]) {
    const mod = await routes[path]();
    return mod.default(req, res);
  }
  if (path.startsWith('/api/')) { res.statusCode = 404; res.setHeader('Content-Type', 'application/json'); return res.end('{"error":{"code":"not_found","message":"Unknown API route."}}'); }
  if (path === '/' || path === '/wallet' || path === '/wallet/') path = '/index.html';
  if (path === '/favicon.ico') path = '/favicon.svg';
  const file = normalize(join(pub, decodeURIComponent(path)));
  if (!file.startsWith(pub) || !existsSync(file) || !statSync(file).isFile()) {
    res.statusCode = 404; res.setHeader('Content-Type', 'text/plain'); return res.end('Not found');
  }
  res.setHeader('Content-Type', TYPES[extname(file)] || 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-cache');
  createReadStream(file).pipe(res);
});

const port = Number(process.env.PORT) || 3000;
server.listen(port, async () => {
  const { getConfig } = await import('./lib/cg.js');
  const configured = getConfig().plan !== 'none';
  console.log(`Solana Token Briefing running at http://localhost:${port}`);
  console.log(configured ? 'CoinGecko API key: configured (value hidden)' : 'CoinGecko API key: NOT set. Copy .env.example to .env and put your key in COINGECKO_API_KEY.');
});
