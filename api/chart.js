import { handler, sendJson } from '../lib/http.js';
import { buildChart } from '../lib/briefing.js';
import { UpstreamError } from '../lib/cg.js';

export default handler(async (req, res, q) => {
  const address = String(q.address || '').trim();
  if (!address) throw new UpstreamError(400, 'missing_address', 'Add ?address=<Solana token mint>.');
  const pool = String(q.pool || '').trim() || null;
  const c = await buildChart(address, String(q.range || '24h'), pool);
  sendJson(res, 200, c, { cacheSeconds: 60 });
});
