/** The account page and ScoreSaber: found through BeatLeader, or by signing in there. A small server here stands in for both, as their API descriptions say. */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';

const BASE = process.env.TEST_APP_URL ?? 'http://127.0.0.1:3110';
const F = JSON.parse(readFileSync(process.env.FIXTURE_FILE ?? 'apps/web/test/.fixture.json', 'utf8'));
const prisma = new PrismaClient();
const STEAM = '76561190000000001', META = '3225550000000001', OTHER = '76561190000000002';

let who = STEAM, challenge = '';
/** ScoreSaber's profiles, and the accounts BeatLeader names for a player. */
const profiles: Record<string, number> = {};
const linkedIds: Record<string, unknown> = {};
const sites = createServer(async (req, res) => {
  const say = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  const { pathname } = new URL(req.url!, 'http://x');
  const last = decodeURIComponent(pathname.split('/')[3] ?? '');
  if (pathname.startsWith('/bl/player/')) return say(200, { id: last, name: 'x', linkedIds: linkedIds[last] ?? null });
  if (pathname.startsWith('/api/player/')) return last in profiles ? say(200, { id: last, name: 'x', pp: profiles[last], rank: 5, countryRank: 1 }) : say(404, {});
  if (pathname === '/api/v2/oauth/token') {
    let body = '';
    for await (const part of req) body += part;
    const f = new URLSearchParams(body);
    const right = f.get('client_id') === 'test-app' && f.get('client_secret') === 'test-secret' && f.get('code') === 'a-code' && createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') === challenge;
    return right ? say(200, { access_token: 'a-token', token_type: 'Bearer', expires_in: 3600, refresh_token: 'r', scope: 'identity' }) : say(400, { error: 'invalid_grant' });
  }
  if (pathname === '/api/v2/oauth/userinfo') return req.headers.authorization === 'Bearer a-token' ? say(200, { id: who, scoresaberId: null, name: 'Someone', avatar: 'https://cdn.scoresaber.com/a.jpg', country: 'US', role: null, vanity: null }) : say(401, {});
  say(404, {});
});

