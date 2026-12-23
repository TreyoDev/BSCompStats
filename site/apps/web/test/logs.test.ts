/** The logs of players who let the mod send them, on the running site: site admins read them, and nobody else. */
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';

const BASE = process.env.TEST_APP_URL ?? 'http://127.0.0.1:3110';
const F = JSON.parse(readFileSync(process.env.FIXTURE_FILE ?? 'apps/web/test/.fixture.json', 'utf8'));
const prisma = new PrismaClient();
const signIn = async (userId: string) => (await fetch(`${BASE}/api/dev/login?as=${userId}`, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0]!;
const get = (path: string, cookie = '') => fetch(BASE + path, { headers: { cookie } });

const text = '2026-12-23T20:00:00.000Z INFO  <script>alert(1)</script> \u001b[31mžluťoučký\n';
const add = (playerId: string | null, over: object = {}) => prisma.modLog.create({
  data: { id: randomUUID(), playerId, game: 'pc 0.1.0 1.40.8', sender: 'x', size: text.length, text: gzipSync(text), startedAt: new Date(), lastLineAt: new Date(), songs: 0, warnings: 0, errors: 0, afterCrash: false, matchIds: [], ...over },
});

it('are listed and opened by site admins only, and are only ever text', async () => {
  const player = await prisma.player.findFirstOrThrow();
  const [mine, nobodys] = [await add(player.id), await add(null)];
  const admin = await signIn(F.users.admin);
  const list = await (await get('/admin/logs', admin)).text();
  for (const what of [player.name, 'Not linked', `/api/logs/${mine.id}`, `/api/logs/${nobodys.id}`]) expect(list).toContain(what);
  expect(await (await get('/', admin)).text()).toContain('href="/admin/logs"');
  const r = await get(`/api/logs/${mine.id}`, admin);
  expect([r.status, r.headers.get('content-type'), r.headers.get('x-content-type-options')]).toEqual([200, 'text/plain; charset=utf-8', 'nosniff']);
  expect(await r.text()).toBe(text.replace('\u001b', ''));
  expect((await get(`/api/logs/${randomUUID()}`, admin)).status).toBe(404);

  // a tournament's organiser, somebody signed out, and an admin who views the site as somebody else
  const organiser = await signIn(F.users.organiser);
  for (const who of [organiser, '', `${admin}; bscs-view-as=${F.users.organiser}`]) {
    expect(await (await get('/admin/logs', who)).text()).not.toContain('/api/logs/');
    expect(await (await get('/', who)).text()).not.toContain('href="/admin/logs"');
    for (const l of [mine, nobodys]) expect((await get(`/api/logs/${l.id}`, who)).status).toBe(404);
  }
});

it('are sorted and sifted', async () => {
  await prisma.modLog.deleteMany();
  const [a, b] = await prisma.player.findMany({ orderBy: { name: 'asc' }, take: 2, distinct: ['name'] });
  const [teamA, teamB] = await prisma.team.findMany({ take: 2 });
  const match = await prisma.match.create({ data: { tournamentId: F.tournament.id, poolId: (await prisma.mapPool.findFirstOrThrow({ where: { tournamentId: F.tournament.id } })).id, teamAId: teamA!.id, teamBId: teamB!.id, name: 'Final of the logs' } });
  const ago = (h: number) => new Date(Date.now() - h * 3_600_000);
  const logs = {
    late: await add(b!.id, { startedAt: ago(1), errors: 1, songs: 2 }),
    early: await add(a!.id, { startedAt: ago(3), errors: 5, matchIds: [match.id, 'gone'] }),
    quest: await add(a!.id, { startedAt: ago(2), game: 'quest 0.1.0 1.40.8', songs: 7, afterCrash: true }),
  };
  const admin = await signIn(F.users.admin);
  const order = async (query: string) => {
    const r = await get(`/admin/logs${query}`, admin);
    expect(r.status, query).toBe(200);
    const html = await r.text();
    return [...html.matchAll(/href="\/api\/logs\/([\w-]+)"/g)].map((m) => Object.entries(logs).find(([, l]) => l.id === m[1])![0]);
  };
  expect(await order('')).toEqual(['late', 'quest', 'early']);
  expect(await order('?sort=player')).toEqual(['quest', 'early', 'late']);
  expect(await order('?sort=errors')).toEqual(['early', 'late', 'quest']);
  expect(await order('?sort=songs')).toEqual(['quest', 'late', 'early']);
  expect(await order('?on=quest')).toEqual(['quest']);
  expect(await order('?crash=1')).toEqual(['quest']);
  expect(await order(`?match=${match.id}`)).toEqual(['early']);
  expect(await order(`?q=${encodeURIComponent(b!.name.toUpperCase())}`)).toEqual(['late']);
  expect(await order(`?on=pc&sort=errors&q=${encodeURIComponent(a!.name)}`)).toEqual(['early']);
  // whatever somebody writes into the address
  for (const odd of ['?sort=nonsense', '?page=-4', '?page=9e99&sort=__proto__', '?q=a&q=b', '?match=%00']) expect((await get(`/admin/logs${odd}`, admin)).status, odd).toBeLessThan(500);
});
