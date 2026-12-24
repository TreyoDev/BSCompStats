import { describe, expect, it } from 'vitest';
import { prisma } from '@bscs/db';
import { loadMap, startRun } from '@bscs/mod';
import { pause, until } from './fake-game.js';
import { Maroon, erin, trey, kadence, organiser, games, mapA, mapB, poke, start, inState, run, stateOf, attempts, ok, four, loadedBy } from './harness.js';

describe('playing', () => {
  it('four games begin together, and their scores arrive', async () => {
    const all = await four();
    all[1].stuck = true; // slow to get into the song: everyone holds for them
    all[3].failNoFail = true;
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id);
    expect(await startRun(id)).toMatchObject({ ok: true });
    await poke();
    await inState(all[0], 'being told who is waited for', (s) => s.run?.waitingFor === 'Waiting for Trey to be ready');
    all[1].stuck = false;
    await until('done', async () => (await run(id)).phase === 'done');
    const { startAt } = await run(id);
    for (const g of all) {
      expect(g.songs).toHaveLength(1);
      expect(Math.abs(g.songs[0]!.began! - startAt!.getTime())).toBeLessThan(60);
    }
    const scores = await attempts();
    expect(scores).toHaveLength(4);
    expect(scores.every((a) => a.source === 'MOD' && a.score === 800_000 && a.misses === 3)).toBe(true);
    expect(scores.filter((a) => a.failed).map((a) => a.playerId)).toEqual([kadence]);
    await inState(all[0], 'back in the room, scores shown', (s) => s.run === null && s.match!.maps[0]!.scores.length === 4);
    expect(await loadMap(mapA, organiser)).toMatchObject({ ok: false });
  });

  it('tells the games what the map is decided on', async () => {
    const [g] = await four();
    await inState(g!, 'accuracy', (s) => s.match!.scoring!.mode === 'ACCURACY' && s.match!.maps.every((m) => m.perfectAcc == null));
    const { id, poolMapId, matchId } = await prisma.matchMap.findUniqueOrThrow({ where: { id: mapA } });
    await prisma.poolMap.update({ where: { id: poolMapId }, data: { perfectAcc: 0.97 } });
    await prisma.match.update({ where: { id: matchId }, data: { scoring: 'MATCH_POINTS', doubleFailedRuns: true, pointsCurve: { slope: 80, padding: 0.03, perfectPoints: 10 } } });
    await poke();
    await inState(g!, `points, for ${id}`, (s) => s.match!.scoring!.mode === 'MATCH_POINTS');
    expect(g!.state!.match!.scoring).toEqual({ mode: 'MATCH_POINTS', doubleFails: true, slope: 80, padding: 0.03, perfectPoints: 10 });
    expect(g!.state!.match!.maps.find((m) => m.id === poolMapId)!.perfectAcc).toBe(0.97);
  });

  it('will not start for someone without the map, unless an organiser says so', async () => {
    const all = await four();
    all[2].loadMs = 60_000;
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id, 3);
    const refused = await startRun(id);
    expect(refused).toEqual({ ok: false, error: 'Kaiden has not loaded the map yet.' });
    await ok(startRun(id, true));
    await until('done', async () => (await run(id)).phase === 'done');
    expect((await attempts()).map((a) => a.playerId).sort()).toEqual([erin, trey, kadence].sort());
    expect(all[2].songs).toHaveLength(0);
    // someone in the lineup has no score: closing it is up to an organiser
    expect((await prisma.matchMap.findUniqueOrThrow({ where: { id: mapA } })).scoresClosedAt).toBeNull();
  });

  it('leaves a score from elsewhere alone, and scores that are final', async () => {
    const all = await four();
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id);
    await prisma.matchMapAttempt.create({ data: { matchMapId: mapA, teamId: Maroon.id, playerId: erin, attempt: 1, score: 5, source: 'MANUAL' } });
    await ok(startRun(id));
    await until('done', async () => (await run(id)).phase === 'done');
    expect((await attempts()).filter((a) => a.playerId === erin)).toMatchObject([{ score: 5, source: 'MANUAL' }]);
    expect(await stateOf(id, erin)).toMatchObject({ counted: false, notCounted: 'There was already a score for this player.' });
    expect(all[0].disk.unsent).toHaveLength(0);
  });

  it('one map at a time, and two organisers pressing together make one start', async () => {
    const all = await four();
    const both = await Promise.all([loadMap(mapA, organiser), loadMap(mapA, organiser), loadMap(mapA, organiser)]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(await loadMap(mapB, organiser)).toEqual({ ok: false, error: 'Another map of this match is still going. Stop it first.' });
    const id = (both.find((r) => r.ok) as { runId: string }).runId;
    await poke();
    await loadedBy(id);
    const starts = await Promise.all([startRun(id), startRun(id)]);
    expect(starts.filter((r) => r.ok)).toHaveLength(1);
    await poke();
    await until('done', async () => (await run(id)).phase === 'done');
    for (const g of all) expect(g.songs).toHaveLength(1);
    // all four scored the same: the games are told it is over, though nobody has closed its scores
    await inState(all[0], 'the tie', (s) => s.run === null && s.match!.maps[0]!.played && s.match!.maps[0]!.winnerId === null);
    expect(all[0].state!.match!.maps[1]!.played).toBe(false);
    // and it closed by itself; an organiser who opens it again has the last word
    const closed = async () => (await prisma.matchMap.findUniqueOrThrow({ where: { id: mapA } })).scoresClosedAt;
    expect(await closed()).not.toBeNull();
    await prisma.matchMap.update({ where: { id: mapA }, data: { scoresClosedAt: null } });
    await poke();
    await pause(1500);
    expect(await closed()).toBeNull();
  });
});
