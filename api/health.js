import { handler, sendJson } from '../lib/http.js';
import { getConfig } from '../lib/cg.js';

// Reports whether a key is configured (never the key itself).
export default handler(async (req, res) => {
  const { plan } = getConfig();
  sendJson(res, 200, { ok: true, keyConfigured: plan !== 'none', plan, ...(plan === 'none' ? { detail: 'The server has no CoinGecko API key. Set COINGECKO_API_KEY in the environment.' } : {}) });
});
