import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '@bscs/db';
import { claimLink, loadMap, setManaging, startRun, stopRun, unlinkDevice, type Act, type Page } from '@bscs/mod';
import { FakeGame, pause, until } from './fake-game.js';
import { attempts, device, erin, fixture, four, game, kaiden, linkedGame, loadedBy, managingGame, Maroon, mapA, mapB, matchId, mia, ok, organiser, poke, pressed, restart, run, trey, White } from './harness.js';

/** An organiser's buttons in the game: whose they are, that each one works, and that a late or second press does nothing. */
type Match = Extract<Page, { page: 'match' }>;
const pageOf = (id = matchId) => ({ page: 'match', id }) as const;
const open = async (g: FakeGame) => {
  await until('welcome', () => g.site);
  g.look(pageOf());
  return (await until('the page', () => g.page)) as Match;
};
const now = (g: FakeGame) => (g.page?.page === 'match' ? (g.page.manage?.can ?? []) : []);
const buttons = (g: FakeGame) => now(g).map((b) => b.action);
const offers = (g: FakeGame, action: Act['action'], on?: string) => until(`the button "${action}"`, () => now(g).find((b) => b.action === action && (!on || b.mapId === on)));
const poolMap = async (matchMapId: string) => (await prisma.matchMap.findUniqueOrThrow({ where: { id: matchMapId } })).poolMapId;
const live = () => prisma.matchAction.findMany({ where: { matchId, undoneAt: null }, orderBy: { seq: 'asc' } });
const act = (what: object) => ({ type: 'act', id: randomUUID(), matchId, ...what }) as Act;
const NOT_ALLOWED = 'This game may not run matches. Allow it on the site, under Your game.';
const NOT_THEIRS = 'This account may not do that in this tournament.';
afterEach(async () => {
  await prisma.player.updateMany({ where: { id: { in: [mia, trey] } }, data: { userId: null } });
  await prisma.player.update({ where: { id: erin }, data: { userId: fixture.users.captainMaroon } });
  await prisma.tournamentMember.updateMany({ where: { userId: organiser, tournamentId: fixture.tournament.id }, data: { role: 'ORGANIZER' } });
});

