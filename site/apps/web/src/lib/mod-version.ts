/** Which of two mod versions is the older: below 0 when `a` is. "0.1.9" is before "0.1.10", and "0.2.0-beta" before "0.2.0". */
export function compareVersions(a: string, b: string): number {
  const read = (v: string) => {
    const [numbers = '', ...rest] = v.replace(/^v/i, '').split('-');
    return { parts: numbers.split('.').map((n) => Number.parseInt(n, 10) || 0), pre: rest.join('-') };
  };
  const [x, y] = [read(a), read(b)];
  for (let i = 0; i < Math.max(x.parts.length, y.parts.length); i++) {
    const by = (x.parts[i] ?? 0) - (y.parts[i] ?? 0);
    if (by) return by;
  }
  if (!x.pre || !y.pre) return Number(!x.pre) - Number(!y.pre);
  return x.pre.localeCompare(y.pre, 'en', { numeric: true });
}
