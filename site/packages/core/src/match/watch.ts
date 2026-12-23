/** Watching a whole map back: every player's run at one moment of the song, and what happened between the two teams. */

/** A run's events, small enough to send to a page: [song seconds, what, hand, score, most possible, combo, mistakes]. */
export type WatchEvent = [t: number, kind: number, hand: number, score: number, max: number, combo: number, mistakes: number];
export const WATCH_KINDS = ['hit', 'miss', 'bad', 'bomb', 'wall'] as const;

export const toWatchEvents = (events: ReadonlyArray<{ t: number; kind: (typeof WATCH_KINDS)[number]; hand: 0 | 1 | null; score: number; max: number; combo: number; mistakes: number }>): WatchEvent[] =>
  events.map((e) => [Math.round(e.t * 1000) / 1000, WATCH_KINDS.indexOf(e.kind), e.hand ?? -1, e.score, e.max, e.combo, e.mistakes]);

/** How the run stood at `t`: the last event by then, or null before the first. */
export function standingAt(events: readonly WatchEvent[], t: number): WatchEvent | null {
  let lo = 0, hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (events[mid]![0] <= t) lo = mid + 1;
    else hi = mid;
  }
  return events[lo - 1] ?? null;
}

/**
 * Everyone's score at `t`, counted up to the same note. Players cut the same note some milliseconds apart, and whoever is
 * first is not ahead for it. One whose run is over (they quit, or failed out) keeps the score they had.
 */
export const scoresTogether = (runs: ReadonlyArray<readonly WatchEvent[]>, t: number): number[] => together(runs, t).map((e) => e?.[3] ?? 0);

/** The most one player could have had by the note `scoresTogether` counts to. 0 before the first. */
export const mostTogether = (runs: ReadonlyArray<readonly WatchEvent[]>, t: number): number => Math.max(0, ...together(runs, t).map((e) => e?.[4] ?? 0));

function together(runs: ReadonlyArray<readonly WatchEvent[]>, t: number): Array<WatchEvent | null> {
  const at = runs.map((r) => standingAt(r, t));
  const going = at.flatMap((e, i) => (t > (runs[i]!.at(-1)?.[0] ?? 0) + 1 ? [] : [e?.[4] ?? 0]));
  const common = going.length ? Math.min(...going) : Infinity;
  return runs.map((run, i) => {
    if ((at[i]?.[4] ?? 0) <= common) return at[i] ?? null;
    // the last note by which no more could be had than that
    let lo = 0, hi = run.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (run[mid]![4] <= common) lo = mid + 1;
      else hi = mid;
    }
    return run[lo - 1] ?? null;
  });
}

/** Points the first team is ahead by (behind: below zero), every `step` seconds. */
export function leadOverTime(a: ReadonlyArray<readonly WatchEvent[]>, b: ReadonlyArray<readonly WatchEvent[]>, duration: number, step = 0.5): Array<[t: number, lead: number]> {
  return Array.from({ length: Math.floor(duration / step) + 1 }, (_, i) => {
    const lead = scoresTogether([...a, ...b], i * step).reduce((n, v, k) => n + (k < a.length ? v : -v), 0);
    return [i * step, lead];
  });
}

export interface Swing {
  from: number;
  to: number;
  /** Points the first team gained on the second; below zero, the second on the first. */
  gain: number;
}

/** The moments that moved the match most: the largest changes of the lead within `seconds`, none overlapping, in the order they came. */
export function biggestSwings(lead: ReadonlyArray<readonly [number, number]>, { count = 4, seconds = 8, least = 5000 } = {}): Swing[] {
  const span = lead.length > 1 ? Math.max(1, Math.round(seconds / (lead[1]![0] - lead[0]![0]))) : 1;
  const all = lead.slice(span).map(([to, now], i): Swing => ({ from: lead[i]![0], to, gain: now - lead[i]![1] }));
  all.sort((x, y) => Math.abs(y.gain) - Math.abs(x.gain));
  const picked: Swing[] = [];
  for (const s of all) {
    if (picked.length === count || Math.abs(s.gain) < least) break;
    if (picked.every((p) => s.to <= p.from || s.from >= p.to)) picked.push(s);
  }
  return picked.sort((x, y) => x.from - y.from);
}

/** How often the lead went from one team to the other. */
export function leadChanges(lead: ReadonlyArray<readonly [number, number]>): number {
  let side = 0, n = 0;
  for (const [, v] of lead) {
    const now = Math.sign(v);
    if (now && side && now !== side) n++;
    if (now) side = now;
  }
  return n;
}
