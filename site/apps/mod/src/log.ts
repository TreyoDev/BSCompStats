/** Structured-ish logging. Docker collects stdout, so that is where it goes. */
const stamp = () => new Date().toISOString();
/** Games choose some of what is logged (an id, a version): it stays on its line. */
const line = (s: string) => s.replace(/[\0-\x1f\x7f-\x9f]/g, ' ');

export const log = {
  info: (msg: string, extra?: unknown) =>
    console.log(`${stamp()} INFO  ${line(msg + fmt(extra))}`),
  warn: (msg: string, extra?: unknown) =>
    console.warn(`${stamp()} WARN  ${line(msg + fmt(extra))}`),
  error: (msg: string, extra?: unknown) =>
    console.error(`${stamp()} ERROR ${line(msg + fmt(extra))}`),
};

function fmt(extra: unknown): string {
  if (extra === undefined) return '';
  if (extra instanceof Error) return ` - ${extra.message}`;
  return ` ${JSON.stringify(extra)}`;
}
