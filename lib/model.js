// Pure functions that turn CoinGecko onchain responses into a briefing.
// Nothing here makes network calls, so it is fully unit-testable.
import { usd, pct, price, count, sizeLabel, isNum, money } from '../public/js/format.js';
import { impactFor, sizeForImpact } from '../public/js/exitmath.js';

export const NETWORK = 'solana';
export const EXIT_SIZES = [1000, 10000, 50000];
export const UTM = 'utm_source=solana-token-briefing&utm_medium=referral';

// Counter-assets that count as "real exit liquidity": selling into these pools
// gives you SOL, a SOL liquid-staking token, or a USD stablecoin.
export const MAJOR_ASSETS = {
  So11111111111111111111111111111111111111112: { symbol: 'SOL', kind: 'sol' },
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { symbol: 'USDC', kind: 'stable' },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: { symbol: 'USDT', kind: 'stable' },
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo': { symbol: 'PYUSD', kind: 'stable' },
  USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB: { symbol: 'USD1', kind: 'stable' },
  USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA: { symbol: 'USDS', kind: 'stable' },
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: { symbol: 'JitoSOL', kind: 'lst' },
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: { symbol: 'mSOL', kind: 'lst' },
  bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1: { symbol: 'bSOL', kind: 'lst' },
  jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v: { symbol: 'JupSOL', kind: 'lst' },
  '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm': { symbol: 'INF', kind: 'lst' },
};

// Launchpad bonding curves: price comes from a curve with virtual reserves, so a
// constant-product estimate on the real reserves would be wrong. We exclude them.
export const LAUNCHPAD_CURVES = new Set(['pump-fun', 'meteora-dbc', 'raydium-launchlab', 'boop-fun', 'moonshot', 'moonit',
  'letsbonk-fun', 'virtuals-solana', 'token-mill', 'daos-fun', 'wavebreak', 'printr-v2', 'memefun', 'easya-kickstart',
  'stonkfun', 'clanker-solana', 'zora']);

// DEXes for which CoinGecko exposes liquidity add/remove events (per API docs).
export const LIQ_EVENT_DEXES = new Set(['pumpswap', 'meteora-damm-v2']);

export function num(x) {
  if (x === null || x === undefined || x === '') return null;
  const n = typeof x === 'number' ? x : Number(x);
  return Number.isFinite(n) ? n : null;
}

export function idToAddress(id) {
  if (typeof id !== 'string') return null;
  const i = id.indexOf('_');
  return i >= 0 ? id.slice(i + 1) : id;
}

export function includedMap(included) {
  const m = new Map();
  for (const it of Array.isArray(included) ? included : []) {
    if (it && it.id) m.set(it.id, it);
  }
  return m;
}

export function geckoPoolUrl(addr) {
  return `https://www.geckoterminal.com/solana/pools/${addr}?${UTM}`;
}

