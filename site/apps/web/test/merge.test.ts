/** Two entries of the Users page that are one person become one, with everything both had. */
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';

const BASE = process.env.TEST_APP_URL ?? 'http://127.0.0.1:3110';
const F = JSON.parse(readFileSync(process.env.FIXTURE_FILE ?? 'apps/web/test/.fixture.json', 'utf8'));
const prisma = new PrismaClient();
let admin = '', organiser = '', bl: Server;
const users: string[] = [], players: string[] = [], matches: string[] = [];

const login = async (id: string) => (await fetch(`${BASE}/api/dev/login?as=${id}`, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0]!;
const html = async (path: string) => (await fetch(BASE + path, { headers: { cookie: admin } })).text();
/** Presses Merge for these two, found on `path`. */
async function merge(path: string, keep: string, gone: string, as = admin) {
  const form = ((await html(path)).match(/<form[\s\S]*?<\/form>/g) ?? []).find((f) => f.includes(`name="keep" value="${keep}"`) && f.includes(`name="gone" value="${gone}"`));
  if (!form) throw new Error('no such Merge button');
  const body = new FormData();
  for (const [tag] of form.matchAll(/<input[^>]*>/g)) body.append(/name="([^"]*)"/.exec(tag)?.[1] ?? '', /value="([^"]*)"/.exec(tag)?.[1] ?? '');
  const res = await fetch(BASE + path, { method: 'POST', body, headers: { cookie: as, origin: BASE }, redirect: 'manual' });
  return decodeURIComponent(res.headers.get('location') ?? '');
}
async function user(name: string, provider: string, providerAccountId: string) {
  const u = await prisma.user.create({ data: { name, accounts: { create: { type: 'oauth', provider, providerAccountId } } } });
  users.push(u.id);
  return u.id;
}
async function player(data: { name: string; beatLeaderId: string } & Record<string, unknown>) {
  const p = await prisma.player.create({ data });
  players.push(p.id);
  return p.id;
}
/** A map of a match of its own, which goes with it. */
async function matchMap(order: number) {
  const poolMap = await prisma.poolMap.findFirstOrThrow({ select: { id: true, pool: { select: { id: true, tournamentId: true } } } });
  const [teamA, teamB] = await prisma.team.findMany({ take: 2, orderBy: { id: 'asc' } });
  const match = await prisma.match.create({ data: { name: 'Merge test', tournamentId: poolMap.pool.tournamentId, poolId: poolMap.pool.id, teamAId: teamA!.id, teamBId: teamB!.id } as never });
  matches.push(match.id);
  return prisma.matchMap.create({ data: { matchId: match.id, poolMapId: poolMap.id, order } as never });
}
const teams = async (playerId: string) => (await prisma.teamMember.findMany({ where: { playerId }, orderBy: { teamId: 'asc' } })).map((m) => `${m.teamId} ${m.role}`);

beforeAll(async () => {
  [admin, organiser] = await Promise.all([login(F.users.admin), login(F.users.organiser)]);
  // BeatLeader: 920001 and 920002 are one profile
  bl = createServer((req, res) => {
    const id = req.url!.split('?')[0]!.split('/').pop()!;
    const both = ['920001', '920002'].includes(id);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(both ? { id: '920001', name: 'Dupe', linkedIds: { steamId: '920001', oculusPCId: '920002', questId: 0 } } : { id, name: `Player ${id}`, linkedIds: null }));
  }).listen(3119, '127.0.0.1');
});
afterAll(async () => {
  await prisma.match.deleteMany({ where: { id: { in: matches } } });
  await prisma.player.deleteMany({ where: { id: { in: players } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
  bl.close();
});

describe('merging', () => {
  it('a player stored under two BeatLeader ids: offered, and nothing of either is lost', async () => {
    const [one, two, three] = await prisma.team.findMany({ take: 3, orderBy: { id: 'asc' }, select: { id: true } });
    const boards = await prisma.leaderboard.findMany({ take: 3, orderBy: { id: 'asc' }, select: { id: true } });
    const mine = await user('Dupe°', 'beatleader', '920001');
    const keep = await player({ name: 'Dupe', beatLeaderId: '920001', userId: mine, pp: 1234.5, rank: 77, scoreSaberId: '92000100' });
    const gone = await player({ name: 'Dupe', beatLeaderId: '920002', pp: 1234.5, rank: 77, scoreSaberId: '92000200', discordId: '920000000000000001' });
    await prisma.teamMember.createMany({ data: [
      { teamId: one!.id, playerId: keep }, { teamId: two!.id, playerId: keep },
      { teamId: two!.id, playerId: gone, role: 'CAPTAIN' }, { teamId: three!.id, playerId: gone, role: 'CAPTAIN' },
    ] });
    const score = (playerId: string, i: number, n: number) => ({ playerId, leaderboardId: boards[i]!.id, baseScore: n, modifiedScore: n, accuracy: 0.9 });
    await prisma.score.createMany({ data: [score(keep, 0, 500), score(keep, 1, 100), score(gone, 1, 200), score(gone, 2, 300), score(gone, 0, 400)] });
    await prisma.scoreSaberScore.create({ data: { playerId: gone, ssLeaderboardId: 1, songHash: 'x', difficultyValue: 9, gameMode: 'SoloStandard', songName: 'x', baseScore: 1 } });
    const played = await matchMap(90);
    await prisma.matchMapAttempt.create({ data: { matchMapId: played.id, teamId: three!.id, playerId: gone, score: 4321, source: 'MOD' } });

    expect(await html('/admin/users')).toContain('Same BeatLeader profile');
    await merge('/admin/users', mine, gone, organiser);
    expect(await prisma.player.count({ where: { id: gone } })).toBe(1);

    expect(await merge('/admin/users', mine, gone)).toContain(`/admin/users/${mine}?done=merged`);
    expect(await prisma.player.count({ where: { id: gone } })).toBe(0);
    expect(await teams(keep)).toEqual([`${one!.id} PLAYER`, `${two!.id} CAPTAIN`, `${three!.id} CAPTAIN`]);
    expect((await prisma.score.findMany({ where: { playerId: keep }, orderBy: { leaderboardId: 'asc' } })).map((s) => s.modifiedScore)).toEqual([500, 200, 300]);
    expect(await prisma.matchMapAttempt.findFirst({ where: { matchMapId: played.id } })).toMatchObject({ playerId: keep, score: 4321, source: 'MOD', otherResult: null });
    // the ScoreSaber with scores behind it
    expect(await prisma.player.findUnique({ where: { id: keep }, include: { scoreSaberScores: true } })).toMatchObject({ beatLeaderId: '920001', scoreSaberId: '92000200', discordId: '920000000000000001', userId: mine, scoreSaberScores: [{ ssLeaderboardId: 1 }] });
    await prisma.matchMap.delete({ where: { id: played.id } });
  }, 30_000);

  it('a Discord account and a BeatLeader one of the same person', async () => {
    const chat = await user('Catlike', 'discord', '920000000000000002');
    const main = await user('LSlike', 'beatleader', '920003');
    const p = await player({ name: 'LSlike', beatLeaderId: '920003', userId: main, discordId: '920000000000000002' });
    await prisma.tournamentMember.create({ data: { tournamentId: (await prisma.tournament.findFirstOrThrow()).id, userId: main, role: 'ORGANIZER' } as never });
    expect(await html('/admin/users')).toContain('The Discord ID saved for LSlike is this account');
    expect(await merge('/admin/users', main, chat)).toContain('done=merged');
    expect((await prisma.account.findMany({ where: { userId: main } })).map((a) => a.provider).sort()).toEqual(['beatleader', 'discord']);
    expect(await prisma.user.count({ where: { id: chat } })).toBe(0);
    expect((await prisma.player.findUnique({ where: { id: p } }))!.userId).toBe(main);
    expect(await prisma.tournamentMember.count({ where: { userId: main } })).toBe(1);
  }, 30_000);

  it('found by hand, and refused where they cannot be one person', async () => {
    const { id: matchMapId } = await matchMap(91);
    const [a, b] = [await player({ name: 'Handfound One', beatLeaderId: '920010' }), await player({ name: 'Handfound Two', beatLeaderId: '920011' })];
    const team = await prisma.team.findFirstOrThrow();
    await prisma.matchMapAttempt.createMany({ data: [a, b].map((playerId) => ({ matchMapId, teamId: team.id, playerId, score: 1 })) });
    const at = `/admin/users/${a}?same=handfound`;
    expect(await merge(at, a, b)).toContain('They played in the same match');
    await prisma.matchMap.delete({ where: { id: matchMapId } });
    expect(await merge(at, a, b)).toContain('done=merged');
    expect(await prisma.player.findUnique({ where: { id: a } })).toMatchObject({ beatLeaderId: '920010' });

    const [x, y] = [await user('Twin A', 'discord', '920000000000000003'), await user('Twin B', 'discord', '920000000000000004')];
    expect(await merge(`/admin/users/${x}?same=twin`, x, y)).toContain('same kind of sign-in');
  }, 30_000);
});
