import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { replayOfRun, replayPath } from '@bscs/core/match';
import { prisma } from '@bscs/db';
import { loadMap, replayAnswer, startRun, stopRun } from '@bscs/mod';
import { makeReplay, pause, until, type FakeGame } from './fake-game.js';
import { device, disk, erin, fixture, four, kadence, kaiden, loadedBy, mapA, mapB, matchId, ok, organiser, replayDir, restart, run, server, trey } from './harness.js';

const allow = (on: boolean) => prisma.tournament.update({ where: { id: fixture.tournament.id }, data: { storeReplays: on } });
const files = () => readdirSync(replayDir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => f.name);
const kept = (runId: string) => prisma.replayFile.findMany({ where: { modRunId: runId } });
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const send = async (g: FakeGame, runId: string, body: Buffer | null, headers: Record<string, string> = {}) => {
  const res = await fetch(`http://127.0.0.1:${server.port}/mod/replays/${runId}`, {
    method: body ? 'PUT' : 'GET', body: body && new Uint8Array(body), headers: { authorization: `Bearer ${g.disk.key}`, ...(body ? { 'x-sha256': sha(body) } : {}), ...headers },
  });
  return { http: res.status, ...replayAnswer.parse(await res.json()) };
};
const played = async (all: FakeGame[], restarted = false) => {
  const id = await ok(loadMap(mapA, organiser, restarted));
  await loadedBy(id);
  await ok(startRun(id));
  await until('done', async () => (await run(id)).phase === 'done');
  await until('acknowledged', () => all.every((g) => g.disk.unsent.length === 0));
  return id;
};

beforeEach(() => allow(true));
afterEach(() => allow(false));

const begin = async (map = mapA) => {
  const id = await ok(loadMap(map, organiser));
  await loadedBy(id);
  await ok(startRun(id));
  return id;
};
const uploading = async () => {
  const all = await four();
  for (const g of all) g.uploads = true;
  return all;
};

// with the pretend game or a real mod's program (which always sends its replays)
describe('a game sends its replays', () => {
  it('whole, and once each', async () => {
    await uploading();
    const id = await begin();
    await until('four replays', async () => (await kept(id)).length === 4);
    for (const r of await kept(id)) {
      expect(r).toMatchObject({ source: 'MOD', endType: 'CLEAR', score: 800_000, matchMapId: mapA });
      expect(sha(readFileSync(replayPath(replayDir, r.id, 'MOD')))).toBe(r.sha256);
    }
    await pause(1500);
    expect(await kept(id)).toHaveLength(4);
  });

  it('although connections drop and the server restarts', async () => {
    const all = await uploading();
    for (const g of all) g.songMs = 1500;
    const id = await begin();
    await until('playing', () => all.every((g) => g.song?.began));
    all[0].drop();
    await restart();
    await until('four replays', async () => (await kept(id)).length === 4, 30_000);
  }, 60_000);

  it('but not of a stopped run', async () => {
    const all = await uploading();
    for (const g of all) g.songMs = 60_000;
    const id = await begin(mapB);
    await until('playing', () => all.every((g) => g.song?.began));
    await ok(stopRun(id));
    await until('out', () => all.every((g) => !g.song));
    await pause(2500);
    expect(await kept(id)).toHaveLength(0);
  });
});

