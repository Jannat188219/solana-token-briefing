# Solana Token Briefing

**Can you exit?** Paste any Solana token and get one calm screen that answers three questions, in plain words, from live CoinGecko on-chain data:

1. **What is happening now:** price, 24h change, volume, market cap / FDV, holders and the pools where it trades.
2. **Is the liquidity deep enough to get out?** Estimated price impact for $1k / $10k / $50k sells (or any size you type), how much you can sell before losing 1%, and **which pool to exit through**.
3. **What changed in the last 24h:** price and range, volume vs the previous 24h, buys vs sells, liquidity added or removed, new pools, holder count and large trades.

Then share it: every briefing has a **share card image** and a link that unfurls on X.

**Live demo: https://solana-token-briefing.vercel.app**

> Built from December 2026 for the **Superteam × CoinGecko “Long Tail” hackathon** (Analytics, Data & Media track). Not affiliated with or endorsed by CoinGecko.

It never gives buy or sell signals and never predicts prices. Every number on screen comes from a CoinGecko API response or is computed from one; when data is missing the app says so instead of guessing.

![Briefing (desktop)](docs/screenshots/briefing-desktop.png)

| Mobile | Share card (1200×630, for X) |
| --- | --- |
| <img src="docs/screenshots/briefing-mobile.png" width="300" alt="Mobile briefing"> | <img src="docs/screenshots/share-card.png" width="520" alt="Share card"> |

![Home](docs/screenshots/home.png)

Screenshots were taken headless against live data on 10 Dec 2026, around 00:18 Asia/Dhaka (UTC+6).

---

## What makes it different

Token pages such as DexScreener, Birdeye, GeckoTerminal and the CoinGecko token page show liquidity as one big number, often with both sides of every pool added together. That number does not tell a holder what matters before selling: **how much would I lose, and where should I sell?**

Solana Token Briefing turns pool reserves into an **exit estimate**:

