// Shared number formatting (used by the browser and by the server for text/cards).

export function isNum(x) { return typeof x === 'number' && Number.isFinite(x); }

export function usd(x, { compact = true, digits } = {}) {
  if (!isNum(x)) return 'n/a';
  const neg = x < 0; const a = Math.abs(x);
  let s;
  if (compact && a >= 1e3) {
    const units = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
    for (const [v, u] of units) {
      if (a >= v) {
        const n = a / v;
        s = (n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2)).replace(/\.0+$|(\.\d*[1-9])0+$/, '$1') + u;
        break;
      }
    }
  } else if (a >= 1) {
    s = a.toLocaleString('en-US', { maximumFractionDigits: digits ?? 2, minimumFractionDigits: digits ?? (a < 1000 ? 2 : 0) });
  } else if (a === 0) {
    s = '0.00';
  } else {
    s = smallNumber(a);
  }
  return (neg ? '-$' : '$') + s;
}

// Price formatting that keeps significant digits for tiny prices.
export function price(x) {
  if (!isNum(x)) return 'n/a';
  if (x >= 1000) return '$' + x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (x >= 1) return '$' + x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  if (x === 0) return '$0';
  return '$' + smallNumber(x);
}

function smallNumber(a) {
  // 4 significant digits; for very small numbers use subscript zero notation, e.g. 0.0₅1234
  if (a >= 0.0001) return Number(a.toPrecision(4)).toString();
  const str = a.toExponential(3); // e.g. 1.234e-7
  const [mant, expS] = str.split('e');
  const exp = Number(expS);
  const zeros = -exp - 1;
  const digits = mant.replace('.', '').replace(/0+$/, '') || '0';
  const sub = String(zeros).split('').map(d => '₀₁₂₃₄₅₆₇₈₉'[Number(d)]).join('');
  return `0.0${sub}${digits}`;
}

export function pct(x, { sign = true, digits } = {}) {
  if (!isNum(x)) return 'n/a';
  const v = x * 100;
  const a = Math.abs(v);
  const d = digits ?? (a >= 100 ? 0 : a >= 10 ? 1 : 2);
  const s = a.toFixed(d);
  if (!sign) return s + '%';
  return (v > 0 ? '+' : v < 0 ? '-' : '') + s + '%';
}

export function count(x) {
  if (!isNum(x)) return 'n/a';
  return Math.round(x).toLocaleString('en-US');
}

export function compactCount(x) {
  if (!isNum(x)) return 'n/a';
  const a = Math.abs(x);
  if (a >= 1e9) return (x / 1e9).toFixed(2).replace(/\.?0+$/, '') + 'B';
  if (a >= 1e6) return (x / 1e6).toFixed(2).replace(/\.?0+$/, '') + 'M';
  if (a >= 1e4) return (x / 1e3).toFixed(1).replace(/\.?0+$/, '') + 'K';
  return count(x);
}

export function shortAddr(a, n = 4) {
  if (typeof a !== 'string' || a.length <= n * 2 + 1) return a || '';
  return a.slice(0, n) + '…' + a.slice(-n);
}

export function age(hours) {
  if (!isNum(hours)) return 'n/a';
  if (hours < 1) return Math.max(1, Math.round(hours * 60)) + 'm';
  if (hours < 48) return Math.round(hours) + 'h';
  const d = hours / 24;
  if (d < 60) return Math.round(d) + 'd';
  if (d < 730) return Math.round(d / 30.44) + 'mo';
  return (d / 365.25).toFixed(1).replace(/\.0$/, '') + 'y';
}

export function sizeLabel(x) {
  if (!isNum(x)) return 'n/a';
  if (x >= 1e6) return '$' + (x / 1e6).toString().replace(/\.0+$/, '') + 'M';
  if (x >= 1e3) return '$' + (x / 1e3).toString().replace(/\.0+$/, '') + 'k';
  return '$' + x;
}

// Money amounts such as estimated losses: cents below $100, compact above $1k.
export function money(x) {
  if (!isNum(x)) return 'n/a';
  const a = Math.abs(x);
  if (a > 0 && a < 0.01) return (x < 0 ? '-' : '') + '<$0.01';
  if (a < 100) return (x < 0 ? '-$' : '$') + a.toFixed(2);
  if (a < 1000) return (x < 0 ? '-$' : '$') + Math.round(a);
  return usd(x);
}
