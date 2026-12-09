import { el, clear } from './dom.js';
import { usd, price, pct, count, compactCount, shortAddr, age, sizeLabel, money, isNum } from './format.js';
import { impactFor } from './exitmath.js';
import { isSolanaAddress } from './validate.js';
import { renderChart, sparkline } from './chart.js';

const view = document.getElementById('view');
const topSearch = document.getElementById('search-top');
// The compact top-bar search is narrow on phones, so use a short placeholder there.
{
  const input = topSearch.querySelector('input');
  const mq = window.matchMedia('(max-width: 720px)');
  const setPh = () => { input.placeholder = mq.matches ? 'Search' : 'Paste a mint address or search a token'; };
  setPh();
  mq.addEventListener('change', setPh);
}
const UTM = 'utm_source=solana-token-briefing&utm_medium=referral';
const CG_API_URL = `https://www.coingecko.com/en/api?${UTM}`;
const QUICK = [
  ['JUP', 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'],
  ['BONK', 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'],
  ['WIF', 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm'],
  ['JTO', 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL'],
  ['PYTH', 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3'],
  ['RAY', '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R'],
];
const DEPTH_COLORS = { deep: 'var(--green)', moderate: 'var(--blue)', thin: 'var(--amber)', 'very-thin': 'var(--red)', none: 'var(--mute)' };

let current = { token: null, controller: null, briefing: null, range: '24h' };

// ---------------------------------------------------------------- utilities
class ApiError extends Error {
  constructor(status, code, message, retryAfter) { super(message); this.status = status; this.code = code; this.retryAfter = retryAfter; }
}
async function api(path, signal) {
  let res;
  try { res = await fetch(path, { signal, headers: { accept: 'application/json' } }); }
  catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ApiError(0, 'offline', 'Could not reach the server. Check your connection and try again.');
  }
  let body = null;
  try { body = await res.json(); } catch { /* ignore */ }
  if (!res.ok) {
    const er = body?.error || {};
    throw new ApiError(res.status, er.code || 'error', er.message || `Request failed (${res.status}).`, er.retryAfter || Number(res.headers.get('retry-after')) || null);
  }
  return body;
}
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, 2200);
}
async function copy(text, label = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(label); }
  catch { toast('Copy failed. Select and copy manually.'); }
}
const tip = (text) => el('span.tip', { tabindex: 0, 'data-tip': text, 'aria-label': text }, 'i');
const cls = (x) => (isNum(x) ? (x > 0 ? 'up' : x < 0 ? 'down' : '') : '');
const impactColor = (x) => !isNum(x) ? 'var(--mute)' : x < 0.01 ? 'var(--green)' : x < 0.03 ? 'var(--blue)' : x < 0.10 ? 'var(--amber)' : 'var(--red)';
function avatar(src, label, size = 52) {
  const box = el('div.avatar', { style: { width: size + 'px', height: size + 'px' } }, (label || '?').slice(0, 2).toUpperCase());
  if (src) {
    const img = el('img', { src, alt: '', referrerpolicy: 'no-referrer' });
    img.addEventListener('load', () => { box.textContent = ''; box.appendChild(img); });
  }
  return box;
}
function cgAttribution(text = 'On-chain data powered by') {
  return el('div.cg-attr', el('span', text), el('a', { href: CG_API_URL, target: '_blank', rel: 'noopener', 'aria-label': 'CoinGecko API' }, el('img', { src: '/brand/coingecko-api-lockup.svg', alt: 'CoinGecko API' })));
}
function setTitle(t) { document.title = t ? `${t} · Solana Token Briefing` : 'Solana Token Briefing'; }

// ---------------------------------------------------------------- routing
function route() {
  const p = location.pathname;
  const qs = new URLSearchParams(location.search);
  const t = p.match(/^\/t\/([^/]+)\/?$/);
  if (t) return { name: 'token', address: decodeURIComponent(t[1]) };
  if (qs.get('token')) return { name: 'token', address: qs.get('token') };
  if (p === '/wallet' || qs.has('wallet')) return { name: 'wallet', address: qs.get('wallet') || qs.get('address') || '' };
  return { name: 'home' };
}
function navigate(url, { replace = false } = {}) {
  if (replace) history.replaceState({}, '', url); else history.pushState({}, '', url);
  render();
}
window.addEventListener('popstate', render);
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-nav]');
  if (a && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); navigate(a.getAttribute('href')); }
});
document.getElementById('wallet-btn').addEventListener('click', () => navigate('/wallet'));
const openToken = (addr) => navigate(`/t/${encodeURIComponent(addr)}`);

function render() {
  if (current.controller) current.controller.abort();
  current.controller = new AbortController();
  const r = route();
  window.scrollTo({ top: 0 });
  topSearch.hidden = r.name === 'home';
  if (r.name === 'token') return renderToken(r.address.trim(), current.controller.signal);
  if (r.name === 'wallet') return renderWallet(r.address.trim(), current.controller.signal);
  return renderHome();
}