describe('whose buttons', () => {
  it("a game an organiser linked to an organiser's player has no rights, until that player's own account says so", async () => {
    await prisma.player.update({ where: { id: mia }, data: { userId: organiser } });
    // someone else's game, linked to the organiser's player by another organiser with its code
    const g = game(null).connect();
    await until('welcome', () => g.site);
    g.say({ type: 'link.new' });
    const { code } = await until('a code', () => g.seen.find((m) => m.type === 'link.code'));
    expect(await claimLink(code, mia, organiser)).toMatchObject({ ok: true });
    await poke();
    await until('linked', () => g.state?.you.id === mia);
    expect((await open(g)).manage).toBeNull();
    const load = act({ action: 'load', mapId: await poolMap(mapA) });
    expect(await g.press(load)).toMatchObject({ ok: false, error: NOT_ALLOWED });
    expect(await prisma.modRun.count()).toBe(0);
    // nobody but the account itself can say so
    const d = await prisma.modDevice.findFirstOrThrow({ where: { playerId: mia } });
    expect(await setManaging(d.id, fixture.users.admin, true)).toBe(false);
    expect(await setManaging(d.id, fixture.users.captainMaroon, true)).toBe(false);
    expect(await setManaging(d.id, organiser, true)).toBe(true);
    await poke();
    await offers(g, 'load');
  });

  it('gone the moment the owner takes it back, the player is another account\'s, or the game is unlinked', async () => {
    const press = async (g: FakeGame) => (await g.press(act({ action: 'undo', after: 99 }))).error;
    const { id, game: g } = await managingGame(mia, organiser);
    await open(g);
    expect(await press(g)).toContain('have changed');
    await setManaging(id, organiser, false);
    expect(await press(g)).toBe(NOT_ALLOWED);
    await setManaging(id, organiser, true);
    await prisma.player.update({ where: { id: mia }, data: { userId: fixture.users.outsider } });
    expect(await press(g)).toBe(NOT_ALLOWED);
    await poke();
    await until('no buttons', () => g.page?.page === 'match' && g.page.manage === null);
    await prisma.player.update({ where: { id: mia }, data: { userId: organiser } });
    // no organiser any more
    await prisma.tournamentMember.updateMany({ where: { userId: organiser, tournamentId: fixture.tournament.id }, data: { role: 'PLAYER' } });
    expect(await press(g)).toBe(NOT_THEIRS);
    await prisma.tournamentMember.updateMany({ where: { userId: organiser, tournamentId: fixture.tournament.id }, data: { role: 'ORGANIZER' } });
    await unlinkDevice(id);
    expect(await prisma.modDevice.findUnique({ where: { id } })).toMatchObject({ managedByUserId: null, managedAt: null });
    expect(await prisma.modDevice.count({ where: { managedByUserId: { not: null } } })).toBe(0);
  });

  it('a captain picks and bans for their own team, on its turn, and nothing else', async () => {
    const { game: hers } = await managingGame(erin, fixture.users.captainMaroon);
    const p = await open(hers);
    // after pick, pick, ban the sequence says whose turn it is; hers has buttons only when it is Maroon's
    const kind = p.match.turn!.action.toLowerCase() as 'pick' | 'ban';
    const free = p.match.maps.find((m) => m.status === 'open')!.id;
    const theirTurn = p.match.turn!.teamId === Maroon.id;
    expect(p.manage!.can.some((b) => b.action === kind)).toBe(theirTurn);
    expect(p.manage!.can.every((b) => b.action === kind)).toBe(true);
    if (!theirTurn) expect(await hers.press(act({ action: kind, mapId: free, after: 3 }))).toMatchObject({ ok: false, error: NOT_THEIRS });
    expect(await hers.press(act({ action: 'undo', after: 3 }))).toMatchObject({ ok: false, error: NOT_THEIRS });
    expect(await hers.press(act({ action: 'load', mapId: await poolMap(mapA) }))).toMatchObject({ ok: false, error: NOT_THEIRS });
    expect(await hers.press(act({ action: 'close', mapId: await poolMap(mapA) }))).toMatchObject({ ok: false });
    const { game: his } = await managingGame(kaiden, fixture.users.captainWhite);
    await open(his);
    const [mine, other] = theirTurn ? [hers, his] : [his, hers];
    expect(now(other).some((b) => b.action === kind)).toBe(false);
    await pressed(mine.act(kind, free));
    expect((await live()).at(-1)).toMatchObject({ seq: 3, poolMapId: free, teamId: p.match.turn!.teamId, actingUserId: theirTurn ? fixture.users.captainMaroon : fixture.users.captainWhite });
  });

  it('where only organisers pick, a captain has no pick or ban buttons and is refused; an organiser picks for them', async () => {
    await prisma.match.update({ where: { id: matchId }, data: { organisersPick: true } });
    const { game: hers } = await managingGame(erin, fixture.users.captainMaroon);
    const { game: his } = await managingGame(kaiden, fixture.users.captainWhite);
    const { game: g } = await managingGame(mia, organiser);
    const p = await open(g);
    const kind = p.match.turn!.action.toLowerCase() as 'pick' | 'ban';
    const free = p.match.maps.find((m) => m.status === 'open')!.id;
    for (const captain of [hers, his]) {
      const { manage } = await open(captain);
      expect((manage?.can ?? []).filter((b) => b.action === 'pick' || b.action === 'ban')).toEqual([]);
      expect(await captain.press(act({ action: kind, mapId: free, after: 3 }))).toMatchObject({ ok: false, error: NOT_THEIRS });
    }
    expect(await live()).toHaveLength(3);
    await pressed(g.act(kind, free));
    expect((await live()).at(-1)).toMatchObject({ seq: 3, poolMapId: free, teamId: p.match.turn!.teamId, actingUserId: organiser });
  });
});

