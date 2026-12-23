import { mkdirSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { prisma } from '@bscs/db';
import { loadMap, startRun, stopRun, stopWaiting, unlinkDevice, type Result } from '@bscs/mod';
import * as mod from '@bscs/mod';
import { pause, until } from './fake-game.js';
import { attempts, device, erin, filesDir, fixture, four, game, inState, kadence, kaiden, linkedGame, loadedBy, Maroon, mapA, mapB, matchId, ok, organiser, poke, run, server, stateOf, trey, White } from './harness.js';

/** Everything that went wrong in review, or could: an organiser's slips, players who vanish at a bad moment, and the other mod. */
const held = async (all: Awaited<ReturnType<typeof four>>, waiting: (typeof all)[number]) => {
  waiting.stuck = true;
  const id = await ok(loadMap(mapA, organiser));
  await loadedBy(id);
  await ok(startRun(id));
  await until('the others hold', async () => (await run(id)).players.filter((p) => p.state === 'ready').length === 3);
  return id;
};

describe('starting without someone', () => {
  it('who was ready and lost the connection', async () => {
    const all = await four();
    const id = await held(all, all[3]);
    all[0].drop(true);
    all[3].stuck = false;
    await until('all ready', async () => (await run(id)).players.every((p) => p.state === 'ready'));
    await pause(1200);
    expect((await run(id)).startAt).toBeNull();
    const gone = (await stateOf(id, erin)).deviceId;
    expect(await startRun(id, true, () => false)).toEqual({ ok: false, error: 'Nobody is ready to play.' });
    expect(all[1].state?.run?.players.map((p) => p.waived)).toEqual([false, false, false, false]);
    await ok(startRun(id, true, (d) => d !== gone));
    await until('the games hear who is not waited for', () => all[1].state?.run?.players.find((p) => p.waived)?.id === erin);
    // and the run ends with the others, not a minute and a half after the song
    await until('done', async () => (await run(id)).phase === 'done');
    expect((await stateOf(id, erin)).state).toBe('lost');
    expect(await attempts()).toHaveLength(3);
  });

  it('never leaves out the last one', async () => {
    const all = await four();
    all[0].loadMs = 60_000;
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id, 3);
    await ok(startRun(id, true));
    await prisma.modRunPlayer.updateMany({ where: { runId: id, playerId: { not: erin } }, data: { state: 'waiting' } });
    expect(await startRun(id, true)).toEqual({ ok: false, error: 'Nobody is ready to play.' });
  });
});

describe('held in a song that will not begin', () => {
  it('players are let out when their run is deleted', async () => {
    const all = await four();
    await held(all, all[3]);
    await prisma.match.delete({ where: { id: matchId } });
    await poke();
    await until('three out', () => all.slice(0, 3).every((g) => g.songs.some((s) => s.ended && !s.began)));
  });

  it('and one whose game is unlinked, before it hears so', async () => {
    const all = await four();
    const id = await held(all, all[3]);
    await unlinkDevice((await stateOf(id, erin)).deviceId!);
    await poke();
    await until('out', () => all[0].songs.some((s) => s.ended && !s.began));
    await until('unlinked', () => all[0].seen.some((m) => m.type === 'unlinked'));
  });

  it('and all of them when the match is completed; one that is playing is left alone', async () => {
    const all = await four();
    const id = await held(all, all[3]);
    await prisma.match.update({ where: { id: matchId }, data: { state: 'COMPLETE', completedAt: new Date() } });
    expect(await stopWaiting({ matchId })).toBe(1);
    await poke();
    await until('three out', () => all.slice(0, 3).every((g) => g.songs.some((s) => s.ended && !s.began)));
    await prisma.match.update({ where: { id: matchId }, data: { state: 'PLAYING', completedAt: null } });

    all[3].stuck = false;
    for (const g of all) g.songMs = 1000;
    const second = await ok(loadMap(mapA, organiser));
    await loadedBy(second);
    await ok(startRun(second));
    await until('playing', () => all.every((g) => g.song?.began));
    expect(await stopWaiting({ matchId })).toBe(0);
    await until('done', async () => (await run(second)).phase === 'done');
    expect((await run(id)).phase).toBe('stopped');
    for (const g of all) expect(g.songs.at(-1)!.ended! - g.songs.at(-1)!.began!).toBeGreaterThan(990);
  });
});

