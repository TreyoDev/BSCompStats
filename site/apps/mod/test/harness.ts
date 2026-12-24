import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';
import { Redis } from 'ioredis';
import { prisma } from '@bscs/db';
import { MOD_CHANNEL, newDeviceKey, pictureFor, setManaging, sha256 } from '@bscs/mod';
import { startServer } from '../src/server.js';
import { FakeGame, until } from './fake-game.js';
import { makeGame } from './sim-game.js';

/** Runs against a real Postgres and Redis, with the site's test tournament in them: scripts/test-mod.sh. */
export const fixture = JSON.parse(readFileSync(process.env.FIXTURE_FILE!, 'utf8'));
export const redisUrl = process.env.REDIS_URL!;
export const { Maroon, White } = fixture.teams;
export const [erin, trey, mia] = [Maroon.players.Erin, Maroon.players.Trey, Maroon.players.Mia];
export const [kaiden, kadence] = [White.players.Kaiden, White.players.Kadence];
export const organiser = fixture.users.organiser;

export let server: Awaited<ReturnType<typeof startServer>>;
export let games: FakeGame[] = [];
export let matchId = '';
export let mapA = '';
export let mapB = '';
export const filesDir = mkdtempSync(join(tmpdir(), 'mod-files-'));
/** The site's own, when it runs too (scripts/test-overlay.sh). */
export const replayDir = process.env.REPLAY_DIR || mkdtempSync(join(tmpdir(), 'mod-replays-'));
/** Read when the server starts. */
export const disk = { minFreeGb: 0 };
/** Read each time. */
export const allowed = { pictureFor };
/** Maps load when a test says so. Read each time. */
export const timing = { loadAfterMs: Infinity };
export const redis = new Redis(redisUrl);
export const poke = () => redis.publish(MOD_CHANNEL, '{}');
export const url = () => `ws://127.0.0.1:${server.port}/mod/ws`;
export const start = (port = 0) => startServer({ port, host: '127.0.0.1', redisUrl, filesDir, replays: { dir: replayDir, minFreeGb: disk.minFreeGb }, pictureFor: (...a) => allowed.pictureFor(...a), get loadAfterMs() { return timing.loadAfterMs; } });

export function game(key: string | null, name = 'game', account?: { id: string; name: string }) {
  const g = makeGame(FakeGame, url(), key, name, account);
  games.push(g);
  return g;
}
export async function device(playerId: string) {
  const key = newDeviceKey();
  const d = await prisma.modDevice.create({ data: { playerId, keyHash: sha256(key), platform: 'pc', modVersion: '0', gameVersion: '0' } });
  return { id: d.id, key };
}
/** A game its player's own account lets run matches. The account is the player's from then on, and what it may do is its own. */
export async function managingGame(playerId: string, userId: string, name = playerId) {
  await prisma.player.update({ where: { id: playerId }, data: { userId } });
  const d = await device(playerId);
  if (!(await setManaging(d.id, userId, true))) throw new Error('not theirs');
  return { id: d.id, key: d.key, game: game(d.key, name).connect() };
}
/** Press a button, which has to work. */
export const pressed = async (done: Promise<{ ok: boolean; error: string | null }>) => {
  const d = await done;
  if (!d.ok) throw new Error(d.error ?? 'refused');
};
export const linkedGame = async (playerId: string, name = playerId) => game((await device(playerId)).key, name).connect();
export const inState = (g: FakeGame, what: string, check: (s: NonNullable<FakeGame['state']>) => unknown) => until(what, () => g.state && check(g.state));
export const run = (id: string) => prisma.modRun.findUniqueOrThrow({ where: { id }, include: { players: true } });
export const stateOf = async (runId: string, playerId: string) => (await run(runId)).players.find((p) => p.playerId === playerId)!;
export const attempts = (matchMapId = mapA) => prisma.matchMapAttempt.findMany({ where: { matchMapId }, orderBy: { playerId: 'asc' } });
export const ok = async (o: Promise<{ ok: boolean; runId?: string; error?: string }>) => {
  const r = await o;
  if (!r.ok) throw new Error(r.error);
  await poke();
  return r.runId!;
};
export const four = async () => {
  const all = await Promise.all([erin, trey, kaiden, kadence].map((p) => linkedGame(p)));
  await Promise.all(all.map((g) => inState(g, 'the match', (s) => s.match?.id === matchId)));
  return all as [FakeGame, FakeGame, FakeGame, FakeGame];
};
export const loadedBy = async (runId: string, n = 4) => until('everyone has it loaded', async () => (await run(runId)).players.filter((p) => p.state === 'loaded').length === n);

beforeAll(async () => {
  // the fixture's hashes are made up; ours have to look like real ones
  for (const [i, m] of (await prisma.beatMap.findMany()).entries()) await prisma.beatMap.update({ where: { id: m.id }, data: { hash: i.toString(16).padStart(40, 'a') } });
  await prisma.leaderboard.updateMany({ data: { maxScore: 900_000 } });
  server = await start();
});
/** The server goes away and comes back at the same address. */
export async function restart(awayMs = 0) {
  const { port } = server;
  await server.stop();
  await new Promise((r) => setTimeout(r, awayMs));
  server = await start(port);
}

afterAll(async () => {
  await server.stop();
  redis.disconnect();
  await prisma.$disconnect();
});

beforeEach(async () => {
  const maps = await prisma.poolMap.findMany({ where: { poolId: fixture.pools.group }, orderBy: { order: 'asc' } });
  const match = await prisma.match.create({
    data: {
      tournamentId: fixture.tournament.id, poolId: fixture.pools.group, name: 'Maroon vs White', state: 'PLAYING', startedAt: new Date(),
      teamAId: Maroon.id, teamBId: White.id, coinFlipWinnerId: Maroon.id,
      actions: { create: [
        { seq: 0, type: 'PICK', teamId: Maroon.id, poolMapId: maps[0]!.id },
        { seq: 1, type: 'PICK', teamId: White.id, poolMapId: maps[1]!.id },
        { seq: 2, type: 'BAN', teamId: White.id, poolMapId: maps[2]!.id },
      ] },
    },
  });
  matchId = match.id;
  const lineup = (teamId: string, players: string[]) => ({ teamId, slots: { create: players.map((playerId, slot) => ({ playerId, slot })) } });
  const make = (i: number) => prisma.matchMap.create({
    data: { matchId, poolMapId: maps[i]!.id, order: i + 1, pickedById: i ? White.id : Maroon.id, lineups: { create: [lineup(Maroon.id, [erin, trey]), lineup(White.id, [kaiden, kadence])] } },
  });
  mapA = (await make(0)).id;
  mapB = (await make(1)).id;
});
afterEach(async () => {
  for (const g of games) g.close();
  games = [];
  // The server may still be writing down what a game sent last: Postgres then stops one of the two, and it may be this.
  for (let tries = 3; ; tries--) {
    try {
      await prisma.match.deleteMany({});
      break;
    } catch (err) {
      if (tries <= 1 || !String(err).includes('40P01')) throw err;
    }
  }
  await prisma.modDevice.deleteMany({});
  await prisma.modLink.deleteMany({});
  await prisma.replayFile.deleteMany({});
});

