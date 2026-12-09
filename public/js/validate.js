// Solana address validation (base58, decodes to exactly 32 bytes). Shared by server and browser.
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const MAP = new Map([...ALPHABET].map((c, i) => [c, i]));

export function base58Decode(str) {
  if (typeof str !== 'string' || str.length === 0) return null;
  // Standard base58 decode: big-number conversion, then one zero byte per leading '1'.
  const digits = [];
  for (const ch of str) {
    const v = MAP.get(ch);
    if (v === undefined) return null;
    let carry = v;
    for (let i = 0; i < digits.length; i++) {
      carry += digits[i] * 58;
      digits[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) { digits.push(carry & 0xff); carry >>= 8; }
  }
  let zeros = 0;
  while (zeros < str.length && str[zeros] === '1') zeros++;
  const out = new Uint8Array(zeros + digits.length);
  for (let i = 0; i < digits.length; i++) out[zeros + i] = digits[digits.length - 1 - i];
  return out;
}

export function isSolanaAddress(value) {
  if (typeof value !== 'string') return false;
  const s = value.trim();
  if (s.length < 32 || s.length > 44) return false;
  if (!/^[1-9A-HJ-NP-Za-km-z]+$/.test(s)) return false;
  const b = base58Decode(s);
  return !!b && b.length === 32;
}

export function cleanQuery(q) {
  if (typeof q !== 'string') return '';
  return q.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 64);
}
