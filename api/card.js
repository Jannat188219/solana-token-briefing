import { handler } from '../lib/http.js';
import { buildBriefing } from '../lib/briefing.js';
import { renderCard } from '../lib/card.js';
import { UpstreamError } from '../lib/cg.js';

export default handler(async (req, res, q) => {
  const address = String(q.address || '').trim();
  if (!address) throw new UpstreamError(400, 'missing_address', 'Add ?address=<Solana token mint>.');
  const b = await buildBriefing(address);
  const png = await renderCard(b);
  res.statusCode = 200;
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=300, stale-while-revalidate=600');
  if (q.download === '1') res.setHeader('Content-Disposition', `attachment; filename="${(b.token.symbol || 'token').replace(/[^A-Za-z0-9_-]/g, '')}-exit-check.png"`);
  res.end(png);
}, { cost: 3 });