// ---------------------------------------------------------------- search box
function attachSearch(form) {
  const input = form.querySelector('input');
  const box = form.querySelector('.suggest');
  let items = [], sel = -1, timer = null, ctrl = null, lastQ = '';
  const close = () => { box.hidden = true; sel = -1; };
  const paint = (state) => {
    clear(box);
    if (state === 'loading') box.appendChild(el('div.s-empty', 'Searching…'));
    else if (state === 'empty') box.appendChild(el('div.s-empty', `No Solana tokens found for “${lastQ}”. Try the mint address.`));
    else if (state === 'error') box.appendChild(el('div.s-empty', 'Search is unavailable right now. Paste the mint address instead.'));
    else items.forEach((it, i) => box.appendChild(el('button', {
      type: 'button', role: 'option', 'aria-selected': i === sel ? 'true' : 'false',
      onmousedown: (e) => { e.preventDefault(); choose(i); },
    }, avatar(it.image, it.symbol, 30), el('div', el('div.s-name', it.symbol || '?', ' ', el('span.s-sub', it.name || '')), el('div.s-sub', shortAddr(it.address, 5))),
      el('div.s-right', el('div', `Liq ${usd(it.reserveUsd)}`), el('div', `Vol ${usd(it.volume24)}`)))));
    box.hidden = false;
  };
  const choose = (i) => { const it = items[i]; if (!it) return; close(); input.value = ''; input.blur(); openToken(it.address); };
  input.addEventListener('input', () => {
    const q = input.value.trim();
    clearTimeout(timer);
    if (isSolanaAddress(q) || q.length < 2) { close(); return; }
    timer = setTimeout(async () => {
      if (ctrl) ctrl.abort();
      ctrl = new AbortController();
      lastQ = q; paint('loading');
      try {
        const r = await api(`/api/search?q=${encodeURIComponent(q)}`, ctrl.signal);
        if (input.value.trim() !== q) return;
        items = r.results || []; sel = items.length ? 0 : -1;
        paint(items.length ? 'list' : 'empty');
      } catch (e) { if (e.name !== 'AbortError') paint('error'); }
    }, 250);
  });
  input.addEventListener('keydown', (e) => {
    if (box.hidden || !items.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = (sel + 1) % items.length; paint('list'); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = (sel - 1 + items.length) % items.length; paint('list'); }
    else if (e.key === 'Escape') close();
  });
  input.addEventListener('blur', () => setTimeout(close, 120));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (!q) { input.focus(); return; }
    if (isSolanaAddress(q)) { close(); input.value = ''; openToken(q); return; }
    if (!box.hidden && items.length) { choose(Math.max(0, sel)); return; }
    if (q.length < 2) { toast('Type at least 2 characters, or paste a mint address.'); return; }
    if (/^0x[0-9a-f]{40}$/i.test(q)) { toast('That looks like an EVM address. This app covers Solana tokens only.'); return; }
    input.dispatchEvent(new Event('input'));
  });
}
attachSearch(topSearch);

// ---------------------------------------------------------------- home
function renderHome() {
  setTitle('');
  clear(view);
  const form = el('form.search.search-hero', { role: 'search', autocomplete: 'off' },
    el('div.search-row',
      el('div', { style: { position: 'relative', flex: '1' } },
        el('input', { type: 'search', name: 'q', placeholder: 'Mint address or token name', 'aria-label': 'Token mint address, name or symbol', spellcheck: 'false', autofocus: true }),
        el('div.suggest', { role: 'listbox', hidden: true })),
      el('button.btn.btn-primary', { type: 'submit' }, 'Get briefing')));
  // the suggest list must be a child of the element holding .search positioning
  const wrapper = form.querySelector('.search-row > div');
  wrapper.classList.add('search');
  attachSearchHero(form);
  view.appendChild(el('section.hero.fade-in',
    el('div.eyebrow', 'Solana · CoinGecko on-chain data'),
    el('h1', 'Can you ', el('em', 'exit'), '?'),
    el('p.lead', 'Paste any Solana token. See what is happening now, how much of the price you would lose selling $1k, $10k or $50k, which pool to exit through, and what changed in the last 24 hours. All in plain words.'),
    form,
    el('div.chips', QUICK.map(([s, a]) => el('button.chip', { type: 'button', onclick: () => openToken(a) }, el('span.ph', { style: { background: 'var(--panel2)', display: 'inline-block', border: '1px solid var(--line2)' } }), s))),
  ));
  view.appendChild(el('section.how',
    el('div.card', el('div.num', '1'), el('h3', 'What is happening now'), el('p', 'Price, 24h change, volume, market cap and the pools where the token trades, from CoinGecko on-chain data.')),
    el('div.card', el('div.num', '2'), el('h3', 'Can you exit?'), el('p', 'Estimated price impact for selling $1k, $10k and $50k, the best pool to exit through, and how much liquidity is paired with SOL or stablecoins.')),
    el('div.card', el('div.num', '3'), el('h3', 'What changed in 24h'), el('p', 'Price, volume against the day before, buys vs sells, liquidity added or removed, new pools and holder count.')),
  ));
  view.appendChild(el('div', { style: { 'text-align': 'center', 'margin-top': '22px' } }, el('a.btn', { href: '/wallet', 'data-nav': 'wallet' }, 'Or check the exit liquidity of every token in your wallet →')));
}
function attachSearchHero(form) {
  // reuse the same logic: attachSearch expects form > input + .suggest
  const inner = form.querySelector('.search');
  const proxy = { querySelector: (s) => inner.querySelector(s), addEventListener: (ev, fn) => form.addEventListener(ev, fn) };
  attachSearch(proxy);
}

// ---------------------------------------------------------------- states
function stateCard({ icon = '!', title, text, actions = [] }) {
  return el('div.card.state-card.fade-in', el('div.icon', icon), el('h2', title), el('p', text), el('div.actions', actions));
}
function errorView(err, { address, retry }) {
  clear(view);
  const back = el('a.btn', { href: '/', 'data-nav': 'home' }, 'Back to search');
  if (err.code === 'invalid_address' || err.code === 'missing_address') {
    view.appendChild(stateCard({ icon: '⌀', title: 'That is not a Solana address', text: 'A Solana mint address is 32–44 characters of base58 (no 0, O, I or l). You can also search by name or symbol.', actions: [back] }));
  } else if (err.code === 'not_found') {
    view.appendChild(stateCard({ icon: '?', title: 'No DEX data for this address', text: 'CoinGecko has no Solana pools for this address. It may be a wallet rather than a token mint, a token with no liquidity pool yet, or a token on another network.', actions: [
      el('a.btn.btn-primary', { href: `/wallet?wallet=${encodeURIComponent(address)}`, 'data-nav': 'wallet' }, 'Check it as a wallet'), back] }));
  } else if (err.status === 429) {
    const wait = Math.max(5, Math.min(120, Number(err.retryAfter) || 30));
    const btn = el('button.btn.btn-primary', { type: 'button', disabled: true }, `Retry in ${wait}s`);
    let left = wait;
    const timer = setInterval(() => {
      left--; if (left <= 0) { clearInterval(timer); btn.disabled = false; btn.textContent = 'Retry now'; } else btn.textContent = `Retry in ${left}s`;
    }, 1000);
    btn.addEventListener('click', () => { clearInterval(timer); retry(); });
    view.appendChild(stateCard({ icon: '⏳', title: 'Too many requests', text: err.code === 'rate_limited_local' ? 'You are going a bit fast. Please wait a moment, then retry.' : 'The CoinGecko API rate limit was reached. Data will be available again shortly.', actions: [btn, back] }));
  } else if (err.code === 'not_configured') {
    view.appendChild(stateCard({ icon: '⏳', title: 'Live data is temporarily unavailable', text: 'Please try again soon.', actions: [el('button.btn.btn-primary', { type: 'button', onclick: retry }, 'Try again'), back] }));
  } else {
    view.appendChild(stateCard({ icon: '!', title: 'Could not load this briefing', text: err.code === 'not_configured' ? 'Live data is temporarily unavailable. Please try again soon.' : (err.message || 'Something went wrong.'), actions: [el('button.btn.btn-primary', { type: 'button', onclick: retry }, 'Try again'), back] }));
  }
}
function skeletonToken() {
  clear(view);
  const sk = (h, w = '100%', extra = {}) => el('div.skel', { style: { height: h + 'px', width: w, ...extra } });
  view.appendChild(el('div', { 'aria-busy': 'true', 'aria-label': 'Loading briefing' },
    el('div.token-head', sk(52, '52px', { 'border-radius': '50%' }), el('div', { style: { flex: 1 } }, sk(24, '240px'), el('div', { style: { height: '8px' } }), sk(16, '320px'))),
    el('div.metrics', Array.from({ length: 5 }, () => el('div.metric', sk(12, '60%'), el('div', { style: { height: '8px' } }), sk(22, '80%')))),
    el('div.grid.g-main',
      el('div.card', sk(18, '40%'), el('div', { style: { height: '14px' } }), sk(30, '85%'), el('div', { style: { height: '18px' } }), sk(12), el('div', { style: { height: '12px' } }), sk(12), el('div', { style: { height: '12px' } }), sk(12), el('div', { style: { height: '18px' } }), sk(70)),
      el('div.card', sk(18, '50%'), ...Array.from({ length: 5 }, () => [el('div', { style: { height: '14px' } }), sk(14)]))),
    el('div', { style: { height: '16px' } }),
    el('div.grid.g-main', el('div.card', sk(280)), el('div.card', sk(280)))));
}

