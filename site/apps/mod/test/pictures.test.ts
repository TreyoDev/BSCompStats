import { mkdirSync, readFileSync, statSync, utimesSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@bscs/db';
import { pictureId } from '@bscs/mod';
import { fetchPicture, isPublic, small } from '../src/images.js';
import { device, erin, filesDir, fixture, inState, kaiden, linkedGame, Maroon, matchId, server, trey, White } from './harness.js';

const paint = (color: string, width = 300, height = 200) => sharp({ create: { width, height, channels: 4, background: color } });
const upload = async (bytes: Buffer, mime: string) => `/api/img/${(await prisma.upload.create({ data: { tournamentId: fixture.tournament.id, mime, bytes: new Uint8Array(bytes) } })).id}`;
const ask = async (id: string, key?: string) => {
  const res = await fetch(`http://127.0.0.1:${server.port}/mod/pictures/${id}`, { headers: key ? { authorization: `Bearer ${key}` } : {} });
  return { http: res.status, type: res.headers.get('content-type'), bytes: Buffer.from(await res.arrayBuffer()) };
};
/** The colour in the middle, and how the file is made. */
const look = async (bytes: Buffer) => {
  const { width, height, format } = await sharp(bytes).metadata();
  const px = await sharp(bytes).ensureAlpha().raw().toBuffer();
  const at = (x: number, y: number) => [...px.subarray((y * 128 + x) * 4, (y * 128 + x) * 4 + 4)];
  return { width, height, format, middle: at(64, 64), top: at(64, 2) };
};
const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]!) < 12);

const reset = async () => {
  await prisma.tournamentPlayer.updateMany({ data: { avatar: null } });
  await prisma.player.updateMany({ data: { avatar: null } });
  await prisma.team.updateMany({ data: { logo: null } });
};
const own = (playerId: string, avatar: string) => prisma.tournamentPlayer.upsert({ where: { tournamentId_playerId: { tournamentId: fixture.tournament.id, playerId } }, create: { tournamentId: fixture.tournament.id, playerId, avatar }, update: { avatar } });
const profile = (id: string, avatar: string) => prisma.player.update({ where: { id }, data: { avatar } });
const logo = (id: string, to: string) => prisma.team.update({ where: { id }, data: { logo: to } });