const login = async (userId: string) => (await fetch(`${BASE}/api/dev/login?as=${userId}`, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0]!;
const page = async (cookie: string) => {
  const res = await fetch(`${BASE}/account`, { headers: { cookie }, redirect: 'manual' });
  return { status: res.status, html: await res.text() };
};
/** The form of the page that has this text or field in it, sent by `as`. */
async function press(from: string, has: string, as = from) {
  const form = ((await page(from)).html.match(/<form[\s\S]*?<\/form>/g) ?? []).find((f) => f.includes(has));
  if (!form) throw new Error(`no form with ${has}`);
  const body = new FormData();
  for (const [tag] of form.matchAll(/<input[^>]*>/g)) body.append(/name="([^"]*)"/.exec(tag)?.[1] ?? '', /value="([^"]*)"/.exec(tag)?.[1] ?? '');
  const res = await fetch(`${BASE}/account`, { method: 'POST', body, headers: { cookie: as, origin: BASE }, redirect: 'manual' });
  return { to: res.headers.get('location') ?? '', cookies: res.headers.getSetCookie().map((c) => c.split(';')[0]!) };
}
/** All of it: the button, ScoreSaber's page with "allow" pressed, and back on the site. */
async function signInThere(cookie: string, as: string) {
  who = as;
  const { to, cookies } = await press(cookie, 'value="scoresaber"');
  const asked = new URL(to);
  expect(asked.origin + asked.pathname).toBe(`${process.env.SCORESABER_URL}/oauth/authorize`);
  expect(Object.fromEntries(asked.searchParams)).toMatchObject({ client_id: 'test-app', scope: 'identity', code_challenge_method: 'S256', redirect_uri: `${BASE}/api/auth/callback/scoresaber` });
  challenge = asked.searchParams.get('code_challenge')!;
  const back = new URL(asked.searchParams.get('redirect_uri')!);
  back.searchParams.set('code', 'a-code');
  if (asked.searchParams.get('state')) back.searchParams.set('state', asked.searchParams.get('state')!);
  return (await fetch(back, { headers: { cookie: [cookie, ...cookies].join('; ') }, redirect: 'manual' })).headers.get('location') ?? '';
}

let n = 0;
async function someone(beatLeaderId: string | null) {
  const user = await prisma.user.create({ data: { name: `Account ${++n}` } });
  const player = beatLeaderId ? await prisma.player.create({ data: { beatLeaderId, name: `Player ${n}`, userId: user.id } }) : null;
  return { user, player, cookie: await login(user.id), ssId: async () => (await prisma.player.findUniqueOrThrow({ where: { id: player!.id } })).scoreSaberId };
}

beforeAll(() => new Promise<void>((r) => sites.listen(Number(new URL(process.env.SCORESABER_URL!).port), '127.0.0.1', r)));
afterAll(async () => {
  await prisma.player.deleteMany({ where: { name: { startsWith: 'Player ' }, user: { name: { startsWith: 'Account ' } } } });
  sites.close();
  await prisma.$disconnect();
});

describe('the account page', () => {
  it('is for someone signed in, and says what is linked', async () => {
    expect((await page('')).status).toBe(307);
    const a = await someone('900001');
    expect((await page(a.cookie)).html).toContain('Find my ScoreSaber');
    await prisma.player.update({ where: { id: a.player!.id }, data: { scoreSaberId: OTHER } });
    const { html } = await page(a.cookie);
    expect(html).toContain(`https://scoresaber.com/u/${OTHER}`);
    expect(html).not.toContain('Find my ScoreSaber');
    await prisma.player.update({ where: { id: a.player!.id }, data: { scoreSaberId: null } });
    expect((await page((await someone(null)).cookie)).html).toContain('You have no player yet');
  });

  it('finds a ScoreSaber by the accounts BeatLeader names, and only the player\'s own', async () => {
    const a = await someone('900002'), b = await someone('900003');
    expect((await press(a.cookie, 'name="playerId"')).to).toContain('No%20ScoreSaber%20profile');
    linkedIds['900002'] = { steamId: STEAM, questId: '900002', oculusPCId: null };
    profiles[STEAM] = 100;
    expect((await press(a.cookie, 'name="playerId"', b.cookie)).to).toContain('not%20your%20player');
    expect(await a.ssId()).toBeNull();
    expect((await press(a.cookie, 'name="playerId"')).to).toContain('done=scoresaber');
    expect(await a.ssId()).toBe(STEAM);
    // on one player already: it stays there
    linkedIds['900003'] = { steamId: STEAM };
    expect((await press(b.cookie, 'name="playerId"')).to).toContain('another%20player');
    expect([await a.ssId(), await b.ssId()]).toEqual([STEAM, null]);
    await prisma.player.update({ where: { id: a.player!.id }, data: { scoreSaberId: null } });
  });
});

describe('signing in with ScoreSaber', () => {
  it('links the profile to the player of the account in use', async () => {
    const a = await someone('900004');
    expect(await signInThere(a.cookie, META)).not.toContain('error'); // (where to: `next dev` takes this address for localhost, and goes to its front page)
    expect(await a.ssId()).toBe(META);
    expect(await prisma.account.count({ where: { userId: a.user.id, provider: 'scoresaber', providerAccountId: META } })).toBe(1);
    expect((await page(a.cookie)).html).not.toContain('Link <!-- -->ScoreSaber');
  });

  it('takes nobody else\'s player', async () => {
    const a = await someone('900005'), b = await someone('900006');
    await prisma.player.update({ where: { id: a.player!.id }, data: { scoreSaberId: STEAM } });
    await signInThere(b.cookie, STEAM);
    expect([await a.ssId(), await b.ssId()]).toEqual([STEAM, null]);
    expect((await prisma.player.findUniqueOrThrow({ where: { id: a.player!.id } })).userId).toBe(a.user.id);
  });
});
