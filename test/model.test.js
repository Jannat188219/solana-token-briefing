import { test } from 'node:test';
import assert from 'node:assert/strict';
import { impactFor, sizeForImpact, orientPool, computeExit, includedMap, changesFromHourly, holdersChange, summariseFlows, depthLabel, buildInsights, summariseLiquidityEvents } from '../lib/model.js';
import { isSolanaAddress } from '../lib/validate.js';
import { usd, price, pct, money } from '../public/js/format.js';

const MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const SOL = 'So11111111111111111111111111111111111111112';
const OTHER = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';

function pool({ addr, base, quote, baseLiq, quoteLiq, reserve, dex = 'meteora', buys = 10, sells = 5, bv = 1000, sv = 500, created = '2024-01-01T00:00:00Z', pc24 = '2.5' }) {
  return {
    id: 'solana_' + addr,
    attributes: {
      address: addr, name: 'X / Y', reserve_in_usd: String(reserve), base_token_liquidity_usd: baseLiq == null ? undefined : String(baseLiq), quote_token_liquidity_usd: quoteLiq == null ? undefined : String(quoteLiq),
      base_token_price_usd: '2', quote_token_price_usd: '100', pool_created_at: created,
      transactions: { h24: { buys, sells, buyers: 3, sellers: 2 } }, buy_volume_usd: { h24: String(bv) }, sell_volume_usd: { h24: String(sv) },
      volume_usd: { h24: String(bv + sv) }, price_change_percentage: { h24: pc24 },
    },
    relationships: { base_token: { data: { id: 'solana_' + base } }, quote_token: { data: { id: 'solana_' + quote } }, dex: { data: { id: dex } } },
  };
}

test('price impact formula is the constant-product shortfall', () => {
  assert.equal(impactFor(10000, 990000), 0.01);
  assert.equal(impactFor(0, 1000), null);
  assert.equal(impactFor(100, 0), null);
  assert.equal(impactFor(100, NaN), null);
  const s = sizeForImpact(0.01, 990000);
  assert.ok(Math.abs(s - 10000) < 1e-6);
  assert.ok(Math.abs(impactFor(s, 990000) - 0.01) < 1e-12);
});

test('orientPool flips buys/sells and sides when the token is the quote', () => {
  const inc = includedMap([]);
  const p = orientPool(pool({ addr: 'P1', base: OTHER, quote: MINT, baseLiq: 300, quoteLiq: 700, reserve: 1000, buys: 10, sells: 4, bv: 900, sv: 100 }), MINT, inc);
  assert.equal(p.side, 'quote');
  assert.equal(p.tokenLiqUsd, 700);
  assert.equal(p.counterLiqUsd, 300);
  assert.equal(p.buys24, 4);  // a base buy is a sell of our quote token
  assert.equal(p.sells24, 10);
  assert.equal(p.buyVol24, 100);
  assert.equal(p.priceChange, null); // CoinGecko price change is for the base token only
  assert.equal(p.counter.major, false);
});

test('orientPool assumes 50/50 only when composition is missing, and flags it', () => {
  const p = orientPool(pool({ addr: 'P2', base: MINT, quote: SOL, baseLiq: null, quoteLiq: null, reserve: 1000 }), MINT, includedMap([]));
  assert.equal(p.compositionKnown, false);
  assert.equal(p.counterLiqUsd, 500);
  assert.equal(p.counter.major, true);
  assert.equal(orientPool(pool({ addr: 'P3', base: OTHER, quote: SOL, baseLiq: 1, quoteLiq: 1, reserve: 2 }), MINT, includedMap([])), null);
});

