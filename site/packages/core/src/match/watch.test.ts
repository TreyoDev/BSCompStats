import { describe, expect, it } from 'vitest';
import { mapResult, type Scoring } from './scoring.js';
import { biggestSwings, leadChanges, leadOverTime, mostTogether, scoresTogether, standingAt, teamsAt, type WatchEvent, type WatchRun } from './watch.js';

const curve = { slope: 80, padding: 0.03, perfectPoints: 10 };
const byScore = { scoring: { mode: 'ACCURACY', curve, doubleFails: false } as Scoring, perfectAcc: null };
const as = (events: WatchEvent[], failedAt: number | null = null): WatchRun => ({ events, failedAt });

/** One note a second worth `each`, except those missed. */
const run = (each: number, missed: number[] = [], late = 0): WatchEvent[] => {
  let score = 0, mistakes = 0;
  return Array.from({ length: 60 }, (_, i) => {
    const miss = missed.includes(i);
    if (miss) mistakes++;
    else score += each;
    return [i + 1 + late, miss ? 1 : 0, 0, score, (i + 1) * 1000, 0, mistakes];
  });
};

describe('watching a map back', () => {
  it('knows how a run stood at any moment', () => {
    const r = run(900, [2]);
    expect(standingAt(r, 0.5)).toBeNull();
    expect(standingAt(r, 1)?.[3]).toBe(900);
    expect(standingAt(r, 3.9)?.slice(3)).toEqual([1800, 3000, 0, 1]);
    expect(standingAt(r, 999)?.[3]).toBe(59 * 900);
  });

  it('gives nobody the lead for cutting the same notes a moment earlier', () => {
    const lead = leadOverTime([[as(run(900))], [as(run(900, [], 0.3))]], 62, byScore);
    expect(lead.every(([, v]) => v === 0)).toBe(true);
    expect(leadChanges(lead)).toBe(0);
  });

  it('counts what could be had up to the same note as the scores', () => {
    const runs = [run(900), run(800, [], 0.3)];
    expect(mostTogether(runs, 0.5)).toBe(0);
    // the second has not cut the tenth note yet
    expect(scoresTogether(runs, 10.1)).toEqual([8100, 7200]);
    expect(mostTogether(runs, 10.1)).toBe(9000);
    // one who stopped half way is measured against the whole song
    expect(mostTogether([run(900), run(900).slice(0, 30)], 60)).toBe(60_000);
  });

  it('keeps the score of someone who stopped, and goes on for the rest', () => {
    const quit = run(900).slice(0, 10);
    expect(scoresTogether([quit, run(900)], 30)).toEqual([9000, 27000]);
  });

  it('finds the moments that turned it, and who gained', () => {
    const lead = leadOverTime([[as(run(900, [40, 41, 42, 43]))], [as(run(900, [10, 11]))]], 61, byScore);
    expect(leadChanges(lead)).toBe(1);
    const swings = biggestSwings(lead, { least: 1000 });
    expect(swings.map((s) => Math.sign(s.gain))).toEqual([1, -1]);
    expect(swings.map((s) => s.gain)).toEqual([1800, -3600]);
    expect(swings[0]!.to).toBeLessThanOrEqual(swings[1]!.from);
    expect(biggestSwings(lead, { least: 1e6 })).toEqual([]);
    expect(biggestSwings([], {})).toEqual([]);
  });

  // a real match, scored in match points with fails counted in full: accuracy and whether they failed
  type Played = [name: string, perfect: number, a: Array<[number, boolean]>, b: Array<[number, boolean]>, points: [string, string]];
  const played: Played[] = [
    ['Everything Black', 0.9850245, [[0.95295, false], [0.971976, false]], [[0.968974, false], [0.950466, false]], ['9.11', '9.02']],
    ['Qrestfall', 0.9709797, [[0.880725, false], [0.367528, true]], [[0.825926, false], [0.620571, true]], ['5.67', '6.47']],
    ['Count down 321', 0.9741418, [[0.652252, true], [0.940304, false]], [[0.846384, true], [0.897631, true]], ['7.34', '7.94']],
    ["It's me", 0.97834635, [[0.9342, false], [0.834487, false]], [[0.883152, false], [0.905084, false]], ['8.02', '8.07']],
    ['Twisted Drop Party', 0.9914787, [[0.966433, false], [0.974702, false]], [[0.966074, false], [0.983844, false]], ['8.97', '9.17']],
    // more score, and still behind: one very high accuracy is worth more than two good ones
    ['made up', 0.98, [[0.93, false], [0.93, false]], [[0.99, false], [0.865, false]], ['8.56', '9.11']],
  ];
  for (const doubleFails of [true, false]) {
    it.each(played)(`ends with who won the map, fails counting ${doubleFails ? 'in full' : 'half'}: %s`, (_, perfectAcc, a, b, points) => {
      const scoring: Scoring = { mode: 'MATCH_POINTS', curve, doubleFails };
      const by = { scoring, perfectAcc };
      const side = (of: Array<[number, boolean]>) => of.map(([acc, failed]) => as(run(acc * 1000), failed ? 20 : null));
      const teams = [side(a), side(b)] as const;
      const result = mapResult([a, b].flatMap((of, s) => of.map(([accuracy, failed], i) => ({ teamId: 'ab'[s]!, playerId: `${s}${i}`, score: accuracy * 1e6, accuracy, failed }))), ['a', 'b'], scoring, perfectAcc);
      const end = teamsAt(teams, 60, by);
      expect(end[0].points).toBeCloseTo(result.teams.a!.points!);
      expect(end[1].points).toBeCloseTo(result.teams.b!.points!);
      if (doubleFails) expect(end.map((x) => x.points!.toFixed(2))).toEqual(points);
      const lead = leadOverTime(teams, 60, by);
      expect(lead.at(-1)![1]).toBeCloseTo(end[0].points! - end[1].points!);
      expect(lead.at(-1)![1] > 0 ? 'a' : 'b').toBe(result.winnerId);
    });
  }

  it('halves a failed run from where it failed, unless fails count in full', () => {
    const teams = [[as(run(900), 30)], [as(run(500))]] as const;
    const at = (t: number, doubleFails: boolean) => teamsAt(teams, t, { ...byScore, scoring: { ...byScore.scoring, doubleFails } }).map((x) => x.score);
    expect(at(29, false)).toEqual([26100, 14500]);
    expect(at(30, false)).toEqual([13500, 15000]);
    expect(at(30, true)).toEqual([27000, 15000]);
    expect(teamsAt(teams, 30, byScore)[0]).toMatchObject({ points: null, accuracy: 0.45 });
  });

  it('does not make the first notes the turning points of a map in match points', () => {
    const lead = leadOverTime([[as(run(900, [1, 40, 41, 42, 43]))], [as(run(900))]], 61, { scoring: { mode: 'MATCH_POINTS', curve }, perfectAcc: 0.98 });
    expect(biggestSwings(lead, { count: 1, least: 0.025 })[0]!.from).toBeGreaterThan(30);
  });
});