// ---------------------------------------------------------------- token view
async function renderToken(address, signal) {
  if (!isSolanaAddress(address)) { setTitle('Invalid address'); errorView({ code: 'invalid_address' }, { address }); return; }
  skeletonToken();
  setTitle('Loading…');
  const load = () => renderToken(address, (current.controller = new AbortController()).signal);
  let b;
  try { b = await api(`/api/briefing?address=${encodeURIComponent(address)}`, signal); }
  catch (e) { if (e.name === 'AbortError') return; setTitle('Error'); errorView(e, { address, retry: load }); return; }
  current.briefing = b;
  setTitle(b.token.symbol ? `$${b.token.symbol}` : b.token.name);
  clear(view);
  const root = el('div.fade-in');
  root.append(tokenHeader(b, load), metricStrip(b));
  root.append(el('div.grid.g-main', exitCard(b), insightsCard(b)));
  root.append(sectionTitle('What is happening now', 'Price from the most liquid pool, and the pools where it trades.'));
  const chartCard = chartPanel(b);
  root.append(el('div.grid.g-main', chartCard, poolsCard(b)));
  root.append(sectionTitle('What changed in the last 24 hours', 'Computed from live pool, trade and holder data.'));
  root.append(changesGrid(b));
  root.append(sectionTitle('Token facts', 'Contract permissions and holder concentration, as reported by CoinGecko.'));
  root.append(el('div.grid.g-2', safetyCard(b), b.coinInsights && b.coinInsights.length ? newsCard(b) : holdersCard(b)));
  if (b.unavailable && b.unavailable.length) {
    root.append(el('p.fine', { style: { 'margin-top': '18px' } }, 'Some data was not available for this token: ', b.unavailable.map(u => `${u.section.replace(/_/g, ' ')} (${u.message})`).join('; ') + '.'));
  }
  view.appendChild(root);
  loadChart(address, current.range, signal, b.changes.mainPool?.address);
}

function sectionTitle(t, p) { return el('div.section-title', el('h2', t), el('p.hide-sm', p)); }

function tokenHeader(b, reload) {
  const t = b.token;
  const links = [];
  if (t.links.coingecko) links.push(el('a', { href: t.links.coingecko, target: '_blank', rel: 'noopener' }, 'CoinGecko'));
  links.push(el('a', { href: t.links.solscan, target: '_blank', rel: 'noopener' }, 'Solscan'));
  if (t.links.twitter) links.push(el('a', { href: t.links.twitter, target: '_blank', rel: 'noopener nofollow' }, 'X'));
  if (t.links.website) links.push(el('a', { href: t.links.website, target: '_blank', rel: 'noopener nofollow' }, 'Website'));
  const updated = el('span', `Updated ${new Date(b.generatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`);
  return el('div.token-head',
    avatar(t.image, t.symbol),
    el('div.token-title',
      el('h1', t.name || 'Unknown token', t.symbol ? el('span.sym', t.symbol) : null),
      el('div.token-meta',
        el('button.addr', { type: 'button', title: 'Copy mint address', onclick: () => copy(t.address, 'Mint address copied') }, shortAddr(t.address, 6), el('span.muted', { style: { 'font-family': 'Inter, sans-serif' } }, ' · copy')),
        b.safety.gtVerified ? el('span.tag.ok', '✓ Verified') : null,
        t.launchpad && !t.launchpad.completed ? el('span.tag', 'On launchpad curve') : null,
        isNum(t.oldestPoolAgeHours) ? el('span', `Oldest pool checked: ${age(t.oldestPoolAgeHours)}`) : null,
        el('div.links', links))),
    el('div.token-actions',
      el('button.btn', { type: 'button', onclick: reload, title: 'Reload live data' }, '↻ ', updated),
      shareMenu(b)));
}

