// Renders the shareable 1200x630 briefing card as PNG (satori -> SVG -> resvg).
import satori from 'satori';
import { Resvg } from '@resvg/resvg-js';
import { readFileSync } from 'node:fs';
import { usd, pct, price, sizeLabel, isNum, money } from '../public/js/format.js';

const font = (f) => readFileSync(new URL(`../assets/fonts/${f}`, import.meta.url));
let FONTS = null;
function fonts() {
  if (!FONTS) {
    FONTS = [
      { name: 'Inter', data: font('Inter-Regular.ttf'), weight: 400, style: 'normal' },
      { name: 'Inter', data: font('Inter-SemiBold.ttf'), weight: 600, style: 'normal' },
      { name: 'Inter', data: font('Inter-Bold.ttf'), weight: 700, style: 'normal' },
    ];
  }
  return FONTS;
}
let CG_LOGO = null;
function cgLogo() {
  if (!CG_LOGO) CG_LOGO = 'data:image/svg+xml;base64,' + readFileSync(new URL('../public/brand/coingecko-api-lockup.svg', import.meta.url)).toString('base64');
  return CG_LOGO;
}

const C = { bg: '#0B0F14', panel: '#121821', line: '#1F2833', text: '#E8EDF2', mute: '#8A97A6', green: '#3FD49B', amber: '#F2B84B', red: '#F2766B', blue: '#7AA7FF' };
const DEPTH_COLOR = { deep: C.green, moderate: C.blue, thin: C.amber, 'very-thin': C.red, none: C.mute };

function h(type, style, children) { return { type, props: { style: { display: 'flex', ...style }, children } }; }
function img(src, style) { return { type: 'img', props: { src, style } }; }

async function fetchImageDataUri(url) {
  if (!url) return null;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2500);
    const r = await fetch(url, { signal: ctrl.signal });
    clearTimeout(t);
    if (!r.ok) return null;
    const type = (r.headers.get('content-type') || '').split(';')[0];
    if (!['image/png', 'image/jpeg', 'image/jpg'].includes(type)) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 600000) return null;
    return `data:${type};base64,${buf.toString('base64')}`;
  } catch { return null; }
}

function impactColor(x) {
  if (!isNum(x)) return C.mute;
  if (x < 0.01) return C.green; if (x < 0.03) return C.blue; if (x < 0.10) return C.amber; return C.red;
}

function factBoxes(b) {
  const lp = b.token.launchpad;
  const out = [];
  if (lp && isNum(lp.graduationPct)) out.push(['Curve progress', `${lp.graduationPct.toFixed(1)}%`]);
  out.push([isNum(b.market.marketCapUsd) ? 'Market cap' : 'FDV', usd(isNum(b.market.marketCapUsd) ? b.market.marketCapUsd : b.market.fdvUsd)]);
  out.push(['24h volume', usd(b.market.volume24Usd)]);
  if (out.length < 3) out.push(['Pools found', String(b.market.poolCount)]);
  return out.slice(0, 3);
}

