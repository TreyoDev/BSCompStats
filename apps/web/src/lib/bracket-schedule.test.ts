import { describe, expect, it } from 'vitest';
import { doubleElimination } from '@bscs/core/bracket';
import { playingOrder, stageOf } from './bracket-schedule';

const bracket = (teams: number, times: Record<string, string> = {}) =>
  doubleElimination(teams).map((n) => ({ ...n, scheduledAt: times[n.key] ?? null }));
const keys = (order: Map<string, number>) => [...order].sort((a, b) => a[1] - b[1]).map(([k]) => k);
const sat = (hm: string) => `2027-01-09T${hm}:00-06:00`;
const EIGHT = ['W1-1', 'W1-2', 'W1-3', 'W1-4', 'L1-1', 'L1-2', 'W2-1', 'W2-2', 'L2-1', 'L2-2', 'W3-1', 'L3-1', 'L4-1', 'GF1-1'];

describe('the order a bracket is played in', () => {
  it('without times: the MSU winter order, matches 1 to 14', () => {
    expect(keys(playingOrder(bracket(8)))).toEqual(EIGHT);
  });
  it('first-round matches go by the time they claimed, wherever they are in the bracket', () => {
    const order = keys(playingOrder(bracket(8, { 'W1-3': sat('17:30'), 'W1-1': sat('18:00'), 'W1-4': sat('18:30'), 'W1-2': sat('19:00'), 'L1-1': sat('19:30') })));
    expect(order.slice(0, 5)).toEqual(['W1-3', 'W1-1', 'W1-4', 'W1-2', 'L1-1']);
  });
  it('first-round matches with no time yet still come before the later rounds that have one', () => {
    const later = Object.fromEntries(EIGHT.slice(4).map((k, i) => [k, sat(`${19 + Math.floor(i / 2)}:${i % 2 ? '30' : '00'}`)]));
    expect(keys(playingOrder(bracket(8, later)))).toEqual(EIGHT);
  });
  it('never puts a match before one that feeds it, in any size', () => {
    for (const teams of [2, 3, 4, 6, 8, 16, 32, 64]) {
      const nodes = bracket(teams);
      const order = playingOrder(nodes);
      for (const n of nodes) for (const s of [n.a, n.b]) {
        const from = 'winnerOf' in s ? s.winnerOf : 'loserOf' in s ? s.loserOf : null;
        if (from) expect(order.get(from)!, `${teams}: ${from} before ${n.key}`).toBeLessThan(order.get(n.key)!);
      }
    }
    expect(stageOf({ section: 'GF', round: 1 })).toBe(Infinity);
  });
});
