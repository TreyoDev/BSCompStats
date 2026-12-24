import { mapScale, pointsForRaw, rawCurve } from './points.js';
import type { Scoring } from './scoring.js';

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

/** A run as it is watched. `failedAt`: when No Fail was needed, in seconds; null when it was not. */
export interface WatchRun {
  events: readonly WatchEvent[];
  failedAt: number | null;
}
/** What a map is decided on: the match's scoring, and the map's perfect accuracy where one is known. */
export interface Deciding {
  scoring: Pick<Scoring, 'mode' | 'curve' | 'doubleFails'>;
  perfectAcc: number | null;
}

export interface TeamStanding {
  /** Added up, a failed run halved unless fails count double. */
  score: number;
  /** Average so far. */
  accuracy: number;
  /** Match points for the accuracy so far, averaged over the team. Null where the map is decided on accuracy. */
  points: number | null;
}

/**
 * How both teams stand at `t`, by what decides the map: under match points each player's accuracy goes through the curve
 * before it is averaged, so the team with fewer points of score can be the one ahead. A map without a perfect accuracy is
 * scaled as though 100% were perfect.
 */
export function teamsAt(teams: readonly [readonly WatchRun[], readonly WatchRun[]], t: number, by: Deciding): [TeamStanding, TeamStanding] {
  const runs = [...teams[0], ...teams[1]];
  const events = runs.map((r) => r.events);
  const at = scoresTogether(events, t), most = mostTogether(events, t);
  const counted = runs.map((r, i) => (r.failedAt != null && t >= r.failedAt && !by.scoring.doubleFails ? at[i]! / 2 : at[i]!));
  const team = (from: number, n: number): TeamStanding => {
    const own = counted.slice(from, from + n);
    const accs = own.map((v) => (most ? v / most : 1));
    const mean = (v: number[]) => (n ? v.reduce((a, b) => a + b, 0) / n : 0);
    const { curve } = by.scoring;
    return {
      score: Math.round(own.reduce((a, b) => a + b, 0)),
      accuracy: mean(accs),
      points: by.scoring.mode === 'MATCH_POINTS' ? pointsForRaw(mean(accs.map((a) => rawCurve(a, curve))), mapScale(by.perfectAcc || 1, curve), curve) : null,
    };
  };
  return [team(0, teams[0].length), team(teams[0].length, teams[1].length)];
}

/**
 * How far the first team is ahead (behind: below zero), every `step` seconds, in what decides the map. Match points are
 * for the accuracy so far, which swings wildly over the first few notes, so they count by how much of the map has been
 * played, as scores do by themselves. Who is ahead is the same either way, and the end is the result.
 */
export function leadOverTime(teams: readonly [readonly WatchRun[], readonly WatchRun[]], duration: number, by: Deciding, step = 0.5): Array<[t: number, lead: number]> {
  const events = [...teams[0], ...teams[1]].map((r) => r.events);
  const whole = Math.max(1, ...events.map((e) => e.at(-1)?.[4] ?? 0));
  return Array.from({ length: Math.floor(duration / step) + 1 }, (_, i) => {
    const t = i * step;
    const [a, b] = teamsAt(teams, t, by);
    return [t, a.points != null && b.points != null ? (a.points - b.points) * (mostTogether(events, t) / whole) : a.score - b.score];
  });
}

export interface Swing {
  from: number;
  to: number;
  /** What the first team gained on the second, as the lead is counted; below zero, the second on the first. */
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