describe('where the mod may be used', () => {
  it('only a tournament a site admin allowed it in shows up in a game, or can load a map', async () => {
    const other = await prisma.tournament.create({ data: { slug: 'fake-cup', name: 'My test', ownerId: fixture.users.outsider, divisions: { create: { name: 'Main', teams: { create: [{ name: 'A', members: { create: [{ playerId: erin }] } }, { name: 'B', members: { create: [{ playerId: kaiden }] } }] } } } }, include: { divisions: { include: { teams: true } } } });
    const [a, b] = other.divisions[0]!.teams;
    const pm = await prisma.poolMap.findFirstOrThrow({ where: { poolId: fixture.pools.group } });
    const lineup = (teamId: string, playerId: string) => ({ teamId, slots: { create: [{ playerId, slot: 0 }] } });
    const fake = await prisma.match.create({ data: { tournamentId: other.id, poolId: fixture.pools.group, name: 'Fake', state: 'PLAYING', startedAt: new Date(), teamAId: a!.id, teamBId: b!.id, maps: { create: { poolMapId: pm.id, order: 1, lineups: { create: [lineup(a!.id, erin), lineup(b!.id, kaiden)] } } } }, include: { maps: true } });
    try {
      expect(await loadMap(fake.maps[0]!.id, fixture.users.outsider)).toMatchObject({ ok: false, error: mod.NOT_ALLOWED });
      const g = await linkedGame(erin);
      const s = await inState(g, 'the real match', (s) => s.match && s);
      expect(s.match!.id).toBe(matchId);
      expect(s.you.teamName).toBe('Maroon');
    } finally {
      await prisma.match.delete({ where: { id: fake.id } });
      await prisma.tournament.delete({ where: { id: other.id } });
    }
  });

  it('a finished match with a run left open is in nobody\'s way', async () => {
    const all = await four();
    await ok(loadMap(mapA, organiser));
    await prisma.match.update({ where: { id: matchId }, data: { state: 'COMPLETE', completedAt: new Date() } });
    const next = await prisma.match.create({ data: { tournamentId: fixture.tournament.id, poolId: fixture.pools.group, name: 'Next', state: 'PLAYING', startedAt: new Date(), teamAId: Maroon.id, teamBId: White.id, maps: { create: { poolMapId: (await prisma.matchMap.findUniqueOrThrow({ where: { id: mapA } })).poolMapId, order: 1, lineups: { create: [{ teamId: Maroon.id, slots: { create: [erin, trey].map((playerId, slot) => ({ playerId, slot })) } }, { teamId: White.id, slots: { create: [kaiden, kadence].map((playerId, slot) => ({ playerId, slot })) } }] } } } }, include: { maps: true } });
    await poke();
    await inState(all[0], 'the next match', (s) => s.match?.id === next.id);
    expect(await loadMap(next.maps[0]!.id, organiser)).toMatchObject({ ok: true });
  });
});

describe('one result per player and go', () => {
  const ta = (score: number) => {
    const data = { score, accuracy: 0.5, failed: false, source: 'TA' };
    return prisma.matchMapAttempt.upsert({ where: { matchMapId_teamId_playerId_attempt: { matchMapId: mapA, teamId: Maroon.id, playerId: erin, attempt: 1 } }, create: { matchMapId: mapA, teamId: Maroon.id, playerId: erin, attempt: 1, ...data }, update: data });
  };
  const play = async (restart = false) => {
    const id = await ok(loadMap(mapA, organiser, restart));
    await loadedBy(id);
    await ok(startRun(id));
    await until('done', async () => (await run(id)).phase === 'done');
    return id;
  };
  const hers = async () => (await attempts()).filter((a) => a.playerId === erin);

  it("ours stays when TournamentAssistant reports one too, however it writes it, and it is noted", async () => {
    await four();
    await play();
    await ta(123_456);
    expect(await hers()).toMatchObject([{ source: 'MOD', score: 800_000, otherResult: { source: 'TA', score: 123_456, failed: false } }]);
    await prisma.matchMapAttempt.updateMany({ where: { matchMapId: mapA, playerId: erin }, data: { score: 5, source: 'TA' } });
    await prisma.matchMapAttempt.updateMany({ where: { matchMapId: mapA, playerId: erin }, data: { score: 6 } });
    expect(await hers()).toMatchObject([{ source: 'MOD', score: 800_000, otherResult: { source: 'TA', score: 6 } }]);
    // an organiser's own word still goes
    await prisma.matchMapAttempt.updateMany({ where: { matchMapId: mapA, playerId: erin }, data: { score: 7, source: 'MANUAL' } });
    expect(await hers()).toMatchObject([{ source: 'MANUAL', score: 7 }]);
    // ours taken away first: theirs goes in, with a word about it
    await prisma.matchMapAttempt.deleteMany({ where: { matchMapId: mapA, playerId: erin } });
    await ta(123_456);
    expect(await hers()).toMatchObject([{ source: 'TA', score: 123_456, otherResult: { source: 'MOD', score: 800_000 } }]);
  });

  it("theirs stays when it was first, and ours says so; a restart takes every score back", async () => {
    await four();
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id);
    await ta(123_456);
    await ok(startRun(id));
    await until('done', async () => (await run(id)).phase === 'done');
    expect(await hers()).toMatchObject([{ source: 'TA', score: 123_456, otherResult: null }]);
    expect(await stateOf(id, erin)).toMatchObject({ counted: false, notCounted: 'There was already a score for this player.', result: { shownScore: 800_000 } });
    await play(true);
    expect((await attempts()).map((a) => a.source)).toEqual(['MOD', 'MOD', 'MOD', 'MOD']);
  });

  it('does not count for a cancelled replay, or for someone taken out of the lineup', async () => {
    const all = await four();
    for (const g of all) g.songMs = 700;
    await prisma.matchMap.update({ where: { id: mapA }, data: { replayCalledByTeamIds: [Maroon.id] } });
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id);
    await ok(startRun(id));
    await until('playing', () => all.every((g) => g.song?.began));
    await prisma.lineupSlot.deleteMany({ where: { playerId: trey } });
    await until('done', async () => (await run(id)).phase === 'done');
    expect(await stateOf(id, trey)).toMatchObject({ counted: false, notCounted: 'This player is not in the lineup any more.' });
    expect((await attempts()).map((a) => a.attempt)).toEqual([2, 2, 2]);

    const again = await ok(loadMap(mapB, organiser));
    await loadedBy(again, 3);
    await ok(stopRun(again));
    await prisma.modRunPlayer.updateMany({ where: { runId: id, playerId: erin }, data: { resultId: null } });
    await prisma.matchMap.update({ where: { id: mapA }, data: { replayCalledByTeamIds: [] } });
    const p = await stateOf(id, erin);
    const ack = await mod.recordResult(p.deviceId!, erin, { ...(p.result as unknown as Result), id: '22222222-2222-4222-8222-222222222222' });
    expect(ack).toMatchObject({ counted: false, reason: 'The replay it was played for has been cancelled.' });
  });

  it('scores that are final stay when a straggler is stopped', async () => {
    const all = await four();
    all[0].songMs = 60_000;
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id);
    await ok(startRun(id));
    await until('three scores', async () => (await attempts()).length === 3);
    await prisma.matchMap.update({ where: { id: mapA }, data: { scoresClosedAt: new Date() } });
    await ok(stopRun(id));
    await until('out', () => all[0].songs[0]!.ended);
    expect(await attempts()).toHaveLength(3);
  });
});

