import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { prisma } from '@bscs/db';
import { loadMap, startRun, stopRun, writePlayBatch } from '@bscs/mod';
import { Pictures } from '../src/live.js';
import { FakeGame, pause, until } from './fake-game.js';
import { device, erin, fixture, four, games, loadedBy, mapA, mapB, matchId, ok, organiser, poke, restart, run, stateOf, trey, url } from './harness.js';
import { Viewer } from './viewer.js';

let viewers: Viewer[] = [];
const viewer = (key = fixture.keys.organiserRead, match = matchId) => {
  const v = new Viewer(url(), key, match);
  viewers.push(v);
  return v.connect();
};
afterEach(() => {
  for (const v of viewers) v.close();
  viewers = [];
});
const play = async (all: Awaited<ReturnType<typeof four>>, songMs: number, map = mapA) => {
  for (const g of all) g.songMs = songMs;
  const id = await ok(loadMap(map, organiser));
  await loadedBy(id);
  await ok(startRun(id));
  await until('all playing', async () => (await run(id)).players.every((p) => p.state === 'playing'));
  return id;
};
const wholeFor = (v: Viewer, id: string) => until('every picture, whole', () => v.run?.id === id && v.run.players.length === 4 && v.run.players.every((p) => v.whole(id, p.id)));