describe('a captain in their own match', () => {
  const linkedBy = async (playerId: string, linkedById: string | null) => {
    const d = await device(playerId);
    await prisma.modDevice.update({ where: { id: d.id }, data: { linkedById } });
    const g = game(d.key, playerId).connect();
    await until('its match', () => g.state?.match?.id === matchId);
    return g;
  };
  const both = () => Promise.all([linkedBy(erin, fixture.users.captainMaroon), linkedBy(kaiden, fixture.users.captainWhite)]);

  it('picks and bans to the end from the room, each on their own turn, with nothing allowed on the site', async () => {
    const [hers, his] = await both();
    const mate = await linkedBy(trey, organiser);
    for (let after = 3; ; after++) {
      const turn = await until('the next step', async () => (await live()).length === after && hers.state!.match!.maps.filter((m) => m.status === 'picked' || m.status === 'banned').length === after && [hers.state!.match!.turn]);
      if (!turn[0]) break;
      const { teamId, action } = turn[0];
      const kind = action.toLowerCase() as 'pick' | 'ban';
      const [mine, other] = teamId === Maroon.id ? [hers, his] : [his, hers];
      const { can } = await until('their buttons', () => mine.state!.manage?.after === after && mine.state!.manage);
      await until("none for the other side", () => !other.state!.manage && other.state!.match!.turn?.teamId === teamId);
      expect(mate.state!.manage ?? null).toBeNull();
      const free = mine.state!.match!.maps.filter((m) => m.status === 'open').map((m) => m.id);
      expect(can.map((b) => [b.action, b.mapId])).toEqual(free.map((id) => [kind, id]));
      expect(can[0]!.sure).toBe(`${action === 'PICK' ? 'Pick' : 'Ban'} ${mine.state!.match!.maps.find((m) => m.id === free[0])!.name}?`);
      expect(await other.press(act({ action: kind, mapId: free[0], after }))).toMatchObject({ ok: false, error: "It is the other team's turn." });
      expect(await mate.press(act({ action: kind, mapId: free[0], after }))).toMatchObject({ ok: false, error: NOT_ALLOWED });
      await pressed(mine.act(kind, free[0]));
      const user = teamId === Maroon.id ? fixture.users.captainMaroon : fixture.users.captainWhite;
      expect((await live()).at(-1)).toMatchObject({ seq: after, teamId, poolMapId: free[0], actingUserId: user, onBehalfOfUserId: user });
    }
    expect((await prisma.match.findUniqueOrThrow({ where: { id: matchId } })).state).toBe('PLAYING');
    await until('nothing left to press', () => !hers.state!.manage && !his.state!.manage);
  });

  it('and nothing else', async () => {
    const [hers, his] = await both();
    const map = await poolMap(mapA);
    for (const g of [hers, his]) for (const what of [{ action: 'load', mapId: map }, { action: 'close', mapId: map }, { action: 'undo', after: 3 }]) expect(await g.press(act(what))).toMatchObject({ ok: false, error: NOT_ALLOWED });
    expect(await live()).toHaveLength(3);
  });

  it('not where only organisers pick, and not in a game somebody else linked to the captain', async () => {
    const { turn, maps } = (await linkedBy(mia, organiser)).state!.match!;
    const [captain, own] = turn!.teamId === Maroon.id ? [erin, fixture.users.captainMaroon] : [kaiden, fixture.users.captainWhite];
    const press = (g: FakeGame) => g.press(act({ action: turn!.action.toLowerCase(), mapId: maps.find((m) => m.status === 'open')!.id, after: 3 }));
    for (const by of [null, fixture.users.outsider]) {
      const g = await linkedBy(captain, by);
      await pause(150);
      expect(g.state!.manage ?? null).toBeNull();
      expect(await press(g)).toMatchObject({ ok: false, error: NOT_ALLOWED });
      g.close();
    }
    const g = await linkedBy(captain, own);
    await until('the buttons', () => g.state!.manage);
    for (const data of [{ organisersPick: true, taMode: false }, { organisersPick: false, taMode: true }]) {
      await prisma.match.update({ where: { id: matchId }, data });
      await poke();
      await until('gone', () => !g.state!.manage);
      expect(await press(g)).toMatchObject({ ok: false, error: NOT_ALLOWED });
    }
    expect(await live()).toHaveLength(3);
    // linked by an organiser of this tournament, who picks for either team anyway
    await prisma.match.update({ where: { id: matchId }, data: { organisersPick: false, taMode: false } });
    g.close();
    const theirs = await linkedBy(captain, organiser);
    await until('the buttons', () => theirs.state!.manage);
    await pressed(press(theirs));
    // a captain no more
    await prisma.teamMember.updateMany({ where: { playerId: { in: [erin, kaiden] } }, data: { role: 'PLAYER' } });
    try {
      const [a, b] = await both();
      await pause(150);
      expect(a.state!.manage ?? b.state!.manage ?? null).toBeNull();
    } finally {
      await prisma.teamMember.updateMany({ where: { playerId: { in: [erin, kaiden] } }, data: { role: 'CAPTAIN' } });
    }
  });
});

