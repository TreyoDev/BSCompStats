/** The replay page: on every match with something to watch, for whoever can open the match. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { replayPath } from '@bscs/core/match';

const BASE = process.env.TEST_APP_URL ?? 'http://127.0.0.1:3110';
const F = JSON.parse(readFileSync(process.env.FIXTURE_FILE ?? 'apps/web/test/.fixture.json', 'utf8'));
const prisma = new PrismaClient();
let at = '', matchId = '', tournamentId = '', slug = '', played = '', empty = '';
const get = async (path: string, cookie = '') => {
  const res = await fetch(BASE + path, { headers: { cookie } });
  return { status: res.status, html: await res.text() };
};

beforeAll(async () => {
  const pm = await prisma.poolMap.findFirstOrThrow({ where: { pool: { tournamentId: F.tournament.id } }, select: { id: true, poolId: true } });
  const t = await prisma.tournament.findUniqueOrThrow({ where: { id: F.tournament.id } });
  [tournamentId, slug] = [t.id, t.slug];
  const teams = await prisma.team.findMany({ where: { division: { tournamentId } }, take: 2, orderBy: { id: 'asc' }, include: { members: { include: { player: true }, take: 2 } } });
  const make = (name: string) => prisma.match.create({ data: { name, tournamentId, poolId: pm.poolId, teamAId: teams[0]!.id, teamBId: teams[1]!.id, unlisted: true, state: 'PLAYING', actions: { create: { seq: 0, type: 'PICK', teamId: teams[0]!.id, poolMapId: pm.id } } } });
  matchId = (await make('Watch test')).id;
  empty = (await make('Nothing to watch')).id;
  at = `/t/${slug}/match/${matchId}`;
  played = (await prisma.matchMap.create({ data: { matchId, poolMapId: pm.id, order: 1 } })).id;
  for (const team of teams) for (const { player } of team.members) {
    await prisma.matchMapAttempt.create({ data: { matchMapId: played, teamId: team.id, playerId: player.id, score: 500, accuracy: 0.9, source: 'AUTO' } });
    const id = randomUUID(), bytes = readFileSync('packages/mod/protocol/examples/replay.bsor'), path = replayPath(process.env.REPLAY_DIR!, id, 'BL');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
    await prisma.replayFile.create({ data: { id, tournamentId, matchMapId: played, playerId: player.id, attempt: 1, source: 'BL', endType: 'CLEAR', score: 500, sha256: createHash('sha256').update(id).digest('hex'), bytes: bytes.length, recordedAt: new Date(), tournamentName: 'x', mapName: 'x', playerName: player.name } });
  }
});
afterAll(async () => {
  await prisma.replayFile.deleteMany({ where: { matchMapId: played } });
  await prisma.match.deleteMany({ where: { id: { in: [matchId, empty] } } });
  await prisma.tournament.update({ where: { id: tournamentId }, data: { isPublic: true } });
  await prisma.$disconnect();
});

describe('the replay page', () => {
  it('is on an unlisted match too, for someone who is not signed in', async () => {
    expect((await get(at)).html).toContain(`${at}/watch`);
    const { status, html } = await get(`${at}/watch`);
    expect(status).toBe(200);
    expect(html).toContain('How it went');
    expect(html).toContain('500');
  });

  it('says who leads in match points where the match goes by them', async () => {
    const words = 'Match points for the accuracy so far';
    expect((await get(`${at}/watch`)).html).not.toContain(words);
    await prisma.match.update({ where: { id: matchId }, data: { scoring: 'MATCH_POINTS' } });
    const { status, html } = await get(`${at}/watch`);
    await prisma.match.update({ where: { id: matchId }, data: { scoring: 'ACCURACY' } });
    expect(status).toBe(200);
    expect(html).toContain(words);
    expect(html).toContain(' pts</span>');
  });

  it('is not offered where there is nothing to watch, and says so', async () => {
    expect((await get(`/t/${slug}/match/${empty}`)).html).not.toContain('Watch replays');
    expect((await get(`/t/${slug}/match/${empty}/watch`)).html).toContain('No replays of this match yet');
  });

  it('opens for nobody who cannot open the match', async () => {
    await prisma.tournament.update({ where: { id: tournamentId }, data: { isPublic: false } });
    expect((await get(at)).status).toBe(404);
    expect((await get(`${at}/watch`)).status).toBe(404);
    const admin = (await fetch(`${BASE}/api/dev/login?as=${F.users.admin}`, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0]!;
    expect((await get(`${at}/watch`, admin)).status).toBe(200);
    expect((await get(`/t/other/match/${matchId}/watch`, admin)).status).toBe(404);
  });

  it('new tournaments keep their replays', async () => {
    const t = await prisma.tournament.create({ data: { name: 'Keeps', slug: `keeps-${Date.now()}`, ownerId: F.users.admin } });
    expect(t.storeReplays).toBe(true);
    await prisma.tournament.delete({ where: { id: t.id } });
  });
});
