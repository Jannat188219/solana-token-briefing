#!/usr/bin/env node
// Scans the working tree and the full git history for API keys before a push.
// Exits 1 if anything is found. Never prints the key value itself.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const secrets = [process.env.COINGECKO_API_KEY, process.env.COINGECKO_DEMO_API_KEY]
  .filter(v => typeof v === 'string' && v.trim().length >= 8).map(v => v.trim());
// Also read a local .env (never committed) so the scan works without exported vars.
const envFile = join(root, '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*(COINGECKO_API_KEY|COINGECKO_DEMO_API_KEY)\s*=\s*(.+?)\s*$/);
    if (m && m[2].replace(/^["']|["']$/g, '').length >= 8) secrets.push(m[2].replace(/^["']|["']$/g, ''));
  }
}
const PATTERN = /CG-[A-Za-z0-9]{20,}/;
const SKIP = new Set(['node_modules', '.git', 'scratch', '.vercel']);
const problems = [];

function scanText(text, where) {
  for (const s of secrets) if (text.includes(s)) problems.push(`${where}: contains the configured CoinGecko key`);
  if (PATTERN.test(text)) problems.push(`${where}: contains something that looks like a CoinGecko key (CG-...)`);
}

function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name) || name === '.env') continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p);
    else if (st.size < 5_000_000) scanText(readFileSync(p).toString('latin1'), relative(root, p));
  }
}
walk(root);

let gitChecked = false;
try {
  execFileSync('git', ['rev-parse', '--git-dir'], { cwd: root, stdio: 'ignore' });
  const hasCommits = (() => { try { execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, stdio: 'ignore' }); return true; } catch { return false; } })();
  if (hasCommits) {
    const history = execFileSync('git', ['log', '-p', '--all', '--full-history', '--no-color'], { cwd: root, maxBuffer: 512 * 1024 * 1024 }).toString('latin1');
    scanText(history, 'git history');
    const staged = execFileSync('git', ['diff', '--cached', '--no-color'], { cwd: root, maxBuffer: 64 * 1024 * 1024 }).toString('latin1');
    scanText(staged, 'staged changes');
    const tracked = execFileSync('git', ['ls-files'], { cwd: root }).toString();
    if (/(^|\/)\.env$/m.test(tracked)) problems.push('.env is tracked by git');
  }
  gitChecked = true;
} catch { /* not a git repo yet */ }

if (problems.length) {
  console.error('SECRET SCAN FAILED. Do not push.\n - ' + [...new Set(problems)].join('\n - '));
  process.exit(1);
}
console.log(`Secret scan passed: ${secrets.length ? 'configured key not found' : 'no key configured to compare (pattern scan only)'} in working tree${gitChecked ? ' or git history' : ''}.`);
