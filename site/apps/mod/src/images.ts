import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns';
import { mkdir, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { request as plainRequest, type IncomingMessage } from 'node:http';
import { request } from 'node:https';
import { BlockList, isIP, isIPv4, type LookupFunction } from 'node:net';
import { join } from 'node:path';
import sharp from 'sharp';
import { prisma } from '@bscs/db';
import type { PictureSource } from '@bscs/mod';
import type { Served } from './files.js';
import { log } from './log.js';

/**
 * Team logos and players' pictures, small and in a form the game can read. Kept
 * on disk after the first request. Organisers and other sites choose the
 * addresses, so what is behind one is not trusted: see `fetchPicture`.
 */
const SIDE = 128;
const MOST_BYTES = 8 * 1024 * 1024;
const MOST_PIXELS = 20_000_000;
const TIMEOUT_MS = 10_000;
/** All of them together, on disk. The oldest go first. */
const KEPT = 32 * 1024 * 1024;
/** Some sites keep a player's address when the picture changes: looked at again after this long. */
const FRESH_MS = 24 * 3_600_000;
/** After one that did not work, for everyone who asks. */
const WAIT_MS = 5 * 60_000;

// ---------------------------------------------------------------- from another site

const inside = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) inside.addSubnet(net, bits);
/** An address out on the internet. IPv4 only: every site with pictures has one, and at home a public IPv6 address may be a machine next door. */
export const isPublic = (address: string): boolean => isIPv4(address) && !inside.check(address);

/** The two only differ in tests, which have no other site to ask. */
export interface Rules { may: (address: string) => boolean; http: boolean }

/** The file at an address, or an error. Every address on the way, redirects included, is checked as it is connected to, not before. */
export async function fetchPicture(url: string, { may, http }: Rules = { may: isPublic, http: false }): Promise<Buffer> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const checked: LookupFunction = (host, _options, done) =>
    lookup(host, { family: 4, all: true }, (err, found) => {
      if (err || !found.length) return done(err ?? new Error('no address'), '', 4);
      if (!found.every((a) => may(a.address))) return done(new Error('not a public address'), '', 4);
      done(null, found[0]!.address, 4);
    });
  let to = new URL(url);
  for (let hop = 0; hop < 4; hop++) {
    if (to.protocol !== 'https:' && !(http && to.protocol === 'http:')) throw new Error('not https');
    if (to.port && !http) throw new Error('not the usual port');
    // an address instead of a name is never looked up
    const host = to.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host) && !may(host)) throw new Error('not a public address');
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      const headers = { 'user-agent': 'Mozilla/5.0 (pictures)', accept: 'image/png,image/jpeg,image/webp,image/gif' };
      (to.protocol === 'https:' ? request : plainRequest)({ hostname: host, port: to.port || undefined, path: to.pathname + to.search, headers, lookup: checked, family: 4, agent: false, signal }, resolve).on('error', reject).end();
    });
    if (res.statusCode! >= 300 && res.statusCode! < 400 && res.headers.location) {
      res.destroy();
      to = new URL(res.headers.location, to);
      continue;
    }
    res.on('error', () => {});
    const parts: Buffer[] = [];
    let bytes = 0;
    try {
      if (res.statusCode !== 200) throw new Error(`answered ${res.statusCode}`);
      if (Number(res.headers['content-length'] ?? 0) > MOST_BYTES) throw new Error('too large');
      for await (const part of res) {
        if ((bytes += (part as Buffer).length) > MOST_BYTES) throw new Error('too large');
        parts.push(part as Buffer);
      }
    } finally {
      res.destroy();
    }
    return Buffer.concat(parts);
  }
  throw new Error('too many redirects');
}

// ---------------------------------------------------------------- small and square

