import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { prisma } from '@bscs/db';
import { loadMap, startRun, unlinkDevice } from '@bscs/mod';
import { pause, until } from './fake-game.js';
import { device, erin, fixture, four, inState, linkedGame, loadedBy, mapA, matchId, mia, ok, organiser, run, trey, url } from './harness.js';
import { Viewer } from './viewer.js';

/** A game that watches: with its own key, what it may look at, one place, and never beside its player's song. */
let viewers: Viewer[] = [];
const watch = (key: string, picture?: boolean) => {
  const v = new Viewer(url(), key, matchId, picture);
  viewers.push(v);
  return v.connect();
};
const { Cat, Jordan } = fixture.teams.Cowbell.players;
afterEach(() => {
  for (const v of viewers) v.close();
  viewers = [];
});
const play = async (songMs: number) => {
  const all = await four();
  for (const g of all) g.songMs = songMs;
  const id = await ok(loadMap(mapA, organiser));
  await loadedBy(id);
  await ok(startRun(id));
  return { all, id };
};
const whole = (v: Viewer, id: string) => until('every picture, whole', () => v.run?.id === id && v.run.players.length === 4 && v.run.players.every((p) => v.whole(id, p.id)));

describe('a game that watches', () => {
  it('gets the whole song, or only the numbers, and goes on where it was after a lost connection', async () => {
    const a = watch((await device(Cat)).key), b = watch((await device(Jordan)).key, false);
    await until('both in', () => a.watching && b.watching);
    const { id } = await play(2000);
    await until('some of it', () => a.received > 20);
    a.close();
    a.connect();
    await whole(a, id);
    expect(a.wrong).toBe(0);
    await until('the numbers', () => b.numbers.some((n) => n.players.length === 4));
    expect(b.received).toBe(0);
    expect(b.run?.id).toBe(id);
  });

  it('has one place: a second connection takes over from the first', async () => {
    const { key } = await device(Cat);
    const first = watch(key);
    await until('in', () => first.watching);
    const second = watch(key);
    await until('the second is in', () => second.watching);
    await until('the first is out', () => first.closes.length);
    expect(first.closes).toEqual([4001]);
  });

  it('sees no match it could not open, and none at all without a good key', async () => {
    await prisma.match.update({ where: { id: matchId }, data: { unlisted: true } });
    const out = watch((await device(Cat)).key), into = watch((await device(mia)).key);
    await until('told so', () => out.errors.length);
    expect(out.errors[0]).toContain('no such match');
    expect(out.watching).toBe(0);
    await until('one of its own', () => into.watching);
    const gone = await device(Cat);
    await unlinkDevice(gone.id);
    const never = watch(gone.key);
    await until('refused', () => never.refused);
    expect(never.refused).toBe(401);
  });

  it('is refused while its player is in a song, and closed when one begins', async () => {
    const { key } = await device(erin);
    const hers = watch(key), cat = watch((await device(Cat)).key);
    await until('in', () => hers.watching && cat.watching);
    const { all, id } = await play(2500);
    await until('she is in the song', () => all[0].song);
    await until('hers is closed', () => hers.closes.length);
    expect(hers.closes).toEqual([4002]);
    // before the first note, and on whichever of her games
    expect((await run(id)).startAt === null || Date.now() < (await run(id)).startAt!.getTime() + 1000).toBe(true);
    const again = watch(key);
    await until('refused', () => again.refused);
    expect(again.refused).toBe(409);
    await until('done', async () => (await run(id)).phase === 'done');
    expect(cat.closes).toEqual([]);
    const after = watch(key);
    await whole(after, id);
    for (const g of all) expect(g.songs[0]!.ended! - g.songs[0]!.began!).toBeLessThan(2700);
  });

  it('beside its own player it stays through the song, with the others in it and nobody else', async () => {
    const beside = (key: string) => {
      const v = new Viewer(url(), key, matchId, undefined, true);
      viewers.push(v);
      return v.connect();
    };
    const hers = beside((await device(erin)).key), cat = beside((await device(Cat)).key);
    await until('in', () => hers.watching && cat.watching);
    const { all, id } = await play(2500);
    await until('she is in the song', () => all[0].song);
    // also one that comes only now, as after a lost connection
    const again = beside((await device(erin)).key);
    await until('the others, whole', () => again.run?.id === id && again.run.players.every((p) => again.whole(id, p.id)));
    expect(again.run!.players.map((p) => p.id)).not.toContain(erin);
    expect(again.run!.players).toHaveLength(3);
    expect([...again.pictures.keys()].some((k) => k.endsWith(erin))).toBe(false);
    await until('hers too', () => hers.run!.players.every((p) => hers.whole(id, p.id)));
    expect([hers.closes, again.closes, hers.refused, again.refused]).toEqual([[], [], 0, 0]);
    // who is not in the run gets nothing of it
    expect(cat.run).toBeNull();
    expect(cat.received).toBe(0);
    await until('done', async () => (await run(id)).phase === 'done');
    for (const g of all) expect(g.songs[0]!.ended! - g.songs[0]!.began!).toBeLessThan(2700);
  });

  it('scores beside a player come at once, of one moment, and without any picture', async () => {
    const v = new Viewer(url(), (await device(erin)).key, matchId, false, true);
    viewers.push(v);
    v.connect();
    await until('in', () => v.watching);
    const all = await four();
    for (const g of all) { g.songMs = 3000; g.tenths = true; }
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id);
    await ok(startRun(id));
    await until('done', async () => (await run(id)).phase === 'done');
    const mine = v.numbers.filter((n) => n.runId === id);
    const slots = mine.map((n) => n.players.map((p) => Math.floor(p.songTime * 10 + 1e-6)));
    const whole = slots.filter((s) => s.length === 3 && new Set(s).size === 1);
    // nearly every tenth of three seconds, once, and those of all three together
    expect(new Set(whole.map((s) => s[0])).size).toBeGreaterThan(22);
    expect(mine.length).toBeLessThan(75);
    expect(mine.flatMap((n) => n.players.map((p) => p.playerId))).not.toContain(erin);
    expect(v.received).toBe(0);
    // from the moment of the song to the one it was sent on
    const began = Math.max(...all.map((g) => g.songs[0]!.began!));
    const late = mine.filter((_, i) => slots[i]!.length === 3 && new Set(slots[i]).size === 1).map((n) => n.at - began - Math.floor(n.players[0]!.songTime * 10) * 100).sort((a, b) => a - b);
    expect(late[Math.floor(late.length / 2)]!).toBeLessThan(80);
  });

  it('never takes a place of an overlay', async () => {
    const keys = await Promise.all(Array.from({ length: 101 }, () => device(Cat)));
    const socket = (key: string) => new Promise<{ ws: WebSocket; code: number }>((resolve) => {
      const ws = new WebSocket(url().replace(/ws$/, 'watch'), { headers: { authorization: `Bearer ${key}` } });
      ws.on('open', () => resolve({ ws, code: 0 }));
      ws.on('unexpected-response', (_, res) => { resolve({ ws, code: res.statusCode! }); ws.terminate(); });
      ws.on('error', () => {});
    });
    const all = [];
    for (let i = 0; i < keys.length; i += 20) all.push(...(await Promise.all(keys.slice(i, i + 20).map((k) => socket(k.key)))));
    const overlay = await socket(fixture.keys.organiserRead);
    try {
      expect(all.filter((s) => s.code === 0)).toHaveLength(100);
      expect(all.filter((s) => s.code === 429)).toHaveLength(1);
      expect(overlay.code).toBe(0);
    } finally {
      for (const s of [...all, overlay]) s.ws.terminate();
    }
  });

  it('the game itself plays on untouched beside it, and its key stays out of every answer', async () => {
    const { key } = await device(trey);
    const g = await linkedGame(mia);
    await inState(g, 'the match', (s) => s.match);
    const v = watch(key);
    await until('in', () => v.watching);
    await pause(100);
    expect(JSON.stringify([v.run, v.errors, g.seen])).not.toContain(key);
  });
});
