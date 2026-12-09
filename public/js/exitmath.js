// Exit math shared by the server and the browser.
// Constant-product estimate: selling S dollars into a pool whose exit side holds L dollars
// returns S * L / (L + S), so the average price impact is S / (L + S).
export function impactFor(size, exitLiq) {
  if (!(typeof size === 'number' && Number.isFinite(size)) || size <= 0) return null;
  if (!(typeof exitLiq === 'number' && Number.isFinite(exitLiq)) || exitLiq <= 0) return null;
  return size / (exitLiq + size);
}
export function sizeForImpact(p, exitLiq) {
  if (!(typeof exitLiq === 'number' && Number.isFinite(exitLiq)) || exitLiq <= 0 || !(p > 0 && p < 1)) return null;
  return exitLiq * p / (1 - p);
}
