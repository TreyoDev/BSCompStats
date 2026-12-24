/** The mod on the site: who may link which game to whom, and running a map from the match page. The site is real, pressed as a browser would. */
import { readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Redis } from 'ioredis';
import { replayPath } from '@bscs/core/match';
import { PrismaClient } from '@prisma/client';
import { generateBracket } from '@bscs/core';
import { createLink, deviceOf, linkStatus, loadMap, MOD_ONLINE_KEY, startRun } from '@bscs/mod';

const BASE = process.env.TEST_APP_URL ?? 'http://127.0.0.1:3110';
const F = JSON.parse(readFileSync(process.env.FIXTURE_FILE ?? 'apps/web/test/.fixture.json', 'utf8'));
const prisma = new PrismaClient();
const redis = new Redis(process.env.REDIS_URL!);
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
    html: f,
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
afterAll(async () => {
  redis.disconnect();
  await prisma.$disconnect();
});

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
    expect(said).toContain('Too many wrong codes');
    const g = await newGame();
    await press('/account/game', stranger, isCodeForm, { code: g.code });
    expect((await linkStatus(g.linkId, g.secret)).status).toBe('open');
  });
});

describe('"Let this game run matches"', () => {
  const isSwitch = (f: ReturnType<typeof forms>[number]) => f.has('on') && f.has('deviceId');
  const linkedTo = async (playerId: string, linkedById: string) => (await prisma.modDevice.create({ data: { playerId, keyHash: `switch ${Math.random()}`, platform: 'pc', modVersion: '0', gameVersion: '0', linkedById } })).id;
  const stateOf = (id: string) => prisma.modDevice.findUniqueOrThrow({ where: { id }, select: { managedByUserId: true, managedAt: true } });
  const OFF = { managedByUserId: null, managedAt: null };

  it('only its owner turns it on, for that one game; seen there and by site admins, and gone with the link', async () => {
    const erin = (await prisma.player.findUniqueOrThrow({ where: { id: Erin } })).userId!;
    const [id, second] = [await linkedTo(Erin, F.users.organiser), await linkedTo(Erin, erin)];
    // an organiser's doing gives it nothing
    expect(await stateOf(id)).toEqual(OFF);
    const of = (which: string) => (f: ReturnType<typeof forms>[number]) => isSwitch(f) && f.fields.deviceId === which;
    const { html } = await page('/account/game', player);
    expect(html).toContain('Let this game run matches');
    expect(html).toContain('Linked by Org Anizer');
    // someone else sends her form
    const form = forms(html).find(of(id))!;
    const send = async (cookie: string) => {
      const body = new FormData();
      for (const [k, v] of Object.entries(form.fields)) body.append(k, v);
      return decodeURIComponent((await fetch(`${BASE}/account/game`, { method: 'POST', body, headers: { cookie, origin: BASE }, redirect: 'manual' })).headers.get('location') ?? '');
    };
    const admin = await signIn(F.users.admin);
    for (const cookie of [organiser, stranger, admin]) expect(await send(cookie)).toContain('not linked to you');
    await send('');
    // a site admin looking at the site as her: neither the button nor the form
    const asHer = `${admin}; bscs-view-as=${erin}`;
    const seen = (await page('/account/game', asHer)).html;
    expect(seen).toContain(id);
    expect(forms(seen).some(isSwitch)).toBe(false);
    expect(await send(asHer)).toContain('Only they can change this');
    expect(await stateOf(id)).toEqual(OFF);

    await press('/account/game', player, of(id));
    expect(await stateOf(id)).toMatchObject({ managedByUserId: erin, managedAt: expect.any(Date) });
    expect(await stateOf(second)).toEqual(OFF);
    expect((await page('/account/game', player)).html).toContain('This game runs matches');
    expect((await page(`/admin/users/${erin}`, admin)).html).toContain('Runs matches');
    expect((await page(teamPage, organiser)).html).not.toContain('Runs matches');
    await press('/account/game', player, of(id));
    expect(await stateOf(id)).toEqual(OFF);
    await press('/account/game', player, of(id));
    await press('/account/game', player, (f) => f.fields.deviceId === id && !f.has('on'));
    expect(await stateOf(id)).toEqual(OFF);
    await prisma.modDevice.deleteMany({ where: { id: { in: [id, second] } } });
  });
});