test('computeExit routes across SOL/stable pools only and ignores bonding curves', () => {
  const inc = includedMap([]);
  const pools = [
    orientPool(pool({ addr: 'A', base: MINT, quote: SOL, baseLiq: 600000, quoteLiq: 600000, reserve: 1200000 }), MINT, inc),
    orientPool(pool({ addr: 'B', base: MINT, quote: SOL, baseLiq: 390000, quoteLiq: 390000, reserve: 780000 }), MINT, inc),
    orientPool(pool({ addr: 'C', base: MINT, quote: OTHER, baseLiq: 5e9, quoteLiq: 5e9, reserve: 1e10 }), MINT, inc), // non-major pair
    orientPool(pool({ addr: 'D', base: MINT, quote: SOL, baseLiq: 1, quoteLiq: 1e9, reserve: 1e9, dex: 'pump-fun' }), MINT, inc), // curve
  ];
  const ex = computeExit(pools);
  assert.equal(ex.exitPoolCount, 2);
  assert.equal(ex.exitLiquidityUsd, 990000);
  assert.equal(ex.rows.find(r => r.size === 10000).routedImpact, 0.01);
  assert.equal(ex.bestPool.address, 'A');
  assert.equal(ex.curvePoolCount, 1);
  assert.equal(ex.onlyCurve, false);
  assert.equal(ex.depth.key, 'moderate');
  // split is measured on the token's own side
  assert.ok(Math.abs(ex.majorShare - 990000 / (990000 + 5e9)) < 1e-12);
});

test('computeExit reports curve-only and empty states', () => {
  const inc = includedMap([]);
  const curve = computeExit([orientPool(pool({ addr: 'D', base: MINT, quote: SOL, baseLiq: 10, quoteLiq: 10, reserve: 20, dex: 'pump-fun' }), MINT, inc)]);
  assert.equal(curve.onlyCurve, true);
  assert.equal(curve.exitPoolCount, 0);
  const none = computeExit([]);
  assert.equal(none.exitPoolCount, 0);
  assert.equal(none.depth.key, 'none');
  assert.equal(none.rows[0].routedImpact, null);
});

test('depth labels', () => {
  assert.equal(depthLabel(0.005).key, 'deep');
  assert.equal(depthLabel(0.02).key, 'moderate');
  assert.equal(depthLabel(0.05).key, 'thin');
  assert.equal(depthLabel(0.5).key, 'very-thin');
  assert.equal(depthLabel(null).key, 'none');
});

test('24h changes from hourly candles', () => {
  const now = Date.UTC(2026, 11, 9, 12, 30) ;
  const hour = Math.floor(now / 1000 / 3600) * 3600;
  const candles = [];
  for (let i = 49; i >= 0; i--) candles.push({ t: hour - i * 3600, o: 1, h: 1.1, l: 0.9, c: i >= 24 ? 1 : 2, v: i >= 24 ? 10 : 30 });
  const r = changesFromHourly(candles, now, 1000);
  assert.equal(r.priceChange24, 1); // 1 -> 2
  assert.equal(r.vol24, 24 * 30);
  assert.equal(r.volPrev24, 24 * 10);
  assert.equal(r.volChange, 2);
  const young = changesFromHourly(candles.slice(-10), now, 10);
  assert.equal(young.volChange, null);
  assert.match(young.volNote, /48 hours/);
});

test('holder change uses a point about 24h earlier', () => {
  const t0 = Date.UTC(2026, 11, 8, 0, 0);
  const list = [];
  for (let i = 0; i <= 48; i++) list.push([new Date(t0 + i * 3600e3).toISOString(), 1000 + i]);
  const h = holdersChange({ data: { attributes: { token_holders_list: list } } });
  assert.equal(h.latest, 1048);
  assert.equal(h.change24, 23); // nearest point at or before latest-23h
});