describe('the live picture', () => {
  it('reaches a viewer byte for byte, with the numbers; a late one gets the song from its start', async () => {
    const early = viewer();
    await until('told there is no run', () => early.watching === 1 && early.run === null);
    const all = await four();
    const id = await play(all, 1200);
    const late = viewer();
    await wholeFor(late, id);
    await wholeFor(early, id);
    const after = viewer(); // the song is over
    await wholeFor(after, id);
    for (const v of [early, late, after]) {
      expect(v.wrong).toBe(0);
      if (all[0].picture) for (const [i, p] of (await run(id)).players.map((p) => p.playerId).entries()) {
        const g = all.find((g) => g.name === p)!;
        expect(v.pictures.get(`${id} ${p}`)!.map((b) => Buffer.from(b).toString('hex')), String(i)).toEqual(g.picture!.batches.map((b) => Buffer.from(b).toString('hex')));
      }
    }
    expect(early.numbers.some((n) => n.runId === id && n.players.length === 4)).toBe(true);
    await until('told it is over', () => early.run?.phase === 'done' && early.run.players.every((p) => p.state === 'finished'));
  });

  it('has no hole after lost connections and a restart of the server; the song and the score are not touched', async () => {
    const all = await four();
    const v = viewer();
    const id = await play(all, 4000);
    await pause(300);
    all[0].drop();
    await pause(400);
    v.close();
    all[1].drop(true);
    await restart(300);
    v.connect();
    all[1].autoReconnect = true;
    all[1].connect();
    await pause(500);
    all[0].drop();
    await wholeFor(v, id);
    expect(v.wrong).toBe(0);
    await until('done', async () => (await run(id)).phase === 'done');
    expect((await prisma.matchMapAttempt.findMany({ where: { matchMapId: mapA } })).every((a) => a.source === 'MOD')).toBe(true);
    for (const g of all) expect(g.songs[0]!.ended! - g.songs[0]!.began!).toBeLessThan(4100);
  });

  it('is filled in after the song too, by a game that was away for the rest of it', async () => {
    const all = await four();
    const v = viewer();
    const id = await play(all, 2000);
    all[0].drop(true);
    await until('the others are done', async () => (await run(id)).players.filter((p) => p.state === 'finished').length === 3);
    await until('the song is over', () => all[0].songs[0]!.ended);
    expect(v.whole(id, erin)).toBe(false);
    all[0].autoReconnect = true;
    all[0].connect();
    await wholeFor(v, id);
  });

  it('an old mod plays along: no picture asked for, its numbers are passed on', async () => {
    const all = await four();
    // always the pretend game: a real mod's program is never an old one
    all[0].close();
    all[0] = new FakeGame(url(), (await device(erin)).key, 'old');
    all[0].protocol = 1;
    games.push(all[0].connect());
    const v = viewer();
    await pause(300);
    const id = await play(all, 800);
    await until("Erin's numbers", () => v.numbers.some((n) => n.players.some((p) => p.playerId === erin)));
    await until("Trey's picture", () => v.whole(id, trey));
    expect(v.of(id, erin)).toHaveLength(0);
    expect(all[0].seen.some((m) => m.type === 'live.send')).toBe(false);
  });

  it('a stopped run is not wanted any more, and the next one is shown', async () => {
    const all = await four();
    const v = viewer();
    const id = await play(all, 60_000);
    await until('some of it', () => v.of(id, erin).length > 3);
    await ok(stopRun(id));
    await until('nothing to show', () => v.run === null);
    if (all[0].picture) await until('told to stop', () => all.every((g) => g.seen.some((m) => m.type === 'live.send' && m.next === null)));
    const second = await play(all, 400, mapB);
    await wholeFor(v, second);
  });

  it('is only for keys that may see the match, for as long as they may', async () => {
    const refused = async (key: string | null) => {
      const ws = new WebSocket(url().replace(/ws$/, 'watch'), { headers: key ? { authorization: `Bearer ${key}` } : {} });
      return new Promise<number>((done) => { ws.on('unexpected-response', (_, res) => { done(res.statusCode!); ws.terminate(); }); ws.on('open', () => { done(0); ws.close(); }); ws.on('error', () => {}); });
    };
    for (const key of [null, 'bscs_nonsense', fixture.keys.revoked, fixture.keys.expired]) expect(await refused(key)).toBe(401);
    const elsewhere = viewer(fixture.keys.organiserOtherTournament);
    await until('refused', () => elsewhere.errors.length === 1);
    expect(elsewhere.watching).toBe(0);
    // a private tournament: its people only
    await prisma.tournament.update({ where: { id: fixture.tournament.id }, data: { isPublic: false } });
    try {
      const outsider = viewer(fixture.keys.outsider);
      await until('refused', () => outsider.errors.length === 1);
      const inside = viewer(fixture.keys.viewer);
      await until('let in', () => inside.watching === 1);
    } finally {
      await prisma.tournament.update({ where: { id: fixture.tournament.id }, data: { isPublic: true } });
    }
    await poke();
  });

  it('has five places for one user, however many ask at once; others still get in', async () => {
    const ask = (key: string) => new Promise<{ code: number; ws: WebSocket }>((done) => {
      const ws = new WebSocket(url().replace(/ws$/, 'watch'), { headers: { authorization: `Bearer ${key}` } });
      ws.on('unexpected-response', (_, res) => { done({ code: res.statusCode!, ws }); ws.terminate(); });
      ws.on('open', () => done({ code: 0, ws }));
      ws.on('error', () => {});
    });
    const all = await Promise.all(Array.from({ length: 12 }, () => ask(fixture.keys.organiserRead)));
    const other = await ask(fixture.keys.viewer);
    try {
      expect(all.map((a) => a.code).sort((a, b) => a - b)).toEqual([0, 0, 0, 0, 0, 429, 429, 429, 429, 429, 429, 429]);
      expect(other.code).toBe(0);
      all.find((a) => a.code === 0)!.ws.close();
      await until('a free place', async () => { const a = await ask(fixture.keys.organiserRead); all.push(a); return a.code === 0; });
    } finally {
      for (const a of [...all, other]) a.ws.terminate();
    }
  });

  it('whoever talks and never reads is let go, before it fills the memory', async () => {
    const { key } = await device(erin);
    for (const [to, by] of [[url(), key], [url().replace(/ws$/, 'watch'), fixture.keys.organiserRead]] as const) {
      const ws = new WebSocket(to, { headers: { authorization: `Bearer ${by}` } });
      let closed = false;
      ws.on('error', () => {});
      ws.on('close', () => { closed = true; });
      await new Promise((done) => ws.on('open', done));
      ws.pause();
      // about 20 MB of answers: more than the two ends of a connection hold by themselves
      for (let i = 0; i < 300 && ws.readyState === WebSocket.OPEN; i++) {
        for (let n = 0; n < 1000; n++) ws.send('{}');
        await pause(5);
      }
      ws.resume();
      await until('let go', () => closed, 5000);
    }
  }, 60_000);

  it('a viewer that does not read holds up nobody, and gets it all when it does', async () => {
    const all = await four();
    const slow = viewer();
    await until('watching', () => slow.watching === 1);
    slow.ws!.pause();
    const v = viewer();
    // far more than a connection holds by itself
    for (const g of all) { g.frames = 300; g.batchMs = 15; }
    const id = await play(all, 7000);
    await wholeFor(v, id);
    expect(slow.received).toBe(0);
    if (all[0].picture) expect(all.reduce((n, g) => n + g.picture!.batches.reduce((m, b) => m + b.length, 0), 0)).toBeGreaterThan(10_000_000);
    slow.ws!.resume();
    await wholeFor(slow, id);
    expect(slow.wrong).toBe(0);
    expect(slow.closes).toEqual([]); // all on the one connection
    await until('her result', async () => (await stateOf(id, erin)).state === 'finished');
  });
});

