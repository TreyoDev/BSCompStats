/** The logs players send from the mod, on the running site: site admins read them, and nobody else. */
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';

const BASE = process.env.TEST_APP_URL ?? 'http://127.0.0.1:3110';
const F = JSON.parse(readFileSync(process.env.FIXTURE_FILE ?? 'apps/web/test/.fixture.json', 'utf8'));
const prisma = new PrismaClient();
const signIn = async (userId: string) => (await fetch(`${BASE}/api/dev/login?as=${userId}`, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0]!;
const get = (path: string, cookie = '') => fetch(BASE + path, { headers: { cookie } });

it('are listed and opened by site admins only, and are only ever text', async () => {
  const player = await prisma.player.findFirstOrThrow();
  const text = '2026-12-23T20:00:00.000Z INFO  <script>alert(1)</script> \u001b[31mžluťoučký\n';
  const add = (code: string, playerId: string | null) => prisma.modLog.create({ data: { code, playerId, game: 'pc 0.4.0 1.40.8', sender: 'x', size: text.length, text: gzipSync(text) } });
  const [mine, nobodys] = [await add('7K3FQX', player.id), await add('ACDEFG', null)];

  const admin = await signIn(F.users.admin);
  const list = await (await get('/admin/logs', admin)).text();
  for (const what of ['7K3FQX', 'ACDEFG', 'Not linked', `/api/logs/${mine.id}`]) expect(list).toContain(what);
  expect(await (await get('/', admin)).text()).toContain('href="/admin/logs"');
  const r = await get(`/api/logs/${mine.id}`, admin);
  expect([r.status, r.headers.get('content-type'), r.headers.get('x-content-type-options')]).toEqual([200, 'text/plain; charset=utf-8', 'nosniff']);
  expect(await r.text()).toBe(text.replace('\u001b', ''));
  expect((await get('/api/logs/nosuchlogatall', admin)).status).toBe(404);

  // a tournament's organiser, somebody signed out, and an admin who views the site as somebody else
  const organiser = await signIn(F.users.organiser);
  for (const who of [organiser, '', `${admin}; bscs-view-as=${F.users.organiser}`]) {
    expect(await (await get('/admin/logs', who)).text()).not.toContain('7K3FQX');
    expect(await (await get('/', who)).text()).not.toContain('href="/admin/logs"');
    for (const l of [mine, nobodys]) expect((await get(`/api/logs/${l.id}`, who)).status).toBe(404);
  }
});