/** Normalise one pool so every figure is expressed from the point of view of `mint`. */
export function orientPool(pool, mint, inc, nowMs = Date.now()) {
  const a = pool?.attributes || {};
  const rel = pool?.relationships || {};
  const baseAddr = idToAddress(rel.base_token?.data?.id);
  const quoteAddr = idToAddress(rel.quote_token?.data?.id);
  let side;
  if (baseAddr === mint) side = 'base';
  else if (quoteAddr === mint) side = 'quote';
  else return null;
  const isBase = side === 'base';
  const counterAddr = isBase ? quoteAddr : baseAddr;
  const counterTok = inc?.get(rel[isBase ? 'quote_token' : 'base_token']?.data?.id)?.attributes;
  const dexId = rel.dex?.data?.id || null;
  const dexName = inc?.get(rel.dex?.data?.id)?.attributes?.name || dexId;
  const major = MAJOR_ASSETS[counterAddr] || null;

  const reserve = num(a.reserve_in_usd);
  const baseLiq = num(a.base_token_liquidity_usd);
  const quoteLiq = num(a.quote_token_liquidity_usd);
  const compositionKnown = baseLiq !== null && quoteLiq !== null;
  let tokenLiq = compositionKnown ? (isBase ? baseLiq : quoteLiq) : null;
  let counterLiq = compositionKnown ? (isBase ? quoteLiq : baseLiq) : null;
  if (!compositionKnown && reserve !== null) {
    // Without composition, assume a balanced 50/50 pool (flagged as estimated).
    tokenLiq = reserve / 2; counterLiq = reserve / 2;
  }

  const tx = a.transactions?.h24 || {};
  const buys = num(tx.buys), sells = num(tx.sells);
  const buyers = num(tx.buyers), sellers = num(tx.sellers);
  const bv = num(a.buy_volume_usd?.h24), sv = num(a.sell_volume_usd?.h24);
  const created = a.pool_created_at ? Date.parse(a.pool_created_at) : NaN;
  const pc = a.price_change_percentage || {};
  // CoinGecko's buy/sell and price-change figures are relative to the BASE token.
  return {
    address: a.address || idToAddress(pool?.id),
    name: a.pool_name || a.name || '',
    dexId, dexName,
    side,
    counter: {
      address: counterAddr,
      symbol: counterTok?.symbol || major?.symbol || '?',
      name: counterTok?.name || null,
      major: !!major,
      kind: major?.kind || 'other',
    },
    priceUsd: num(isBase ? a.base_token_price_usd : a.quote_token_price_usd),
    priceChange: isBase ? { h1: pctNum(pc.h1), h6: pctNum(pc.h6), h24: pctNum(pc.h24) } : null,
    volume24: num(a.volume_usd?.h24),
    reserveUsd: reserve,
    tokenLiqUsd: tokenLiq,
    counterLiqUsd: counterLiq,
    compositionKnown,
    buys24: isBase ? buys : sells,
    sells24: isBase ? sells : buys,
    buyers24: isBase ? buyers : sellers,
    sellers24: isBase ? sellers : buyers,
    buyVol24: isBase ? bv : sv,
    sellVol24: isBase ? sv : bv,
    lockedLiquidityPct: num(a.locked_liquidity_percentage),
    isCurve: LAUNCHPAD_CURVES.has(dexId),
    feePct: num(a.pool_fee_percentage),
    createdAt: Number.isFinite(created) ? new Date(created).toISOString() : null,
    ageHours: Number.isFinite(created) ? Math.max(0, (nowMs - created) / 3.6e6) : null,
    url: a.address ? geckoPoolUrl(a.address) : null,
  };
}

function pctNum(x) { const n = num(x); return n === null ? null : n / 100; }

export { impactFor, sizeForImpact };

export function depthLabel(impact10k) {
  if (!isNum(impact10k)) return { key: 'none', label: 'No exit liquidity found' };
  if (impact10k < 0.01) return { key: 'deep', label: 'Deep' };
  if (impact10k < 0.03) return { key: 'moderate', label: 'Moderate' };
  if (impact10k < 0.10) return { key: 'thin', label: 'Thin' };
  return { key: 'very-thin', label: 'Very thin' };
}

