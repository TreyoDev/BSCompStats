import { randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@bscs/db';
import { dropOldLogs, LOGS_A_DAY, logText, MAX_LOG_BYTES, unlinkDevice } from '@bscs/mod';
import { device, erin, url } from './harness.js';

const at = () => url().replace(/^ws/, 'http').replace(/\/ws$/, '/logs');
const send = async (text: string | Buffer, key?: string, game = 'pc 0.3.0 1.40.8') => {
  const r = await fetch(at(), { method: 'POST', body: text, headers: { 'content-type': 'text/plain', 'x-game': game, ...(key ? { authorization: `Bearer ${key}` } : {}) } });
  return { status: r.status, ...((await r.json()) as { code?: string; error?: string }) };
};

describe('logs players send', () => {
  beforeEach(() => prisma.modLog.deleteMany());

  it('are kept as they were sent, with whose they are and the code that was said', async () => {
    const { key } = await device(erin);
    const text = '2026-12-23T20:00:00.000Z INFO One Fifteen 0.3.0\n2026-12-23T20:00:01.000Z WARN Žofie 音 left\n';
    const { status, code } = await send(text, key);
    expect([status, code]).toEqual([200, expect.stringMatching(/^[A-Z0-9]{6}$/)]);
    const kept = await prisma.modLog.findUniqueOrThrow({ where: { code } });
    expect(kept).toMatchObject({ playerId: erin, game: 'pc 0.3.0 1.40.8', size: Buffer.byteLength(text) });
    expect(await logText(kept.text)).toBe(text);
  });

  it('also from a game that is not linked, or whose key is no good any more: then they are nobody\'s', async () => {
    const d = await device(erin);
    await unlinkDevice(d.id);
    for (const key of [undefined, d.key, 'of15_nonsense']) {
      const { code } = await send('hello', key);
      expect((await prisma.modLog.findUniqueOrThrow({ where: { code } })).playerId).toBeNull();
    }
  });

  it('nothing in them or about them is more than text', async () => {
    const { code } = await send(Buffer.from('a\x1b[31mb\0c\r\nd\tö\xc2\x85e', 'latin1'), undefined, '<script>alert(1)</script>');
    const kept = await prisma.modLog.findUniqueOrThrow({ where: { code } });
    expect(kept.game).toBe('unknown');
    expect(await logText(kept.text)).not.toMatch(/[\0-\x08\x0b-\x1f\x7f-\x9f]/);
  });

  it('not without a length, not empty, not too long', async () => {
    expect((await send('')).status).toBe(411);
    expect((await send(Buffer.alloc(MAX_LOG_BYTES, 97))).status).toBe(200);
    expect(await send(Buffer.alloc(MAX_LOG_BYTES + 1, 97))).toMatchObject({ status: 413, error: expect.any(String) });
    const chunked = await new Promise((ok) => { const r = request(at(), { method: 'POST' }, (a) => { a.resume(); ok(a.statusCode); }); r.write('abc'); r.end('def'); });
    expect(chunked).toBe(411);
  });

  it('so many a day of one player, and of one address without a link; the one does not use up the other', async () => {
    const { key } = await device(erin);
    const fill = (playerId: string | null, sender: string, n: number, createdAt = new Date()) => prisma.modLog.createMany({ data: Array.from({ length: n }, () => ({ code: randomBytes(6).toString('hex'), playerId, sender, game: 'x', size: 1, text: new Uint8Array([1]), createdAt })) });
    for (let i = 0; i < LOGS_A_DAY.address; i++) expect((await send('x')).status).toBe(200);
    expect((await send('x')).status).toBe(429);
    expect((await send('x', key)).status).toBe(200);
    await fill(erin, 'x', LOGS_A_DAY.player - 1);
    expect((await send('x', key)).status).toBe(429);
    await prisma.modLog.deleteMany();
    await fill(null, 'elsewhere', LOGS_A_DAY.unlinked);
    expect((await send('x')).status).toBe(429);
    await prisma.modLog.updateMany({ data: { createdAt: new Date(Date.now() - 25 * 60 * 60_000) } });
    expect((await send('x')).status).toBe(200);
  });

  it('are gone after 30 days', async () => {
    const { code } = await send('new');
    const old = await send('old');
    await prisma.modLog.update({ where: { code: old.code }, data: { createdAt: new Date(Date.now() - 31 * 24 * 60 * 60_000) } });
    await dropOldLogs();
    expect((await prisma.modLog.findMany()).map((l) => l.code)).toEqual([code]);
  });
});