test('flows sum oriented pools and liquidity events respect the 24h window', () => {
  const f = summariseFlows([{ buys24: 2, sells24: 3, buyVol24: 10, sellVol24: 20 }, { buys24: 1, sells24: 1, buyVol24: 5, sellVol24: 5 }]);
  assert.deepEqual([f.buys, f.sells, f.buyVolUsd, f.sellVolUsd, f.netBuyUsd], [3, 4, 15, 25, -10]);
  const now = Date.UTC(2026, 11, 9);
  const le = summariseLiquidityEvents([{ pool: {}, complete: true, events: [
    { kind: 'add', volume_in_usd: '100', block_timestamp: new Date(now - 3600e3).toISOString() },
    { kind: 'remove', volume_in_usd: '40', block_timestamp: new Date(now - 7200e3).toISOString() },
    { kind: 'remove', volume_in_usd: '999', block_timestamp: new Date(now - 30 * 3600e3).toISOString() },
  ] }], now);
  assert.deepEqual([le.addsUsd, le.removesUsd, le.netUsd, le.events], [100, 40, 60, 2]);
});

test('insights never contain buy/sell advice or predictions', () => {
  const b = {
    token: { symbol: 'TEST', isMajorAsset: false, launchpad: null },
    market: { marketCapUsd: 1e8, fdvUsd: 2e8 },
    exit: computeExit([orientPool(pool({ addr: 'A', base: MINT, quote: SOL, baseLiq: 1e5, quoteLiq: 1e5, reserve: 2e5 }), MINT, includedMap([]))]),
    changes: { flows: { buyVolUsd: 1000, sellVolUsd: 5000 }, volChange: 0.5, vol24: 3, volPrev24: 2, liquidityEvents: { available: false }, newPools: { count: 2 }, whales: null, mainPool: { name: 'TEST / SOL', dexName: 'Orca' } },
    holders: { change24: 5, change24Pct: 0.01, latest: 505 },
    safety: { mintAuthority: 'yes', freezeAuthority: 'no', top10Pct: 0.8 },
  };
  const lines = buildInsights(b).map(i => i.text).join('\n');
  assert.ok(lines.length > 100);
  assert.doesNotMatch(lines, /\b(should|recommend|will (rise|fall|pump|go up|go down)|buy now|sell now|bullish|bearish|target|moon)\b/i);
});

test('address validation', () => {
  assert.equal(isSolanaAddress(MINT), true);
  assert.equal(isSolanaAddress(SOL), true);
  assert.equal(isSolanaAddress('0xdac17f958d2ee523a2206206994597c13d831ec7'), false);
  assert.equal(isSolanaAddress('JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvC'), false); // 31 bytes
  assert.equal(isSolanaAddress('O0Il' + 'a'.repeat(36)), false);
  assert.equal(isSolanaAddress(''), false);
  assert.equal(isSolanaAddress(null), false);
});

test('formatting', () => {
  assert.equal(usd(1395466), '$1.4M');
  assert.equal(usd(null), 'n/a');
  assert.equal(price(0.000000012345), '$0.0₇1235');
  assert.equal(pct(-0.0208), '-2.08%');
  assert.equal(money(0.004), '<$0.01');
  assert.equal(money(78.2), '$78.20');
});

test('main pool ignores mispriced pair reserves and falls back to volume when everything is tiny', async () => {
  const { pickMainPool, verifiedLiqUsd } = await import('../lib/model.js');
  const inc = includedMap([]);
  const junk = orientPool(pool({ addr: 'J', base: OTHER, quote: MINT, baseLiq: 2e9, quoteLiq: 1e5, reserve: 2e9 }), MINT, inc);
  const real = orientPool(pool({ addr: 'R', base: MINT, quote: SOL, baseLiq: 3e6, quoteLiq: 3e6, reserve: 6e6 }), MINT, inc);
  assert.equal(verifiedLiqUsd(junk), 1e5);
  assert.equal(pickMainPool([junk, real]).address, 'R');
  const a = orientPool(pool({ addr: 'A', base: MINT, quote: SOL, baseLiq: 5, quoteLiq: 5, reserve: 10, bv: 1, sv: 1 }), MINT, inc);
  const b = orientPool(pool({ addr: 'B', base: MINT, quote: SOL, baseLiq: 1, quoteLiq: 1, reserve: 2, bv: 9000, sv: 9000 }), MINT, inc);
  assert.equal(pickMainPool([a, b]).address, 'B');
});