export function computeExit(pools, sizes = EXIT_SIZES) {
  const curvePools = pools.filter(p => p.isCurve);
  const withLiq = pools.filter(p => !p.isCurve && isNum(p.counterLiqUsd) && p.counterLiqUsd > 0);
  const exitPools = withLiq.filter(p => p.counter.major);
  const otherPools = withLiq.filter(p => !p.counter.major);
  const sum = arr => arr.reduce((s, p) => s + p.counterLiqUsd, 0);
  const sumTok = arr => arr.reduce((s, p) => s + (isNum(p.tokenLiqUsd) ? p.tokenLiqUsd : 0), 0);
  const totalExit = sum(exitPools);
  const totalAll = sum(withLiq);
  // Split measured on this token's own side, so a mispriced pair token cannot distort it.
  const tokInMajor = sumTok(exitPools), tokInOther = sumTok(otherPools);
  const sorted = [...exitPools].sort((a, b) => b.counterLiqUsd - a.counterLiqUsd);
  const best = sorted[0] || null;
  const rows = sizes.map(size => {
    const routed = impactFor(size, totalExit);
    const single = best ? impactFor(size, best.counterLiqUsd) : null;
    return {
      size,
      routedImpact: routed,
      routedLossUsd: isNum(routed) ? size * routed : null,
      routedReceiveUsd: isNum(routed) ? size * (1 - routed) : null,
      bestImpact: single,
      bestLossUsd: isNum(single) ? size * single : null,
    };
  });
  const r10k = impactFor(10000, totalExit);
  return {
    sizes,
    rows,
    poolsConsidered: withLiq.length,
    exitPoolCount: exitPools.length,
    exitLiquidityUsd: exitPools.length ? totalExit : 0,
    allCounterLiquidityUsd: totalAll,
    majorShare: tokInMajor + tokInOther > 0 ? tokInMajor / (tokInMajor + tokInOther) : null,
    otherPairedUsd: tokInOther,
    estimatedComposition: exitPools.some(p => !p.compositionKnown),
    bestPool: best ? slimPool(best) : null,
    bestPoolShare: best && totalExit > 0 ? best.counterLiqUsd / totalExit : null,
    runnerUp: sorted[1] ? slimPool(sorted[1]) : null,
    sizeAt1pct: sizeForImpact(0.01, totalExit),
    sizeAt5pct: sizeForImpact(0.05, totalExit),
    sizeAt1pctBest: best ? sizeForImpact(0.01, best.counterLiqUsd) : null,
    depth: depthLabel(r10k),
    impact10k: r10k,
    curvePoolCount: curvePools.length,
    onlyCurve: curvePools.length > 0 && withLiq.length === 0,
  };
}

/**
 * Liquidity we can price reliably: this token's own side, plus the other side only when it is
 * SOL, a stablecoin or a major LST. Some pools pair with mispriced tokens whose reported reserve
 * is in the billions; counting only these two sides keeps such pools from dominating.
 */
export function verifiedLiqUsd(p) {
  if (!p) return 0;
  const tok = isNum(p.tokenLiqUsd) && !p.isCurve ? p.tokenLiqUsd : 0;
  const cnt = p.counter?.major && isNum(p.counterLiqUsd) ? p.counterLiqUsd : 0;
  return tok + cnt;
}

/** The pool used for the price chart and 24h volume comparison: most verified liquidity, non-curve first. */
export function pickMainPool(pools) {
  const ranked = [...pools].filter(Boolean).sort((a, b) => (Number(!!a.isCurve) - Number(!!b.isCurve)) || (verifiedLiqUsd(b) - verifiedLiqUsd(a)));
  const best = ranked[0] || null;
  // With almost no liquidity anywhere, the pool people actually trade in is the better reference.
  if (best && verifiedLiqUsd(best) < 1000) {
    const byVol = ranked.filter(p => !p.isCurve).sort((a, b) => (b.volume24 || 0) - (a.volume24 || 0))[0];
    if (byVol) return byVol;
  }
  return best;
}

export function slimPool(p) {
  return {
    address: p.address, name: p.name, dexId: p.dexId, dexName: p.dexName,
    counterSymbol: p.counter.symbol, counterMajor: p.counter.major,
    counterLiqUsd: p.counterLiqUsd, tokenLiqUsd: p.tokenLiqUsd, reserveUsd: p.reserveUsd,
    volume24: p.volume24, compositionKnown: p.compositionKnown, url: p.url,
    impact10k: p.counter.major && !p.isCurve ? impactFor(10000, p.counterLiqUsd) : null, ageHours: p.ageHours,
    lockedLiquidityPct: p.lockedLiquidityPct, isCurve: !!p.isCurve,
    verifiedLiqUsd: verifiedLiqUsd(p),
  };
}