describe('running a map', () => {
  it('load, start, close, reopen, restart and stop, each as it is offered', async () => {
    const all = await four();
    const { game: g } = await managingGame(mia, organiser);
    await open(g);
    const [a, b] = [await poolMap(mapA), await poolMap(mapB)];
    expect(now(g).filter((x) => x.action === 'load').map((x) => x.mapId)).toEqual([a, b]);
    expect(now(g).find((x) => x.action === 'close')!.sure).toContain('Not everyone has a score');
    all[3].loadMs = 3000;
    await pressed(g.act('load', a));
    await offers(g, 'stop');
    // loaded: not to be loaded, closed or undone again, nor the other map
    await until('the page is that of a loaded map', () => !buttons(g).includes('load'));
    expect(buttons(g)).not.toContain('start');
    await offers(g, 'start');
    expect(buttons(g)).not.toContain('anyway');
    for (const x of all) x.songMs = 1200;
    await pressed(g.act('start'));
    const { id } = await prisma.modRun.findFirstOrThrow();
    expect(await run(id)).toMatchObject({ startedById: organiser, matchMapId: mapA });
    await until('playing', () => g.page?.page === 'match' && g.page.run?.phase === 'playing');
    expect(now(g).find((x) => x.action === 'stop')!.sure).toContain('for everyone');
    // everyone's in: it closes by itself, and the page offers to open it
    await offers(g, 'reopen', a);
    await pressed(g.act('reopen', a));
    const again = await offers(g, 'restart', a);
    expect(again.sure).toContain('taken back');
    expect((await offers(g, 'close', a)).sure).toBeNull();
    await pressed(g.act('close', a));
    await offers(g, 'reopen', a);
    await pressed(g.act('reopen', a));
    await offers(g, 'restart', a);
    await pressed(g.act('restart', a));
    expect(await attempts()).toHaveLength(0);
    const second = await until('its run', () => prisma.modRun.findFirst({ where: { phase: 'loading' } }));
    await offers(g, 'stop');
    await pressed(g.act('stop'));
    expect((await run(second.id)).phase).toBe('stopped');
    await offers(g, 'load', a);
    // (the restart ended that one: it does not count any more)
    expect((await run(id)).phase).toBe('stopped');
  });

  it('"Start without them" says who, and leaves them out', async () => {
    const all = await four();
    all[0].loadMs = 60_000;
    const { game: g } = await managingGame(mia, organiser);
    await open(g);
    await pressed(g.act('load', await poolMap(mapA)));
    await until('three loaded', async () => (await prisma.modRunPlayer.count({ where: { state: 'loaded' } })) === 3);
    await until('only she is missing', () => now(g).find((b) => b.action === 'anyway')?.sure === 'Start without Erin? They do not play this time.');
    expect(buttons(g)).not.toContain('start');
    await pressed(g.act('anyway'));
    await until('done', async () => (await prisma.modRun.count({ where: { phase: 'done' } })) === 1);
    expect(await prisma.modRunPlayer.findFirst({ where: { waived: true } })).toMatchObject({ playerId: erin });
    // hers is missing, so it stays open, and closing asks
    expect((await offers(g, 'close', await poolMap(mapA))).sure).toContain('Not everyone');
  });

  it('not where the mod is not allowed; picks and scores all the same', async () => {
    const { game: g } = await managingGame(mia, organiser);
    await prisma.tournament.update({ where: { id: fixture.tournament.id }, data: { modAllowed: false } });
    try {
      const p = await open(g);
      expect(p.manage!.can.some((b) => ['load', 'restart', 'start', 'anyway'].includes(b.action))).toBe(false);
      expect(new Set(buttons(g))).toEqual(new Set(['close', p.match.turn!.action.toLowerCase(), 'undo']));
      expect(await g.press(act({ action: 'load', mapId: await poolMap(mapA) }))).toMatchObject({ ok: false, error: expect.stringContaining('site admin') });
    } finally {
      await prisma.tournament.update({ where: { id: fixture.tournament.id }, data: { modAllowed: true } });
    }
  });

  it('a run of another match, or one that is gone, is not touched', async () => {
    await four();
    const { game: g } = await managingGame(mia, organiser);
    await open(g);
    const id = await ok(loadMap(mapA, organiser));
    const other = await prisma.match.create({ data: { tournamentId: fixture.tournament.id, poolId: fixture.pools.group, name: 'Other', state: 'PICKBAN', teamAId: Maroon.id, teamBId: White.id } });
    expect(await g.press({ ...act({ action: 'stop', runId: id }), matchId: other.id } as Act)).toEqual(expect.objectContaining({ ok: false, error: 'That start is gone.' }));
    expect(await g.press(act({ action: 'start', runId: 'nothing' }))).toMatchObject({ ok: false, error: 'That start is gone.' });
    expect(await g.press({ ...act({ action: 'stop', runId: id }), matchId: 'nothing' } as Act)).toMatchObject({ ok: false, error: 'There is no such match.' });
    await loadedBy(id);
  });
});