function shareMenu(b) {
  const url = `${location.origin}/t/${b.token.address}`;
  const cardUrl = `/api/card?address=${encodeURIComponent(b.token.address)}`;
  const pop = el('div.menu-pop', { hidden: true, role: 'menu' });
  let built = false;
  const build = () => {
    if (built) return; built = true;
    const intent = `https://x.com/intent/post?text=${encodeURIComponent(b.shareText)}&url=${encodeURIComponent(url)}`;
    pop.append(...[
      el('img.card-preview', { src: cardUrl, alt: 'Briefing card preview', loading: 'lazy' }),
      el('a', { href: intent, target: '_blank', rel: 'noopener', role: 'menuitem' }, '𝕏  Post on X'),
      el('a', { href: cardUrl + '&download=1', download: '', role: 'menuitem' }, '⤓  Download card (PNG)'),
      el('button', { type: 'button', role: 'menuitem', onclick: () => copy(url, 'Link copied') }, '🔗  Copy link'),
      navigator.share ? el('button', { type: 'button', role: 'menuitem', onclick: () => navigator.share({ title: document.title, text: b.shareText, url }).catch(() => {}) }, '↗  More options…') : null,
    ].filter(Boolean));
  };
  const btn = el('button.btn.btn-primary', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: (e) => {
    e.stopPropagation(); build(); pop.hidden = !pop.hidden; btn.setAttribute('aria-expanded', String(!pop.hidden));
  } }, 'Share briefing');
  document.addEventListener('click', (e) => { if (!pop.hidden && !pop.contains(e.target)) { pop.hidden = true; btn.setAttribute('aria-expanded', 'false'); } });
  return el('div.menu', btn, pop);
}

function metricStrip(b) {
  const m = b.market;
  const mcLabel = isNum(m.marketCapUsd) ? 'Market cap' : 'FDV';
  const mcVal = isNum(m.marketCapUsd) ? m.marketCapUsd : m.fdvUsd;
  return el('div.metrics',
    el('div.metric', el('div.k', 'Price', tip(m.priceChangeSource === 'top_pool' ? '24h change from the most liquid pool.' : 'Price from CoinGecko on-chain data. 24h change from hourly candles of the most liquid pool (by SOL / stablecoin-verified liquidity).')),
      el('div.v', price(m.priceUsd)), el('div.d', { class: 'd ' + cls(m.priceChange24) }, isNum(m.priceChange24) ? `${pct(m.priceChange24)} 24h` : '24h change n/a')),
    el('div.metric', el('div.k', '24h volume', tip('Total 24h DEX trading volume across all Solana pools.')), el('div.v', usd(m.volume24Usd)), el('div.d', isNum(m.volume24Usd) ? `${m.poolCount} pool${m.poolCount === 1 ? '' : 's'} checked` : 'Not reported')),
    el('div.metric', el('div.k', 'Liquidity', tip(`Value of this token held in the ${m.poolCount} pools checked (the token's own side only, so a mispriced pair token cannot inflate it).`)), el('div.v', usd(m.tokenSideLiquidityUsd)), el('div.d', b.exit.onlyCurve ? 'On bonding curve' : `Exit side ${usd(b.exit.exitLiquidityUsd)}`)),
    el('div.metric', el('div.k', mcLabel, tip(isNum(m.marketCapUsd) ? 'Market cap verified by CoinGecko.' : 'CoinGecko has no verified market cap for this token, so fully diluted value is shown.')), el('div.v', usd(mcVal)), el('div.d', isNum(m.marketCapUsd) && isNum(m.fdvUsd) ? `FDV ${usd(m.fdvUsd)}` : (isNum(m.marketCapUsd) ? '' : 'Market cap not verified'))),
    el('div.metric', el('div.k', 'Holders', tip('Wallets holding the token (CoinGecko holders data, beta).')), el('div.v', isNum(b.holders.count) ? compactCount(b.holders.count) : 'n/a'),
      el('div.d', { class: 'd ' + cls(b.holders.change24) }, isNum(b.holders.change24) ? `${b.holders.change24 > 0 ? '+' : ''}${count(b.holders.change24)} in 24h` : (isNum(b.holders.count) ? '24h change n/a' : 'Not reported'))),
  );
}