/** OHLCV list -> sorted ascending [{t,o,h,l,c,v}] */
export function parseOhlcv(json) {
  const list = json?.data?.attributes?.ohlcv_list;
  if (!Array.isArray(list)) return [];
  return list
    .map(r => ({ t: num(r[0]), o: num(r[1]), h: num(r[2]), l: num(r[3]), c: num(r[4]), v: num(r[5]) }))
    .filter(r => r.t !== null)
    .sort((a, b) => a.t - b.t);
}

/** 24h price change and 24h-vs-previous-24h volume from hourly candles (empty intervals included). */
export function changesFromHourly(candles, nowMs = Date.now(), tokenAgeHours = null) {
  const out = { priceChange24: null, priceFrom: null, priceTo: null, high24: null, low24: null, vol24: null, volPrev24: null, volChange: null, volNote: null };
  const priced = candles.filter(c => isNum(c.c) && c.c > 0);
  if (!priced.length) return out;
  const last = priced[priced.length - 1];
  const target = last.t - 24 * 3600;
  let ref = null;
  for (const c of priced) { if (c.t <= target) ref = c; else break; }
  if (ref && ref.t >= target - 2 * 3600) {
    out.priceFrom = ref.c; out.priceTo = last.c;
    out.priceChange24 = last.c / ref.c - 1;
  }
  const day = priced.filter(c => c.t > last.t - 24 * 3600);
  if (day.length >= 2) {
    out.high24 = Math.max(...day.map(c => isNum(c.h) ? c.h : c.c));
    out.low24 = Math.min(...day.map(c => isNum(c.l) && c.l > 0 ? c.l : c.c));
  }
  const nowSec = Math.floor(nowMs / 1000);
  const curHour = nowSec - (nowSec % 3600);
  const inWin = (c, lo, hi) => c.t > lo && c.t <= hi;
  const cur = candles.filter(c => inWin(c, curHour - 24 * 3600, curHour));
  const prev = candles.filter(c => inWin(c, curHour - 48 * 3600, curHour - 24 * 3600));
  const s = arr => arr.reduce((t, c) => t + (isNum(c.v) ? c.v : 0), 0);
  const covered = candles.length && candles[0].t <= curHour - 47 * 3600;
  if (isNum(tokenAgeHours) && tokenAgeHours < 48) {
    out.volNote = 'Less than 48 hours of trading history, so there is no previous day to compare.';
  } else if (!covered) {
    out.volNote = 'Not enough hourly history returned to compare with the previous day.';
  } else {
    out.vol24 = s(cur); out.volPrev24 = s(prev);
    out.volChange = out.volPrev24 > 0 ? out.vol24 / out.volPrev24 - 1 : null;
  }
  return out;
}

export function holdersChange(json) {
  const list = json?.data?.attributes?.token_holders_list;
  if (!Array.isArray(list) || !list.length) return null;
  const pts = list.map(([t, v]) => ({ t: Date.parse(t), v: num(v) })).filter(p => Number.isFinite(p.t) && p.v !== null).sort((a, b) => a.t - b.t);
  if (!pts.length) return null;
  const last = pts[pts.length - 1];
  let ref = null;
  for (const p of pts) { if (p.t <= last.t - 23 * 3600e3) ref = p; else break; }
  const res = { latest: last.v, latestAt: new Date(last.t).toISOString(), series: downsample(pts, 60).map(p => [p.t, p.v]) };
  if (ref && ref.t >= last.t - 27 * 3600e3) { res.change24 = last.v - ref.v; res.change24Pct = ref.v > 0 ? (last.v - ref.v) / ref.v : null; }
  return res;
}

function downsample(arr, n) {
  if (arr.length <= n) return arr;
  const step = (arr.length - 1) / (n - 1);
  return Array.from({ length: n }, (_, i) => arr[Math.round(i * step)]);
}

