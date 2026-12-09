import { handler, sendJson } from '../lib/http.js';
import { buildBriefing } from '../lib/briefing.js';
import { UpstreamError } from '../lib/cg.js';

export default handler(async (req, res, q) => {
  const address = String(q.address || '').trim();
  if (!address) throw new UpstreamError(400, 'missing_address', 'Add ?address=<Solana token mint>.');
  const b = await buildBriefing(address);
  sendJson(res, 200, b, { cacheSeconds: 30 });
}, { cost: 3 });