describe('an organiser on match day', () => {
  it('links a dozen games in a row: only wrong codes count as tries', async () => {
    for (let i = 0; i < 12; i++) {
      const g = await newGame();
      expect(await press(teamPage, organiser, isCodeForm, { code: g.code, playerId: Trey })).not.toContain('error');
      expect((await linkStatus(g.linkId, g.secret)).status).toBe('linked');
    }
    await prisma.modDevice.deleteMany({});
  });

  it('can do none of it where a site admin has not allowed the mod', async () => {
    const f = forms((await page(teamPage, organiser)).html).find(isCodeForm)!;
    const admin = await signIn(F.users.admin);
    const isSwitch = (on: boolean) => (x: ReturnType<typeof forms>[number]) => x.html.includes('the mod<') && x.fields.tournamentId === F.tournament.id && x.fields.on === String(on);
    expect((await page('/admin/replays', organiser)).status).toBe(404);
    // what is loaded there is over with it, so it stands in nobody's way elsewhere
    const maps = await prisma.poolMap.findMany({ where: { poolId: F.pools.group }, orderBy: { order: 'asc' } });
    const match = await prisma.match.create({
      data: { tournamentId: F.tournament.id, poolId: F.pools.group, name: 'Taken away', state: 'PLAYING', teamAId: Maroon.id, teamBId: White.id, maps: { create: { poolMapId: maps[0]!.id, order: 1, modRuns: { create: { attempt: 1, players: { create: { playerId: Erin, teamIds: [Maroon.id] } } } } } } },
    });
    await press('/admin/replays', admin, isSwitch(false));
    expect((await prisma.modRun.findFirstOrThrow({ where: { matchMap: { matchId: match.id } } })).phase).toBe('stopped');
    await prisma.match.delete({ where: { id: match.id } });
    expect((await prisma.tournament.findUniqueOrThrow({ where: { id: F.tournament.id } })).modAllowed).toBe(false);
    const html = (await page(teamPage, organiser)).html;
    expect(forms(html).some(isCodeForm)).toBe(false);
    expect(html).toContain('A site admin has to allow');
    const g = await newGame();
    const body = new FormData();
    for (const [k, v] of Object.entries({ ...f.fields, code: g.code, playerId: Trey })) body.append(k, v);
    const res = await fetch(BASE + teamPage, { method: 'POST', body, headers: { cookie: organiser, origin: BASE }, redirect: 'manual' });
    expect(decodeURIComponent(res.headers.get('location') ?? '')).toContain('A site admin has to allow');
    expect((await linkStatus(g.linkId, g.secret)).status).toBe('open');
    // the same button sent by the organiser does nothing
    const on = forms((await page('/admin/replays', admin)).html).find(isSwitch(true))!;
    const again = new FormData();
    for (const [k, v] of Object.entries(on.fields)) again.append(k, v);
    await fetch(`${BASE}/admin/replays`, { method: 'POST', body: again, headers: { cookie: organiser, origin: BASE }, redirect: 'manual' });
    expect((await prisma.tournament.findUniqueOrThrow({ where: { id: F.tournament.id } })).modAllowed).toBe(false);
    await press('/admin/replays', admin, isSwitch(true));
    expect((await prisma.tournament.findUniqueOrThrow({ where: { id: F.tournament.id } })).modAllowed).toBe(true);
  });
});

