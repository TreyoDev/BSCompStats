// npx vitest run apps/worker/src/ta/repeat-map.test.ts   (not part of `npm test`, which runs the core package's)
import { beforeEach, describe, expect, it } from 'vitest';
import { forgetPlayed, markPlayed, playedBefore, replayWarning, replaying, restorePlayed } from './repeat-map.js';

const LEVEL = 'custom_level_ABCDEF0123456789ABCDEF0123456789ABCDEF01';
beforeEach(() => forgetPlayed());

describe('a map played before on the same TA connection', () => {
  it('is known for that connection only, in a match or the free room, whatever the case of the hash', () => {
    markPlayed(['old-a', 'old-b'], LEVEL);
    const players = [{ guid: 'old-a', name: 'Ann' }, { guid: 'new-b', name: 'Bob' }, { guid: null, name: 'Cy' }];
    expect(replaying(players, LEVEL).map((p) => p.name)).toEqual(['Ann']);
    expect(replaying(players, LEVEL.toLowerCase()).map((p) => p.name)).toEqual(['Ann']);
    expect(replaying(players, 'custom_level_0000000000000000000000000000000000000000')).toEqual([]);
    // reopening TA in game gives the player a new guid: nothing is held against it
    expect(playedBefore('new-a', LEVEL)).toBe(false);
  });

  it('says who has to reconnect, and that staff can start anyway', () => {
    expect(replayWarning([])).toBeNull();
    expect(replayWarning(['Ann'])).toMatch(/^Ann already played this map/);
    expect(replayWarning(['Ann', 'Bob'])).toMatch(/Ann, Bob .*those games.*Start anyway/);
    expect(replayWarning(['Ann'])!.length).toBeLessThan(500);
  });

  it('is still known after the worker restarts, and keeps being written', async () => {
    const kept = new Map<string, string[]>();
    const store = {
      load: async () => [...kept.entries()],
      add: async (guid: string, levelId: string) => void kept.set(guid, [...(kept.get(guid) ?? []), levelId]),
    };
    await restorePlayed(store);
    markPlayed(['g1'], LEVEL);
    markPlayed(['g1'], LEVEL);
    expect(kept.get('g1')).toEqual([LEVEL.toLowerCase()]);
    forgetPlayed();                                   // the worker stops
    expect(playedBefore('g1', LEVEL)).toBe(false);
    expect(await restorePlayed(store)).toBe(1);       // and starts again
    expect(playedBefore('g1', LEVEL)).toBe(true);
  });

  it('a store that fails loses only the keeping', async () => {
    await restorePlayed({ load: async () => [], add: async () => { throw new Error('redis is down'); } });
    expect(() => markPlayed(['g2'], LEVEL)).not.toThrow();
    expect(playedBefore('g2', LEVEL)).toBe(true);
  });
});
