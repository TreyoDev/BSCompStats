import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@bscs/db';
import { stopRun, stopWaiting } from '@bscs/mod';
import { pause, until } from './fake-game.js';
import { erin, four, kaiden, kadence, linkedGame, loadedBy, mapA, mapB, Maroon, matchId, mia, run, timing, trey, White } from './harness.js';

/** The next map loads by itself, some seconds after nothing is left to wait for. */
const runs = (matchMapId = mapA) => prisma.modRun.findMany({ where: { matchMapId }, orderBy: { createdAt: 'asc' } });
const picked = (id: string, agoMs = 0) => prisma.matchMap.update({ where: { id }, data: { runOpenedAt: new Date(Date.now() - agoMs) } });
const lineupsAt = (id: string, at: Date) => prisma.lineup.updateMany({ where: { matchMapId: id }, data: { updatedAt: at } });
const score = (matchMapId: string, teamId: string, playerId: string, n: number) => prisma.matchMapAttempt.create({ data: { matchMapId, teamId, playerId, attempt: 1, score: n, accuracy: n / 900_000, failed: false, misses: 0, source: 'MOD', endType: 'CLEAR', timeset: 1 } });
const won = async (id: string, by: 'Maroon' | 'White') => {
  for (const [team, players] of [[Maroon.id, [erin, trey]], [White.id, [kaiden, kadence]]] as const) for (const p of players) await score(id, team, p, (team === Maroon.id) === (by === 'Maroon') ? 800_000 : 700_000);
  await prisma.matchMap.update({ where: { id }, data: { scoresClosedAt: new Date() } });
};

describe('the next map', () => {
  beforeEach(() => { timing.loadAfterMs = 1500; });
  afterEach(() => { timing.loadAfterMs = Infinity; });

  it('loads a moment after the pick, not at once, and only the first', async () => {
    await four();
    await picked(mapA);
    const from = Date.now();
    const [r] = await until('loaded by itself', async () => ((await runs()).length ? runs() : null), 8000);
    expect(Date.now() - from).toBeGreaterThan(1200);
    await loadedBy(r!.id);
    expect(r!.startedById).toBeNull();
    expect((await run(r!.id)).phase).toBe('loading');
    expect(await runs(mapB)).toHaveLength(0);
    // stopped by an organiser: theirs to load again
    await stopRun(r!.id);
    await pause(3500);
    expect(await runs()).toHaveLength(1);
    // but the next go at it is new, once a replay is called
    await prisma.matchMap.update({ where: { id: mapA }, data: { replayCalledByTeamIds: [Maroon.id], runOpenedAt: new Date() } });
    await until('the replay', async () => (await runs()).some((x) => x.attempt === 2 && x.phase === 'loading'), 8000);
  });

  it('waits for both lineups, and loads again for another one', async () => {
    await prisma.lineup.deleteMany({ where: { matchMapId: mapA, teamId: White.id } });
    await four();
    await pause(3000);
    expect(await runs()).toHaveLength(0);
    await prisma.lineup.create({ data: { matchMapId: mapA, teamId: White.id, slots: { create: [kaiden, kadence].map((playerId, slot) => ({ playerId, slot })) } } });
    await until('loaded', async () => (await runs()).length === 1, 8000);
    // as the site does it when a captain saves another lineup
    const maroon = await prisma.lineup.findFirstOrThrow({ where: { matchMapId: mapA, teamId: Maroon.id } });
    await prisma.lineupSlot.updateMany({ where: { lineupId: maroon.id, playerId: trey }, data: { playerId: mia } });
    await prisma.lineup.update({ where: { id: maroon.id }, data: { updatedAt: new Date() } });
    await stopWaiting({ matchMapId: mapA });
    const again = await until('for the others', async () => (await runs()).find((x) => x.phase === 'loading'), 8000);
    expect((await run(again.id)).players.map((p) => p.playerId).sort()).toEqual([erin, mia, kaiden, kadence].sort());
  });

  it('is the one after the last whose scores are final; the tiebreaker only when it is level', async () => {
    await four();
    await won(mapA, 'Maroon');
    await prisma.matchMap.update({ where: { id: mapB }, data: { isTiebreaker: true } });
    await pause(3500);
    expect(await runs(mapB)).toHaveLength(0);
    await prisma.matchMap.update({ where: { id: mapB }, data: { isTiebreaker: false } });
    await until('the second', async () => (await runs(mapB)).length === 1, 8000);
    expect(await runs()).toHaveLength(0);
  });

  it('leaves alone what has scores, an old match, one run through something else, and one nobody is there for', async () => {
    const old = new Date(Date.now() - 60 * 60_000);
    await picked(mapA, 5000);
    await pause(2500);
    expect(await runs()).toHaveLength(0); // nobody there
    for (const id of [mapA, mapB]) { await picked(id, 60 * 60_000); await lineupsAt(id, old); }
    await linkedGame(erin);
    await pause(2500);
    expect(await runs()).toHaveLength(0); // old
    await prisma.match.update({ where: { id: matchId }, data: { taMode: true } });
    await picked(mapA, 5000);
    await pause(2500);
    expect(await runs()).toHaveLength(0); // something else
    await score(mapA, Maroon.id, erin, 5);
    await prisma.match.update({ where: { id: matchId }, data: { taMode: false } });
    await pause(2500);
    expect(await runs()).toHaveLength(0); // scores
    await prisma.matchMapAttempt.deleteMany({ where: { matchMapId: mapA } });
    await until('nothing in the way any more', async () => (await runs()).length === 1, 8000);
  });
});