export async function renderCard(b) {
  const sym = b.token.symbol || 'TOKEN';
  const icon = await fetchImageDataUri(b.token.image);
  const ex = b.exit;
  const r10 = ex.rows.find(r => r.size === 10000);
  const depthKey = ex.onlyCurve ? 'none' : ex.depth.key;
  let headline, sub;
  if (ex.onlyCurve) { headline = 'Still on a launchpad bonding curve'; sub = 'Price comes from the curve, not a pool. Impact not estimated.'; }
  else if (!ex.exitPoolCount) { headline = 'No SOL or stablecoin exit liquidity found'; sub = `${ex.poolsConsidered} pool(s) checked`; }
  else { headline = `Selling $10k ≈ ${pct(r10.routedImpact, { sign: false })} price impact`; sub = `Best exit: ${ex.bestPool.name} on ${ex.bestPool.dexName}`; }
  const chg = b.market.priceChange24;
  const when = new Date(b.generatedAt).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';

  const sizeBox = (r) => h('div', { flexDirection: 'column', flex: 1, background: C.panel, border: `1px solid ${C.line}`, borderRadius: 18, padding: '18px 22px' }, [
    h('div', { fontSize: 22, color: C.mute }, `Sell ${sizeLabel(r.size)}`),
    h('div', { fontSize: 40, fontWeight: 700, color: impactColor(r.routedImpact), marginTop: 6 }, isNum(r.routedImpact) ? pct(r.routedImpact, { sign: false }) : 'n/a'),
    h('div', { fontSize: 20, color: C.mute, marginTop: 4 }, isNum(r.routedLossUsd) ? `≈ ${money(r.routedLossUsd)} lost` : ' '),
  ]);

  const tree = h('div', { width: '100%', height: '100%', flexDirection: 'column', background: C.bg, color: C.text, fontFamily: 'Inter', padding: '44px 56px' }, [
    h('div', { alignItems: 'center', justifyContent: 'space-between' }, [
      h('div', { alignItems: 'center' }, [
        icon ? img(icon, { width: 64, height: 64, borderRadius: 32, marginRight: 18 }) : h('div', { width: 64, height: 64, borderRadius: 32, marginRight: 18, background: C.panel, border: `1px solid ${C.line}`, alignItems: 'center', justifyContent: 'center', fontSize: 26, fontWeight: 700, color: C.mute }, sym.slice(0, 2)),
        h('div', { flexDirection: 'column' }, [
          h('div', { fontSize: 40, fontWeight: 700 }, `$${sym}`),
          h('div', { fontSize: 22, color: C.mute }, (b.token.name || '').slice(0, 40)),
        ]),
      ]),
      h('div', { flexDirection: 'column', alignItems: 'flex-end' }, [
        h('div', { fontSize: 36, fontWeight: 700 }, price(b.market.priceUsd)),
        h('div', { fontSize: 22, color: isNum(chg) ? (chg >= 0 ? C.green : C.red) : C.mute }, isNum(chg) ? `${pct(chg)} 24h` : '24h change n/a'),
      ]),
    ]),
    h('div', { marginTop: 34, alignItems: 'center' }, [
      h('div', { fontSize: 20, fontWeight: 600, color: C.bg, background: DEPTH_COLOR[depthKey], borderRadius: 999, padding: '6px 16px', marginRight: 16 }, ex.onlyCurve ? 'Bonding curve' : `Exit depth: ${ex.depth.label}`),
      h('div', { fontSize: 22, color: C.mute }, 'EXIT CHECK'),
    ]),
    h('div', { fontSize: 50, fontWeight: 700, marginTop: 14, lineHeight: 1.1 }, headline),
    h('div', { fontSize: 24, color: C.mute, marginTop: 10 }, sub),
    ex.exitPoolCount && !ex.onlyCurve
      ? h('div', { marginTop: 26, gap: 18 }, ex.rows.map(sizeBox))
      : h('div', { marginTop: 26, gap: 18 }, factBoxes(b).map(([k, v]) => h('div', { flexDirection: 'column', flex: 1, background: C.panel, border: `1px solid ${C.line}`, borderRadius: 18, padding: '18px 22px' }, [
          h('div', { fontSize: 22, color: C.mute }, k),
          h('div', { fontSize: 36, fontWeight: 700, marginTop: 6 }, v),
        ]))),
    h('div', { marginTop: 'auto', alignItems: 'center', justifyContent: 'space-between', borderTop: `1px solid ${C.line}`, paddingTop: 18 }, [
      h('div', { alignItems: 'center' }, [
        h('div', { fontSize: 18, color: C.mute, marginRight: 12 }, 'On-chain data powered by'),
        img(cgLogo(), { height: 30 }),
      ]),
      h('div', { fontSize: 18, color: C.mute }, `Solana Token Briefing · ${when} · estimate, not a quote`),
    ]),
  ]);

  const svg = await satori(tree, { width: 1200, height: 630, fonts: fonts() });
  return new Resvg(svg, { fitTo: { mode: 'width', value: 1200 } }).render().asPng();
}