function exitCard(b) {
  const ex = b.exit;
  const sym = b.token.symbol || 'this token';
  const card = el('section.card.exit-card', { 'aria-labelledby': 'exit-h' });
  const depthKey = ex.onlyCurve ? 'none' : ex.depth.key;
  card.style.setProperty('--depth-color', DEPTH_COLORS[depthKey]);
  card.append(el('div.card-h', el('h2#exit-h', 'Can you exit?'), el('span.depth-pill', ex.onlyCurve ? 'Bonding curve' : `Exit depth: ${ex.depth.label}`)));
  if (ex.onlyCurve) {
    const lp = b.token.launchpad;
    card.append(el('div.exit-headline', `${sym} is still on a launchpad bonding curve`),
      el('p.exit-sub', `${lp && isNum(lp.graduationPct) ? `It is ${lp.graduationPct.toFixed(1)}% of the way to graduating to a pool. ` : ''}Its price is set by the curve formula rather than a liquidity pool, so we do not estimate price impact until it graduates.`));
    card.append(cgAttribution());
    return card;
  }
  if (!ex.exitPoolCount) {
    card.append(el('div.exit-headline', ex.poolsConsidered ? 'No SOL or stablecoin exit liquidity found' : 'No liquidity found'),
      el('p.exit-sub', ex.poolsConsidered ? `We checked ${ex.poolsConsidered} pool${ex.poolsConsidered === 1 ? '' : 's'}. None pairs ${sym} with SOL or a stablecoin, so selling means receiving another small token.` : `CoinGecko lists no pool with liquidity for ${sym}, so there is nothing on-chain to sell into right now.`));
    card.append(cgAttribution());
    return card;
  }
  const r10 = ex.rows.find(r => r.size === 10000);
  card.append(el('div.exit-headline', `Selling $10k of ${sym} would cost about ${pct(r10.routedImpact, { sign: false })} in price impact`),
    el('p.exit-sub', `That is roughly ${money(r10.routedLossUsd)} lost if the sale is split across the ${ex.exitPoolCount} pool${ex.exitPoolCount === 1 ? '' : 's'} paired with SOL or stablecoins. Through the single best pool alone it would be ${pct(r10.bestImpact, { sign: false })}.`));
  const maxImpact = Math.max(...ex.rows.map(r => r.routedImpact || 0), 0.0001);
  const scale = (x) => Math.max(2, Math.min(100, (x / Math.max(maxImpact, 0.05)) * 100));
  const sizes = el('div.sizes', { role: 'table', 'aria-label': 'Estimated price impact by sell size' },
    ex.rows.map(r => {
      const bar = el('i', { style: { '--c': impactColor(r.routedImpact) } });
      requestAnimationFrame(() => requestAnimationFrame(() => { bar.style.width = scale(r.routedImpact) + '%'; }));
      return el('div.size-row', { role: 'row' },
        el('div.lbl', { role: 'cell' }, el('span.hide-sm', 'Sell '), sizeLabel(r.size)),
        el('div.bar', { role: 'cell', 'aria-hidden': 'true' }, bar),
        el('div.val', { role: 'cell', style: { color: impactColor(r.routedImpact) } }, pct(r.routedImpact, { sign: false }), el('small', `≈ ${money(r.routedLossUsd)} lost`)));
    }));
  card.append(sizes);
  // custom size
  const out = el('span.custom-result');
  const input = el('input', { type: 'text', inputmode: 'decimal', value: '25,000', 'aria-label': 'Custom sell size in US dollars' });
  const update = () => {
    const v = Number(String(input.value).replace(/[,\s$]/g, ''));
    if (!isNum(v) || v <= 0) { out.textContent = 'Enter an amount in USD.'; out.style.color = 'var(--mute)'; return; }
    const ri = impactFor(v, ex.exitLiquidityUsd);
    const bi = ex.bestPool ? impactFor(v, ex.bestPool.counterLiqUsd) : null;
    out.style.color = impactColor(ri);
    out.textContent = `≈ ${pct(ri, { sign: false })} impact (${money(v * ri)} lost) · best single pool ${pct(bi, { sign: false })}`;
  };
  input.addEventListener('input', update); update();
  card.append(el('div.custom-size', el('label', 'Your size'), el('span.money-input', '$', input), out));
  // route boxes
  const bp = ex.bestPool;
  card.append(el('div.route',
    el('div.box', el('div.k', 'Best pool to exit', tip('The pool with the most SOL/stablecoin liquidity on the other side, so a sell there moves the price least.')),
      el('div.v', bp.name),
      el('div.d', `${bp.dexName} · ${usd(bp.counterLiqUsd)} ${bp.counterSymbol} side`)),
    el('div.box', el('div.k', 'Sell before 1% impact', tip('The largest sale whose estimated average price impact stays at or below 1%, split across all SOL/stablecoin pools.')),
      el('div.v', usd(ex.sizeAt1pct)), el('div.d', `5% impact at ${usd(ex.sizeAt5pct)}`)),
    el('div.box', el('div.k', 'Exit-side liquidity', tip('SOL and stablecoins sitting on the other side of this token’s pools: the money that sellers actually receive.')),
      el('div.v', usd(ex.exitLiquidityUsd)), el('div.d', isNum(ex.bestPoolShare) ? `${pct(ex.bestPoolShare, { sign: false, digits: 0 })} in the best pool` : '')),
  ));
  if (!b.token.isMajorAsset && isNum(ex.majorShare) && ex.allCounterLiquidityUsd > 0) {
    const a = ex.majorShare * 100;
    card.append(el('div.split',
      el('div.bar2', el('i', { style: { width: a + '%', background: 'var(--green)' } }), el('i', { style: { width: (100 - a) + '%', background: 'var(--amber)' } })),
      el('div.legend', el('span', el('span.dot', { style: { background: 'var(--green)' } }), `${sym} in SOL / stablecoin pools ${pct(ex.majorShare, { sign: false, digits: 0 })}`),
        el('span', el('span.dot', { style: { background: 'var(--amber)' } }), `In pools with other tokens ${usd(ex.otherPairedUsd)}`))));
  }
  card.append(el('p.caveat', 'Estimate from live pool reserves with a constant-product model, before fees. Concentrated-liquidity pools (Orca, Raydium CLMM, Meteora DLMM) can be deeper near the current price or much thinner further away. DEX liquidity only. This is not a quote: check a live quote before trading.',
    ex.estimatedComposition ? ' Some pools did not report their composition, so a 50/50 split was assumed for them.' : '',
    b.market.poolListMayBeTruncated ? ` Based on the top ${b.market.poolCount} pools by volume and liquidity.` : ''));
  card.append(cgAttribution());
  return card;
}

function insightsCard(b) {
  const ic = { caution: '!', info: 'i', neutral: '•' };
  const list = (b.insights || []).slice(0, 8);
  return el('section.card', { 'aria-labelledby': 'brief-h' },
    el('div.card-h', el('h2#brief-h', 'The briefing in plain words'), el('span.sub', 'facts, not advice')),
    list.length ? el('ul.insights', list.map(i => el('li', { class: i.tone }, el('span.ic', { 'aria-hidden': 'true' }, ic[i.tone] || '•'), el('span', i.text))))
      : el('p.muted', 'Not enough data to write a briefing for this token yet.'),
    cgAttribution('Computed from data by'));
}

function chartPanel(b) {
  const box = el('div.chart-box#chart-box', el('div.skel', { style: { height: '100%' } }));
  const ranges = ['24h', '7d', '30d', '90d'];
  const btns = ranges.map(r => el('button', { type: 'button', 'aria-pressed': String(r === current.range), onclick: () => {
    current.range = r; btns.forEach(x => x.setAttribute('aria-pressed', String(x.textContent === r)));
    loadChart(b.token.address, r, current.controller.signal, b.changes.mainPool?.address);
  } }, r));
  const foot = el('div.chart-foot#chart-foot', el('span', b.changes.mainPool?.name ? `Price from ${b.changes.mainPool.name}${b.changes.mainPool.dexName ? ' · ' + b.changes.mainPool.dexName : ''}` : ''), el('span', 'Times in your local time zone'));
  return el('section.card.chart-card', el('div.card-h', el('h3', 'Price'), el('div.range', { role: 'group', 'aria-label': 'Chart range' }, btns)), box, foot, cgAttribution());
}
let chartSeq = 0;
async function loadChart(address, range, signal, pool) {
  const box = document.getElementById('chart-box');
  if (!box) return;
  const seq = ++chartSeq;
  clear(box).appendChild(el('div.skel', { style: { height: '100%' } }));
  try {
    const c = await api(`/api/chart?address=${encodeURIComponent(address)}&range=${range}${pool ? '&pool=' + encodeURIComponent(pool) : ''}`, signal);
    if (seq !== chartSeq) return;
    renderChart(box, c.candles, { range });
    box._data = c;
  } catch (e) {
    if (e.name === 'AbortError' || seq !== chartSeq) return;
    clear(box).appendChild(el('div.muted', { style: { display: 'grid', 'place-items': 'center', height: '100%', 'text-align': 'center', padding: '20px' } },
      e.status === 429 ? 'Rate limit reached. Pick the range again in a few seconds.' : e.code === 'not_configured' ? 'Live data is temporarily unavailable. Please try again soon.' : `Chart unavailable: ${e.message}`));
  }
}
let resizeT;
window.addEventListener('resize', () => {
  clearTimeout(resizeT);
  resizeT = setTimeout(() => { const box = document.getElementById('chart-box'); if (box && box._data) renderChart(box, box._data.candles, { range: current.range }); }, 150);
});