describe('the pictures in memory', () => {
  const batch = (runId: string, seq: number, last = false, notes = 0) => writePlayBatch({
    runId, seq, last, at: 1, from: seq, to: seq + 1, fps: 90, begin: null, end: last ? { end: 'clear' } : null, poses: Array.from({ length: notes }, () => ({ time: seq, head: P, left: P, right: P })), notes: [], numbers: [], walls: [], heights: [], pauses: [],
  });
  const P = { position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] };

  it('take only the next batch, and say where to go on', () => {
    let news = 0;
    const store = new Pictures(() => { news++; });
    const { picture, ask } = store.want('r', 'p')!;
    expect(ask).toEqual({ type: 'live.send', runId: 'r', next: 0 });
    expect(store.take(picture, batch('r', 0))).toBeNull();
    expect(store.take(picture, batch('r', 0))).toBeNull(); // a repeat
    expect(store.take(picture, batch('other', 1))).toBeNull();
    expect(store.take(picture, batch('r', 5))).toBeNull(); // asked a moment ago already
    picture.asked = 0;
    expect(store.take(picture, batch('r', 5))).toEqual({ type: 'live.send', runId: 'r', next: 1 });
    expect(store.take(picture, batch('r', 6))).toBeNull(); // once a second
    expect(news).toBe(1);
    for (let i = 1; i < 8; i++) store.take(picture, batch('r', i));
    expect(store.take(picture, batch('r', 8))).toEqual({ type: 'live.have', runId: 'r', next: 9 });
    expect(store.take(picture, batch('r', 9, true))).toEqual({ type: 'live.have', runId: 'r', next: 10 });
    expect(store.want('r', 'p')).toBeNull();
    expect(store.take(picture, new Uint8Array(9))).toBe('stop');
  });

  it('stay within their limit: the oldest go, a runaway one is refused', () => {
    const size = batch('a', 1, false, 300).length + 155;
    const store = new Pictures(() => {}, { total: size * 10, one: size * 6 });
    const a = store.want('a', 'p')!.picture, b = store.want('b', 'p')!.picture;
    for (let i = 0; i < 5; i++) store.take(a, batch('a', i, false, 300));
    for (let i = 0; i < 5; i++) expect(store.take(b, batch('b', i, false, 300))).not.toBe('stop');
    store.take(b, batch('b', 5, false, 300));
    expect(store.get('a', 'p')).toBeUndefined();
    expect(store.take(a, batch('a', 5))).toBe('stop');
    expect(store.get('b', 'p')!.batches).toHaveLength(6);
    expect([6, 7].map((i) => store.take(b, batch('b', i, false, 300)))).toContain('stop');
    expect(store.want('c', 'p')).not.toBeNull();
    store.tidy(Date.now() + 31 * 60_000);
    expect(store.get('c', 'p')).toBeUndefined();
  });
});
