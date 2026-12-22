/**
 * The order a bracket's matches are played in.
 *
 * By their times where they have them. Without any, round by round so that every match comes after the ones
 * feeding it and the two sides of a double elimination take turns: winners round 1, losers round 1, winners
 * round 2, losers round 2, winners round 3, losers round 3, ... and the grand final. A match with no time yet
 * (a first-round slot nobody has claimed) goes just before the first timed match of a later round.
 */
export interface Scheduled {
  key: string;
  section: string;
  round: number;
  position: number;
  scheduledAt: string | null;
}

/** Where a round comes, as a number to sort by. Losers rounds count 1, 2, 3...; winners rounds fall between them. */
export function stageOf({ section, round }: Pick<Scheduled, 'section' | 'round'>): number {
  if (section === 'GF') return Infinity;
  if (section !== 'W') return round;
  // Round 1 feeds losers round 1, round 2 losers round 2, and from then on a losers round of survivors lies between.
  return round === 1 ? 0 : round === 2 ? 1.5 : 2 * round - 3.5;
}

/** Slot key -> its place in the playing order, 1 first. */
export function playingOrder(slots: readonly Scheduled[]): Map<string, number> {
  const rows = slots.map((s) => ({ ...s, stage: stageOf(s), at: s.scheduledAt ? Date.parse(s.scheduledAt) : NaN }));
  const timed = rows.filter((r) => !Number.isNaN(r.at));
  const when = (r: (typeof rows)[number]) =>
    Number.isNaN(r.at) ? Math.min(Infinity, ...timed.filter((t) => t.stage > r.stage).map((t) => t.at)) - 1 : r.at;
  const by = (a: number, b: number) => (a === b ? 0 : a < b ? -1 : 1); // not a - b: Infinity - Infinity is NaN
  return new Map(
    rows
      .map((r) => ({ r, at: when(r) }))
      .sort((x, y) => by(x.at, y.at) || by(x.r.stage, y.r.stage) || x.r.position - y.r.position)
      .map(({ r }, i) => [r.key, i + 1]),
  );
}
