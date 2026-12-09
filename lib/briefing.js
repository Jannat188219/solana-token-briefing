// Orchestrates CoinGecko API calls for one token and builds the briefing.
import { cgGet, cgTry, UpstreamError, getConfig } from './cg.js';
import {
  NETWORK, EXIT_SIZES, MAJOR_ASSETS, LIQ_EVENT_DEXES, num, includedMap, orientPool, computeExit,
  parseOhlcv, changesFromHourly, holdersChange, summariseFlows, summariseLiquidityEvents,
  summariseWhales, triState, buildInsights, shareText, slimPool, impactFor, verifiedLiqUsd, pickMainPool,
} from './model.js';
import { isSolanaAddress } from './validate.js';

const N = `/onchain/networks/${NETWORK}`;
const WHALE_USD = 10000;
const MAX_LIQ_EVENT_POOLS = 3;
const MAX_LIQ_EVENT_PAGES = 3;

function sectionError(r) { return r && !r.ok ? r.error : null; }

export async function buildBriefing(mint, { nowMs = Date.now() } = {}) {
  if (!isSolanaAddress(mint)) throw new UpstreamError(400, 'invalid_address', 'That is not a valid Solana address.');
  const m = encodeURIComponent(mint);
  const unavailable = [];
  const note = (section, err) => { if (err) unavailable.push({ section, code: err.code, message: err.message }); };

  const [tokenR, infoR, p1R, p2R, holdersR] = await Promise.all([
    cgTry(`${N}/tokens/${m}?include=top_pools&include_composition=true`, { ttl: 30000 }),
    cgTry(`${N}/tokens/${m}/info`, { ttl: 300000 }),
    cgTry(`${N}/tokens/${m}/pools?include=base_token,quote_token,dex&page=1`, { ttl: 30000 }),
    cgTry(`${N}/tokens/${m}/pools?include=base_token,quote_token,dex&page=2`, { ttl: 60000 }),
    cgTry(`${N}/tokens/${m}/holders_chart?days=7`, { ttl: 300000 }),
  ]);

  if (!tokenR.ok) {
    const e = tokenR.error;
    if (e.code === 'not_found') throw new UpstreamError(404, 'not_found', 'CoinGecko has no Solana DEX data for this address.');
    throw new UpstreamError(e.status, e.code, e.message, { retryAfter: e.retryAfter });
  }
  const t = tokenR.data?.data?.attributes || {};
  const info = infoR.ok ? infoR.data?.data?.attributes || {} : {};
  note('info', sectionError(infoR));

  // ---- pools: list (pages 1-2), then enrich with composition + buy/sell volume
  const listed = [];
  const seen = new Set();
  const listIncluded = [];
  for (const r of [p1R, p2R]) {
    if (!r.ok) continue;
    for (const p of r.data?.data || []) {
      const addr = p?.attributes?.address;
      if (addr && !seen.has(addr)) { seen.add(addr); listed.push(p); }
    }
    listIncluded.push(...(r.data?.included || []));
  }
  if (!p1R.ok && p1R.error.code !== 'not_found') note('pools', p1R.error);

  // Large-trade threshold scales with the token's activity so big tokens stay fast.
  const vol24 = num(t.volume_usd?.h24) || 0;
  const whaleUsd = vol24 >= 1e8 ? 250000 : vol24 >= 1e7 ? 50000 : WHALE_USD;
  const whalesP = cgTry(`${N}/tokens/${m}/trades?trade_volume_in_usd_greater_than=${whaleUsd}&per_page=300`, { ttl: 60000 });

  let poolObjs = listed;
  let inc = includedMap(listIncluded);
  if (listed.length) {
    const addrs = listed.map(p => p.attributes.address).slice(0, 50).join(',');
    const multiR = await cgTry(`${N}/pools/multi/${addrs}?include=base_token,quote_token,dex&include_composition=true&include_volume_breakdown=true`, { ttl: 30000 });
    if (multiR.ok && Array.isArray(multiR.data?.data) && multiR.data.data.length) {
      const byAddr = new Map(multiR.data.data.map(p => [p.attributes?.address, p]));
      poolObjs = listed.map(p => byAddr.get(p.attributes.address) || p);
      inc = includedMap([...listIncluded, ...(multiR.data.included || [])]);
    } else if (!multiR.ok) {
      note('pool_composition', multiR.error);
    }
  }
  const pools = poolObjs.map(p => orientPool(p, mint, inc, nowMs)).filter(Boolean);
  // Rank by liquidity we can price reliably (see verifiedLiqUsd). Sorting by reported reserve
  // would let pools paired with a mispriced token jump to the top.
  pools.sort((a, b) => (Number(!!a.isCurve) - Number(!!b.isCurve)) || (verifiedLiqUsd(b) - verifiedLiqUsd(a)) || ((b.volume24 || 0) - (a.volume24 || 0)));
  const topPoolId = tokenR.data?.data?.relationships?.top_pools?.data?.[0]?.id || null;
  const cgTopAddr = topPoolId ? topPoolId.slice(topPoolId.indexOf('_') + 1) : null;
  const mainPoolObj = pickMainPool(pools);
  const mainAddr = mainPoolObj?.address || cgTopAddr;
  // Hourly candles from the main pool, priced in this token.
  const ohlcvR = mainAddr
    ? await cgTry(`${N}/pools/${encodeURIComponent(mainAddr)}/ohlcv/hour?aggregate=1&limit=50&include_empty_intervals=true&token=${m}`, { ttl: 60000 })
    : await cgTry(`${N}/tokens/${m}/ohlcv/hour?aggregate=1&limit=50&include_empty_intervals=true`, { ttl: 60000 });

  // ---- exit model
  const exit = computeExit(pools, EXIT_SIZES);

  // ---- 24h changes
  const oldestPoolAge = pools.reduce((mx, p) => (p.ageHours !== null && p.ageHours > mx ? p.ageHours : mx), -1);
  const candles = ohlcvR.ok ? parseOhlcv(ohlcvR.data) : [];
  note('ohlcv', sectionError(ohlcvR));
  const hourly = changesFromHourly(candles, nowMs, oldestPoolAge >= 0 ? oldestPoolAge : null);
  const topBase = pools.find(p => p.side === 'base' && p.priceChange && num(p.priceChange.h24) !== null);
  let priceChange24 = hourly.priceChange24, priceChangeSource = 'main_pool_ohlcv';
  if (priceChange24 === null && topBase) { priceChange24 = topBase.priceChange.h24; priceChangeSource = 'top_pool'; }
  if (priceChange24 === null) priceChangeSource = null;

  const mainPool = mainAddr ? { address: mainAddr, name: mainPoolObj?.name || null, dexName: mainPoolObj?.dexName || null, url: mainPoolObj?.url || null } : null;
  const flows = summariseFlows(pools);
  const newPoolList = pools.filter(p => p.ageHours !== null && p.ageHours <= 24);
  const newPools = { count: newPoolList.length, pools: newPoolList.slice(0, 5).map(slimPool), scanned: pools.length };

  // liquidity events: only for DEXes CoinGecko supports
  const lePools = pools.filter(p => LIQ_EVENT_DEXES.has(p.dexId)).slice(0, MAX_LIQ_EVENT_POOLS);
  const coinId = t.coingecko_coin_id || info.coingecko_coin_id || null;
  const [leResults, insightsR] = await Promise.all([
    Promise.all(lePools.map(p => fetchLiquidityEvents(p, nowMs))),
    coinId ? cgTry(`/insights?coin_id=${encodeURIComponent(coinId)}&per_page=3`, { ttl: 600000 }) : Promise.resolve(null),
  ]);
  let liquidityEvents;
  if (!lePools.length) {
    liquidityEvents = { available: false, reason: 'CoinGecko publishes liquidity add/remove events only for PumpSwap and Meteora DAMM v2 pools, and this token has none among its top pools.' };
  } else {
    const okRes = leResults.filter(r => r.ok);
    if (!okRes.length) {
      const err = leResults[0]?.error;
      note('liquidity_events', err);
      liquidityEvents = { available: false, reason: err?.code === 'plan_required' ? 'Liquidity events need a CoinGecko Analyst plan or higher.' : 'Liquidity events could not be loaded right now.' };
    } else {
      liquidityEvents = { available: true, ...summariseLiquidityEvents(okRes, nowMs), dataSince: '2026-05' };
    }
  }

  const whalesR = await whalesP;
  const whales = whalesR.ok ? summariseWhales(whalesR.data, mint, whaleUsd) : null;
  note('large_trades', sectionError(whalesR));

  const holders = holdersR.ok ? holdersChange(holdersR.data) : null;
  note('holders_chart', sectionError(holdersR));

  let insightsCg = null;
  if (insightsR) {
    if (insightsR.ok && Array.isArray(insightsR.data)) {
      insightsCg = insightsR.data.slice(0, 3).map(i => ({ title: String(i.title || ''), description: String(i.description || ''), postedAt: i.posted_at || null }));
    } else if (insightsR && !insightsR.ok) note('coin_insights', insightsR.error);
  }

  const dist = info.holders?.distribution_percentage || {};
  const lp = t.launchpad_details || info.launchpad_details || null;
  const marketCap = num(t.market_cap_usd);
  const briefing = {
    version: 1,
    generatedAt: new Date(nowMs).toISOString(),
    network: NETWORK,
    plan: getConfig().plan,
    token: {
      address: mint,
      name: t.name || info.name || null,
      symbol: t.symbol || info.symbol || null,
      decimals: num(t.decimals),
      image: validImage(info.image?.large || t.image_url),
      coingeckoId: coinId,
      description: typeof info.description === 'string' ? info.description.trim().slice(0, 400) : null,
      categories: Array.isArray(info.categories) ? info.categories.slice(0, 4) : [],
      links: {
        website: Array.isArray(info.websites) && info.websites[0] ? safeUrl(info.websites[0]) : null,
        twitter: info.twitter_handle ? `https://x.com/${encodeURIComponent(String(info.twitter_handle).replace(/^@/, ''))}` : null,
        telegram: info.telegram_handle ? `https://t.me/${encodeURIComponent(info.telegram_handle)}` : null,
        geckoterminal: `https://www.geckoterminal.com/solana/tokens/${mint}?utm_source=solana-token-briefing&utm_medium=referral`,
        coingecko: coinId ? `https://www.coingecko.com/en/coins/${encodeURIComponent(coinId)}?utm_source=solana-token-briefing&utm_medium=referral` : null,
        solscan: `https://solscan.io/token/${mint}`,
      },
      isMajorAsset: !!MAJOR_ASSETS[mint],
      oldestPoolAgeHours: oldestPoolAge >= 0 ? oldestPoolAge : null,
      launchpad: lp ? { graduationPct: num(lp.graduation_percentage), completed: lp.completed === true, completedAt: lp.completed_at || null } : null,
    },
    market: {
      priceUsd: num(t.price_usd) ?? pools[0]?.priceUsd ?? null,
      priceChange24, priceChangeSource,
      volume24Usd: num(t.volume_usd?.h24),
      marketCapUsd: marketCap,
      marketCapVerified: marketCap !== null,
      fdvUsd: num(t.fdv_usd),
      tokenLiquidityUsd: num(t.total_reserve_in_usd),
      poolReserveUsd: pools.reduce((s, p) => s + (p.reserveUsd || 0), 0),
      // Value of THIS token sitting in the pools we checked. It is priced with the token's own
      // price, so a mispriced counter-token in some pool cannot inflate it.
      tokenSideLiquidityUsd: pools.reduce((s, p) => s + (p.isCurve ? 0 : (p.tokenLiqUsd || 0)), 0),
      poolCount: pools.length,
      poolListMayBeTruncated: listed.length >= 40,
    },
    exit,
    pools: pools.slice(0, 12).map(slimPool),
    changes: {
      priceChange24, priceChangeSource,
      high24: hourly.high24, low24: hourly.low24,
      vol24: hourly.vol24, volPrev24: hourly.volPrev24, volChange: hourly.volChange, volNote: hourly.volNote,
      mainPool,
      flows, newPools, liquidityEvents, whales,
    },
    holders: {
      count: num(info.holders?.count),
      lastUpdated: info.holders?.last_updated || null,
      ...(holders || {}),
    },
    safety: {
      mintAuthority: triState(info.mint_authority),
      freezeAuthority: triState(info.freeze_authority),
      honeypot: triState(info.is_honeypot),
      top10Pct: num(dist.top_10) !== null ? num(dist.top_10) / 100 : null,
      distribution: Object.keys(dist).length ? {
        top10: pctOrNull(dist.top_10), r11_20: pctOrNull(dist['11_20']), r21_40: pctOrNull(dist['21_40']), rest: pctOrNull(dist.rest),
      } : null,
      devHoldingPct: num(info.developer_holding_percentage) !== null ? num(info.developer_holding_percentage) / 100 : null,
      gtScore: num(info.gt_score),
      gtVerified: info.gt_verified === true,
      topPoolLockedPct: exit.bestPool ? exit.bestPool.lockedLiquidityPct : null,
    },
    coinInsights: insightsCg,
    unavailable,
  };
  briefing.insights = buildInsights(briefing);
  briefing.shareText = shareText(briefing);
  return briefing;
}

