import { afterEach, describe, expect, it } from 'vitest';
import { prisma } from '@bscs/db';
import { loadMap, PageCache, buildPage, lookersOf, pictureId, startRun, type Page } from '@bscs/mod';
import { FakeGame, pause, until } from './fake-game.js';
import { device, erin, fixture, four, game, inState, kaiden, kadence, linkedGame, loadedBy, managingGame, Maroon, mapA, matchId, mia, ok, organiser, poke, run, trey, url, White } from './harness.js';

/** Looking around: what is listed for whom, when a page comes, and when none does. */
type Home = Extract<Page, { page: 'home' }>;
type Cup = Extract<Page, { page: 'tournament' }>;
type Match = Extract<Page, { page: 'match' }>;
const HOME = { page: 'home' } as const;
const open = async <T extends Page>(g: FakeGame, at: Parameters<FakeGame['look']>[0]) => {
  await until('welcome', () => g.site);
  g.look(at);
  return (await until('the page', () => g.page)) as T;
};
const cup = () => ({ page: 'tournament', id: fixture.tournament.id }) as const;
const pageOf = (id = matchId) => ({ page: 'match', id }) as const;
const match = (data: object = {}) => prisma.match.create({ data: { tournamentId: fixture.tournament.id, poolId: fixture.pools.group, name: 'Other', state: 'PICKBAN', teamAId: fixture.teams.Cowbell.id, teamBId: fixture.teams.Bulldogs.id, coinFlipWinnerId: fixture.teams.Cowbell.id, ...data } });
afterEach(() => prisma.player.updateMany({ where: { userId: { in: [organiser, fixture.users.outsider] } }, data: { userId: null } }));