describe('picks and bans', () => {
  it('to the end, for either team, recorded as the site does; undone one by one', async () => {
    const { game: g } = await managingGame(mia, organiser);
    let p = await open(g);
    for (let after = 3; p.match.turn; after++) {
      const { turn } = p.match;
      const kind = turn.action.toLowerCase() as 'pick' | 'ban';
      expect(p.manage!.after).toBe(after);
      const free = p.match.maps.filter((m) => m.status === 'open').map((m) => m.id);
      expect(p.manage!.can.filter((b) => b.action === kind).map((b) => b.mapId)).toEqual(free);
      await pressed(g.act(kind, free[0]));
      expect((await live()).at(-1)).toMatchObject({ seq: after, teamId: turn.teamId, actingUserId: organiser, onBehalfOfUserId: turn.teamId === Maroon.id ? fixture.users.captainMaroon : fixture.users.captainWhite });
      p = await until('the page after it', () => g.page?.page === 'match' && g.page.manage?.after === after + 1 && g.page);
    }
    const taken = (await live()).length;
    expect(await prisma.matchMap.count({ where: { matchId, isTiebreaker: true } })).toBe(1);
    expect((await prisma.match.findUniqueOrThrow({ where: { id: matchId } })).state).toBe('PLAYING');
    expect(now(g).find((b) => b.action === 'undo')!.sure).toMatch(/^Take back the last (pick|ban)\?/);
    await pressed(g.act('undo'));
    expect(await live()).toHaveLength(taken - 1);
    expect(await prisma.matchMap.count({ where: { matchId, isTiebreaker: true } })).toBe(0);
  });

  it('a press that comes late does nothing', async () => {
    const { game: g } = await managingGame(mia, organiser);
    const p = await open(g);
    const kind = p.match.turn!.action.toLowerCase();
    const [first, second] = p.match.maps.filter((m) => m.status === 'open').map((m) => m.id);
    await pressed(g.press(act({ action: kind, mapId: first, after: 3 })));
    for (const late of [act({ action: kind, mapId: second, after: 3 }), act({ action: 'undo', after: 3 })]) expect(await g.press(late)).toMatchObject({ ok: false, error: 'The picks and bans have changed. Look again.' });
    // of two at the same moment, one
    const next = (await until('the next step', () => g.page?.page === 'match' && g.page.manage?.after === 4 && g.page.match.turn)).action.toLowerCase();
    const two = game((await device(mia)).key, 'two').connect() as FakeGame;
    await setManaging((await prisma.modDevice.findFirstOrThrow({ orderBy: { createdAt: 'desc' } })).id, organiser, true);
    await until('welcome', () => two.site);
    const third = p.match.maps.filter((m) => m.status === 'open')[2]!.id;
    const both = await Promise.all([g.press(act({ action: next, mapId: second, after: 4 })), two.press(act({ action: next, mapId: third, after: 4 }))]);
    expect(both.filter((d) => d.ok)).toHaveLength(1);
    expect(await live()).toHaveLength(5);
    // the wrong kind of step
    expect(await g.press(act({ action: 'undo', after: 4 }))).toMatchObject({ ok: false });
    expect(await live()).toHaveLength(5);
  });

  it('a loaded or played pick cannot be undone, and is not offered', async () => {
    const all = await four();
    const { game: g } = await managingGame(mia, organiser);
    await open(g);
    // take back the ban, so the last step is White's pick
    await pressed(g.act('undo'));
    const id = await ok(loadMap(mapB, organiser));
    await until('not offered', () => g.page?.page === 'match' && g.page.run && !buttons(g).includes('undo'));
    expect(await g.press(act({ action: 'undo', after: 2 }))).toMatchObject({ ok: false, error: expect.stringContaining('loaded in the players') });
    await loadedBy(id);
    await ok(startRun(id));
    await until('done', async () => (await run(id)).phase === 'done');
    expect(await g.press(act({ action: 'undo', after: 2 }))).toMatchObject({ ok: false, error: expect.stringContaining('has been played') });
    expect(all[0].songs).toHaveLength(1);
  });
});

