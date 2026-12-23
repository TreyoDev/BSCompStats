import { describe, expect, it } from 'vitest';
import { readReplay } from './formats.js';
import { sampleBsor, sampleTarf } from './samples.js';

const run = { playerId: '76561190000000001', playerName: 'Erin', hash: 'ab'.repeat(20), score: 912_345, recordedAt: 1_800_000_000_000 };
const read = { playerId: run.playerId, playerName: 'Erin', hash: 'AB'.repeat(20), mapName: 'Song', difficulty: 'ExpertPlus', mode: 'Standard', endType: 'CLEAR', score: 912_345, recordedAt: run.recordedAt, practice: false };

describe('reading what a replay is of', () => {
  it('a .tarf', () => {
    expect(readReplay(sampleTarf(run))).toEqual({ ...read, ext: 'tarf' });
    expect(readReplay(sampleTarf({ ...run, completion: 2, difficulty: 1 }))).toMatchObject({ endType: 'FAIL', difficulty: 'Easy' });
    expect(readReplay(sampleTarf({ ...run, completion: 3 })).endType).toBe('QUIT');
    expect(readReplay(sampleTarf({ ...run, practice: true })).practice).toBe(true);
    // without a result, the last score it recorded (batches can overlap in time)
    expect(readReplay(sampleTarf({ ...run, footer: false, scoreEvents: [[5, 100], [2_000_000, 912_345], [1_000_000, 500]] }))).toMatchObject({ endType: 'INCOMPLETE', score: 912_345 });
    expect(readReplay(sampleTarf({ ...run, footer: false }))).toMatchObject({ endType: 'INCOMPLETE', score: null });
  });
  it('a .bsor', () => {
    expect(readReplay(sampleBsor(run))).toEqual({ ...read, ext: 'bsor' });
    expect(readReplay(sampleBsor({ ...run, practice: true })).practice).toBe(true);
  });
  it('refuses a damaged, cut off or other file', () => {
    const good = sampleTarf(run);
    const flipped = Buffer.from(good);
    flipped[60]! ^= 1;
    expect(() => readReplay(flipped)).toThrow();
    for (const cut of [10, 30, 100, good.length - 1]) expect(() => readReplay(good.subarray(0, cut)), `cut at ${cut}`).toThrow();
    expect(() => readReplay(sampleBsor(run).subarray(0, 80))).toThrow();
    expect(() => readReplay(Buffer.from('<html>Not found</html>'.repeat(10)))).toThrow('not a replay file');
    expect(() => readReplay(Buffer.alloc(0))).toThrow();
  });
});