// what the server answers, asked by hand
describe.skipIf(process.env.SIM)('replays', () => {
  it('are sent after the song, kept once, and are the ones of that run', async () => {
    const all = await four();
    all[0].uploads = all[1].uploads = all[3].uploads = true;
    all[3].failNoFail = true;
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id);
    await ok(startRun(id));
    await until('three replays', async () => (await kept(id)).length === 3);
    const rows = await kept(id);
    expect(rows.map((r) => r.playerId).sort()).toEqual([erin, trey, kadence].sort());
    const [hers] = rows.filter((r) => r.playerId === erin);
    expect(hers).toMatchObject({ source: 'MOD', attempt: 1, matchMapId: mapA, endType: 'CLEAR', score: 800_000, playerName: 'Erin', matchName: 'Maroon vs White' });
    expect(sha(readFileSync(replayPath(replayDir, hers!.id, 'MOD')))).toBe(hers!.sha256);
    // shown for the run it was played in, half score or not
    for (const a of await prisma.matchMapAttempt.findMany({ where: { matchMapId: mapA } })) {
      expect(replayOfRun(rows, a, null, id)?.playerId).toBe(a.playerId === kaiden ? undefined : a.playerId);
      expect(replayOfRun(rows, a, null, 'another run')).toBeNull();
    }

    // Kaiden's, by hand: the same again is the same one, another is refused, and somebody else's run is nobody's business
    const g = all[2];
    const mine = g.replays.get(id)!;
    expect(await send(g, id, null)).toEqual({ http: 200, status: 'wanted' });
    expect(await send(g, id, mine)).toMatchObject({ http: 200, status: 'kept', sha256: sha(mine) });
    expect(await send(g, id, mine)).toMatchObject({ status: 'kept' });
    expect(await send(g, id, null)).toMatchObject({ status: 'kept', sha256: sha(mine) });
    expect(await send(g, id, makeReplay('0'.repeat(40), 1))).toMatchObject({ http: 200, status: 'not-kept' });
    expect(await send(g, 'nonsense', null)).toMatchObject({ http: 200, status: 'not-kept' });
    expect(await kept(id)).toHaveLength(4);

    // deleted by an admin: it does not come back
    await prisma.replayFile.updateMany({ where: { modRunId: id, playerId: kaiden }, data: { deletedAt: new Date() } });
    expect(await send(g, id, mine)).toMatchObject({ status: 'not-kept' });
    expect(await send(g, id, null)).toMatchObject({ status: 'not-kept' });
    // the match goes, its replays stay
    await prisma.match.delete({ where: { id: matchId } });
    expect((await kept(id)).every((r) => r.matchMapId === null)).toBe(true);
  });

  it('never touch the disk where the tournament does not keep them', async () => {
    await allow(false);
    const before = files().length;
    const all = await four();
    all[0].uploads = true;
    const id = await played(all);
    await until('told so', () => all[0].answers.length > 0);
    expect(all[0].answers).toEqual([{ status: 'not-kept', reason: 'This tournament does not keep replays.' }]);
    expect(await send(all[1], id, all[1].replays.get(id)!)).toMatchObject({ http: 200, status: 'not-kept' });
    expect(files()).toHaveLength(before);
    expect(await kept(id)).toHaveLength(0);
  });

  it('that are damaged, too large, of another map or unasked for are not kept', async () => {
    const all = await four();
    const g = all[0];
    const id = await played(all);
    const mine = g.replays.get(id)!;
    expect(await send(g, id, mine, { 'x-sha256': '0'.repeat(64) })).toMatchObject({ http: 400, status: 'again' });
    expect(await send(g, id, Buffer.from('not a replay at all'))).toMatchObject({ http: 200, status: 'not-kept' });
    expect(await send(g, id, makeReplay('b'.repeat(40), 800_000))).toMatchObject({ http: 200, status: 'not-kept' });
    expect(await send(g, id, mine, { authorization: 'Bearer nobody' })).toMatchObject({ http: 401, status: 'again' });
    const raw = (headers: Record<string, string>, body?: Buffer) => new Promise<number>((done, fail) => {
      const req = request(`http://127.0.0.1:${server.port}/mod/replays/${id}`, { method: 'PUT', headers: { authorization: `Bearer ${g.disk.key}`, 'x-sha256': sha(mine), ...headers } }, (res) => { done(res.statusCode!); res.resume(); req.destroy(); });
      req.on('error', fail);
      if (body) req.end(body); else req.flushHeaders();
    });
    expect(await raw({ 'content-length': String(33_554_433) })).toBe(413);
    expect(await raw({ 'transfer-encoding': 'chunked' }, mine)).toBe(411);
    // one that breaks off half way leaves nothing behind, and does not stand in the way of the next try
    await new Promise<void>((done) => {
      const req = request(`http://127.0.0.1:${server.port}/mod/replays/${id}`, { method: 'PUT', headers: { authorization: `Bearer ${g.disk.key}`, 'x-sha256': sha(mine), 'content-length': String(mine.length) } });
      req.on('error', () => done());
      req.write(mine.subarray(0, 100), () => setTimeout(() => req.destroy(new Error('gone')), 100));
    });
    await until('room again', async () => (await send(g, id, mine)).status === 'kept');
    expect(files().filter((f) => f.endsWith('.part'))).toHaveLength(0);
  });

  it('come one at a time from a player, from however many games', async () => {
    const all = await four();
    const id = await played(all);
    const mine = all[0].replays.get(id)!;
    const second = await device(erin);
    const req = request(`http://127.0.0.1:${server.port}/mod/replays/${id}`, { method: 'PUT', headers: { authorization: `Bearer ${second.key}`, 'x-sha256': sha(mine), 'content-length': String(mine.length) } });
    req.on('error', () => {});
    req.write(mine.subarray(0, 100));
    await until('refused meanwhile', async () => (await send(all[0], id, mine, { 'x-sha256': '0'.repeat(64) })).http === 503);
    expect(await send(all[1], id, all[1].replays.get(id)!)).toMatchObject({ status: 'kept' });
    req.destroy();
    await until('room again', async () => (await send(all[0], id, mine)).status === 'kept');
  });

  it('wait for the result, and those of a stopped run are not wanted', async () => {
    const all = await four();
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id);
    expect(await send(all[0], id, null)).toMatchObject({ http: 409, status: 'again' });
    await ok(stopRun(id));
    expect(await send(all[0], id, null)).toMatchObject({ http: 200, status: 'not-kept' });
  });

  it('are asked for again while the disk is full', async () => {
    const all = await four();
    const id = await played(all);
    disk.minFreeGb = 1e9;
    await restart();
    try {
      expect(await send(all[0], id, all[0].replays.get(id)!)).toMatchObject({ http: 503, status: 'again' });
      expect(await kept(id)).toHaveLength(0);
    } finally {
      disk.minFreeGb = 0;
      await restart();
    }
    const both = await Promise.all([send(all[0], id, all[0].replays.get(id)!), send(all[0], id, all[0].replays.get(id)!)]);
    expect(both.some((a) => a.status === 'kept')).toBe(true);
    const [row] = await kept(id);
    expect(existsSync(replayPath(replayDir, row!.id, 'MOD'))).toBe(true);
    expect(await kept(id)).toHaveLength(1);
  });
});