function poolsCard(b) {
  const pools = b.pools.slice(0, 8);
  const body = pools.length ? el('div.scroll-x', el('table.table',
    el('thead', el('tr', el('th', 'Pool'), el('th.r', 'Liquidity', tip('This token’s side of the pool, plus the other side when it is SOL or a stablecoin. The other side of non-SOL pairs is not counted because its reported price can be unreliable.')), el('th.r.hide-sm', '24h vol'), el('th.r', 'Sell $10k'))),
    el('tbody', pools.map(p => el('tr',
      el('td', el('span.pair', p.name), p.counterMajor ? null : el('span.pill-mini', { title: 'Paired with a token that is not SOL or a stablecoin' }, 'non-SOL'), el('div.dex', `${p.dexName}${isNum(p.ageHours) ? ' · ' + age(p.ageHours) : ''}`)),
      el('td.r', usd(p.verifiedLiqUsd)),
      el('td.r.hide-sm', usd(p.volume24)),
      el('td.r', p.isCurve ? el('span.muted', 'curve') : !p.counterMajor ? el('span.muted', { title: 'Not estimated: selling here gives you another token, whose own price and depth are not verified.' }, 'n/a') : el('span', { style: { color: impactColor(p.impact10k), 'font-weight': '650' } }, pct(p.impact10k, { sign: false })))))))) : el('p.muted', 'No pools found for this token.');
  return el('section.card', el('div.card-h', el('h3', 'Top pools'), el('span.sub', `${b.market.poolCount}${b.market.poolListMayBeTruncated ? '+' : ''} found`)), body,
    el('p.caveat', '“Sell $10k” is the estimated impact through that pool alone. It is shown only for pools paired with SOL or a stablecoin.'), cgAttribution());
}

function changesGrid(b) {
  const ch = b.changes;
  const f = ch.flows;
  const tiles = [];
  // price
  tiles.push(el('div.card.tile', el('div.k', 'Price, 24h'), el('div.v', { class: 'v ' + cls(ch.priceChange24) }, pct(ch.priceChange24)),
    el('div.d', ch.priceChangeSource === 'top_pool' ? 'From the most liquid pool' : isNum(ch.priceChange24) ? 'From hourly candles' : 'Not enough history')));
  // 24h range
  tiles.push(el('div.card.tile', el('div.k', 'Price range, 24h', tip('Lowest and highest hourly price in the last 24 hours, from the most liquid pool.')),
    isNum(ch.low24) && isNum(ch.high24) ? [el('div.v', `${pct(ch.high24 / ch.low24 - 1, { sign: false })}`), el('div.d', `${price(ch.low24)} – ${price(ch.high24)} (high vs low)`)]
      : el('div.na', 'Not enough history.')));
  // volume
  tiles.push(el('div.card.tile', el('div.k', 'Volume vs previous 24h', tip('Compares the last 24h with the 24h before, in the most liquid pool (by SOL / stablecoin-verified liquidity), from its hourly candles.')),
    isNum(ch.volChange) ? [el('div.v', { class: 'v ' + cls(ch.volChange) }, pct(ch.volChange)), el('div.d', `${usd(ch.vol24)} vs ${usd(ch.volPrev24)} in the main pool`)]
      : el('div.na', ch.volNote || 'Not available.')));
  // buys vs sells
  if (isNum(f.buys) && isNum(f.sells) && f.buys + f.sells > 0) {
    const bp = f.buys / (f.buys + f.sells) * 100;
    const vb = isNum(f.buyVolUsd) && f.buyVolUsd + f.sellVolUsd > 0 ? f.buyVolUsd / (f.buyVolUsd + f.sellVolUsd) * 100 : null;
    tiles.push(el('div.card.tile', el('div.k', 'Buys vs sells, 24h', tip('Summed across the pools we checked. A buy is a swap into this token.')),
      el('div.v', `${compactCount(f.buys)} / ${compactCount(f.sells)}`),
      el('div.ratio', el('i', { style: { width: bp + '%', background: 'var(--green)' } }), el('i', { style: { width: (100 - bp) + '%', background: 'var(--red)' } })),
      el('div.ratio-legend', el('span', `${bp.toFixed(0)}% buys`), el('span', `${(100 - bp).toFixed(0)}% sells`)),
      vb !== null ? [el('div.ratio', el('i', { style: { width: vb + '%', background: 'var(--green)' } }), el('i', { style: { width: (100 - vb) + '%', background: 'var(--red)' } })),
        el('div.ratio-legend', el('span', `${usd(f.buyVolUsd)} bought`), el('span', `${usd(f.sellVolUsd)} sold`))] : null));
  } else {
    tiles.push(el('div.card.tile', el('div.k', 'Buys vs sells, 24h'), el('div.na', 'No trades reported in the last 24h.')));
  }
  // liquidity flows
  const le = ch.liquidityEvents;
  tiles.push(el('div.card.tile', el('div.k', 'Liquidity added / removed', tip('Net liquidity provider activity from CoinGecko liquidity events. Only PumpSwap and Meteora DAMM v2 pools report these.')),
    le && le.available
      ? (le.events > 0 ? [el('div.v', { class: 'v ' + cls(le.netUsd) }, `${le.netUsd >= 0 ? '+' : '-'}${usd(Math.abs(le.netUsd))}`), el('div.d', `${usd(le.addsUsd)} added · ${usd(le.removesUsd)} removed · ${le.pools.length} pool${le.pools.length === 1 ? '' : 's'}${le.complete ? '' : ' (partial)'}`)]
        : [el('div.v', '$0'), el('div.d', `No add/remove events in 24h in ${le.pools.length} supported pool${le.pools.length === 1 ? '' : 's'}`)])
      : el('div.na', le?.reason || 'Not available.')));
  // new pools
  const np = ch.newPools;
  tiles.push(el('div.card.tile', el('div.k', 'New pools, 24h'), el('div.v', String(np.count)),
    np.count ? el('ul.list-mini', np.pools.slice(0, 3).map(p => el('li', el('span', p.name), el('span.muted', `${p.dexName} · ${usd(p.verifiedLiqUsd)}`))))
      : el('div.d', `Among the ${np.scanned} pools checked`)));
  // holders
  const h = b.holders;
  tiles.push(el('div.card.tile', el('div.k', 'Holders, 24h'),
    isNum(h.change24) ? [el('div.v', { class: 'v ' + cls(h.change24) }, `${h.change24 > 0 ? '+' : ''}${count(h.change24)}`), el('div.d', `${count(h.latest)} holders now`)]
      : el('div.na', isNum(h.count) ? `${count(h.count)} holders. No 24h history available.` : 'Holder data not available for this token.'),
    Array.isArray(h.series) && h.series.length > 2 ? sparkline(h.series.map(p => p[1])) : null));
  // large trades
  const w = ch.whales;
  if (w) {
    tiles.push(el('div.card.tile', el('div.k', `Trades of ${sizeLabel(w.threshold)}+, 24h`, tip('Large swaps across all pools from CoinGecko token trades (anomalous trades excluded).')),
      el('div.v', `${w.buys + w.sells}${w.capped ? '+' : ''}`),
      el('div.d', `${w.buys} buys (${usd(w.buyUsd)}) · ${w.sells} sells (${usd(w.sellUsd)})`),
      w.largestSell ? el('div.d', `Largest sell ${usd(w.largestSell.usd)}`) : null));
  }
  const grid = el('div.grid.g-4', tiles);
  return el('div', grid, cgAttribution());
}

