import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readReplayFile, runOfReplay } from '@bscs/core/beatleader';
import { convertReplay, joinBatches, splitBatches } from './convert.js';
import { MAX_BATCH_BYTES, readPlayBatch, writePlayBatch, type PlayBatch } from './play.js';

const example = (file: string) => new Uint8Array(readFileSync(new URL(`../protocol/examples/${file}`, import.meta.url)));
const T0 = 1767999600000;
const read = (bytes: Uint8Array, quit = false): PlayBatch[] => splitBatches(convertReplay(bytes, { runId: 'mm1', startedAt: T0, quit })!)!.map((b) => {
  expect(b.length).toBeLessThanOrEqual(MAX_BATCH_BYTES);
  return readPlayBatch(b)!;
});
/** What every play has to be, whoever recorded it: whole, without a hole, and at its end what the file's own notes add up to. */
function check(bytes: Uint8Array) {
  const batches = read(bytes), file = readReplayFile(bytes)!, run = runOfReplay(file);
  batches.forEach((b, i) => {
    expect(b).toMatchObject({ seq: i, last: i === batches.length - 1, runId: 'mm1' });
    if (i) expect([b.from, b.at >= batches[i - 1]!.at]).toEqual([batches[i - 1]!.to, true]);
    for (const p of b.poses) expect(p.time >= b.from && p.time <= b.to).toBe(true);
  });
  const numbers = batches.flatMap((b) => b.numbers), notes = batches.flatMap((b) => b.notes), last = numbers.at(-1)!, event = run.events.at(-1);
  expect(last).toMatchObject({ score: event?.score ?? 0, maxSoFar: event?.max ?? 0, combo: event?.combo ?? 0, misses: run.misses + run.badCuts });
  expect(Math.max(...numbers.map((n) => n.combo))).toBe(run.maxCombo);
  expect(['good', 'bad', 'miss', 'bomb'].map((end) => notes.filter((n) => n.end === end).length)).toEqual([0, 1, 2, 3].map((type) => file.notes.filter((n) => n.type === type).length));
  return { batches, numbers, notes, file, run, last };
}

interface Note { id: number; t: number; type?: number }
/** A replay file, as PROTOCOL.md lays it out. */
function bsor({ notes = [], frames = [0, 1], heights = [], pauses = [], modifiers = '', failTime = 0, hash = 'AB'.repeat(20), platform = 'steam' }: { notes?: Note[]; frames?: number[]; heights?: Array<[number, number]>; pauses?: Array<[number, number]>; modifiers?: string; failTime?: number; hash?: string; platform?: string }) {
  const out: Buffer[] = [];
  const int = (...v: number[]) => v.forEach((n) => { const b = Buffer.alloc(4); b.writeInt32LE(n); out.push(b); });
  const float = (...v: number[]) => v.forEach((n) => { const b = Buffer.alloc(4); b.writeFloatLE(n); out.push(b); });
  const str = (s: string) => { int(Buffer.byteLength(s)); out.push(Buffer.from(s)); };
  const bytes = (...v: number[]) => out.push(Buffer.from(v));
  int(0x442d3d69); bytes(1, 0);
  for (const s of ['0.9', '1.40.8', '0', '1', 'P', platform, 'x', 'x', 'x', hash, 'Song', 'M', 'Hard']) str(s);
  int(0); str('Standard'); str('Env'); str(modifiers); float(18); bytes(1); float(1.7, 0, failTime, 0);
  bytes(1); int(frames.length); for (const t of frames) { float(t); int(90); for (let i = 0; i < 21; i++) float(NaN); }
  bytes(2); int(notes.length);
  for (const n of notes) {
    int(n.id); float(n.t, n.t); int(n.type ?? 0);
    if ((n.type ?? 0) < 2) { bytes(1, 1, 1, 0); float(NaN, 0, -1, 0); int(1); for (let i = 0; i < 8; i++) float(0); float(0, 0, 1, 1); }
  }
  bytes(3); int(0);
  bytes(4); int(heights.length); for (const [t, h] of heights) float(h, t);
  bytes(5); int(pauses.length); for (const [t, s] of pauses) { int(s, 0); float(t); }
  return new Uint8Array(Buffer.concat(out));
}
const at = (n: number, every: number) => Array.from({ length: n }, (_, i) => i * every);

