import { mkdirSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { replayPath } from '@bscs/core/match';
import { prisma } from '@bscs/db';
import { loadMap, readPlayBatch, startRun, stopRun, unlinkDevice, type Page } from '@bscs/mod';
import { splitBatches } from '@bscs/mod/convert';
import { Plays } from '../src/plays.js';
import { makeReplay, until, type FakeGame } from './fake-game.js';
import { device, erin, fixture, four, game, inState, kadence, kaiden, linkedGame, loadedBy, mapA, mapB, Maroon, matchId, mia, ok, organiser, poke, replayDir, run, server, trey, White } from './harness.js';

/** Finished maps to watch in the game: what a page says is there, who gets it, and what it is. */
type Match = Extract<Page, { page: 'match' }>;
const { Cat } = fixture.teams.Cowbell.players;
const T0 = 1_760_000_000_000;

const ask = async (key: string | null, matchMapId: string, playerId: string) => {
  const res = await fetch(`http://127.0.0.1:${server.port}/mod/plays/${matchMapId}/${playerId}`, { headers: key ? { authorization: `Bearer ${key}` } : {} });
  const body = new Uint8Array(await res.arrayBuffer());
  return { status: res.status, body, batches: res.status === 200 ? splitBatches(body)!.map((b) => readPlayBatch(b)!) : [] };
};
const pageFor = async (g: FakeGame, id = matchId) => {
  await until('welcome', () => g.site);
  g.look({ page: 'match', id });
  return (await until('the page', () => g.page)) as Match;
};
const playsOf = (p: Match, i = 0) => p.match.maps[i]!.plays;
/** A play that counts, and a stored replay of it. */
async function stored(matchMapId: string, playerId: string, o: { source?: string; bytes?: Buffer; score?: number; fileScore?: number; attempt?: number; teamId?: string } = {}) {
  const { source = 'BL', score = 800_000, fileScore = score, attempt = 1, teamId = [kaiden, kadence].includes(playerId) ? White.id : Maroon.id } = o;
  const bytes = o.bytes ?? makeReplay('a'.repeat(40), fileScore), id = randomUUID(), path = replayPath(replayDir, id, source);
  await prisma.matchMapAttempt.create({ data: { matchMapId, teamId, playerId, attempt, score, accuracy: score / 900_000, source: 'AUTO' } });
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  const { tournamentId } = (await prisma.matchMap.findUniqueOrThrow({ where: { id: matchMapId }, include: { match: true } })).match;
  await prisma.replayFile.create({ data: {
    id, tournamentId, matchMapId, playerId, attempt, source, endType: 'CLEAR', score: fileScore, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length,
    recordedAt: new Date(T0), tournamentName: 'x', mapName: 'x', playerName: 'x',
  } });
  return id;
}
/** The example with this many frames in it, 120 a second. */
function long(frames: number): Buffer {
  const b = makeReplay('a'.repeat(40), 1), at = b.indexOf(Buffer.from([1, 3, 0, 0, 0]));
  const count = Buffer.alloc(4), more = Buffer.alloc(frames * 92);
  count.writeInt32LE(frames);
  for (let i = 0; i < frames; i++) { b.copy(more, i * 92, at + 5, at + 97); more.writeFloatLE(i / 120, i * 92); }
  return Buffer.concat([b.subarray(0, at + 1), count, more, b.subarray(at + 5 + 3 * 92)]);
}

const allow = (on: boolean) => prisma.tournament.update({ where: { id: fixture.tournament.id }, data: { storeReplays: on } });
beforeEach(() => allow(true));
afterEach(() => allow(false));

describe.skipIf(process.env.SIM)('finished maps to watch', () => {
  it('those a map was played with, once their replays are in: whole, and as live batches are', async () => {
    const watcher = await linkedGame(Cat);
    expect(playsOf(await pageFor(watcher))).toBeUndefined();
    const all = await four();
    // Kaiden's mod keeps his to itself
    for (const g of all) g.uploads = g !== all[2];
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id);
    await ok(startRun(id));
    await until('three on the page', () => playsOf(watcher.page as Match)?.length === 3);
    expect([...playsOf(watcher.page as Match)!].sort()).toEqual([erin, trey, kadence].sort());
    expect((watcher.page as Match).match.maps[0]).toMatchObject({ matchMapId: mapA });
    expect((watcher.page as Match).match.maps[1]).not.toHaveProperty('matchMapId');
    // not in what a player's own game is told
    expect(all.some((g) => JSON.stringify(g.state).includes('"plays"'))).toBe(false);

    const { began } = all[0].songs[0]!;
    const hers = await ask(watcher.disk.key, mapA, erin);
    expect(hers.status).toBe(200);
    expect(hers.batches.map((b) => [b.seq, b.runId, b.last])).toEqual([[0, mapA, false], [1, mapA, false], [2, mapA, false], [3, mapA, true]]);
    expect(hers.batches[0]!.begin).toMatchObject({ startedAt: began, difficulty: 'ExpertPlus' });
    expect(hers.batches.flatMap((b) => b.notes)).toHaveLength(3);
    expect(hers.batches.at(-1)!.end).toEqual({ end: 'clear' });
    expect((await ask(watcher.disk.key, mapA, kaiden)).status).toBe(404);
    expect((await ask(watcher.disk.key, mapB, erin)).status).toBe(404);
    // what a page calls the map is the pool's: other matches have it too
    expect((await ask(watcher.disk.key, (watcher.page as Match).match.maps[0]!.id, erin)).status).toBe(404);
  });

  it("an older match's, from BeatLeader; not a recording that is not read here, nor one deleted, of another score or a run that does not count", async () => {
    const mine = await stored(mapA, erin);
    await stored(mapA, trey, { source: 'TA' });
    await stored(mapA, kaiden, { fileScore: 799_999 });
    const gone = await stored(mapA, kadence);
    await prisma.replayFile.update({ where: { id: gone }, data: { deletedAt: new Date() } });
    const g = await linkedGame(Cat);
    expect(playsOf(await pageFor(g))).toEqual([erin]);
    expect(await Promise.all([erin, trey, kaiden, kadence, 'nobody'].map(async (p) => (await ask(g.disk.key, mapA, p)).status))).toEqual([200, 404, 404, 404, 404]);
    // played again: the new run counts, and that has none yet
    await prisma.match.update({ where: { id: matchId }, data: { replayCounting: 'BEST_PAIR' } });
    await prisma.matchMapAttempt.create({ data: { matchMapId: mapA, teamId: Maroon.id, playerId: erin, attempt: 2, score: 890_000, accuracy: 0.98, source: 'AUTO' } });
    await prisma.matchMapAttempt.create({ data: { matchMapId: mapA, teamId: Maroon.id, playerId: trey, attempt: 2, score: 890_000, accuracy: 0.98, source: 'AUTO' } });
    expect((await ask(g.disk.key, mapA, erin)).status).toBe(404);
    // deleted while it is still in memory: gone all the same
    await prisma.matchMapAttempt.deleteMany({ where: { attempt: 2 } });
    expect((await ask(g.disk.key, mapA, erin)).status).toBe(200);
    await prisma.replayFile.update({ where: { id: mine }, data: { deletedAt: new Date() } });
    expect((await ask(g.disk.key, mapA, erin)).status).toBe(404);
  });

  it('a file that turns out to be broken, or is not there, is not said to be there any more', async () => {
    await stored(mapA, erin, { bytes: Buffer.from('BSOR it is not') });
    await stored(mapA, trey);
    const g = await linkedGame(Cat);
    expect(playsOf(await pageFor(g))).toEqual([erin, trey]);
    expect((await ask(g.disk.key, mapA, erin)).status).toBe(404);
    await poke();
    await until('only the other', () => playsOf(g.page as Match)?.length === 1);
    expect(playsOf(g.page as Match)).toEqual([trey]);
  });

  it('only with a key, and only of a match it could open', async () => {
    await stored(mapA, erin);
    const cat = await device(Cat), hers = await device(mia);
    expect((await ask(null, mapA, erin)).status).toBe(401);
    expect((await ask('of15_' + 'x'.repeat(43), mapA, erin)).status).toBe(401);
    expect((await ask(cat.key, mapA, erin)).status).toBe(200);
    await prisma.match.update({ where: { id: matchId }, data: { unlisted: true } });
    // the same answer as for what does not exist
    const [no, none] = [await ask(cat.key, mapA, erin), await ask(cat.key, 'nothing', erin)];
    expect([no.status, no.body]).toEqual([404, none.body]);
    expect((await ask(hers.key, mapA, erin)).status).toBe(200);
    await unlinkDevice(hers.id);
    expect((await ask(hers.key, mapA, erin)).status).toBe(401);
  });

  it('in a private tournament to players of the two teams and to whom the site shows its replays', async () => {
    const { outsider } = fixture.users;
    const before = await prisma.player.findUniqueOrThrow({ where: { id: erin } });
    const hidden = await prisma.tournament.create({ data: { slug: 'hidden-plays', name: 'hidden', ownerId: organiser, isPublic: false, modAllowed: true, members: { create: { userId: organiser, role: 'OWNER' } }, divisions: { create: { name: 'Main', teams: { create: [{ name: 'A', members: { create: [{ playerId: erin }] } }, { name: 'B' }, { name: 'C' }] } } } }, include: { divisions: { include: { teams: true } } } });
    try {
      const teams = hidden.divisions[0]!.teams;
      const { poolMapId } = await prisma.matchMap.findUniqueOrThrow({ where: { id: mapA } });
      const m = await prisma.match.create({ data: { tournamentId: hidden.id, poolId: fixture.pools.group, name: 'Hidden', state: 'COMPLETE', completedAt: new Date(T0), teamAId: teams[0]!.id, teamBId: teams[1]!.id, maps: { create: { poolMapId, order: 1 } } }, include: { maps: true } });
      const map = m.maps[0]!.id;
      await stored(map, erin, { teamId: teams[0]!.id });
      await prisma.player.update({ where: { id: erin }, data: { userId: outsider } });
      const own = await device(erin), byOther = await device(erin), cat = await device(Cat);
      await prisma.modDevice.update({ where: { id: own.id }, data: { linkedById: outsider } });
      await prisma.modDevice.update({ where: { id: byOther.id }, data: { linkedById: organiser } });
      const sees = async (d: { key: string }) => {
        const g = game(d.key).connect(), p = await pageFor(g, m.id);
        g.close();
        return [p.page, p.page === 'match' ? p.match.maps.flatMap((x) => x.plays ?? []) : null, (await ask(d.key, map, erin)).status];
      };
      const other = await prisma.match.create({ data: { tournamentId: hidden.id, poolId: fixture.pools.group, name: 'Not hers', state: 'COMPLETE', completedAt: new Date(T0), teamAId: teams[1]!.id, teamBId: teams[2]!.id, maps: { create: { poolMapId, order: 1 } } }, include: { maps: true } });
      await stored(other.maps[0]!.id, kaiden, { teamId: teams[1]!.id });
      const seesOther = async (d: { key: string }) => (await ask(d.key, other.maps[0]!.id, kaiden)).status;
      // her own match, on the game she linked herself and on the one an organiser of this tournament linked for her
      expect(await sees(own)).toEqual(['match', [erin], 200]);
      expect(await sees(byOther)).toEqual(['match', [erin], 200]);
      // not the other matches of it, and nobody else hers
      expect(await seesOther(own)).toBe(404);
      expect(await sees(cat)).toEqual(['gone', null, 404]);
      // a game that somebody with nothing to do with this tournament linked to her name
      await prisma.modDevice.update({ where: { id: byOther.id }, data: { linkedById: fixture.users.captainWhite } });
      expect(await sees(byOther)).toEqual(['match', [], 404]);
      // who the site lets in sees all of it
      await prisma.tournamentMember.create({ data: { tournamentId: hidden.id, userId: outsider, role: 'VIEWER' } });
      expect(await sees(own)).toEqual(['match', [erin], 200]);
      expect(await seesOther(own)).toBe(200);
    } finally {
      await prisma.player.update({ where: { id: erin }, data: { userId: before.userId } });
      await prisma.match.deleteMany({ where: { tournamentId: hidden.id } });
      await prisma.tournament.delete({ where: { id: hidden.id } });
    }
  });

  it('not while their own map is on, on whichever of their games', async () => {
    await stored(mapB, erin);
    const other = await device(erin), cat = await device(Cat);
    const all = await four();
    for (const g of all) g.songMs = 1500;
    expect((await ask(other.key, mapB, erin)).status).toBe(200);
    const id = await ok(loadMap(mapA, organiser));
    await inState(all[0], 'her own run', (s) => s.run?.mine);
    expect((await ask(other.key, mapB, erin)).status).toBe(409);
    await loadedBy(id);
    await ok(startRun(id));
    await until('she is in the song', () => all[0].song);
    expect((await ask(all[0].disk.key, mapB, erin)).status).toBe(409);
    expect((await ask(other.key, mapB, erin)).status).toBe(409);
    expect((await ask(cat.key, mapB, erin)).status).toBe(200);
    await until('done', async () => (await run(id)).phase === 'done');
    await until('again', async () => (await ask(other.key, mapB, erin)).status === 200);
    const next = await ok(loadMap(mapB, organiser, true));
    expect((await ask(other.key, mapB, erin)).status).toBe(409);
    await ok(stopRun(next));
    // (its scores went with the restart, so there is nothing to see of it)
    await until('let in again', async () => (await ask(other.key, mapB, erin)).status === 404);
  });

  it('long ones keep no game waiting, and a player has six at once', async () => {
    // ten minutes each, as long as they come
    for (const p of [erin, trey, kaiden, kadence]) await stored(mapA, p, { bytes: long(72_000) });
    const { key } = await device(Cat), { key: other } = await device(mia);
    const raw = async (k: string, p: string) => {
      const res = await fetch(`http://127.0.0.1:${server.port}/mod/plays/${mapA}/${p}`, { headers: { authorization: `Bearer ${k}` } });
      return { status: res.status, body: Buffer.from(await res.arrayBuffer()) };
    };
    let late = 0, last = performance.now();
    const clock = setInterval(() => { late = Math.max(late, performance.now() - last - 5); last = performance.now(); }, 5);
    const [got, theirs] = await Promise.all([Promise.all([erin, trey, kaiden, kadence, erin, trey, kaiden].map((p) => raw(key, p))), raw(other, erin)]).finally(() => clearInterval(clock));
    expect(got.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 200, 200, 429]);
    expect(theirs.status).toBe(200);
    // (converted here, the four would hold up everyone for some 400 ms)
    expect(late).toBeLessThan(100);
    const batches = splitBatches(theirs.body)!.map((b) => readPlayBatch(b)!);
    expect(batches.at(-1)!.to).toBeCloseTo(600, 0);
    expect(batches.flatMap((b) => b.poses).length).toBeGreaterThan(35_000);
    // and there is room again
    expect((await raw(key, erin)).status).toBe(200);
  });

  it('what is made is kept, but only so much of it', async () => {
    const ids = [];
    for (const p of [erin, trey, kaiden]) ids.push(await stored(mapA, p));
    const files = await prisma.replayFile.findMany({ where: { id: { in: ids } }, orderBy: { playerId: 'asc' } });
    const one = (await new Plays(replayDir).get(files[0]!, mapA))!.length;
    const plays = new Plays(replayDir, one * 2);
    const [a, b] = [await plays.get(files[0]!, mapA), await plays.get(files[1]!, mapA)];
    expect(await plays.get(files[0]!, mapA)).toBe(a);
    await plays.get(files[2]!, mapA);
    // the second is the one longest not asked for
    expect(await plays.get(files[0]!, mapA)).toBe(a);
    const again = await plays.get(files[1]!, mapA);
    expect(again).not.toBe(b);
    expect(again!.equals(b!)).toBe(true);
    // asked for twice at once it is made once
    const fresh = new Plays(replayDir), [x, y] = await Promise.all([fresh.get(files[0]!, mapA), fresh.get(files[0]!, mapA)]);
    expect(x).toBe(y);
    expect(new Plays(undefined).shows(ids[0]!)).toBe(false);
  });
});