function safetyCard(b) {
  const s = b.safety;
  const st = (v, goodWhen) => v === 'unknown' ? el('span.state.unk', 'Unknown') : el('span', { class: 'state ' + (v === goodWhen ? 'good' : 'warn') }, v === 'yes' ? 'Active' : 'Revoked');
  const facts = [
    el('div.fact', el('div.k', 'Mint authority'), el('div.v', st(s.mintAuthority, 'no')), el('div.d', s.mintAuthority === 'yes' ? 'Someone can still create new tokens and add supply.' : s.mintAuthority === 'no' ? 'No one can create more of this token.' : 'Not reported.')),
    el('div.fact', el('div.k', 'Freeze authority'), el('div.v', st(s.freezeAuthority, 'no')), el('div.d', s.freezeAuthority === 'yes' ? 'Token accounts can be frozen, which blocks selling.' : s.freezeAuthority === 'no' ? 'No one can freeze holders’ tokens.' : 'Not reported.')),
    el('div.fact', el('div.k', 'Top 10 holders'), el('div.v', isNum(s.top10Pct) ? pct(s.top10Pct, { sign: false, digits: 1 }) : 'n/a'), el('div.d', isNum(s.top10Pct) ? 'Share of supply in the 10 largest wallets. These can include pools, exchanges and treasuries.' : 'Holder distribution not reported.')),
    el('div.fact', el('div.k', 'Developer holding'), el('div.v', isNum(s.devHoldingPct) ? pct(s.devHoldingPct, { sign: false, digits: 2 }) : 'n/a'), el('div.d', isNum(s.devHoldingPct) ? 'Share held by the creator wallet CoinGecko identified.' : 'Not reported.')),
    el('div.fact', el('div.k', 'Token quality score'), el('div.v', isNum(s.gtScore) ? `${s.gtScore.toFixed(0)} / 100` : 'n/a', s.gtVerified ? el('span.state.good', 'Verified') : null), el('div.d', 'CoinGecko’s score for pool, transaction, creation, info and holder quality.')),
    el('div.fact', el('div.k', 'Honeypot check'), el('div.v', s.honeypot === 'unknown' ? el('span.state.unk', 'Unknown') : el('span', { class: 'state ' + (s.honeypot === 'no' ? 'good' : 'warn') }, s.honeypot === 'yes' ? 'Flagged' : 'Not flagged')), el('div.d', 'Whether CoinGecko flags the token as impossible to sell.')),
  ];
  const d = s.distribution;
  const dist = d ? el('div', { style: { 'margin-top': '14px' } },
    el('div.k.muted', { style: { 'font-size': '12.5px' } }, 'Supply distribution'),
    el('div.dist', [['top10', 'var(--amber)'], ['r11_20', 'var(--blue)'], ['r21_40', 'var(--violet)'], ['rest', '#2A3441']].map(([k, c]) => isNum(d[k]) ? el('i', { style: { width: (d[k] * 100) + '%', background: c }, title: k }) : null)),
    el('div.ratio-legend', { style: { 'margin-top': '6px', 'flex-wrap': 'wrap', gap: '8px' } },
      el('span', el('span.dot', { style: { background: 'var(--amber)' } }), `Top 10 ${pct(d.top10, { sign: false, digits: 1 })}`),
      el('span', el('span.dot', { style: { background: 'var(--blue)' } }), `11–20 ${pct(d.r11_20, { sign: false, digits: 1 })}`),
      el('span', el('span.dot', { style: { background: 'var(--violet)' } }), `21–40 ${pct(d.r21_40, { sign: false, digits: 1 })}`),
      el('span', el('span.dot', { style: { background: '#2A3441' } }), `Rest ${pct(d.rest, { sign: false, digits: 1 })}`))) : null;
  return el('section.card', el('div.card-h', el('h3', 'Contract & holders'), el('span.sub', 'as reported')), el('div.facts', facts), dist, cgAttribution('Data powered by'));
}

