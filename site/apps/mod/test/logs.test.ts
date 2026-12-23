import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@bscs/db';
import { dropOldLogs, LOGS_A_DAY, logText, MAX_LOG_BYTES, unlinkDevice } from '@bscs/mod';
import { device, erin, trey, url } from './harness.js';

const at = (id: string) => url().replace(/^ws/, 'http').replace(/\/ws$/, `/logs/${id}`);
const send = async (text: string | Buffer, key?: string, id: string = randomUUID(), game = 'pc 0.1.0 1.40.8') => {
  const r = await fetch(at(id), { method: 'PUT', body: text, headers: { 'content-type': 'text/plain', 'x-game': game, ...(key ? { authorization: `Bearer ${key}` } : {}) } });
  return { id, status: r.status, ...((await r.json()) as { kept?: boolean; error?: string }) };
};
const one = (id: string) => prisma.modLog.findUniqueOrThrow({ where: { id } });
const t = (s: number) => new Date(Date.now() - 60_000 + s * 1000).toISOString();

describe('logs that come by themselves', () => {
  beforeEach(() => prisma.modLog.deleteMany());

  it('are kept as they were sent, with whose they are and what there is to sort by', async () => {
    const { key } = await device(erin);
    const text = [
      `${t(0)} INFO  Start x`, `${t(1)} WARN  Last time the game ended without closing`, `${t(2)} INFO  This is Žofie, match nomatch (${erin}), match m1`, `${t(3)} INFO  This is Žofie (${erin}), match m2, another game is in use`,
      `${t(3)} INFO  This is Žofie (${erin}), match`, `${t(4)} INFO  Began, 3 ms after the moment agreed`, `${t(5)} ERROR The game or a mod: x`, `    ${t(5)} ERROR not a line of its own`, `${t(6)} INFO  Began, 5 ms after`, `${t(7)} INFO  closed`, ''].join('\n');
    const { id, status, kept } = await send(text, key);
    expect([status, kept]).toEqual([200, true]);
    const log = await one(id);
    expect(log).toMatchObject({ playerId: erin, game: 'pc 0.1.0 1.40.8', size: Buffer.byteLength(text), songs: 2, warnings: 1, errors: 1, afterCrash: true, matchIds: ['m1', 'm2'] });
    expect(log.lastLineAt.getTime() - log.startedAt.getTime()).toBeGreaterThan(6900);
    expect(await logText(log.text)).toBe(text);
  });

  it('one start of a game is one log, however often it is sent; once it is known whose it is, that stays', async () => {
    const { key, id: linked } = await device(erin);
    const { id } = await send('first');
    expect((await one(id)).playerId).toBeNull();
    await send('first and second', key, id);
    await unlinkDevice(linked);
    await send('first, second and third', key, id);
    expect(await prisma.modLog.count()).toBe(1);
    const log = await one(id);
    expect([log.playerId, await logText(log.text)]).toEqual([erin, 'first, second and third']);
    expect((await send('x', (await device(trey)).key)).status).toBe(200);
    expect(await prisma.modLog.count()).toBe(2);
  });

  it('nothing in them or about them is more than text, and no clock is believed that is far off', async () => {
    const { id } = await send(Buffer.from('1999-01-01T00:00:00.000Z INFO  a\x1b[31mb\0c\r\nd\tö\xc2\x85e', 'latin1'), undefined, undefined, '<script>alert(1)</script>');
    const log = await one(id);
    expect(log.game).toBe('unknown');
    expect(Math.abs(log.startedAt.getTime() - Date.now())).toBeLessThan(60_000);
    expect(await logText(log.text)).not.toMatch(/[\0-\x08\x0b-\x1f\x7f-\x9f]/);
  });

  it('not without a length, not empty, not too long, not by another name', async () => {
    expect((await send('')).status).toBe(411);
    expect((await send(Buffer.alloc(MAX_LOG_BYTES, 97))).status).toBe(200);
    expect(await send(Buffer.alloc(MAX_LOG_BYTES + 1, 97))).toMatchObject({ status: 413, error: expect.any(String) });
    for (const id of ['x', '../maps', randomUUID().toUpperCase()]) expect((await send('x', undefined, id)).status).not.toBe(200);
    const chunked = await new Promise((ok) => { const r = request(at(randomUUID()), { method: 'PUT' }, (a) => { a.resume(); ok(a.statusCode); }); r.write('abc'); r.end('def'); });
    expect(chunked).toBe(411);
  });

  it('so many starts a day of one player, and of one address without a link; one that is there can always grow', async () => {
    const { key } = await device(erin);
    const fill = (playerId: string | null, sender: string, n: number) => prisma.modLog.createMany({ data: Array.from({ length: n }, () => ({ id: randomUUID(), playerId, sender, game: 'x', size: 1, text: new Uint8Array([1]), startedAt: new Date(), lastLineAt: new Date(), songs: 0, warnings: 0, errors: 0, afterCrash: false, matchIds: [] })) });
    const mine = await send('x', key), free = await send('x');
    const here = (await one(free.id)).sender;
    await fill(erin, 'x', LOGS_A_DAY.player - 1);
    await fill(null, here, LOGS_A_DAY.address - 1);
    expect((await send('x', key)).status).toBe(429);
    expect((await send('x')).status).toBe(429);
    expect((await send('more', key, mine.id)).status).toBe(200);
    expect((await send('more', undefined, free.id)).status).toBe(200);
    await prisma.modLog.deleteMany();
    await fill(null, 'elsewhere', LOGS_A_DAY.unlinked);
    expect((await send('x')).status).toBe(429);
    await prisma.modLog.updateMany({ data: { createdAt: new Date(Date.now() - 25 * 60 * 60_000) } });
    expect((await send('x')).status).toBe(200);
  });

  it('are gone 30 days after they last grew', async () => {
    const fresh = await send('new'), old = await send('old');
    await prisma.modLog.update({ where: { id: fresh.id }, data: { createdAt: new Date(Date.now() - 31 * 24 * 60 * 60_000) } });
    await prisma.modLog.update({ where: { id: old.id }, data: { updatedAt: new Date(Date.now() - 31 * 24 * 60 * 60_000) } });
    await dropOldLogs();
    expect((await prisma.modLog.findMany()).map((l) => l.id)).toEqual([fresh.id]);
  });

  it('not hundreds an hour of one address', async () => {
    const id = randomUUID();
    let status = 200, n = 0;
    while (status === 200 && n < 300) { status = (await send('x', undefined, id)).status; n++; }
    expect(status).toBe(429);
    expect((await send('x', (await device(trey)).key)).status, 'others are not held up by it').toBe(200);
  });
});