describe('what is listed', () => {
  it('home: what the site lists, theirs first, and what is being played', async () => {
    const cat = fixture.teams.Cowbell.players.Cat;
    const other = await match();
    const a = await open<Home>(await linkedGame(erin), HOME);
    expect(a.tournaments).toMatchObject([{ id: fixture.tournament.id, name: 'MSU Winter Test Cup', live: 2, matches: 2, mine: true, manage: false, playable: true }]);
    expect(a.live.map((m) => [m.id, m.mine])).toEqual([[matchId, true], [other.id, false]]);
    expect(a.live[0]).toMatchObject({ state: 'PLAYING', live: false, teams: [{ name: 'Maroon', wins: 0 }, { name: 'White', wins: 0 }] });
    expect((await open<Home>(await linkedGame(cat), HOME)).live.map((m) => [m.id, m.mine])).toEqual([[other.id, true], [matchId, false]]);
  });

  it('a private or unlisted tournament only for a player of its teams or who may run it; the rest is gone', async () => {
    const make = (slug: string, data: object) => prisma.tournament.create({ data: { slug, name: slug, ownerId: fixture.users.outsider, divisions: { create: { name: 'Main', teams: { create: [{ name: 'A', members: { create: [{ playerId: erin }] } }, { name: 'B' }] } } }, ...data }, include: { divisions: { include: { teams: true } } } });
    const hidden = await make('hidden', { isPublic: false }), quiet = await make('quiet', { unlisted: true });
    const teams = hidden.divisions[0]!.teams;
    const m = await match({ tournamentId: hidden.id, teamAId: teams[0]!.id, teamBId: teams[1]!.id, coinFlipWinnerId: null });
    try {
      const { userId } = await prisma.player.findUniqueOrThrow({ where: { id: erin } });
      const own = await device(erin);
      await prisma.modDevice.update({ where: { id: own.id }, data: { linkedById: userId } });
      const hers = game(own.key).connect(), his = await linkedGame(kaiden);
      expect((await open<Home>(hers, HOME)).tournaments.map((t) => t.name).sort()).toEqual(['MSU Winter Test Cup', 'hidden', 'quiet']);
      expect((await open<Match>(hers, pageOf(m.id))).match.id).toBe(m.id);
      const seen = await open<Home>(his, HOME);
      expect(seen.tournaments.map((t) => t.name)).toEqual(['MSU Winter Test Cup']);
      expect(seen.live.map((x) => x.id)).toEqual([matchId]);
      for (const at of [{ page: 'tournament', id: hidden.id }, { page: 'tournament', id: quiet.id }, { page: 'tournament', id: 'nothing' }, pageOf(m.id), pageOf('nothing')] as const) expect(await open(his, at)).toMatchObject({ page: 'gone' });
      // a game somebody else linked to her: her private tournaments are not theirs to see, but where the mod is allowed it is hers
      const byOther = await device(erin);
      await prisma.modDevice.update({ where: { id: byOther.id }, data: { linkedById: organiser } });
      const theirs2 = game(byOther.key).connect();
      expect((await open<Home>(theirs2, HOME)).tournaments.map((t) => t.name)).toEqual(['MSU Winter Test Cup']);
      expect(await open(theirs2, pageOf(m.id))).toMatchObject({ page: 'gone' });
      expect(await open(theirs2, { page: 'tournament', id: quiet.id })).toMatchObject({ page: 'gone' });
      expect((await open<Match>(theirs2, pageOf())).match.id).toBe(matchId);
      await prisma.tournament.update({ where: { id: hidden.id }, data: { modAllowed: true } });
      expect((await open<Match>(theirs2, pageOf(m.id))).match.id).toBe(m.id);
      await prisma.tournament.update({ where: { id: hidden.id }, data: { modAllowed: false } });
      // the organiser's own game, allowed to run matches, sees the site as they do; linked only, it does not
      await prisma.tournamentMember.create({ data: { tournamentId: hidden.id, userId: organiser, role: 'ORGANIZER' } });
      const { game: theirs } = await managingGame(mia, organiser);
      expect((await open<Home>(theirs, HOME)).tournaments.filter((t) => t.manage).map((t) => t.name).sort()).toEqual(['MSU Winter Test Cup', 'Side Cup', 'hidden']);
      expect((await open<Match>(theirs, pageOf(m.id))).match.id).toBe(m.id);
      expect((await open<Home>(await linkedGame(mia), HOME)).tournaments.map((t) => t.name)).toEqual(['MSU Winter Test Cup']);
    } finally {
      await prisma.match.delete({ where: { id: m.id } });
      await prisma.tournament.deleteMany({ where: { id: { in: [hidden.id, quiet.id] } } });
    }
  });

  it('an unlisted match only for who is in it or may run it', async () => {
    await prisma.match.update({ where: { id: matchId }, data: { unlisted: true } });
    const stranger = await linkedGame(fixture.teams.Cowbell.players.Cat), hers = await linkedGame(erin);
    expect(await open<Cup>(stranger, cup())).toMatchObject({ tournament: { matches: 0, live: 0 }, matches: [] });
    expect(await open(stranger, pageOf())).toMatchObject({ page: 'gone' });
    expect((await open<Home>(stranger, HOME)).live).toEqual([]);
    expect((await open<Cup>(hers, cup())).matches).toHaveLength(1);
    expect((await open<Match>(hers, pageOf())).page).toBe('match');
    const { game: theirs } = await managingGame(mia, organiser);
    expect((await open<Match>(theirs, pageOf())).page).toBe('match');
  });

  it('a tournament: under way, to come, over, and last what nobody closed', async () => {
    const at = (h: number) => new Date(Date.now() + h * 3_600_000);
    const over = await match({ name: 'over', state: 'COMPLETE', completedAt: at(-1), winnerId: fixture.teams.Cowbell.id });
    const later = await match({ name: 'later', state: 'SETUP', scheduledAt: at(5) }), soon = await match({ name: 'soon', state: 'SETUP', scheduledAt: at(1) });
    const old = await match({ name: 'old', state: 'PLAYING', createdAt: at(-50), startedAt: at(-50) });
    const p = await open<Cup>(await linkedGame(erin), cup());
    expect(p.matches.map((m) => m.id)).toEqual([matchId, soon.id, later.id, over.id, old.id]);
    expect(p.matches[1]!.scheduledAt).toBe(soon.scheduledAt!.getTime());
    expect(p.tournament).toMatchObject({ live: 1, matches: 5 });
  });

  it("a match: the other side's hidden lineup is hidden, and its pictures can be had", async () => {
    await prisma.match.update({ where: { id: matchId }, data: { blindLineups: true } });
    const logo = await prisma.upload.create({ data: { tournamentId: fixture.tournament.id, mime: 'image/png', bytes: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') } });
    const source = `/api/img/${logo.id}`;
    await prisma.team.update({ where: { id: White.id }, data: { logo: source } });
    try {
      const sees = async (playerId: string) => {
        const { key } = await device(playerId);
        const g = game(key).connect();
        const p = await open<Match>(g, pageOf());
        const got = await fetch(url().replace(/^ws/, 'http').replace('/ws', `/pictures/${pictureId('team', source)}`), { headers: { authorization: `Bearer ${key}` } });
        return { lineups: Object.keys(p.match.maps[0]!.lineups), status: got.status, p };
      };
      const cat = fixture.teams.Cowbell.players.Cat;
      expect(await sees(erin)).toMatchObject({ lineups: [Maroon.id], status: 200, p: { manage: null, run: null, tournament: { id: fixture.tournament.id } } });
      expect(await sees(cat)).toMatchObject({ lineups: [], status: 200 });
      // a game that has not opened it gets nothing
      const got = await fetch(url().replace(/^ws/, 'http').replace('/ws', `/pictures/${pictureId('team', source)}`), { headers: { authorization: `Bearer ${(await device(cat)).key}` } });
      expect(got.status).toBe(404);
      await ok(loadMap(mapA, organiser));
      expect((await sees(cat)).lineups.sort()).toEqual([Maroon.id, White.id].sort());
    } finally {
      await prisma.team.update({ where: { id: White.id }, data: { logo: null } });
      await prisma.upload.delete({ where: { id: logo.id } });
    }
  });
});

describe('when a page comes', () => {
  it('again only when something in it changed, at most once a second, whole and up to date', async () => {
    const g = await linkedGame(fixture.teams.Cowbell.players.Cat);
    await open(g, pageOf());
    const had = g.pages.length;
    for (let i = 0; i < 5; i++) await poke();
    await pause(1500);
    expect(g.pages.length).toBe(had);
    const from = Date.now();
    for (let i = 0; i < 40; i++) {
      await prisma.match.update({ where: { id: matchId }, data: { name: `Name ${i}` } });
      await poke();
      await pause(60);
    }
    await until('the last of it', () => g.page?.page === 'match' && g.page.match.name === 'Name 39');
    const times = g.pages.slice(had).map((p) => p.at);
    expect(times.length).toBeGreaterThanOrEqual(2);
    expect(times.length).toBeLessThanOrEqual(Math.ceil((Date.now() - from) / 1000) + 1);
    // (a little for the way here)
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThan(900);
    g.look(null);
    await prisma.match.update({ where: { id: matchId }, data: { name: 'Quiet' } });
    await poke();
    const before = g.pages.length;
    await pause(1500);
    // (a real mod's code tells only what it took)
    expect(process.env.SIM ? g.pages.length : g.seen.filter((m) => m.type === 'page').length).toBe(before);
  });

  it('one after another at once, a flood of them without harm, and again after a lost connection', async () => {
    const g = await linkedGame(kadence);
    await open(g, HOME);
    const from = Date.now();
    for (const at of [cup(), pageOf(), HOME]) await open(g, at);
    expect(Date.now() - from).toBeLessThan(2000);
    for (let i = 0; i < 150; i++) g.look(i % 2 ? HOME : pageOf());
    await until('the last one', () => g.page?.page === 'home');
    expect(g.pages.length).toBeLessThan(15);
    g.drop();
    g.page = null;
    await until('the page again', () => g.page?.page === 'home');
  });

  it.skipIf(process.env.SIM)('an id the database does not take is gone too, and keeps nobody else from their page', async () => {
    const rude = (await linkedGame(kadence)) as FakeGame, other = await linkedGame(mia);
    await open(other, pageOf());
    for (const id of ['\0', 'a\0b', '\ud800', "' or 1=1", '%']) expect(await open(rude, pageOf(id))).toMatchObject({ page: 'gone' });
    rude.say({ type: 'look', at: pageOf('\0') });
    await prisma.match.update({ where: { id: matchId }, data: { name: 'Still told' } });
    await poke();
    await until('the other is told', () => other.page?.page === 'match' && other.page.match.name === 'Still told');
  });

  // a game that does not keep to the rules: no real mod's code will do
  it.skipIf(process.env.SIM)('never to a game whose own map is on, held or played; what it left open comes back after it', async () => {
    const all = await four();
    const watcher = await linkedGame(mia);
    await open(watcher, pageOf());
    // (this one does not close its page, as a mod should: the server has to know better)
    const rude = all[0] as FakeGame;
    await open(rude, pageOf());
    for (const g of all) g.songMs = 2500;
    const keep = rude.look;
    rude.look = () => {};
    const id = await ok(loadMap(mapA, organiser));
    await inState(rude, 'her own run', (s) => s.run?.mine);
    const count = () => rude.seen.filter((m) => m.type === 'page').length;
    const had = count();
    await loadedBy(id);
    await ok(startRun(id));
    await until('playing', async () => (await run(id)).phase === 'playing');
    await prisma.match.update({ where: { id: matchId }, data: { name: 'Changed meanwhile' } });
    await poke();
    await until('the one who looks sees it', () => watcher.page?.page === 'match' && watcher.page.match.name === 'Changed meanwhile' && watcher.page.run?.phase === 'playing');
    expect((watcher.page as Match).run).toMatchObject({ id, mine: false, enter: false });
    await open<Home>(watcher, HOME);
    expect((watcher.page as Home).live[0]).toMatchObject({ id: matchId, live: true });
    rude.say({ type: 'look', at: HOME });
    rude.say({ type: 'look', at: pageOf() });
    await pause(400);
    expect(count()).toBe(had);
    await until('done', async () => (await run(id)).phase === 'done');
    await until('pages again', () => count() > had);
    rude.look = keep;
    // the run that is over is still there to look at
    expect((await open<Match>(watcher, pageOf())).run).toMatchObject({ id, phase: 'done' });
  });

  it('is cheap with thirty games looking', async () => {
    const thirty = await Promise.all(Array.from({ length: 30 }, (_, i) => linkedGame([mia, trey, kadence, fixture.teams.Cowbell.players.Cat][i % 4]!, `g${i}`)));
    await Promise.all(thirty.map((g, i) => open(g, i % 3 ? HOME : pageOf())));
    const who = await lookersOf((await prisma.modDevice.findMany()).map((d) => d.id));
    expect(who.size).toBe(30);
    const from = Date.now();
    const cache = new PageCache();
    for (const w of who.values()) await buildPage(w, HOME, { isOnline: () => true, hears: () => true, percent: () => null }, cache);
    expect(Date.now() - from).toBeLessThan(500);
    await prisma.match.update({ where: { id: matchId }, data: { name: 'For all' } });
    const told = Date.now();
    await poke();
    await until('all told', () => thirty.every((g) => (g.page?.page === 'home' ? g.page.live[0]?.name : (g.page as Match | null)?.match.name) === 'For all'));
    expect(Date.now() - told).toBeLessThan(3500);
  });
});

describe('older games', () => {
  it.skipIf(process.env.SIM)('hear exactly what they did: no site, no page, and the old number', async () => {
    for (const protocol of [1, 2]) {
      const g = game((await device(erin)).key, 'old') as FakeGame;
      g.protocol = protocol;
      g.connect();
      await inState(g, 'the match', (s) => s.match);
      const [welcome] = g.seen.filter((m) => m.type === 'welcome');
      expect(Object.keys(welcome!).sort()).toEqual(['linked', 'protocol', 'time', 'type']);
      expect(welcome).toMatchObject({ protocol: 2 });
      g.say({ type: 'look', at: HOME });
      await until('not understood', () => g.seen.some((m) => m.type === 'error'));
      await pause(400);
      expect(g.seen.some((m) => m.type === 'page')).toBe(false);
      g.close();
    }
  });
});
