import { describe, expect, it } from 'vitest';
import { readReplayRun } from './replay-run.js';

/** A replay file, written by the format's own description. */
function file(score: number, notes: Array<{ id: number; t: number; type: 0 | 1 | 2 | 3; before?: number; after?: number; off?: number }>, walls: number[] = [], failTime = 0) {
  const out: number[] = [];
  const put = (n: number, set: (v: DataView) => void) => {
    const b = new Uint8Array(n);
    set(new DataView(b.buffer));
    out.push(...b);
  };
  const int = (v: number) => put(4, (d) => d.setInt32(0, v, true));
  const float = (v: number) => put(4, (d) => d.setFloat32(0, v, true));
  const str = (v: string) => (int(v.length), out.push(...new TextEncoder().encode(v)));
  int(0x442d3d69); out.push(1, 0);
  for (const s of ['1', '1', '0', '1', 'P', 'pc', 'x', 'x', 'x', 'AB', 'Song', 'M', 'Hard']) str(s);
  int(score); str('Standard'); str('Env'); str(failTime ? 'NF' : ''); float(18); out.push(0); for (const v of [1.7, 0, failTime, 0]) float(v);
  out.push(1); int(2); out.push(...new Array(2 * 92).fill(0)); // frames
  out.push(2); int(notes.length);
  for (const n of notes) {
    int(n.id); float(n.t); float(n.t - 1); int(n.type);
    if (n.type < 2) {
      out.push(1, 1, 1, 0);
      for (let i = 0; i < 4; i++) float(0); // speed, direction
      int(0); float(0); float(0);
      for (let i = 0; i < 6; i++) float(0); // cut point, normal
      float(n.off ?? 0); float(0); float(n.before ?? 1); float(n.after ?? 1);
    }
  }
  out.push(3); int(walls.length);
  for (const t of walls) { int(0); float(1); float(t); float(t); }
  out.push(4); int(0); out.push(5); int(0);
  return new Uint8Array(out);
}
// ids: kind of note, lane, row, colour, direction
const LEFT = 30_001, RIGHT = 30_011;

describe('a run, note by note', () => {
  it('scores as the game does, multiplier and all', () => {
    const r = readReplayRun(file(115 + 2 * 115 * 4 + 4 * 115, Array.from({ length: 6 }, (_, i) => ({ id: i % 2 ? RIGHT : LEFT, t: i + 1, type: 0 as const }))))!;
    expect(r.events.map((e) => e.score)).toEqual([115, 345, 575, 805, 1035, 1495]);
    expect(r).toMatchObject({ exact: true, maxCombo: 6, misses: 0, left: 115, right: 115 });
    expect(r.events.at(-1)!.max).toBe(1495);
  });

  it('a miss, a bad cut, a bomb and a wall each end the combo', () => {
    const r = readReplayRun(file(0, [
      { id: LEFT, t: 1, type: 0, before: 0.5, off: 0.1 }, { id: RIGHT, t: 2, type: 2 }, { id: LEFT, t: 3, type: 1 }, { id: 30_099, t: 4, type: 3 }, { id: RIGHT, t: 6, type: 0 },
    ], [5]))!;
    expect(r).toMatchObject({ misses: 1, badCuts: 1, bombs: 1, walls: 1, maxCombo: 1, exact: false });
    expect(r.events.map((e) => [e.kind, e.combo, e.mistakes])).toEqual([['hit', 1, 0], ['miss', 0, 1], ['bad', 0, 2], ['bomb', 0, 3], ['wall', 0, 4], ['hit', 1, 4]]);
    expect(r.events[0]!.cut).toBe(35 + 30 + 10);
  });

  it('knows arcs and chains, and No Fail', () => {
    const one = (id: number, before = 0, after = 0) => readReplayRun(file(0, [{ id, t: 1, type: 0, before, after }]))!.events[0]!;
    expect([one(40_001), one(50_001), one(60_001, 1), one(70_001)].map((e) => [e.cut, e.of])).toEqual([[45, 115], [85, 115], [85, 85], [20, 20]]);
    expect(readReplayRun(file(58, [{ id: LEFT, t: 1, type: 0 }], [], 9))!.exact).toBe(true);
  });

  it('is null for something else, and reads what there is of a cut-off file', () => {
    expect(readReplayRun(new Uint8Array([1, 2, 3, 4, 5, 6]))).toBeNull();
    const whole = file(0, [{ id: LEFT, t: 1, type: 0 }, { id: RIGHT, t: 2, type: 0 }]);
    expect(readReplayRun(whole.subarray(0, whole.length - 60))!.events).toHaveLength(1);
  });
});