describe('running a map', () => {
  const { Kaiden, Kadence } = White.players;
  const lineupOf = (teamId: string, ids: string[]) => ({ teamId, slots: { create: ids.map((playerId, slot) => ({ playerId, slot })) } });
  const newMatch = async () => {
    const maps = await prisma.poolMap.findMany({ where: { poolId: F.pools.group }, orderBy: { order: 'asc' } });
    return prisma.match.create({
      data: {
        tournamentId: F.tournament.id, poolId: F.pools.group, name: 'Mod match', state: 'PICKBAN', startedAt: new Date(), teamAId: Maroon.id, teamBId: White.id, coinFlipWinnerId: Maroon.id,
        actions: { create: [{ seq: 0, type: 'PICK', teamId: Maroon.id, poolMapId: maps[0]!.id }] },
        maps: { create: [{ poolMapId: maps[0]!.id, order: 1, pickedById: Maroon.id, lineups: { create: [lineupOf(Maroon.id, [Erin, Trey]), lineupOf(White.id, [Kaiden, Kadence])] } }] },
      },
      include: { maps: true },
    });
  };
  const act = async (matchId: string, body: Record<string, unknown>) => {
    const res = await fetch(`${BASE}/api/v1/matches/${matchId}/actions`, { method: 'POST', headers: { authorization: `Bearer ${F.keys.organiser}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, ...((await res.json()) as { error?: string; match?: any }) };
  };
  const phaseOf = async (runId: string) => (await prisma.modRun.findUniqueOrThrow({ where: { id: runId } })).phase;
  const load = async (matchMapId: string) => {
    const done = await loadMap(matchMapId, null);
    if (!done.ok) throw new Error(done.error);
    await prisma.modRunPlayer.updateMany({ where: { runId: done.runId }, data: { state: 'loaded' } });
    return done.runId;
  };

  /** A game for each of the four, in this run. Returns a way to say whose are connected. */
  const gamesFor = async (runId: string) => {
    const devices = new Map<string, string>();
    for (const p of [Erin, Trey, Kaiden, Kadence]) {
      const d = await prisma.modDevice.create({ data: { playerId: p, keyHash: `test ${p}`, platform: 'pc', modVersion: '0', gameVersion: '0' } });
      devices.set(p, d.id);
      await prisma.modRunPlayer.update({ where: { runId_playerId: { runId, playerId: p } }, data: { deviceId: d.id } });
    }
    return async (...ids: string[]) => { await redis.del(MOD_ONLINE_KEY); await redis.hset(MOD_ONLINE_KEY, Object.fromEntries(ids.map((id) => [devices.get(id)!, 1]))); };
  };

  it('"Start without them" is there for someone who was ready and is gone', async () => {
    const match = await newMatch();
    const path = `/t/${slug}/match/${match.id}?view=detailed`;
    const runId = await load(match.maps[0]!.id);
    const online = await gamesFor(runId);
    await online(Erin, Trey, Kaiden, Kadence);
    await startRun(runId);
    await prisma.modRunPlayer.updateMany({ where: { runId }, data: { state: 'ready' } });
    const button = (f: ReturnType<typeof forms>[number]) => f.fields.do === 'anyway';
    expect(forms((await page(path, organiser)).html).some(button)).toBe(false);
    await online(Trey, Kaiden, Kadence);
    expect((await page(path, organiser)).html).toContain('not connected');
    await press(path, organiser, button);
    expect((await prisma.modRunPlayer.findMany({ where: { runId, waived: true } })).map((p) => p.playerId)).toEqual([Erin]);
    await redis.del(MOD_ONLINE_KEY);
    await prisma.modDevice.deleteMany({});
    await prisma.match.delete({ where: { id: match.id } });
  });

  it('a map that is up in the games cannot be undone, deleted or have its players changed under it', async () => {
    const match = await newMatch();
    const map = match.maps[0]!.id;
    let runId = await load(map);
    expect(await act(match.id, { action: 'undo' })).toMatchObject({ status: 400, error: expect.stringContaining('Stop it there first') });
    expect(await press(`/t/${slug}/match/${match.id}?view=detailed`, organiser, (f) => f.html.includes('Delete match'))).toContain('Stop it there first');
    expect(await prisma.matchMap.count({ where: { id: map } })).toBe(1);
    // while it only loads, another lineup takes the load back
    expect(await act(match.id, { action: 'lineup', matchMapId: map, teamId: Maroon.id, playerIds: [Erin, Trey] })).toMatchObject({ status: 200 });
    expect(await phaseOf(runId)).toBe('loading');
    expect(await act(match.id, { action: 'lineup', matchMapId: map, teamId: Maroon.id, playerIds: [Erin, Maroon.players.Mia] })).toMatchObject({ status: 200 });
    expect(await phaseOf(runId)).toBe('stopped');
    runId = await load(map);
    await startRun(runId);
    expect(await act(match.id, { action: 'lineup', matchMapId: map, teamId: Maroon.id, playerIds: [Erin, Trey] })).toMatchObject({ status: 400, error: expect.stringContaining('being played') });
    expect(await act(match.id, { action: 'callReplay', matchMapId: map, teamId: Maroon.id })).toMatchObject({ status: 400 });
    await prisma.matchMap.update({ where: { id: map }, data: { replayCalledByTeamIds: [Maroon.id] } });
    expect(await act(match.id, { action: 'cancelReplay', matchMapId: map })).toMatchObject({ status: 400 });
    // over with the match: whoever is held is let out
    expect(await act(match.id, { action: 'complete' })).toMatchObject({ status: 200 });
    expect(await phaseOf(runId)).toBe('stopped');
    await prisma.match.delete({ where: { id: match.id } });
  });

  it("a song that outlasts its match can still be stopped, and typing one score leaves the others the game's", async () => {
    const match = await newMatch();
    const map = match.maps[0]!.id;
    const path = `/t/${slug}/match/${match.id}?view=detailed`;
    const runId = await load(map);
    await prisma.modRun.update({ where: { id: runId }, data: { phase: 'playing', startAt: new Date() } });
    const score = (playerId: string, more = {}) => prisma.matchMapAttempt.create({ data: { matchMapId: map, teamId: Maroon.id, playerId, attempt: 1, score: 800_000, accuracy: 0.8, misses: 3, source: 'MOD', ...more } });
    await score(Trey, { score: 800_002, failed: true });
    expect(await act(match.id, { action: 'scores', matchMapId: map, teamId: Maroon.id, scores: [{ playerId: Trey, score: 400_001, failed: true }, { playerId: Erin, score: 700_000 }] })).toMatchObject({ status: 200 });
    expect((await prisma.matchMapAttempt.findMany({ where: { matchMapId: map }, orderBy: { score: 'asc' } })).map((a) => [a.playerId, a.source, a.misses])).toEqual([[Erin, 'MANUAL', null], [Trey, 'MOD', 3]]);
    // a result that came too late can be read there
    await prisma.modRunPlayer.update({ where: { runId_playerId: { runId, playerId: Erin } }, data: { state: 'finished', result: { shownScore: 712_345, failed: false }, notCounted: "The map's scores were already final." } });
    await prisma.matchMapAttempt.updateMany({ where: { playerId: Trey, matchMapId: map }, data: { source: 'TA', score: 123_456, failed: false } });
    let { html } = await page(path, organiser);
    expect(html).toContain('712,345');
    expect(html.replaceAll('<!-- -->', '')).toContain('TournamentAssistant also reported 123,456');
    await act(match.id, { action: 'complete' });
    expect(await phaseOf(runId)).toBe('playing');
    await press(path, organiser, (f) => f.fields.do === 'stop');
    expect(await phaseOf(runId)).toBe('stopped');
    expect(await prisma.matchMapAttempt.count({ where: { matchMapId: map } })).toBe(2);
    ({ html } = await page(path, organiser));
    expect(forms(html).some((f) => f.has('do'))).toBe(false);
    await prisma.match.delete({ where: { id: match.id } });
  });

  it('a form drawn before a result came in leaves that result alone, and a removed one is told', async () => {
    const match = await newMatch();
    const map = match.maps[0]!.id;
    const path = `/t/${slug}/match/${match.id}?view=detailed`;
    const runId = await load(map);
    await prisma.modRun.update({ where: { id: runId }, data: { phase: 'playing', startAt: new Date() } });
    const isTheirs = (f: ReturnType<typeof forms>[number]) => f.has(`score:${Trey}:1`);
    const drawn = forms((await page(path, organiser)).html).find(isTheirs)!;
    const save = async (from: typeof drawn, fill: Record<string, string>) => {
      const body = new FormData();
      // an unticked box is not sent
      for (const [k, v] of Object.entries({ ...from.fields, ...fill })) if (!k.startsWith('failed:') || fill[k]) body.append(k, v);
      const res = await fetch(BASE + path, { method: 'POST', body, headers: { cookie: organiser, origin: BASE }, redirect: 'manual' });
      expect(decodeURIComponent(res.headers.get('location') ?? '')).not.toContain('error');
    };
    const rows = async () => (await prisma.matchMapAttempt.findMany({ where: { matchMapId: map }, orderBy: { score: 'asc' } })).map((a) => [a.playerId, a.source, a.score]);
    await prisma.matchMapAttempt.create({ data: { matchMapId: map, teamId: Maroon.id, playerId: Trey, attempt: 1, score: 800_000, source: 'MOD' } });
    await prisma.modRunPlayer.update({ where: { runId_playerId: { runId, playerId: Trey } }, data: { state: 'finished', counted: true, result: { shownScore: 800_000, failed: false } } });
    await save(drawn, { [`score:${Erin}:1`]: '700000' });
    expect(await rows()).toEqual([[Erin, 'MANUAL', 700_000], [Trey, 'MOD', 800_000]]);
    // typed over from the other old form: nobody's correction is undone by a form that did not touch it
    await prisma.matchMapAttempt.updateMany({ where: { matchMapId: map, playerId: Erin }, data: { score: 650_000 } });
    await save(drawn, {});
    expect(await rows()).toEqual([[Erin, 'MANUAL', 650_000], [Trey, 'MOD', 800_000]]);
    // emptied by hand, it goes, and the page says what there was
    await save(forms((await page(path, organiser)).html).find(isTheirs)!, { [`score:${Trey}:1`]: '' });
    expect(await rows()).toEqual([[Erin, 'MANUAL', 650_000]]);
    expect((await page(path, organiser)).html.replaceAll('<!-- -->', '')).toContain('Their score was removed. They had 800,000');
    // stopped with a typed score left: Restart is there, and says why Load is not enough
    await press(path, organiser, (f) => f.fields.do === 'stop');
    expect(await press(path, organiser, (f) => f.fields.do === 'load')).toContain('still has scores');
    await press(path, organiser, (f) => f.fields.do === 'restart');
    expect(await rows()).toEqual([]);
    await prisma.match.delete({ where: { id: match.id } });
  });

  it('a replay from the mod is watched and downloaded from the match like any other', async () => {
    const match = await newMatch();
    const map = match.maps[0]!.id;
    const runId = await load(map);
    await prisma.modRun.update({ where: { id: runId }, data: { phase: 'done', startAt: new Date(), endedAt: new Date() } });
    await prisma.matchMapAttempt.create({ data: { matchMapId: map, teamId: Maroon.id, playerId: Erin, attempt: 1, score: 800_000, accuracy: 0.8, source: 'MOD' } });
    const bytes = readFileSync(new URL('../../../packages/mod/protocol/examples/replay.bsor', import.meta.url));
    const { storeReplay } = await import('@bscs/db/replays');
    const dir = process.env.REPLAY_DIR!;
    await prisma.tournament.update({ where: { id: F.tournament.id }, data: { storeReplays: true } });
    const done = await storeReplay({ dir, minFreeGb: 0, path: (id) => replayPath(dir, id, 'MOD') }, {
      tournamentId: F.tournament.id, source: 'MOD', bytes, endType: 'CLEAR', score: 800_000, recordedAt: new Date(), mapName: 'Map', playerName: 'Erin', modRunId: runId,
      run: { matchMapId: map, attempt: 1, playerId: Erin, matchName: match.name },
    });
    await prisma.tournament.update({ where: { id: F.tournament.id }, data: { storeReplays: false } });
    if (done.status !== 'kept') throw new Error(done.status);
    const { html } = await page(`/t/${slug}/match/${match.id}`);
    expect(html).toContain(`/api/replays/${done.id}`);
    const api = await (await fetch(`${BASE}/api/v1/matches/${match.id}`, { headers: { authorization: `Bearer ${F.keys.organiserRead}` } })).json();
    const score = api.match.plannedMaps[0].scores[Maroon.id].find((s: any) => s.playerId === Erin);
    expect(score).toMatchObject({ source: 'MOD', replay: { id: done.id, source: 'MOD' }, replayUrl: expect.stringContaining(encodeURIComponent(`/api/replays/${done.id}`)) });
    const file = await fetch(score.replay.download);
    expect(file.headers.get('content-disposition')).toContain('.bsor');
    expect(Buffer.from(await file.arrayBuffer()).equals(bytes)).toBe(true);
    await prisma.replayFile.deleteMany({ where: { id: done.id } });
    await prisma.match.delete({ where: { id: match.id } });
  });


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
    // the buttons are there once one of them has a game linked
    await prisma.modDevice.create({ data: { playerId: Trey, keyHash: 'one', platform: 'pc', modVersion: '0', gameVersion: '0' } });
    const path = `/t/${slug}/match/${match.id}?view=detailed`;
    const button = (what: string) => (f: ReturnType<typeof forms>[number]) => f.fields.do === what;
    const phase = async () => (await prisma.modRun.findFirst({ where: { matchMap: { matchId: match.id } }, orderBy: { createdAt: 'desc' } }))?.phase;
    expect(forms((await page(path, player)).html).some((f) => f.has('do'))).toBe(false);

    await press(path, organiser, button('load'));
    expect(await phase()).toBe('loading');
    expect(await press(path, organiser, button('start'))).toContain('not loaded the map yet');
    const run = await prisma.modRun.findFirstOrThrow({ where: { matchMap: { matchId: match.id } } });
    await prisma.modRunPlayer.updateMany({ where: { runId: run.id, playerId: { not: Erin } }, data: { state: 'loaded' } });
    await (await gamesFor(run.id))(Trey, White.players.Kaiden, White.players.Kadence);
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

describe('the Mod tab, and TA out of sight where the mod is on', () => {
  type Form = ReturnType<typeof forms>[number];
  const id = F.tournament.id as string;
  const [tab, event, settings, custom] = [`/t/${slug}/mod`, `/t/${slug}`, `/t/${slug}/settings`, `/t/${slug}/custom`];
  const nav = (html: string) => /<nav aria-label="Tournament sections"[\s\S]*?<\/nav>/.exec(html)?.[0] ?? '';
  const set = (data: { modAllowed?: boolean; taModeDefault?: boolean; organisersPickDefault?: boolean; autoStartDefault?: boolean }) => prisma.tournament.update({ where: { id }, data });
  const tournament = () => prisma.tournament.findUniqueOrThrow({ where: { id } });
  const ticked = (html: string, name: string) => /checked=""/.test(new RegExp(`<input[^>]*name="${name}"[^>]*>`).exec(html)![0]);
  const isNewMatch = (f: Form) => f.has('teamAId') && f.has('coinFlip');
  const isRules = (f: Form) => f.has('captainsPullScores');
  const isPicks = (f: Form) => f.has('organisersPickDefault');
  const pair = { teamAId: Maroon.id, teamBId: White.id, poolId: F.pools.group, coinFlip: 'A' };
  const made: string[] = [];
  /** The match a form or the API made. */
  const matchAt = async (where: string) => {
    const matchId = /\/match\/([^/?]+)/.exec(where)?.[1];
    if (!matchId) throw new Error(`no match: ${where}`);
    made.push(matchId);
    return prisma.match.findUniqueOrThrow({ where: { id: matchId } });
  };
  const byApi = async (path: string, body: object) => {
    const res = await fetch(`${BASE}/api/v1${path}`, { method: 'POST', headers: { authorization: `Bearer ${F.keys.organiser}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const json = (await res.json()) as any;
    if (!json.match) throw new Error(JSON.stringify(json));
    return matchAt(`/match/${json.match.id}`);
  };
  /** A page's form as someone else sends it. */
  const sendAs = async (cookie: string, path: string, form: Form, fill: Record<string, string>) => {
    const body = new FormData();
    for (const [k, v] of Object.entries({ ...form.fields, ...fill })) body.append(k, v);
    await fetch(BASE + path, { method: 'POST', body, headers: { cookie, origin: BASE }, redirect: 'manual' });
  };
  let bracketId = '';

  beforeAll(async () => {
    const bracket = await prisma.bracket.create({
      data: {
        tournamentId: id, name: 'Mod bracket', format: 'SINGLE_ELIM', poolId: F.pools.group,
        entries: { create: [Maroon.id, White.id, F.teams.Cowbell.id, F.teams.Bulldogs.id].map((teamId, i) => ({ teamId, seed: i + 1 })) },
        nodes: { create: generateBracket('SINGLE_ELIM', 4).map((n) => ({ key: n.key, section: n.section, round: n.round, position: n.position, sources: { a: n.a, b: n.b } })) },
      },
    });
    bracketId = bracket.id;
  });
  afterAll(async () => {
    await set({ modAllowed: true, taModeDefault: false, organisersPickDefault: false, autoStartDefault: false });
    await prisma.bracket.delete({ where: { id: bracketId } });
    await prisma.match.deleteMany({ where: { id: { in: made } } });
    await prisma.modDevice.deleteMany({});
    await redis.del(MOD_ONLINE_KEY);
  });

  it('is for everyone who sees the tournament; the list of games and the settings for organisers only', async () => {
    const admin = await signIn(F.users.admin);
    for (const cookie of [organiser, admin]) {
      const { status, html } = await page(tab, cookie);
      expect(status).toBe(200);
      expect(html).toContain('organisersPickDefault');
      expect(html.indexOf('OneFifteen-PC.zip')).toBeLessThan(html.indexOf('organisersPickDefault'));
      const bar = nav((await page(event, cookie)).html);
      expect(bar).toContain(`href="${tab}"`);
      expect(bar).not.toContain(`href="/t/${slug}/ta"`);
    }
    const isPublic = (on: boolean) => prisma.tournament.update({ where: { id }, data: { isPublic: on } });
    const was = (await tournament()).isPublic;
    try {
      // the player here captains Maroon
      for (const on of [true, false]) {
        await isPublic(on);
        for (const cookie of [player, stranger, '']) {
          const { status, html } = await page(tab, cookie);
          expect(status).toBe(200);
          for (const there of ['OneFifteen-PC.zip', 'OneFifteen-Quest.qmod']) expect(html).toContain(there);
          for (const theirs of ['organisersPickDefault', 'with no game linked', 'on an older version']) expect(html).not.toContain(theirs);
          expect(forms(html).some(isCodeForm)).toBe(cookie !== '');
          expect(html.includes(`/signin?next=${encodeURIComponent(tab)}`)).toBe(cookie !== player);
          // nothing of a private tournament
          expect(html.includes('MSU Winter Test Cup')).toBe(on);
          expect(nav((await page(event, cookie)).html).includes(tab)).toBe(on);
        }
        // what a link to it shows elsewhere: the download, and its own picture
        const { html } = await page(tab);
        expect(html).toContain('<meta property="og:title" content="Download the One Fifteen mod"');
        const picture = /<meta property="og:image" content="([^"]+)"/.exec(html)![1]!.replaceAll('&amp;', '&');
        expect(new URL(picture).pathname).toMatch(new RegExp(`^${tab}/opengraph-image`));
        const image = await fetch(BASE + new URL(picture).pathname);
        expect([image.status, image.headers.get('content-type')]).toEqual([200, 'image/png']);
        const bytes = Buffer.from(await image.arrayBuffer());
        expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1200, 630]);
        if (process.env.PICTURES) writeFileSync(`${process.env.PICTURES}/embed-${on ? 'public' : 'private'}.png`, bytes);
      }
      // one that is not there looks the same as a private one
      const bare = (html: string) => html.replace(/<script[\s\S]*?<\/script>/g, '').replaceAll('no-such-cup', slug).replace(/\?v=\d+/g, '');
      expect(bare((await page('/t/no-such-cup/mod')).html)).toBe(bare((await page(tab)).html));
      await isPublic(true);
      await set({ modAllowed: false });
      for (const cookie of [organiser, admin, player, '']) expect((await page(tab, cookie)).status).toBe(404);
    } finally {
      await isPublic(was);
      await set({ modAllowed: false });
    }
    expect((await page(`/t/${slug}/ta`, organiser)).status).toBe(200);
    const bar = nav((await page(event, organiser)).html);
    expect(bar).toContain(`href="/t/${slug}/ta"`);
    expect(bar).not.toContain(tab);
    await set({ modAllowed: true });
  });

  it('links a game with the code typed there, and comes back to it; signing in does too', async () => {
    await prisma.modDevice.deleteMany({});
    const g = await newGame();
    expect(await press(tab, player, isCodeForm, { code: g.code })).toContain(`${tab}?done=linked`);
    expect((await linkStatus(g.linkId, g.secret)).status).toBe('linked');
    expect((await page(tab, player)).html).toContain('You are linked');
    expect(await press(tab, player, isCodeForm, { code: 'ZZZZZZ' })).toContain(`${tab}?error=`);
    // signed out meanwhile
    const form = forms((await page(tab, player)).html).find(isCodeForm)!;
    const send = async (cookie: string, fields: object) => {
      const body = new FormData();
      for (const [k, v] of Object.entries({ ...form.fields, code: 'ZZZZZZ', ...fields })) body.append(k, v as string);
      return decodeURIComponent((await fetch(BASE + tab, { method: 'POST', body, headers: { cookie, origin: BASE }, redirect: 'manual' })).headers.get('location') ?? '');
    };
    expect(await send('', {})).toContain(`/signin?next=${tab}`);
    // nowhere else, whatever the form says
    for (const back of ['https://example.org/t/x/mod', '//example.org', '/t/../mod', '/t/x/mod?y']) expect(await send(player, { back })).toContain('/account/game?error=');
    await prisma.modDevice.deleteMany({});
  });

  it("shows each player's game, who is not ready first, and marks an old version", async () => {
    await prisma.modDevice.deleteMany({});
    const add = (playerId: string, platform: string, modVersion: string, lastSeenAt: Date | null, activeAt: Date | null = null) =>
      prisma.modDevice.create({ data: { playerId, keyHash: `tab ${Math.random()}`, platform, modVersion, gameVersion: '0', lastSeenAt, activeAt } });
    const erins = await add(Erin, 'pc', '0.1.10', new Date());
    // the one she used last is off, the other is on: that one counts
    await add(Erin, 'quest', '0.1.9', new Date(), new Date());
    await add(Trey, 'quest', '0.1.9', new Date('2026-01-02T03:04:05Z'));
    await add(White.players.Kaiden, 'pc', '0.1.10', null);
    await redis.del(MOD_ONLINE_KEY);
    await redis.hset(MOD_ONLINE_KEY, erins.id, 1);

    const html = (await page(tab, organiser)).html.replace(/<!-- -->/g, '');
    const all = Object.keys(F.players).length;
    expect(html).toContain(`1 of ${all} online · 2 offline · ${all - 3} with no game linked · 1 on an older version`);
    const rows = (html.match(/<tr>[\s\S]*?<\/tr>/g) ?? []).map((r) => ({ html: r, text: r.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() }));
    const row = (name: string) => rows.find((r) => r.text.startsWith(`${name} `))!;
    expect(row('Erin').text).toBe('Erin Online , PC 0.1.10 Now');
    expect(row('Trey').text).toBe('Trey Offline , Quest 0.1.9 (older)');
    expect(row('Trey').html).toContain('2026-01-02T03:04:05.000Z');
    expect(row('Kaiden').text).toBe('Kaiden Offline , PC 0.1.10 Never');
    expect(row('Mia').text).toBe('Mia No game linked');
    expect(row('Mia').html).toContain(`href="/t/${slug}/teams?team=${Maroon.id}#games"`);
    const order = rows.map((r) => r.text.split(' ')[0]);
    expect(order.indexOf('Mia')).toBeLessThan(order.indexOf('Trey'));
    expect(order.indexOf('Trey')).toBeLessThan(order.indexOf('Erin'));
    expect((await page(teamPage, organiser)).html).toContain('id="games"');
  });

  it('keeps "Only organisers pick and ban" as the default of new matches; a captain cannot change it', async () => {
    expect(ticked((await page(tab, organiser)).html, 'organisersPickDefault')).toBe(false);
    const form = forms((await page(tab, organiser)).html).find(isPicks)!;
    await sendAs(player, tab, form, { organisersPickDefault: 'on' });
    expect((await tournament()).organisersPickDefault).toBe(false);
    expect(await press(tab, organiser, isPicks, { organisersPickDefault: 'on' })).toContain('/mod?saved=matches');
    expect(await tournament()).toMatchObject({ organisersPickDefault: true, autoStartDefault: false });
    for (const path of [event, `/t/${slug}/teams`, custom]) {
      const { html } = await page(path, organiser);
      expect(ticked(html, 'organisersPick'), path).toBe(true);
      expect(html, path).not.toContain('name="taMode"');
      expect(html, path).not.toContain('Run through TournamentAssistant');
    }
    // the bracket's form opens in the browser: the page only brings it along
    const bracket = (await page(`/t/${slug}/bracket/${bracketId}`, organiser)).html;
    expect(bracket).toContain('organisersPickShown');
    expect(bracket).not.toContain('taModeShown');
    // the form's own answer counts, ticked or not; the API without one takes the default
    expect((await matchAt(await press(event, organiser, isNewMatch, pair))).organisersPick).toBe(false);
    expect((await matchAt(await press(event, organiser, isNewMatch, { ...pair, organisersPick: 'on' }))).organisersPick).toBe(true);
    expect((await byApi(`/tournaments/${slug}/matches`, pair)).organisersPick).toBe(true);
    expect((await byApi(`/tournaments/${slug}/matches`, { ...pair, organisersPick: false })).organisersPick).toBe(false);
    await press(tab, organiser, isPicks);
    expect((await tournament()).organisersPickDefault).toBe(false);
    expect((await byApi(`/tournaments/${slug}/matches`, pair)).organisersPick).toBe(false);
  });

  it('keeps "Start when everyone is ready" the same way, and an organiser changes it in the match', async () => {
    const [form] = forms((await page(tab, organiser)).html).filter(isPicks);
    await sendAs(player, tab, form!, { autoStartDefault: 'on' });
    expect((await tournament()).autoStartDefault).toBe(false);
    await press(tab, organiser, isPicks, { autoStartDefault: 'on' });
    expect(await tournament()).toMatchObject({ organisersPickDefault: false, autoStartDefault: true });
    expect(ticked((await page(event, organiser)).html, 'autoStart')).toBe(true);
    expect((await matchAt(await press(event, organiser, isNewMatch, pair))).autoStart).toBe(false);
    expect((await matchAt(await press(event, organiser, isNewMatch, { ...pair, autoStart: 'on' }))).autoStart).toBe(true);
    expect((await byApi(`/tournaments/${slug}/matches`, { ...pair, autoStart: false })).autoStart).toBe(false);
    const match = await byApi(`/tournaments/${slug}/matches`, pair);
    expect(match.autoStart).toBe(true);
    // a map to be played, by someone with a game linked, for the line about it
    await prisma.modDevice.create({ data: { playerId: Erin, keyHash: 'for-auto-start', platform: 'pc', modVersion: '0', gameVersion: '0' } });
    const [poolMap] = await prisma.poolMap.findMany({ where: { poolId: F.pools.group }, orderBy: { order: 'asc' }, take: 1 });
    await prisma.match.update({ where: { id: match.id }, data: { state: 'PLAYING', maps: { create: { poolMapId: poolMap!.id, order: 1, pickedById: Maroon.id, lineups: { create: { teamId: Maroon.id, slots: { create: { playerId: Erin, slot: 0 } } } } } }, actions: { create: { seq: 0, type: 'PICK', teamId: Maroon.id, poolMapId: poolMap!.id } } } });
    const [path, isToggle] = [`/t/${slug}/match/${match.id}`, (f: Form) => f.has('matchId') && f.fields.on !== undefined];
    const autoStart = async () => (await prisma.match.findUniqueOrThrow({ where: { id: match.id } })).autoStart;
    const toggle = forms((await page(path, organiser)).html).find(isToggle)!;
    await sendAs(player, path, toggle, {});
    expect(await autoStart()).toBe(true);
    expect(forms((await page(path, player)).html).some(isToggle)).toBe(false);
    await press(path, organiser, isToggle);
    expect(await autoStart()).toBe(false);
    await press(path, organiser, isToggle);
    expect(await autoStart()).toBe(true);
    await press(tab, organiser, isPicks);
    expect((await tournament()).autoStartDefault).toBe(false);
  });

  it('makes no match in TA mode by itself, whatever the stored default says', async () => {
    await set({ taModeDefault: true });
    expect((await matchAt(await press(event, organiser, isNewMatch, pair))).taMode).toBe(false);
    // a form left open since before the mod was switched on
    expect((await matchAt(await press(event, organiser, isNewMatch, { ...pair, taModeShown: '1', taMode: 'on' }))).taMode).toBe(false);
    expect((await byApi(`/tournaments/${slug}/matches`, pair)).taMode).toBe(false);
    const slots = await prisma.bracketNode.findMany({ where: { bracketId, round: 1 }, orderBy: { position: 'asc' } });
    expect((await byApi(`/brackets/${bracketId}/start`, { key: slots[0]!.key })).taMode).toBe(false);
    expect((await byApi(`/brackets/${bracketId}/start`, { key: slots[1]!.key, taMode: true })).taMode).toBe(true);
    // asked for by name it still is, and such a match can be finished: it keeps its badge
    const ta = await byApi(`/tournaments/${slug}/matches`, { ...pair, taMode: true });
    expect(ta.taMode).toBe(true);
    expect((await page(`/t/${slug}/match/${ta.id}`, organiser)).html).toContain('Run through TournamentAssistant: organisers pick');
  });

  it('a save of the settings keeps the stored TA default, which is not shown', async () => {
    await set({ taModeDefault: true });
    const { html } = await page(settings, organiser);
    expect(html).not.toContain('TournamentAssistant');
    expect(await press(settings, organiser, isRules)).toContain('saved=rules');
    expect(await tournament()).toMatchObject({ taModeDefault: true, captainsPullScores: false });
    await press(settings, organiser, isRules, { captainsPullScores: 'on' });
    expect((await page(teamPage, organiser)).html).not.toContain('name="taPlatformId"');
  });

  it('a captain is told, and refused, where only organisers pick', async () => {
    const match = await matchAt(await press(event, organiser, isNewMatch, { ...pair, organisersPick: 'on' }));
    const path = `/t/${slug}/match/${match.id}`;
    const isPick = (f: Form) => f.has('poolMapId') && f.has('teamId');
    const { html } = await page(path, player);
    expect(html).toContain('Only organisers pick and ban in this match');
    expect(html.replace(/<!-- -->/g, '')).toContain('Waiting for an organiser to enter Maroon');
    expect(html).not.toContain('TournamentAssistant');
    const form = forms(html).find(isPick)!;
    expect(form.html).toContain('disabled=""');
    await sendAs(player, path, form, {});
    expect(await prisma.matchAction.count({ where: { matchId: match.id } })).toBe(0);
    await press(path, organiser, isPick);
    expect(await prisma.matchAction.count({ where: { matchId: match.id } })).toBe(1);
    // the same match without it: hers to pick
    await prisma.match.update({ where: { id: match.id }, data: { organisersPick: false } });
    await prisma.matchAction.deleteMany({ where: { matchId: match.id } });
    await sendAs(player, path, forms((await page(path, player)).html).find(isPick)!, {});
    expect(await prisma.matchAction.count({ where: { matchId: match.id } })).toBe(1);
  });

  it('changes nothing where the mod is not on', async () => {
    await set({ modAllowed: false, taModeDefault: true, organisersPickDefault: true });
    const { html } = await page(event, organiser);
    expect(ticked(html, 'taMode')).toBe(true);
    expect(html).not.toContain('name="organisersPick"');
    expect(await byApi(`/tournaments/${slug}/matches`, pair)).toMatchObject({ taMode: true, organisersPick: false });
    expect(await matchAt(await press(event, organiser, isNewMatch, { ...pair, taMode: 'on' }))).toMatchObject({ taMode: true, organisersPick: false });
    expect(await matchAt(await press(event, organiser, isNewMatch, pair))).toMatchObject({ taMode: false, organisersPick: false });
    expect((await page(teamPage, organiser)).html).toContain('name="taPlatformId"');
    expect((await page(settings, organiser)).html).toContain('Run matches through TournamentAssistant');
    await press(settings, organiser, isRules, { captainsPullScores: 'on' });
    expect((await tournament()).taModeDefault).toBe(false);
    await press(settings, organiser, isRules, { captainsPullScores: 'on', taModeDefault: 'on' });
    expect((await tournament()).taModeDefault).toBe(true);
  });
});