/** The MSU Esports shield, as in apps/web's team-logo.tsx, in the screens' own white. */
const SHIELD = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1 -1 466 541" width="466" height="541"><path fill="#f4f4f4" fill-rule="evenodd" d="M-0.5,-0.5 L-0.5,408.5 L232,539 L464.5,408.5 L464.5,-0.5 L422,-0.5 L422,383.5 L232,490 L42,383.5 L42,-0.5 Z M68,-0.5 L68,206.5 L305.5,340.5 L232,381.5 L152,337 L152,288.5 L68,241.5 L68,373.5 L232,465 L396,374 L396,304.5 L152,168.5 L152,135 L232,179 L309,136.5 L309,222.5 L396,271 L396,-0.5 L232,90.5 Z"/></svg>`,
);
const isBitmap = (b: Buffer): boolean => /^(?:\x89PNG|\xff\xd8\xff|GIF8|RIFF[^]{4}WEBP)/.test(b.toString('latin1', 0, 12));

/** What the game shows: the first frame, upright. A player's or a cover fills the square; a logo is never cut, and clear around it. */
export async function small(bytes: Buffer, kind: PictureSource['kind'], drawing = false): Promise<Buffer> {
  if (!drawing && !isBitmap(bytes)) throw new Error('not a picture the game can be given');
  const open = sharp(bytes, { limitInputPixels: MOST_PIXELS, failOn: 'error' }).timeout({ seconds: 10 }).rotate().toColourspace('srgb');
  return kind !== 'team'
    ? open.resize(SIDE, SIDE, { fit: 'cover' }).flatten({ background: '#303030' }).jpeg({ quality: 88 }).toBuffer()
    : open.resize(SIDE, SIDE, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
}

async function make({ kind, source }: PictureSource): Promise<Buffer> {
  if (kind === 'team' && source === 'msu') return small(SHIELD, kind, true);
  const id = /^\/api\/img\/([a-z0-9]{10,40})$/.exec(source)?.[1];
  if (!id) {
    if (process.env.MOD_FILES_OFFLINE === '1') throw new Error('offline');
    return small(await fetchPicture(source), kind);
  }
  const upload = await prisma.upload.findUnique({ where: { id }, select: { mime: true, bytes: true } });
  if (!upload) throw new Error('the upload is gone');
  // (nothing outside the file is ever loaded for a drawing)
  return small(Buffer.from(upload.bytes), kind, upload.mime === 'image/svg+xml');
}

// ---------------------------------------------------------------- kept on disk

const making = new Map<string, Promise<void>>();
const failed = new Map<string, number>();

async function tidy(dir: string): Promise<void> {
  const all = await Promise.all((await readdir(dir)).map(async (name) => ({ name, ...(await stat(join(dir, name)).then(({ size, mtimeMs }) => ({ size, mtimeMs })).catch(() => ({ size: 0, mtimeMs: 0 }))) })));
  let bytes = all.reduce((sum, f) => sum + f.size, 0);
  for (const f of all.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
    if (bytes <= KEPT) return;
    bytes -= f.size;
    await unlink(join(dir, f.name)).catch(() => {});
  }
}

/** The picture `id` made from `from`. Null when it cannot be had now. */
export async function servePicture(filesDir: string, id: string, from: PictureSource): Promise<Served | null> {
  const dir = join(filesDir, 'pictures'), path = join(dir, id);
  const have = () => stat(path).catch(() => null);
  const old = await have();
  if (!old || (from.source.startsWith('https:') && Date.now() - old.mtimeMs > FRESH_MS)) {
    if (!making.has(id) && (failed.get(id) ?? 0) < Date.now()) {
      making.set(id, (async () => {
        try {
          const bytes = await make(from);
          await mkdir(dir, { recursive: true });
          const part = `${path}.${randomUUID()}.part`;
          await writeFile(part, bytes);
          await rename(part, path);
          failed.delete(id);
          await tidy(dir);
        } catch (err) {
          log.info(`picture ${id}: ${err instanceof Error ? err.message : err}`);
          if (failed.size > 1000) failed.clear();
          failed.set(id, Date.now() + WAIT_MS);
        }
      })().finally(() => making.delete(id)));
    }
    // one that is only old is good enough meanwhile
    if (!old) await making.get(id);
  }
  const file = old ?? (await have());
  return file && { path, type: from.kind === 'team' ? 'image/png' : 'image/jpeg', bytes: file.size };
}
