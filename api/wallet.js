import { handler, sendJson } from '../lib/http.js';
import { walletExit } from '../lib/briefing.js';
import { UpstreamError } from '../lib/cg.js';

export default handler(async (req, res, q) => {
  const address = String(q.address || '').trim();
  if (!address) throw new UpstreamError(400, 'missing_address', 'Add ?address=<Solana wallet address>.');
  const w = await walletExit(address);
  // Wallet data is personal: let the browser cache briefly but not shared caches.
  res.setHeader('Cache-Control', 'private, max-age=30');
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(w));
}, { cost: 2 });