describe('pictures of the match a game shows', () => {
  beforeEach(reset);

  it('a webp and a gif become a small square the game can read, and the state names them', async () => {
    await own(erin, await upload(await paint('#ff0000').webp().toBuffer(), 'image/webp'));
    await profile(trey, await upload(await paint('#00ff00').gif().toBuffer(), 'image/gif'));
    await logo(Maroon.id, await upload(await paint('#0000ff').webp().toBuffer(), 'image/webp'));
    const g = await linkedGame(erin);
    await inState(g, 'the match', (s) => s.match?.id === matchId);
    const [maroon, white] = g.state!.match!.teams;
    const of = (id: string) => maroon!.players.find((p) => p.id === id)!.picture!;
    expect(white!.picture ?? null).toBeNull();
    expect(white!.players.every((p) => p.picture == null)).toBe(true);

    for (const [id, color] of [[of(erin), [255, 0, 0, 255]], [of(trey), [0, 255, 0, 255]]] as const) {
      const a = await ask(id, g.disk.key!);
      expect(a).toMatchObject({ http: 200, type: 'image/jpeg' });
      expect(a.bytes.length).toBeLessThan(50_000);
      const seen = await look(a.bytes);
      expect(seen).toMatchObject({ width: 128, height: 128, format: 'jpeg' });
      expect(near(seen.middle, [...color])).toBe(true);
      expect(near(seen.top, [...color])).toBe(true);
    }
    const a = await ask(maroon!.picture!, g.disk.key!);
    expect(a).toMatchObject({ http: 200, type: 'image/png' });
    const seen = await look(a.bytes);
    expect(seen).toMatchObject({ width: 128, height: 128, format: 'png', middle: [0, 0, 255, 255] });
    // a wide logo is not cut, and clear above and below
    expect(seen.top[3]).toBe(0);
  });

  it('the picture of this tournament comes before the one of the profile, and a new one has a new id', async () => {
    const [mine, theirs] = [await upload(await paint('#ff0000').png().toBuffer(), 'image/png'), await upload(await paint('#0000ff').png().toBuffer(), 'image/png')];
    await profile(erin, theirs);
    const { key } = await device(erin);
    expect((await ask(pictureId('player', theirs)!, key)).http).toBe(200);
    await own(erin, mine);
    expect((await ask(pictureId('player', theirs)!, key)).http).toBe(404);
    const a = await ask(pictureId('player', mine)!, key);
    expect(near((await look(a.bytes)).middle, [255, 0, 0, 255])).toBe(true);
    expect(pictureId('player', mine)).not.toBe(pictureId('player', theirs));
  });

  it('nothing without a good key', async () => {
    await logo(White.id, 'msu');
    const id = pictureId('team', 'msu')!;
    expect((await ask(id)).http).toBe(401);
    expect((await ask(id, `of15_${'x'.repeat(43)}`)).http).toBe(401);
    const a = await ask(id, (await device(erin)).key);
    expect(a.http).toBe(200);
    expect((await look(a.bytes)).format).toBe('png');
  });

  it('nothing of a match this player is not in', async () => {
    const outside = fixture.teams.Bulldogs;
    await logo(outside.id, 'msu');
    await profile(outside.players.Noah, await upload(await paint('#ff0000').png().toBuffer(), 'image/png'));
    const his = (await prisma.player.findUniqueOrThrow({ where: { id: outside.players.Noah } })).avatar;
    const { key } = await device(erin);
    expect((await ask(pictureId('player', his)!, key)).http).toBe(404);
    expect((await ask(pictureId('team', 'msu')!, key)).http).toBe(404);
    // and the other way round
    await profile(erin, his!);
    expect((await ask(pictureId('player', his)!, (await device(outside.players.Noah)).key)).http).toBe(404);
  });

  it('a drawing is drawn, one that is not a picture is not there', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="#00ff00"/><image href="file:///etc/hostname" width="9" height="9"/></svg>';
    await logo(Maroon.id, await upload(Buffer.from(svg), 'image/svg+xml'));
    await logo(White.id, await upload(Buffer.from('hello'), 'image/png'));
    await profile(kaiden, '/api/img/gone0000000000');
    const { key } = await device(erin);
    const id = async (team: string) => pictureId('team', (await prisma.team.findUniqueOrThrow({ where: { id: team } })).logo)!;
    expect((await look((await ask(await id(Maroon.id), key)).bytes)).middle).toEqual([0, 255, 0, 255]);
    expect((await ask(await id(White.id), key)).http).toBe(404);
    expect((await ask(pictureId('player', '/api/img/gone0000000000')!, key)).http).toBe(404);
  });

  it('is made once, and the oldest go when there are too many', async () => {
    const { key } = await device(erin);
    const src = await upload(await paint('#123456').png().toBuffer(), 'image/png');
    await profile(erin, src);
    const id = pictureId('player', src)!, dir = join(filesDir, 'pictures');
    mkdirSync(dir, { recursive: true });
    const [a, b] = await Promise.all([ask(id, key), ask(id, key)]);
    expect(a.bytes.equals(b.bytes)).toBe(true);
    const made = statSync(join(dir, id)).mtimeMs;
    await prisma.upload.deleteMany({});
    expect((await ask(id, key)).bytes.equals(readFileSync(join(dir, id)))).toBe(true);
    expect(statSync(join(dir, id)).mtimeMs).toBe(made);

    const { writeFileSync, existsSync } = await import('node:fs');
    writeFileSync(join(dir, 'large'), Buffer.alloc(33 * 1024 * 1024));
    utimesSync(join(dir, 'large'), new Date(0), new Date(0));
    const next = await upload(await paint('#654321').png().toBuffer(), 'image/png');
    await profile(erin, next);
    expect((await ask(pictureId('player', next)!, key)).http).toBe(200);
    expect(existsSync(join(dir, 'large'))).toBe(false);
    expect(existsSync(join(dir, id))).toBe(true);
  });
});