export function summariseFlows(pools) {
  const t = { buys: 0, sells: 0, buyVol: 0, sellVol: 0, buyers: 0, sellers: 0, haveCounts: false, haveVol: false };
  for (const p of pools) {
    if (isNum(p.buys24) && isNum(p.sells24)) { t.buys += p.buys24; t.sells += p.sells24; t.haveCounts = true; }
    if (isNum(p.buyVol24) && isNum(p.sellVol24)) { t.buyVol += p.buyVol24; t.sellVol += p.sellVol24; t.haveVol = true; }
    if (isNum(p.buyers24)) t.buyers += p.buyers24;
    if (isNum(p.sellers24)) t.sellers += p.sellers24;
  }
  return {
    buys: t.haveCounts ? t.buys : null, sells: t.haveCounts ? t.sells : null,
    buyVolUsd: t.haveVol ? t.buyVol : null, sellVolUsd: t.haveVol ? t.sellVol : null,
    netBuyUsd: t.haveVol ? t.buyVol - t.sellVol : null,
    // buyers/sellers are per pool, so a wallet active in two pools is counted twice
    buyersSumAcrossPools: t.buyers || null, sellersSumAcrossPools: t.sellers || null,
  };
}

export function summariseLiquidityEvents(results, nowMs = Date.now()) {
  // results: [{ pool, events:[...attributes], complete:boolean }]
  const since = nowMs - 24 * 3600e3;
  let adds = 0, removes = 0, n = 0, complete = true;
  for (const r of results) {
    if (!r.complete) complete = false;
    for (const e of r.events) {
      const t = Date.parse(e.block_timestamp);
      if (!Number.isFinite(t) || t < since) continue;
      const v = num(e.volume_in_usd);
      if (v === null) continue;
      n++;
      if (e.kind === 'add') adds += v; else if (e.kind === 'remove') removes += v;
    }
  }
  return { addsUsd: adds, removesUsd: removes, netUsd: adds - removes, events: n, complete, pools: results.map(r => r.pool) };
}

export function summariseWhales(json, mint, threshold) {
  const list = Array.isArray(json?.data) ? json.data : null;
  if (!list) return null;
  let buys = 0, sells = 0, buyUsd = 0, sellUsd = 0, largestSell = null, largestBuy = null;
  for (const it of list) {
    const a = it.attributes || {};
    if (a.is_anomalous) continue;
    const v = num(a.volume_in_usd); if (v === null) continue;
    // kind is relative to the queried token for token-level trades; double-check by direction
    let kind = a.kind;
    if (a.to_token_address === mint) kind = 'buy';
    else if (a.from_token_address === mint) kind = 'sell';
    if (kind === 'buy') { buys++; buyUsd += v; if (!largestBuy || v > largestBuy.usd) largestBuy = { usd: v, at: a.block_timestamp, tx: a.tx_hash }; }
    else if (kind === 'sell') { sells++; sellUsd += v; if (!largestSell || v > largestSell.usd) largestSell = { usd: v, at: a.block_timestamp, tx: a.tx_hash }; }
  }
  return { threshold, buys, sells, buyUsd, sellUsd, largestBuy, largestSell, sample: list.length, capped: list.length >= 300 };
}

export function triState(v) {
  if (v === 'yes' || v === true) return 'yes';
  if (v === 'no' || v === false) return 'no';
  return 'unknown';
}

