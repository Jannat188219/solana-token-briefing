// Serves the app shell for /t/<mint> with per-token Open Graph tags, so a shared
// link unfurls on X with the live briefing card.
import { readFileSync } from 'node:fs';
import { buildBriefing } from '../lib/briefing.js';
import { isSolanaAddress } from '../lib/validate.js';

let SHELL = null;
function shell() {
  if (!SHELL) SHELL = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  return SHELL;
}
const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function origin(req) {
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim();
  if (!/^[A-Za-z0-9.\-:]+$/.test(host)) return '';
  return `${proto === 'https' ? 'https' : 'http'}://${host}`;
}

export default async function share(req, res) {
  let html = shell();
  try {
    const u = new URL(req.url, 'http://x');
    const address = String((req.query && req.query.address) || u.searchParams.get('address') || '').trim();
    if (isSolanaAddress(address)) {
      const o = origin(req);
      let title = 'Solana Token Briefing';
      let desc = 'Can you exit? Live price impact, exit liquidity and 24h changes for any Solana token, from CoinGecko on-chain data.';
      try {
        const b = await buildBriefing(address);
        const sym = b.token.symbol ? '$' + b.token.symbol : (b.token.name || 'Token');
        title = `${sym} exit check · Solana Token Briefing`;
        desc = b.shareText.replace(/\n/g, ' · ');
      } catch { /* fall back to generic tags; the page itself will show the error */ }
      const img = `${o}/api/card?address=${encodeURIComponent(address)}`;
      const url = `${o}/t/${encodeURIComponent(address)}`;
      const tags = [
        `<meta property="og:type" content="website">`,
        `<meta property="og:title" content="${esc(title)}">`,
        `<meta property="og:description" content="${esc(desc)}">`,
        `<meta property="og:url" content="${esc(url)}">`,
        `<meta property="og:image" content="${esc(img)}">`,
        `<meta property="og:image:width" content="1200">`,
        `<meta property="og:image:height" content="630">`,
        `<meta name="twitter:card" content="summary_large_image">`,
        `<meta name="twitter:title" content="${esc(title)}">`,
        `<meta name="twitter:description" content="${esc(desc)}">`,
        `<meta name="twitter:image" content="${esc(img)}">`,
      ].join('\n    ');
      html = html.replace(/<!--OG:START-->[\s\S]*?<!--OG:END-->/, `<!--OG:START-->\n    ${tags}\n    <!--OG:END-->`)
                 .replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`);
    }
  } catch { /* serve the plain shell */ }
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=120, stale-while-revalidate=300');
  res.end(html);
}
