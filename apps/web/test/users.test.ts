/** The Users page: everyone the site knows, and what a site admin can fill in for them. */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { createLink } from '@bscs/mod';

const BASE = process.env.TEST_APP_URL ?? 'http://127.0.0.1:3110';
const F = JSON.parse(readFileSync(process.env.FIXTURE_FILE ?? 'apps/web/test/.fixture.json', 'utf8'));
const prisma = new PrismaClient();
let admin = '', organiser = '', loner = '', member = '', memberUser = '';

const login = async (userId: string) => (await fetch(`${BASE}/api/dev/login?as=${userId}`, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0]!;
const page = async (path: string, cookie: string) => {
  const res = await fetch(BASE + path, { headers: { cookie }, redirect: 'manual' });
  return { status: res.status, to: res.headers.get('location') ?? '', html: await res.text() };
};
/** The form of the page that has `has` in it, sent by `as`. */
async function press(path: string, has: string, fill: Record<string, string> = {}, as = admin) {
  const form = ((await page(path, admin)).html.match(/<form[\s\S]*?<\/form>/g) ?? []).find((f) => f.includes(has));
  if (!form) throw new Error(`no form with ${has}`);
  const fields: Record<string, string> = {};
  for (const [tag] of form.matchAll(/<input[^>]*>/g)) fields[/name="([^"]*)"/.exec(tag)?.[1] ?? ''] = /value="([^"]*)"/.exec(tag)?.[1] ?? '';
  const body = new FormData();
  for (const [k, v] of Object.entries({ ...fields, ...fill })) body.append(k, v);
  const res = await fetch(BASE + path, { method: 'POST', body, headers: { cookie: as, origin: BASE }, redirect: 'manual' });
  return decodeURIComponent(res.headers.get('location') ?? '');
}
const player = (id: string) => prisma.player.findUniqueOrThrow({ where: { id } });

beforeAll(async () => {
  [admin, organiser] = await Promise.all([login(F.users.admin), login(F.users.organiser)]);
  loner = (await prisma.player.create({ data: { beatLeaderId: '910001', name: 'Usertest Loner' } })).id;
  memberUser = (await prisma.user.create({ data: { name: 'Usertest Member' } })).id;
  member = (await prisma.player.create({ data: { beatLeaderId: '910002', name: 'Usertest Player', userId: memberUser, scoreSaberId: '76561190000000910' } })).id;
});
afterAll(async () => {
  await prisma.player.deleteMany({ where: { id: { in: [loner, member] } } });
  await prisma.user.delete({ where: { id: memberUser } });
  await prisma.$disconnect();
});

describe('the Users page', () => {
  it('lists those who never signed in too, each with a page', async () => {
    const { html } = await page('/admin/users', admin);
    expect(html).toContain('Usertest Loner');
    expect(html).toContain(`/admin/users/${memberUser}`);
    expect((await page(`/admin/users/${loner}`, admin)).html).toContain('Has never signed in');
    expect((await page(`/admin/users/${member}`, admin)).to).toContain(`/admin/users/${memberUser}`);
    expect((await page('/admin/users/nobody', admin)).status).toBe(404);
  });

  it('is for site admins only, and so is everything on it', async () => {
    for (const path of ['/admin/users', `/admin/users/${loner}`]) for (const who of ['', organiser]) expect((await page(path, who)).status).toBe(404);
    await press(`/admin/users/${loner}`, 'name="discordId"', { discordId: '123456789012345678' }, organiser);
    await press(`/admin/users/${memberUser}`, 'Remove', {}, organiser);
    await press(`/admin/users/${memberUser}`, 'Wrong player', {}, organiser);
    const code = (await createLink({ platform: 'pc', modVersion: '0', gameVersion: '1.40.8', reportedId: '1', reportedName: 'x' })).code;
    await press(`/admin/users/${loner}`, 'name="code"', { code }, organiser);
    expect((await player(loner)).discordId).toBeNull();
    expect(await player(member)).toMatchObject({ userId: memberUser, scoreSaberId: '76561190000000910' });
    expect(await prisma.modDevice.count({ where: { playerId: loner } })).toBe(0);
  });

  it('saves their IDs, and says what is wrong with one', async () => {
    const at = `/admin/users/${loner}`;
    expect(await press(at, 'name="discordId"', { discordId: 'loner#1234' })).toContain('is a long number');
    expect(await press(at, 'name="discordId"', { discordId: '123456789012345678', taPlatformId: '76561190000000001' })).toContain('done=saved');
    expect(await player(loner)).toMatchObject({ discordId: '123456789012345678', taPlatformId: '76561190000000001' });
    await press(at, 'name="discordId"', { discordId: '', taPlatformId: '' });
    expect(await player(loner)).toMatchObject({ discordId: null, taPlatformId: null });
  });

  it('links a game by the code it shows', async () => {
    const at = `/admin/users/${loner}`;
    const { code } = await createLink({ platform: 'quest', modVersion: '0', gameVersion: '1.40.8', reportedId: '1', reportedName: 'x' });
    expect(await press(at, 'name="code"', { code: 'WRONGG' })).toContain('error=');
    expect(await press(at, 'name="code"', { code })).toContain('done=game');
    expect(await prisma.modLink.count({ where: { playerId: loner, claimedById: F.users.admin } })).toBe(1);
  });

  it('removes a ScoreSaber for good, and takes a player off an account', async () => {
    const at = `/admin/users/${memberUser}`;
    await press(at, 'Remove');
    expect(await player(member)).toMatchObject({ scoreSaberId: null, ssOptOut: true });
    expect(await press(at, 'Wrong player')).toContain(`/admin/users/${member}`);
    expect((await player(member)).userId).toBeNull();
    expect((await page(at, admin)).html).toContain('Choose their player');
  });
});
