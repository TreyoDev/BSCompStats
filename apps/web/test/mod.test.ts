/** The mod on the site: who may link which game to whom, and running a map from the match page. The site is real, pressed as a browser would. */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { createLink, deviceOf, linkStatus } from '@bscs/mod';

const BASE = process.env.TEST_APP_URL ?? 'http://127.0.0.1:3110';
const F = JSON.parse(readFileSync(process.env.FIXTURE_FILE ?? 'apps/web/test/.fixture.json', 'utf8'));
const prisma = new PrismaClient();
const { Maroon, White } = F.teams;
const { Erin, Trey } = Maroon.players;
const slug = F.tournament.slug as string;

const signIn = async (userId: string) => (await fetch(`${BASE}/api/dev/login?as=${userId}`, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0]!;
const page = async (path: string, cookie = '') => {
  const res = await fetch(BASE + path, { headers: { cookie }, redirect: 'manual' });
  return { status: res.status, html: await res.text() };
};
const forms = (html: string) =>
  (html.match(/<form[\s\S]*?<\/form>/g) ?? []).map((f) => ({
    has: (name: string) => new RegExp(`name="${name}"`).test(f),
    fields: Object.fromEntries([...f.matchAll(/<input[^>]*>/g)].map(([t]) => [/name="([^"]*)"/.exec(t)?.[1] ?? '', /value="([^"]*)"/.exec(t)?.[1] ?? ''])) as Record<string, string>,
  }));
/** Press a form of a page: the one `which` picks, with these fields filled in. Returns where it led. */
async function press(path: string, cookie: string, which: (f: ReturnType<typeof forms>[number]) => boolean, fill: Record<string, string> = {}) {
  const f = forms((await page(path, cookie)).html).find(which);
  if (!f) throw new Error(`no such form on ${path}`);
  const body = new FormData();
  for (const [k, v] of Object.entries({ ...f.fields, ...fill })) body.append(k, v);
  const res = await fetch(BASE + path, { method: 'POST', body, headers: { cookie, origin: BASE }, redirect: 'manual' });
  return decodeURIComponent(res.headers.get('location') ?? '');
}
const newGame = () => createLink({ platform: 'pc', modVersion: '0', gameVersion: '1.40.8', reportedId: '1', reportedName: 'Kaiden' });
const isCodeForm = (f: ReturnType<typeof forms>[number]) => f.has('code');

let organiser = '', player = '', stranger = '', strangerId = '';
const teamPage = `/t/${slug}/teams?team=${Maroon.id}`;

beforeAll(async () => {
  organiser = await signIn(F.users.organiser);
  const make = (name: string) => prisma.user.create({ data: { name } });
  const erin = await make('Erin herself');
  await prisma.player.update({ where: { id: Erin }, data: { userId: erin.id } });
  player = await signIn(erin.id);
  strangerId = (await make('Someone new')).id;
  stranger = await signIn(strangerId);
});
afterAll(() => prisma.$disconnect());

describe('linking on the site', () => {
  it('a player links their own game, sees it, and unlinks it', async () => {
    const g = await newGame();
    expect(await press('/account/game', player, isCodeForm, { code: `${g.code.slice(0, 3).toLowerCase()} ${g.code.slice(3)}` })).toContain('done=linked');
    const s = await linkStatus(g.linkId, g.secret);
    if (s.status !== 'linked') throw new Error(s.status);
    expect((await deviceOf(s.key))?.playerId).toBe(Erin);
    const { html } = await page('/account/game', player);
    expect(html).toContain('has not connected yet');
    expect(html).not.toContain(s.key);
    await press('/account/game', player, (f) => f.has('deviceId'));
    expect(await deviceOf(s.key)).toBeNull();
  });

  it("someone with no player waits for an organiser, whatever the game says its name is", async () => {
    const g = await newGame();
    expect(await press('/account/game', stranger, isCodeForm, { code: g.code })).toContain('done=asked');
    expect((await linkStatus(g.linkId, g.secret)).status).toBe('asked');
    const isRequest = (f: ReturnType<typeof forms>[number]) => f.fields.linkId === g.linkId;
    expect((await page(teamPage, organiser)).html).toContain('Someone new');
    expect(forms((await page(teamPage, player)).html).some(isRequest)).toBe(false);
    await press(teamPage, organiser, isRequest, { playerId: Trey });
    const s = await linkStatus(g.linkId, g.secret);
    if (s.status !== 'linked') throw new Error(s.status);
    expect((await deviceOf(s.key))?.playerId).toBe(Trey);
  });

  it('an organiser links a player of the team, and nobody else', async () => {
    const g = await newGame();
    expect(await press(teamPage, organiser, isCodeForm, { code: g.code, playerId: White.players.Kaiden })).toContain('Choose a player of this team');
    expect((await linkStatus(g.linkId, g.secret)).status).toBe('open');
    await press(teamPage, organiser, isCodeForm, { code: g.code, playerId: Trey });
    expect((await linkStatus(g.linkId, g.secret)).status).toBe('linked');
    expect(forms((await page(teamPage, player)).html).some(isCodeForm)).toBe(false);
    // the organiser's form, sent by someone who is not one
    const f = forms((await page(teamPage, organiser)).html).find(isCodeForm)!;
    const other = await newGame();
    const body = new FormData();
    for (const [k, v] of Object.entries({ ...f.fields, code: other.code, playerId: Erin })) body.append(k, v);
    await fetch(BASE + teamPage, { method: 'POST', body, headers: { cookie: player, origin: BASE }, redirect: 'manual' });
    expect((await linkStatus(other.linkId, other.secret)).status).toBe('open');
  });

  it('nobody guesses their way in', async () => {
    let said = '';
    for (let i = 0; i < 11; i++) said = await press('/account/game', stranger, isCodeForm, { code: 'ABCDEF' });
    expect(said).toContain('Too many tries');
    const g = await newGame();
    await press('/account/game', stranger, isCodeForm, { code: g.code });
    expect((await linkStatus(g.linkId, g.secret)).status).toBe('open');
  });
});

describe('running a map', () => {
  it('load, start without someone, stop and restart, for organisers only', async () => {
    const maps = await prisma.poolMap.findMany({ where: { poolId: F.pools.group }, orderBy: { order: 'asc' } });
    const lineup = (teamId: string, ids: string[]) => ({ teamId, slots: { create: ids.map((playerId, slot) => ({ playerId, slot })) } });
    const match = await prisma.match.create({
      data: {
        tournamentId: F.tournament.id, poolId: F.pools.group, name: 'Mod match', state: 'PLAYING', startedAt: new Date(), teamAId: Maroon.id, teamBId: White.id, coinFlipWinnerId: Maroon.id,
        actions: { create: [{ seq: 0, type: 'PICK', teamId: Maroon.id, poolMapId: maps[0]!.id }] },
        maps: { create: [{ poolMapId: maps[0]!.id, order: 1, pickedById: Maroon.id, lineups: { create: [lineup(Maroon.id, [Erin, Trey]), lineup(White.id, [White.players.Kaiden, White.players.Kadence])] } }] },
      },
    });
    const path = `/t/${slug}/match/${match.id}?view=detailed`;
    const button = (what: string) => (f: ReturnType<typeof forms>[number]) => f.fields.do === what;
    const phase = async () => (await prisma.modRun.findFirst({ where: { matchMap: { matchId: match.id } }, orderBy: { createdAt: 'desc' } }))?.phase;
    expect(forms((await page(path, player)).html).some((f) => f.has('do'))).toBe(false);

    await press(path, organiser, button('load'));
    expect(await phase()).toBe('loading');
    expect(await press(path, organiser, button('start'))).toContain('not loaded the map yet');
    const run = await prisma.modRun.findFirstOrThrow({ where: { matchMap: { matchId: match.id } } });
    await prisma.modRunPlayer.updateMany({ where: { runId: run.id, playerId: { not: Erin } }, data: { state: 'loaded' } });
    await press(path, organiser, button('anyway'));
    expect(await phase()).toBe('entering');
    await press(path, organiser, button('stop'));
    expect(await phase()).toBe('stopped');
    await press(path, organiser, button('load'));
    await press(path, organiser, button('restart'));
    expect(await phase()).toBe('loading');
    expect(await prisma.modRun.count({ where: { matchMap: { matchId: match.id } } })).toBe(3);
    expect(forms((await page(path, player)).html).some((f) => f.has('do'))).toBe(false);
    await prisma.match.delete({ where: { id: match.id } });
  });
});