describe('pictures from other sites', () => {
  let port = 0;
  let asked: string[] = [];
  const site = createServer((req, res) => {
    asked.push(req.url!);
    if (req.url === '/inside') return void res.writeHead(302, { location: `http://127.0.0.2:${port}/picture` }).end();
    if (req.url === '/named') return void res.writeHead(302, { location: `http://localhost:${port}/picture` }).end();
    if (req.url === '/round') return void res.writeHead(302, { location: '/round' }).end();
    if (req.url === '/moved') return void res.writeHead(301, { location: '/picture' }).end();
    if (req.url === '/large') return void res.writeHead(200, { 'content-length': 9 * 1024 * 1024 }).end(Buffer.alloc(9 * 1024 * 1024));
    if (req.url === '/endless') {
      const more = () => { while (res.write(Buffer.alloc(65536))); };
      res.on('drain', more).on('error', () => {});
      return more();
    }
    res.writeHead(req.url === '/picture' ? 200 : 404).end('picture');
  });
  beforeAll(async () => {
    await new Promise<void>((r) => site.listen(0, '0.0.0.0', r));
    port = (site.address() as AddressInfo).port;
  });
  afterEach(() => { asked = []; });
  afterAll(() => { site.closeAllConnections(); site.close(); });
  const get = (path: string, may = (a: string) => a === '127.0.0.1') => fetchPicture(`http://127.0.0.1:${port}${path}`, { may, http: true });

  it('comes, also from where it has moved to', async () => {
    expect(String(await get('/picture'))).toBe('picture');
    expect(String(await get('/moved'))).toBe('picture');
    expect(String(await get('/named'))).toBe('picture');
  });
  it('a redirect to an address inside is not followed', async () => {
    await expect(get('/inside')).rejects.toThrow('not a public address');
    // the name is looked up, and what it stands for is refused
    await expect(fetchPicture(`http://localhost:${port}/picture`, { may: isPublic, http: true })).rejects.toThrow('not a public address');
    await expect(get('/round')).rejects.toThrow('too many redirects');
    expect(asked).not.toContain('/picture');
  });
  it('too large is refused, whether it says so or not', async () => {
    await expect(get('/large')).rejects.toThrow('too large');
    await expect(get('/endless')).rejects.toThrow('too large');
    await expect(get('/none')).rejects.toThrow('answered 404');
  });
  it.each(['https://127.0.0.1/x', 'https://2130706433/x', 'https://0x7f.1/x', 'https://localhost/x', 'https://10.1.2.3/x', 'https://192.168.1.1/x', 'https://100.105.215.12/x', 'https://169.254.169.254/x', 'https://[::1]/x', 'https://[::ffff:127.0.0.1]/x', 'https://[fd00::1]/x'])('%s is inside', async (url) => {
    await expect(fetchPicture(url)).rejects.toThrow('not a public address');
  });
  it('only https, on its usual port', async () => {
    for (const url of ['http://1.1.1.1/x', 'file:///etc/hostname', 'https://1.1.1.1:8443/x']) await expect(fetchPicture(url)).rejects.toThrow(/^not (https|the usual port)$/);
    expect(isPublic('1.1.1.1')).toBe(true);
  });
  it('a drawing, a page or far too many pixels from elsewhere are not taken', async () => {
    await expect(small(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'), 'player')).rejects.toThrow('not a picture');
    await expect(small(await paint('#ff0000', 6000, 6000).png().toBuffer(), 'player')).rejects.toThrow(/pixel/i);
  });
});