function newsCard(b) {
  return el('section.card', el('div.card-h', el('h3', 'Recent context'), el('span.sub', 'CoinGecko Coin Insights')),
    el('ul.news', b.coinInsights.map(n => el('li', el('h4', n.title), el('p', n.description), n.postedAt ? el('time', { datetime: n.postedAt }, new Date(n.postedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })) : null))),
    el('p.caveat', 'AI-generated summaries published by CoinGecko. Shown for context only.'),
    cgAttribution('Insights by'));
}
function holdersCard(b) {
  const h = b.holders;
  return el('section.card', el('div.card-h', el('h3', 'Holder count, 7 days'), el('span.sub', h.lastUpdated ? `updated ${new Date(h.lastUpdated).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : '')),
    Array.isArray(h.series) && h.series.length > 2 ? [el('div.tile', el('div.v', count(h.latest)), el('div.d', isNum(h.change24) ? `${h.change24 >= 0 ? '+' : ''}${count(h.change24)} in about 24h` : '')), sparkline(h.series.map(p => p[1]), { height: 90 })]
      : el('p.muted', 'Holder history is not available for this token.'),
    cgAttribution());
}

// ---------------------------------------------------------------- wallet view
function walletProviders() {
  const w = window;
  const list = [];
  if (w.phantom?.solana?.isPhantom) list.push(['Phantom', w.phantom.solana]);
  else if (w.solana?.isPhantom) list.push(['Phantom', w.solana]);
  if (w.solflare?.isSolflare) list.push(['Solflare', w.solflare]);
  if (w.backpack?.connect) list.push(['Backpack', w.backpack]);
  return list;
}
async function connectWallet(provider) {
  const resp = await provider.connect();
  const pk = resp?.publicKey || provider.publicKey;
  const addr = pk && typeof pk.toString === 'function' ? pk.toString() : null;
  if (!addr || !isSolanaAddress(addr)) throw new Error('The wallet did not return a public key.');
  return addr;
}

async function renderWallet(address, signal) {
  setTitle('Wallet exit check');
  clear(view);
  const providers = walletProviders();
  const input = el('input', { type: 'search', placeholder: 'Paste a Solana wallet address', value: address || '', 'aria-label': 'Solana wallet address', spellcheck: 'false' });
  const form = el('form.wallet-form', { autocomplete: 'off', onsubmit: (e) => {
    e.preventDefault();
    const v = input.value.trim();
    if (!isSolanaAddress(v)) { toast('That is not a valid Solana address.'); input.focus(); return; }
    navigate(`/wallet?wallet=${encodeURIComponent(v)}`);
  } }, el('div.search', input), el('button.btn.btn-primary', { type: 'submit' }, 'Check wallet'));
  const connectBtns = providers.length
    ? providers.map(([name, p]) => el('button.btn', { type: 'button', onclick: async () => {
        try { const a = await connectWallet(p); navigate(`/wallet?wallet=${encodeURIComponent(a)}`); }
        catch (e) { toast(e?.code === 4001 ? 'Connection request was rejected.' : 'Could not connect the wallet.'); }
      } }, `Connect ${name}`))
    : [el('span.muted', { style: { 'font-size': '13.5px' } }, 'No Solana wallet extension detected. Paste an address instead.')];
  view.appendChild(el('div.fade-in',
    el('div.wallet-head', el('h1', 'Wallet exit check'), el('p', 'See how much of each holding’s value you would lose to price impact if you sold all of it at once. Connecting is read-only: we only read your public address and never ask you to sign anything.')),
    form,
    el('div', { style: { display: 'flex', gap: '10px', 'align-items': 'center', 'flex-wrap': 'wrap' } }, connectBtns)));
  const results = el('div#wallet-results', { style: { 'margin-top': '20px' } });
  view.appendChild(results);
  if (!address) return;
  if (!isSolanaAddress(address)) { results.appendChild(el('p.notice', 'That is not a valid Solana address.')); return; }
  results.appendChild(el('div.card', Array.from({ length: 6 }, () => el('div.skel', { style: { height: '18px', margin: '12px 0' } }))));
  let w;
  try { w = await api(`/api/wallet?address=${encodeURIComponent(address)}`, signal); }
  catch (e) {
    if (e.name === 'AbortError') return;
    clear(results).appendChild(el('p.notice', e.status === 429 ? 'Rate limit reached. Please retry in a few seconds.' : e.code === 'plan_required' ? 'Wallet balances need a CoinGecko Analyst plan or higher.' : e.code === 'not_configured' ? 'Live data is temporarily unavailable. Please try again soon.' : `Could not load this wallet: ${e.message}`));
    return;
  }
  clear(results);
  if (!w.holdings.length) {
    results.appendChild(stateCard({ icon: '∅', title: 'No priced Solana tokens found', text: 'CoinGecko found no holdings worth $1 or more in this wallet.', actions: [] }));
    return;
  }
  const risky = w.holdings.filter(h => isNum(h.impact) && h.impact >= 0.05);
  results.appendChild(el('div.grid.g-3',
    el('div.card.tile', el('div.k', 'Wallet value (Solana)'), el('div.v', usd(w.totalValueUsd)), el('div.d', `${w.holdings.length} holdings of $1+ shown`)),
    el('div.card.tile', el('div.k', 'Holdings with 5%+ exit impact'), el('div.v', String(risky.length)), el('div.d', risky.length ? `Worth ${usd(risky.reduce((s, h) => s + h.valueUsd, 0))} in total` : 'All holdings can be sold with under 5% estimated impact')),
    el('div.card.tile', el('div.k', 'Estimated impact cost, selling everything'), el('div.v', money(w.holdings.reduce((s, h) => s + (h.lossUsd || 0), 0))), el('div.d', 'Sum over holdings with pool data'))));
  results.appendChild(el('div', { style: { height: '16px' } }));
  results.appendChild(el('section.card', el('div.card-h', el('h3', `Holdings of ${shortAddr(w.wallet, 5)}`), el('span.sub', 'largest first')),
    el('div.scroll-x', el('table.table',
      el('thead', el('tr', el('th', 'Token'), el('th.r', 'Value'), el('th.r.hide-sm', 'Token liquidity'), el('th.r', 'Sell all: impact'), el('th', ''))),
      el('tbody', w.holdings.map(h => el('tr',
        el('td', el('div.pair', h.symbol || shortAddr(h.address)), el('div.dex', h.name || '')),
        el('td.r', usd(h.valueUsd)),
        el('td.r.hide-sm', h.native ? el('span.muted', '—') : usd(h.tokenLiquidityUsd)),
        el('td.r', h.native ? el('span.muted', 'native SOL') : el('span.impact-chip', { style: { color: impactColor(h.impact) } }, isNum(h.impact) ? pct(h.impact, { sign: false }) : 'n/a')),
        el('td.r', h.native ? null : el('a.btn.btn-sm', { href: `/t/${encodeURIComponent(h.address)}`, 'data-nav': 'token' }, 'Briefing →'))))))),
    el('p.caveat', 'Quick estimate: uses each token’s total pool liquidity from CoinGecko as the exit side. Open a briefing for the pool-by-pool exit check. Native SOL is not estimated.'),
    cgAttribution()));
}

render();
