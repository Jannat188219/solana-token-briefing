import { handler, sendJson } from '../lib/http.js';
import { searchTokens } from '../lib/briefing.js';
import { cleanQuery } from '../lib/validate.js';

export default handler(async (req, res, q) => {
  const r = await searchTokens(cleanQuery(q.q));
  sendJson(res, 200, r, { cacheSeconds: 60 });
});
