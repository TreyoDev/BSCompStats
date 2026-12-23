import { describe, expect, it } from 'vitest';
import { biggestSwings, leadChanges, leadOverTime, mostTogether, scoresTogether, standingAt, type WatchEvent } from './watch.js';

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
    const lead = leadOverTime([run(900)], [run(900, [], 0.3)], 62);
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
    const lead = leadOverTime([run(900, [40, 41, 42, 43])], [run(900, [10, 11])], 61);
    expect(leadChanges(lead)).toBe(1);
    const swings = biggestSwings(lead, { least: 1000 });
    expect(swings.map((s) => Math.sign(s.gain))).toEqual([1, -1]);
    expect(swings.map((s) => s.gain)).toEqual([1800, -3600]);
    expect(swings[0]!.to).toBeLessThanOrEqual(swings[1]!.from);
    expect(biggestSwings(lead, { least: 1e6 })).toEqual([]);
    expect(biggestSwings([], {})).toEqual([]);
  });
});
