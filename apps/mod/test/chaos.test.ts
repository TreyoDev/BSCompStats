import { describe, expect, it } from 'vitest';
import { prisma } from '@bscs/db';
import { loadMap, startRun, START_LEAD_MS } from '@bscs/mod';
import { until } from './fake-game.js';
import { organiser, mapA, mapB, start, run, attempts, ok, four, restart } from './harness.js';

describe('everything at once', () => {
  it('holds up when every connection keeps dropping, for map after map', async () => {
    const all = await four();
    for (const g of all) { g.songMs = 1000; g.enterMs = 150; g.loadMs = 100; }
    const chaos = setInterval(() => all[Math.floor(Math.random() * 4)]!.drop(), 120);
    try {
      for (const [map, restart] of [[mapA, false], [mapA, true], [mapB, false], [mapB, true]] as const) {
        // it closed by itself after the go before, so an organiser opens it to have it played again
        if (restart) {
          expect((await prisma.matchMap.findUniqueOrThrow({ where: { id: map } })).scoresClosedAt).not.toBeNull();
          await prisma.matchMap.update({ where: { id: map }, data: { scoresClosedAt: null } });
        }
        const id = await ok(loadMap(map, organiser, restart));
        await until('started', async () => (await startRun(id)).ok || (await run(id)).phase !== 'loading', 20_000);
        await until('done', async () => (await run(id)).phase === 'done', 30_000);
        expect((await attempts(map)).length).toBe(4);
        const began = all.map((g) => g.songs.at(-1)!);
        expect(began.every((s) => s.runId === id && s.ended! - s.began! < 1100)).toBe(true);
        // all of them could hear the start being set, so all of them kept to it unless cut off for the whole lead
        expect(Math.max(...began.map((s) => s.began!)) - (await run(id)).startAt!.getTime()).toBeLessThan(START_LEAD_MS);
      }
    } finally {
      clearInterval(chaos);
    }
    for (const g of all) expect(g.songs).toHaveLength(4);
  }, 120_000);
});
