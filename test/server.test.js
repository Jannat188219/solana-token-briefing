import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cgGet, cgTry, setFetch, clearCache } from '../lib/cg.js';
import briefingHandler from '../api/briefing.js';
import healthHandler from '../api/health.js';

const FAKE_KEY = 'CG-test-key-should-never-leak-123456';

function mockRes() {
  const r = { statusCode: 200, headers: {}, body: '', setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b) { this.body = String(b ?? ''); } };
  return r;
}
function req(url) { return { method: 'GET', url, headers: { 'x-forwarded-for': '10.0.0.' + Math.floor(Math.random() * 250) }, socket: {} }; }

test('key is sent only as the pro header and never appears in errors', async () => {
  clearCache();
  let seen;
  setFetch(async (url, opts) => { seen = { url, opts }; return new Response(JSON.stringify({ status: { error_message: 'bad thing ' + FAKE_KEY } }), { status: 400 }); });
  const r = await cgTry('/onchain/x', { env: { COINGECKO_API_KEY: FAKE_KEY } });
  assert.equal(seen.url.startsWith('https://pro-api.coingecko.com/api/v3/onchain/x'), true);
  assert.equal(seen.opts.headers['x-cg-pro-api-key'], FAKE_KEY);
  assert.equal(seen.url.includes(FAKE_KEY), false);
  assert.equal(r.ok, false);
  assert.equal(JSON.stringify(r).includes(FAKE_KEY), false);
});

test('maps 429 to rate_limited with retryAfter, 404 to not_found, 401 to plan_required', async () => {
  for (const [status, code] of [[429, 'rate_limited'], [404, 'not_found'], [401, 'plan_required'], [500, 'upstream_error']]) {
    clearCache();
    setFetch(async () => new Response('{}', { status, headers: { 'retry-after': '12' } }));
    const r = await cgTry('/onchain/y' + status, { env: { COINGECKO_API_KEY: FAKE_KEY } });
    assert.equal(r.error.code, code);
    if (status === 429) assert.equal(r.error.retryAfter, 12);
  }
});

test('missing key gives not_configured', async () => {
  clearCache();
  const r = await cgTry('/onchain/z', { env: {} });
  assert.equal(r.error.code, 'not_configured');
});

test('responses are cached and concurrent calls are de-duplicated', async () => {
  clearCache();
  let calls = 0;
  setFetch(async () => { calls++; await new Promise(r => setTimeout(r, 20)); return new Response('{"ok":1}', { status: 200 }); });
  const env = { COINGECKO_API_KEY: FAKE_KEY };
  await Promise.all([cgGet('/onchain/c', { env }), cgGet('/onchain/c', { env }), cgGet('/onchain/c', { env })]);
  await cgGet('/onchain/c', { env });
  assert.equal(calls, 1);
});

test('briefing handler validates input and never echoes the key', async () => {
  process.env.COINGECKO_API_KEY = FAKE_KEY;
  clearCache();
  setFetch(async () => new Response('{}', { status: 404 }));
  let res = mockRes();
  await briefingHandler(req('/api/briefing?address=nope'), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body, /invalid_address/);
  res = mockRes();
  await briefingHandler(req('/api/briefing?address=PKEzqpwi8GinpsKmUmFFsxhFRa751aZZfJkaN6UjDF2'), res);
  assert.equal(res.statusCode, 404);
  assert.match(res.body, /not_found/);
  assert.equal(res.body.includes(FAKE_KEY), false);
  res = mockRes();
  await healthHandler(req('/api/health'), res);
  assert.equal(res.body.includes(FAKE_KEY), false);
  assert.match(res.body, /"keyConfigured":true/);
  delete process.env.COINGECKO_API_KEY;
});

test('rejects non-GET methods', async () => {
  const res = mockRes();
  await briefingHandler({ ...req('/api/briefing'), method: 'POST' }, res);
  assert.equal(res.statusCode, 405);
});

test('the .env.example placeholder counts as not configured', async () => {
  const { getConfig } = await import('../lib/cg.js');
  assert.equal(getConfig({ COINGECKO_API_KEY: 'your_coingecko_pro_api_key_here' }).plan, 'none');
  assert.equal(getConfig({ COINGECKO_DEMO_API_KEY: 'demo-abc-123' }).plan, 'demo');
});