describe('a press', () => {
  it('twice with the same id is done once, also on a new connection, and gets the same answer', async () => {
    const { game: g } = await managingGame(mia, organiser);
    const p = await open(g);
    const once = act({ action: 'undo', after: 3 });
    g.say(once);
    await pressed(g.press(once));
    await until('both answered', () => g.seen.filter((m) => m.type === 'done' && m.ok).length === 2);
    g.drop();
    await until('back', () => g.seen.filter((m) => m.type === 'welcome').length === 2 && g.page);
    expect(await g.press(once)).toMatchObject({ ok: true });
    expect(await live()).toHaveLength(p.manage!.after - 1);
    // the server forgets with a restart; the press names what it saw, so it still does nothing
    await restart();
    await until('back again', () => g.seen.filter((m) => m.type === 'welcome').length === 3 && g.page);
    expect(await g.press(once)).toMatchObject({ ok: false });
    expect(await live()).toHaveLength(p.manage!.after - 1);
  });

  it('too many are refused, and never one in a song', async () => {
    const all = await four();
    const { game: g } = await managingGame(mia, organiser);
    await open(g);
    const many = await Promise.all(Array.from({ length: 30 }, () => g.press(act({ action: 'undo', after: 99 }))));
    expect(many.filter((d) => d.error?.startsWith('Too many'))).toHaveLength(15);

    // one who plays and organises
    await prisma.player.update({ where: { id: trey }, data: { userId: fixture.users.admin } });
    const d = await prisma.modDevice.findFirstOrThrow({ where: { playerId: trey } });
    await setManaging(d.id, fixture.users.admin, true);
    for (const x of all) x.songMs = 1500;
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id);
    await ok(startRun(id));
    await until('in the song', () => all[1].song?.began);
    expect(await all[1].press(act({ action: 'stop', runId: id }))).toMatchObject({ ok: false, error: 'Not during a song.' });
    await until('done', async () => (await run(id)).phase === 'done');
    await pause(100);
    expect(await stopRun(id)).toMatchObject({ ok: false });
    expect(await all[1].press(act({ action: 'undo', after: 99 }))).toMatchObject({ ok: false, error: expect.stringContaining('have changed') });
  });

  it('is nothing to a game that nobody linked, or an old one', async () => {
    const g = game(null).connect();
    await until('welcome', () => g.site);
    g.say(act({ action: 'undo', after: 3 }));
    const old = (await linkedGame(mia)) as FakeGame;
    await until('welcome', () => old.site);
    await pause(200);
    expect(g.seen.some((m) => m.type === 'done')).toBe(false);
    expect(await live()).toHaveLength(3);
  });
});

describe('a game that does not keep to the rules', () => {
  it.skipIf(process.env.SIM)('says one press a hundred times: answered, and no work for anybody else', async () => {
    const { game: g } = await managingGame(mia, organiser);
    await open(g);
    const bad = act({ action: 'undo', after: 99 });
    expect((await g.press(bad)).ok).toBe(false);
    await pause(300);
    const work = vi.spyOn(prisma, '$transaction');
    const had = g.seen.filter((m) => m.type === 'done').length;
    try {
      for (let i = 0; i < 100; i++) (g as FakeGame).say(bad);
      await until('all answered', () => g.seen.filter((m) => m.type === 'done').length === had + 100);
      // (the server's own look around, once a second)
      expect(work.mock.calls.length).toBeLessThan(5);
    } finally {
      work.mockRestore();
    }
  });
});