function pctOrNull(v) { const n = num(v); return n === null ? null : n / 100; }

function validImage(u) {
  if (typeof u !== 'string') return null;
  if (!/^https:\/\//.test(u)) return null;
  if (/missing(_|-)?(small|large|thumb)?\.png/i.test(u)) return null;
  return u;
}
function safeUrl(u) { return typeof u === 'string' && /^https?:\/\//i.test(u) ? u : null; }

async function fetchLiquidityEvents(pool, nowMs) {
  const since = nowMs - 24 * 3600e3;
  const events = [];
  let cursor = null, pages = 0, complete = false;
  try {
    while (pages < MAX_LIQ_EVENT_PAGES) {
      const q = `per_page=50${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`;
      const j = await cgGet(`${N}/pools/${encodeURIComponent(pool.address)}/liquidity_events?${q}`, { ttl: 60000 });
      pages++;
      const data = Array.isArray(j?.data) ? j.data : [];
      for (const e of data) events.push(e.attributes || {});
      const oldest = data.length ? Date.parse(data[data.length - 1].attributes?.block_timestamp) : NaN;
      cursor = j?.meta?.next_cursor || null;
      if (!cursor || !data.length || (Number.isFinite(oldest) && oldest < since)) { complete = true; break; }
    }
    return { ok: true, pool: { address: pool.address, name: pool.name, dexName: pool.dexName }, events, complete };
  } catch (e) {
    return { ok: false, error: { code: e.code || 'error', message: e.message } };
  }
}

// ---------------------------------------------------------------------------
const RANGES = {
  '24h': { tf: 'minute', agg: 15, limit: 96 },
  '7d': { tf: 'hour', agg: 1, limit: 168 },
  '30d': { tf: 'hour', agg: 4, limit: 180 },
  '90d': { tf: 'day', agg: 1, limit: 90 },
};

export async function buildChart(mint, range = '24h', poolAddr = null) {
  if (!isSolanaAddress(mint)) throw new UpstreamError(400, 'invalid_address', 'That is not a valid Solana address.');
  const r = RANGES[range];
  if (!r) throw new UpstreamError(400, 'bad_range', 'Unknown chart range.');
  const m = encodeURIComponent(mint);
  const q = `aggregate=${r.agg}&limit=${r.limit}&include_empty_intervals=true`;
  if (poolAddr) {
    if (!isSolanaAddress(poolAddr)) throw new UpstreamError(400, 'invalid_address', 'That is not a valid pool address.');
    const pr = await cgTry(`${N}/pools/${encodeURIComponent(poolAddr)}/ohlcv/${r.tf}?${q}&token=${m}`, { ttl: 60000 });
    if (pr.ok) return { range, source: 'pool', pool: poolAddr, candles: parseOhlcv(pr.data).map(c => [c.t, c.o, c.h, c.l, c.c, c.v]) };
    if (pr.error.code === 'rate_limited') throw new UpstreamError(429, 'rate_limited', pr.error.message, { retryAfter: pr.error.retryAfter });
    // otherwise fall through to the token-level series
  }
  const tok = await cgTry(`${N}/tokens/${m}/ohlcv/${r.tf}?${q}`, { ttl: 60000 });
  let candles = tok.ok ? parseOhlcv(tok.data) : [];
  let source = 'token';
  let pool = null;
  if (!candles.length) {
    if (!tok.ok && tok.error.code === 'rate_limited') throw new UpstreamError(429, 'rate_limited', tok.error.message, { retryAfter: tok.error.retryAfter });
    // Fallback: the token's top pool, priced in the token we asked about.
    const td = await cgTry(`${N}/tokens/${m}?include=top_pools`, { ttl: 30000 });
    const top = td.ok ? td.data?.data?.relationships?.top_pools?.data?.[0]?.id : null;
    const addr = top ? top.slice(top.indexOf('_') + 1) : null;
    if (addr) {
      const pr = await cgTry(`${N}/pools/${encodeURIComponent(addr)}/ohlcv/${r.tf}?${q}&token=${m}`, { ttl: 60000 });
      if (pr.ok) { candles = parseOhlcv(pr.data); source = 'pool'; pool = addr; }
    }
  }
  return { range, source, pool, candles: candles.map(c => [c.t, c.o, c.h, c.l, c.c, c.v]) };
}

// ---------------------------------------------------------------------------
export async function searchTokens(query) {
  const q = String(query || '').trim();
  if (q.length < 2) return { query: q, results: [] };
  const j = await cgGet(`/onchain/search/pools?query=${encodeURIComponent(q)}&network=${NETWORK}&include=base_token,quote_token&page=1`, { ttl: 60000 });
  const inc = includedMap(j?.included);
  const agg = new Map();
  const ql = q.toLowerCase();
  for (const p of j?.data || []) {
    const rel = p.relationships || {};
    const a = p.attributes || {};
    for (const role of ['base_token', 'quote_token']) {
      const id = rel[role]?.data?.id;
      const tok = inc.get(id)?.attributes;
      if (!tok || !tok.address) continue;
      if (MAJOR_ASSETS[tok.address] && !matches(tok, ql)) continue; // skip SOL/USDC side unless searched for
      if (!matches(tok, ql) && role === 'quote_token') continue;
      const cur = agg.get(tok.address) || { address: tok.address, name: tok.name, symbol: tok.symbol, image: validImage(tok.image_url), reserveUsd: 0, volume24: 0, pools: 0, exact: false, listed: !!tok.coingecko_coin_id };
      cur.reserveUsd += num(a.reserve_in_usd) || 0;
      cur.volume24 += num(a.volume_usd?.h24) || 0;
      cur.pools += 1;
      cur.exact = cur.exact || (tok.symbol || '').toLowerCase() === ql || (tok.name || '').toLowerCase() === ql || tok.address === q;
      agg.set(tok.address, cur);
    }
  }
  const results = [...agg.values()]
    .filter(r => matches(r, ql))
    .map(r => ({ ...r, score: (r.exact ? 2 : 0) + (r.listed ? 3 : 0) + 2 * Math.log10(r.volume24 + 1) + Math.log10(r.reserveUsd + 1) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map(({ score, ...r }) => r);
  return { query: q, results };
}
function matches(tok, ql) {
  return (tok.symbol || '').toLowerCase().includes(ql) || (tok.name || '').toLowerCase().includes(ql) || tok.address === ql || (tok.address || '').toLowerCase() === ql;
}

// ---------------------------------------------------------------------------
export async function walletExit(wallet) {
  if (!isSolanaAddress(wallet)) throw new UpstreamError(400, 'invalid_address', 'That is not a valid Solana wallet address.');
  const j = await cgGet(`/onchain/wallets/${encodeURIComponent(wallet)}/balances?networks=${NETWORK}&value_usd_min=1`, { ttl: 30000 });
  const a = j?.data?.attributes || {};
  const holdings = (Array.isArray(a.balances) ? a.balances : [])
    .filter(b => b.network === NETWORK)
    .map(b => {
      const value = num(b.value_usd);
      const tokenSide = num(b.total_reserve_in_usd);
      // total_reserve_in_usd is the token's own side of all its pools. In a balanced pool the
      // exit side holds the same value, so we use it as a quick exit-liquidity estimate.
      const impact = b.token_type === 'native' ? null : impactFor(value, tokenSide);
      return {
        address: b.token_type === 'native' ? 'So11111111111111111111111111111111111111112' : b.address,
        native: b.token_type === 'native',
        name: b.name || null, symbol: b.symbol || null,
        valueUsd: value, priceUsd: num(b.price_usd), change24: num(b.h24_price_change_percentage) !== null ? num(b.h24_price_change_percentage) / 100 : null,
        tokenLiquidityUsd: tokenSide,
        impact, lossUsd: impact !== null && value !== null ? value * impact : null,
        isMajor: !!MAJOR_ASSETS[b.address] || b.token_type === 'native',
      };
    })
    .filter(h => h.valueUsd !== null && h.valueUsd >= 1)
    .sort((x, y) => (y.valueUsd || 0) - (x.valueUsd || 0))
    .slice(0, 50);
  return {
    wallet,
    totalValueUsd: num(a.total_value_usd),
    holdingsCount: num(a.total_holdings),
    holdings,
    generatedAt: new Date().toISOString(),
  };
}