- **Only the side you receive counts.** When you sell a token you receive SOL or a stablecoin, so only that side of each pool is used. Pools paired with other tokens are shown, but not counted as exit liquidity, because you would just receive another token you then have to sell.
- **Loss by sell size.** For each size the app shows the estimated price impact and the dollar amount lost, routed across all SOL / stablecoin pools, and through the single best pool.
- **Which pool to exit through.** The pool with the deepest SOL / stablecoin side, plus how much of the exit liquidity it holds.
- **Exit depth in one word** (Deep, Moderate, Thin, Very thin), based on the $10k impact.
- **Launchpad bonding curves are excluded.** Pump.fun, Meteora DBC, Raydium LaunchLab and similar curves use virtual reserves, so a pool-reserve estimate would be wrong; the app explains this instead of showing a fake number.
- **Mispriced pools cannot inflate it.** Some pools pair a token with a mispriced token whose reported reserve is in the billions. The app ranks pools by "verified" liquidity (the token's own side plus a SOL / stablecoin side), and picks the chart pool the same way.
- **Wallet exit check.** Paste a wallet address, or connect Phantom, Solflare or Backpack read-only. You get each holding's estimated impact if sold all at once. The app reads only the public key and never asks you to sign anything.

### The model (stated in the app too)

Constant-product estimate, before fees: for a sell worth `S` dollars into a pool whose receive-side holds `L` dollars, the price impact is `S / (L + S)`. Routed impact uses the sum of `L` across SOL / stablecoin pools (an upper bound on what a router can reach). "Sell before 1% impact" is `L × 0.01 / 0.99`. Concentrated-liquidity pools (Orca Whirlpools, Raydium CLMM, Meteora DLMM) can be deeper near the current price, or much thinner further away, so the figures are labelled as estimates and never as quotes.

---

## Setup (about 2 minutes)

Requirements: Node.js 18.18 or newer and a CoinGecko API key.

```bash
git clone https://github.com/Jannat188219/solana-token-briefing.git
cd solana-token-briefing
npm install
cp .env.example .env      # then put your key in .env
npm run dev               # http://localhost:3000
```

`.env.example`:

```bash
# CoinGecko API key. Never commit a real key.
# Analyst / Lite / Pro (paid) key -> uses https://pro-api.coingecko.com/api/v3
COINGECKO_API_KEY=your_coingecko_pro_api_key_here

# Optional: a free Demo key instead of a paid key (untested). Some endpoints used here,
# such as holders, trades, wallet balances and liquidity events, may need a paid plan;
# sections that CoinGecko refuses are shown as unavailable.
# COINGECKO_DEMO_API_KEY=your_demo_key_here

# Optional local port (default 3000)
# PORT=3000
```

Other commands:

```bash
npm test               # unit tests (exit math, pool orientation, 24h changes, error mapping, key handling)
npm run check-secrets  # scans the working tree and the full git history for API keys
```

Try these from the home page: JUP, BONK, WIF, JTO, PYTH, RAY, or paste a mint such as `JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN`. App URLs: `/t/<mint>` for a briefing, `/wallet?wallet=<address>` for a wallet check.

### API key safety

- The key is read only on the server (`lib/cg.js`) from the `COINGECKO_API_KEY` environment variable and sent only as the `x-cg-pro-api-key` header to CoinGecko.
- The browser talks only to this app's own `/api/*` routes. The key is never sent to the client, never logged, and is redacted from any upstream error message.
- `.env` is git-ignored. `scripts/check-secrets.mjs` fails if the configured key, or anything shaped like a CoinGecko key, appears in the files or in any commit.

---

## Deploy to Vercel

1. Push this repo to GitHub (done) and sign in at [vercel.com](https://vercel.com). (The live demo above was deployed from the same files with the Vercel API.)
2. **Add New → Project → Import** `solana-token-briefing`. No build settings are needed: `vercel.json` serves `public/` and turns `api/*.js` into serverless functions.
3. In **Settings → Environment Variables**, add `COINGECKO_API_KEY` with your key (Production and Preview), then deploy.
4. Open `https://<your-project>.vercel.app/api/health`. It should report `"keyConfigured": true` (the key itself is never shown).

API responses are cached at the edge for a short time (`s-maxage` of 30–300 s depending on the route). Each IP also gets a request budget of 40 units per minute per server instance (a full briefing costs 3), so one visitor cannot burn the API quota.

---

## How CoinGecko API is used

All data comes from the CoinGecko API through a server-side proxy (`/api/*` → `lib/cg.js`), with short in-memory caching, request de-duplication, a 12 s timeout and clear error mapping (429 rate limit with Retry-After, 404 unknown token, 401/403 plan required). Base URL: `https://pro-api.coingecko.com/api/v3` (paid key) or `https://api.coingecko.com/api/v3` (Demo key).

| Endpoint (network `solana`) | Used for |
| --- | --- |
| `GET /onchain/networks/solana/tokens/{address}?include=top_pools&include_composition=true` | Price, volume, market cap / FDV, token liquidity |
| `GET /onchain/networks/solana/tokens/{address}/info` | Holder count and distribution, mint / freeze authority, honeypot flag, GeckoTerminal score, links, image |
| `GET /onchain/networks/solana/tokens/{address}/pools` (pages 1–2) | Every pool the token trades in, with DEX and pair tokens |
| `GET /onchain/networks/solana/pools/multi/{addresses}?include_composition=true&include_volume_breakdown=true` | **Pool composition** (each side's USD liquidity, the core of the exit model), buy / sell volume, locked liquidity |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}?token={address}` | Chart (24h / 7d / 30d / 90d) and hourly candles for 24h price, range and volume changes |
| `GET /onchain/networks/solana/tokens/{address}/ohlcv/{timeframe}` | Chart fallback when no pool is selected |
| `GET /onchain/networks/solana/tokens/{address}/holders_chart?days=7` | Holder count change over 24h, 7-day sparkline |
| `GET /onchain/networks/solana/tokens/{address}/trades?trade_volume_in_usd_greater_than=…` | Large trades in the last 24h (threshold scales with volume) |
| `GET /onchain/networks/solana/pools/{pool}/liquidity_events` | Liquidity added / removed in 24h (CoinGecko supports PumpSwap and Meteora DAMM v2 pools, from May 2026) |
| `GET /onchain/search/pools?query=…&network=solana` | Search by name or symbol, ranked by volume and liquidity |
| `GET /onchain/wallets/{address}/balances?networks=solana` | Wallet exit check |
| `GET /insights?coin_id=…` | Recent CoinGecko insights for listed coins |

Every endpoint above returned data on the Analyst plan this was built and tested with. CoinGecko's docs mark some of them as unavailable on the free Demo API (for example token OHLCV and the holders chart). The app has not been tested with a Demo key; any section whose endpoint is refused is listed as unavailable at the bottom of the briefing instead of being filled in.

Attribution follows the [CoinGecko attribution guide](https://brand.coingecko.com/resources/attribution-guide): every data card and the share card say "On-chain data powered by" next to the official CoinGecko API logo (from the CoinGecko brand kit), linking to the CoinGecko API page. Pool links go to GeckoTerminal.

## How Solana is used

- **SPL token mints:** input is a Solana mint address, validated in the browser and on the server (base58, decodes to exactly 32 bytes). Native SOL and wSOL (`So111…112`) are handled.
- **Solana DEX pools:** Raydium (AMM, CLMM, CPMM), Orca, Meteora (DLMM, DAMM v1/v2), PumpSwap and others, read from CoinGecko's Solana on-chain data. Pool orientation is handled carefully: when the token is the quote side of a pool, buys / sells and liquidity sides are swapped so flows are always from the token's point of view.
- **Launchpad bonding curves:** Pump.fun, Meteora DBC, Raydium LaunchLab, Moonshot, letsbonk.fun and others are detected and kept out of the exit estimate.
- **Solana exit assets:** SOL, USDC, USDT, PYUSD, USD1, USDS and the major liquid staking tokens (JitoSOL, mSOL, bSOL, JupSOL, INF) count as exit liquidity, matched by mint address.
- **Wallets:** optional read-only connect with Phantom, Solflare or Backpack (`window.phantom.solana`, `window.solflare`, `window.backpack`), using only the public key. No transaction or message is ever signed. Pasting any address works the same way.
- **Token authorities:** mint and freeze authority status for the SPL mint, as reported by CoinGecko.

---

## Project layout

```
api/            Vercel serverless functions (briefing, chart, search, wallet, card, share, health)
lib/            server code: CoinGecko client, briefing builder, exit model, share-card renderer
public/         static front end (no framework, no build step)
  js/           app, chart (SVG), formatting, exit math and validation shared with the server
server.mjs      local dev server that runs the same handlers as Vercel
scripts/        check-secrets.mjs
test/           node:test unit tests
docs/           screenshots
```

## Limitations

- Exit figures are estimates from pool reserves using a constant-product model, before fees. They are not quotes. Always check a live quote before trading.
- DEX liquidity only. Centralized exchanges are not included.
- Up to 40 pools per token are checked (two pages from CoinGecko); very widely traded tokens such as SOL have many more.
- Volume and price changes come from the main pool's hourly candles.
- Liquidity add / remove events exist only for PumpSwap and Meteora DAMM v2 pools.
- Information only, not financial advice.

## Credits

- Data: [CoinGecko API](https://www.coingecko.com/en/api) and [GeckoTerminal](https://www.geckoterminal.com).
- Font: [Inter](https://rsms.me/inter/) (SIL Open Font License, included).
- Share card: [satori](https://github.com/vercel/satori) and [resvg-js](https://github.com/yisibl/resvg-js).

MIT License.