/** Plain-language insight lines, computed only from fields that exist. */
export function buildInsights(b) {
  const out = [];
  const sym = b.token.symbol || 'this token';
  const ex = b.exit;
  const isMajor = !!b.token.isMajorAsset;
  if (ex.onlyCurve) {
    const lp = b.token.launchpad;
    out.push({ tone: 'caution', topic: 'exit', text: `${sym} still trades only on a launchpad bonding curve${lp && isNum(lp.graduationPct) ? ` (${lp.graduationPct.toFixed(1)}% of the way to graduation)` : ''}. Its price comes from the curve formula, not a liquidity pool, so we don't estimate price impact.` });
  } else if (ex.exitPoolCount === 0) {
    out.push({ tone: 'caution', topic: 'exit', text: ex.poolsConsidered
      ? `None of the ${ex.poolsConsidered} pools we checked pairs ${sym} with SOL or a stablecoin, so selling means receiving another small token.`
      : `We found no pool with liquidity for ${sym}, so there is nothing on-chain to sell into right now.` });
  } else {
    const r = ex.rows.find(x => x.size === 10000);
    if (r && isNum(r.routedImpact)) {
      out.push({ tone: r.routedImpact >= 0.03 ? 'caution' : 'neutral', topic: 'exit',
        text: `Selling $10k of ${sym} at once would cost roughly ${pct(r.routedImpact, { sign: false })} in price impact (about ${money(r.routedLossUsd)}), if split across all SOL and stablecoin pools.` });
    }
    if (isNum(ex.sizeAt1pct)) {
      out.push({ tone: 'neutral', topic: 'exit', text: ex.sizeAt1pct < 1
        ? `Even a $1 sell would move the price by more than 1%.`
        : `About ${usd(ex.sizeAt1pct)} can be sold before the estimated price impact passes 1%.` });
    }
    if (isNum(ex.bestPoolShare) && ex.bestPoolShare >= 0.6 && ex.exitPoolCount > 1) {
      out.push({ tone: 'caution', topic: 'exit', text: `${pct(ex.bestPoolShare, { sign: false, digits: 0 })} of the exit liquidity sits in one pool (${ex.bestPool.name} on ${ex.bestPool.dexName}). If that pool is withdrawn, depth drops sharply.` });
    }
    if (!isMajor && isNum(ex.majorShare) && ex.majorShare < 0.7 && ex.otherPairedUsd > 0) {
      out.push({ tone: 'caution', topic: 'exit', text: `Only ${pct(ex.majorShare, { sign: false, digits: 0 })} of the ${sym} held in pools is paired with SOL or stablecoins. The other ${usd(ex.otherPairedUsd)} of ${sym} is paired with other tokens, which may be hard to sell themselves.` });
    }
  }
  const mc = isNum(b.market.marketCapUsd) ? b.market.marketCapUsd : b.market.fdvUsd;
  if (!isMajor && isNum(mc) && mc > 0 && ex.exitLiquidityUsd > 0) {
    const ratio = ex.exitLiquidityUsd / mc;
    if (ratio < 0.02) {
      out.push({ tone: 'info', topic: 'exit', text: `On-chain exit liquidity is ${usd(ex.exitLiquidityUsd)}, or ${pct(ratio, { sign: false })} of the ${isNum(b.market.marketCapUsd) ? 'market cap' : 'FDV'}. That covers DEX pools only, not centralized exchanges.` });
    }
  }
  const f = b.changes.flows;
  if (isNum(f.buyVolUsd) && isNum(f.sellVolUsd) && f.buyVolUsd + f.sellVolUsd >= 500) {
    const hi = Math.max(f.buyVolUsd, f.sellVolUsd), lo = Math.min(f.buyVolUsd, f.sellVolUsd);
    if (lo > 0 && hi / lo >= 1.25) {
      const sellHeavy = f.sellVolUsd > f.buyVolUsd;
      out.push({ tone: 'neutral', topic: 'flow', text: `In the last 24h, ${sellHeavy ? 'sell' : 'buy'} volume was ${(hi / lo).toFixed(1)}× ${sellHeavy ? 'buy' : 'sell'} volume (${usd(sellHeavy ? f.sellVolUsd : f.buyVolUsd)} vs ${usd(sellHeavy ? f.buyVolUsd : f.sellVolUsd)}).` });
    } else {
      out.push({ tone: 'neutral', topic: 'flow', text: `Buy and sell volume were roughly balanced in the last 24h (${usd(f.buyVolUsd)} bought vs ${usd(f.sellVolUsd)} sold).` });
    }
  }
  const ch = b.changes;
  if (isNum(ch.volChange)) {
    const where = ch.mainPool?.name ? ` in the most liquid pool (${ch.mainPool.name}${ch.mainPool.dexName ? ' on ' + ch.mainPool.dexName : ''})` : ' in the most liquid pool';
    const dir = ch.volChange >= 0 ? 'up' : 'down';
    out.push({ tone: 'neutral', topic: 'volume', text: `24h volume${where} is ${dir} ${pct(Math.abs(ch.volChange), { sign: false })} on the previous 24h (${usd(ch.vol24)} vs ${usd(ch.volPrev24)}).` });
  }
  const le = ch.liquidityEvents;
  if (!isMajor && le && le.available && le.events > 0) {
    const verb = le.netUsd >= 0 ? 'added' : 'removed';
    out.push({ tone: le.netUsd < 0 ? 'caution' : 'neutral', topic: 'liquidity', text: `Liquidity providers ${verb} a net ${usd(Math.abs(le.netUsd))} in the last 24h across ${le.pools.length} PumpSwap / Meteora DAMM v2 pool${le.pools.length === 1 ? '' : 's'} (${usd(le.addsUsd)} added, ${usd(le.removesUsd)} removed).` });
  }
  if (ch.newPools && ch.newPools.count > 0) {
    out.push({ tone: 'info', topic: 'pools', text: `${ch.newPools.count} new pool${ch.newPools.count === 1 ? ' was' : 's were'} created for ${sym} in the last 24h.` });
  }
  const h = b.holders;
  if (h && isNum(h.change24) && h.change24 !== 0) {
    out.push({ tone: 'neutral', topic: 'holders', text: `The holder count ${h.change24 > 0 ? 'rose' : 'fell'} by ${count(Math.abs(h.change24))} (${smallPct(Math.abs(h.change24Pct)).replace(/^\+/, '')}) in about 24 hours, to ${count(h.latest)}.` });
  }
  const s = b.safety;
  if (s.mintAuthority === 'yes') out.push({ tone: 'caution', topic: 'safety', text: 'Mint authority is still active, so new supply can be created.' });
  if (s.freezeAuthority === 'yes') out.push({ tone: 'caution', topic: 'safety', text: 'Freeze authority is still active, so token accounts can be frozen.' });
  if (isNum(s.top10Pct) && s.top10Pct >= 0.5) out.push({ tone: 'caution', topic: 'safety', text: `The top 10 holders own ${pct(s.top10Pct, { sign: false, digits: 1 })} of the supply. Some of these wallets may be pools, exchanges or treasuries.` });
  const w = ch.whales;
  if (w && (w.buys + w.sells) > 0) {
    out.push({ tone: 'neutral', topic: 'flow', text: `${w.buys + w.sells}${w.capped ? '+' : ''} trade${w.buys + w.sells === 1 ? '' : 's'} of ${sizeLabel(w.threshold)} or more in 24h: ${plural(w.buys, 'buy')} (${usd(w.buyUsd)}) and ${plural(w.sells, 'sell')} (${usd(w.sellUsd)}).` });
  }
  return out;
}

function plural(n, word) { return `${n} ${word}${n === 1 ? '' : 's'}`; }
export function smallPct(x) {
  if (!isNum(x)) return 'n/a';
  if (x !== 0 && Math.abs(x) < 0.0001) return (x > 0 ? '+' : '-') + '<0.01%';
  return pct(x);
}

export function shareText(b) {
  const sym = b.token.symbol ? '$' + b.token.symbol : b.token.name;
  const r = b.exit.rows.find(x => x.size === 10000);
  const parts = [`${sym} exit check`];
  if (r && isNum(r.routedImpact)) parts.push(`selling $10k ≈ ${pct(r.routedImpact, { sign: false })} price impact`);
  else parts.push('no SOL/stablecoin exit liquidity found');
  if (isNum(b.exit.exitLiquidityUsd) && b.exit.exitLiquidityUsd > 0) parts.push(`exit liquidity ${usd(b.exit.exitLiquidityUsd)}`);
  return parts.join(' · ') + '\nOn-chain data: @coingecko_api';
}

export { usd, pct, price, count };