describe('a stored replay as batches', () => {
  it('is what the example says, byte for byte but for spaces in the JSON', () => {
    const wanted = JSON.parse(Buffer.from(example('plays.json')).toString());
    expect(read(example('replay.bsor'))).toEqual(wanted);
    expect(splitBatches(example('plays.bin'))!.map(readPlayBatch)).toEqual(wanted);
    expect(Buffer.from(convertReplay(example('replay.bsor'), { runId: 'mm1', startedAt: T0, quit: false })!)).toEqual(Buffer.from(example('plays.bin')));
    expect(joinBatches((wanted as PlayBatch[]).map(writePlayBatch))).toEqual(example('plays.bin'));
    check(example('replay.bsor'));
  });

  it('counts as the game does', () => {
    const { numbers, last } = check(bsor({ notes: at(20, 0.1).map((t, i) => ({ id: 31_001, t, type: i === 15 ? 2 : i === 17 ? 1 : 0 })), frames: at(180, 1 / 90) }));
    // 1 for one, 2 for four, 4 for eight, then 8; halved by each mistake
    expect(numbers.map((n) => n.multiplier).join('')).toBe('12222444444448844222');
    expect(numbers[14]).toMatchObject({ combo: 15, misses: 0, progress: 0, multiplier: 8 });
    expect(last).toMatchObject({ misses: 2, combo: 2, failed: false });
    expect(last.energy).toBeCloseTo(0.5 + 0.15 - 0.15 + 0.01 - 0.1 + 0.02, 3);
  });

  it('one pose for each 1/60 s, nothing that is no number, and heights only when they change', () => {
    const { batches } = check(bsor({ frames: at(1440, 1 / 144), heights: [[0, 1.5], [0.1, 1.5], [0.2, 1.75], [0.3, 1.75]] }));
    const poses = batches.flatMap((b) => b.poses);
    expect(poses.length).toBeGreaterThan(590);
    expect(poses.length).toBeLessThanOrEqual(601);
    expect(poses[5]!.head).toEqual({ position: [0, 0, 0], rotation: [0, 0, 0, 0] });
    expect(batches.flatMap((b) => b.heights)).toEqual([{ time: 0, height: 1.5 }, { time: 0.2, height: 1.75 }]);
    expect(batches[0]!.begin).toMatchObject({ hash: 'ab'.repeat(20), leftHanded: true, height: 1.7, colors: null, startedAt: T0, mod: { platform: 'pc' } });
    expect(read(bsor({ platform: 'oculus' }))[0]!.begin!.mod.platform).toBe('quest');
  });

  it('any number of notes at one moment, in batches that are never too large', () => {
    const { batches, numbers } = check(bsor({ notes: at(1000, 0).map(() => ({ id: 30_001, t: 0.6, type: 2 })), frames: at(90, 1 / 90) }));
    expect(batches.length).toBeGreaterThan(12);
    expect(numbers.filter((n) => n.time === 0.6)).toHaveLength(1);
  });

  it('real time goes on in a pause, and runs with the speed', () => {
    const { batches } = check(bsor({ frames: at(200, 0.01), pauses: [[0.5, 7], [1, 3]], modifiers: 'FS' }));
    expect(batches.flatMap((b) => b.pauses).map((p) => [Math.round(p.at - T0), p.time, p.paused])).toEqual([[417, 0.5, true], [7417, 0.5, false], [7833, 1, true], [10_833, 1, false]]);
    expect(Math.round(batches.at(-1)!.at - T0)).toBe(Math.round(10_000 + (batches.at(-1)!.to * 1000) / 1.2));
  });

  it('No Fail, failing and leaving', () => {
    const missed = (n: number) => at(n, 0.1).map((t) => ({ id: 30_001, t, type: 2 }));
    const end = (o: Parameters<typeof bsor>[0], quit = false) => { const b = read(bsor(o), quit); return [b.at(-1)!.end!.end, b.flatMap((x) => x.numbers).find((n) => n.failed)?.time, b.flatMap((x) => x.numbers).at(-1)!.energy > 0]; };
    expect(end({ notes: missed(6), modifiers: 'NF' })).toEqual(['clear', expect.closeTo(0.3), false]);
    expect(end({ notes: missed(6), modifiers: 'NF', failTime: 0.45 })).toEqual(['clear', expect.closeTo(0.5), false]);
    // the file does not say they failed: they did not, whatever the sums here say
    expect(end({ notes: missed(6) })).toEqual(['clear', undefined, true]);
    expect(end({ notes: missed(4), failTime: 0.3 })).toEqual(['fail', undefined, false]);
    expect(end({ notes: missed(1) }, true)).toEqual(['quit', undefined, true]);
  });

  it('is nothing for what cannot be shown, and never throws', () => {
    const none = (b: Uint8Array) => convertReplay(b, { runId: 'mm1', startedAt: T0, quit: false });
    expect(none(new Uint8Array(100))).toBeNull();
    expect(none(bsor({ frames: [] }))).toBeNull();
    expect(none(bsor({ hash: 'custom' }))).toBeNull();
    expect(none(bsor({ notes: [{ id: 30_001, t: 1e30 }] }))).toBeNull();
    expect(none(bsor({ notes: [{ id: 30_001, t: NaN }] }))).toBeNull();
    expect(none(bsor({ notes: [{ id: 30_001, t: 1, type: 7 }] }))).toBeNull();
    const whole = bsor({ notes: at(5, 0.1).map((t) => ({ id: 30_001, t })), heights: [[0, 1]], pauses: [[0.2, 3]] });
    for (let i = 0; i < whole.length; i += 3) {
      none(whole.subarray(0, i));
      const broken = whole.slice();
      broken[i] = 255 - broken[i]!;
      const body = none(broken);
      if (body) expect(splitBatches(body)!.every((b) => readPlayBatch(b))).toBe(true);
    }
  });
});

// Real ones are other people's and not in here: REPLAY_SAMPLES=<folder of .bsor files>
const samples = process.env.REPLAY_SAMPLES;
describe.skipIf(!samples)('real replays', () => {
  it.each(samples ? readdirSync(samples).filter((f) => f.endsWith('.bsor')) : [])('%s: the score, misses and combo of the file', (name) => {
    const { file, run, last } = check(new Uint8Array(readFileSync(join(samples!, name))));
    expect(run.exact).toBe(true);
    expect([last.score, Math.round(last.score / 2)]).toContain(file.info.score);
  });
});