describe('the server', () => {
  it('makes a game say it all again after something could not be stored', async () => {
    const all = await four();
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id);
    await ok(startRun(id));
    await until('playing', () => all.every((g) => g.song?.began));
    // the database refuses results for a while
    await prisma.$executeRawUnsafe(`CREATE FUNCTION no_results() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'away'; END $$`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER no_results BEFORE INSERT ON "MatchMapAttempt" FOR EACH ROW EXECUTE FUNCTION no_results()`);
    await until('all over', () => all.every((g) => g.songs[0]!.ended));
    await pause(300);
    expect(await attempts()).toHaveLength(0);
    await prisma.$executeRawUnsafe(`DROP TRIGGER no_results ON "MatchMapAttempt"`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION no_results`);
    await until('all four', async () => (await attempts()).length === 4);
    await until('nothing unsent', () => all.every((g) => g.disk.unsent.length === 0));
  });

  it("gives a map to the game that is there once a restart frees the player from the one that is gone", async () => {
    const all = await four();
    for (const g of all) g.songMs = 60_000;
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id);
    await ok(startRun(id));
    await until('playing', () => all.every((g) => g.song?.began));
    all[0].crash();
    const quest = await linkedGame(erin, 'quest');
    await inState(quest, 'not in use yet', (s) => !s.active);
    for (const g of all) g.songMs = 200;
    const second = await ok(loadMap(mapA, organiser, true));
    await inState(quest, 'in use', (s) => s.active && s.run?.mine);
    await loadedBy(second);
  });

  it('is not held up by an unlinked game that was in the song', async () => {
    const all = await four();
    for (const g of all) g.songMs = 60_000;
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id);
    await ok(startRun(id));
    await until('playing', () => all[0].song?.began);
    await unlinkDevice((await stateOf(id, erin)).deviceId!);
    await poke();
    const g = game((await device(erin)).key, 'again').connect();
    await inState(g, 'in use', (s) => s.active);
  });

  it('closes the file of a download that is cut off', async () => {
    const map = await prisma.beatMap.findFirstOrThrow({ where: { leaderboards: { some: { poolMaps: { some: { poolId: fixture.pools.group } } } } } });
    const path = join(filesDir, 'maps', `${map.hash}.zip`);
    mkdirSync(join(filesDir, 'maps'), { recursive: true });
    writeFileSync(path, Buffer.concat([Buffer.alloc(60_000_000), Buffer.from('PK\x05\x06' + '\0'.repeat(18), 'latin1')]));
    const { key } = await device(erin);
    const open = () => readdirSync('/proc/self/fd').filter((fd) => { try { return readlinkSync(`/proc/self/fd/${fd}`) === path; } catch { return false; } }).length;
    await Promise.all(Array.from({ length: 10 }, () => new Promise<void>((done) => {
      const req = get(`http://127.0.0.1:${server.port}/mod/maps/${map.hash}.zip`, { headers: { authorization: `Bearer ${key}` } }, (res) => {
        res.once('data', () => { req.destroy(); done(); });
        res.on('error', () => {});
      });
      req.on('error', () => {});
    })));
    await until('all closed', () => open() === 0, 5000);
  });
});
