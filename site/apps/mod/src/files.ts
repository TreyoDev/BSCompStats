import { createWriteStream } from 'node:fs';
import { mkdir, open, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';
import { prisma } from '@bscs/db';

/**
 * Maps and covers, kept on our own disk after the first request, so everyone
 * gets the same file and a match does not depend on another site being up.
 */
const HOSTS = /(^|\.)(beatsaver\.com|beatleader\.com|beatleader\.xyz)$/;
const LIMIT = 200 * 1024 * 1024;
const fetching = new Map<string, Promise<string | null>>();

export interface Served { path: string; type: string; bytes: number }

async function good(path: string, zip: boolean): Promise<number | null> {
  try {
    const { size } = await stat(path);
    if (!size) return null;
    if (!zip) return size;
    // a zip ends with its directory: a download cut short has none
    const f = await open(path);
    try {
      const tail = Buffer.alloc(Math.min(size, 65_557));
      await f.read(tail, 0, tail.length, size - tail.length);
      return tail.includes(Buffer.from('PK\x05\x06', 'latin1')) ? size : null;
    } finally {
      await f.close();
    }
  } catch {
    return null;
  }
}

async function download(urls: string[], to: string, zip: boolean): Promise<string | null> {
  for (const url of urls) {
    const part = `${to}.${randomUUID()}.part`;
    try {
      if (process.env.MOD_FILES_OFFLINE === '1') return null;
      const { protocol, hostname } = new URL(url);
      if (protocol !== 'https:' || !HOSTS.test(hostname)) continue;
      const res = await fetch(url, { signal: AbortSignal.timeout(90_000) });
      if (!res.ok || !res.body || Number(res.headers.get('content-length') ?? 0) > LIMIT) continue;
      await pipeline(Readable.fromWeb(res.body as never), createWriteStream(part));
      if ((await good(part, zip)) === null) continue;
      await rename(part, to);
      return to;
    } catch {
      // the next address, or none
    }
  }
  return null;
}

/** A map ("maps/<hash>.zip") or its cover ("covers/<hash>"). Only maps the site knows. */
export async function serveFile(dir: string, kind: 'maps' | 'covers', hash: string): Promise<Served | null> {
  const zip = kind === 'maps';
  const type = zip ? 'application/zip' : 'image/jpeg';
  const path = join(dir, kind, zip ? `${hash}.zip` : hash);
  const have = await good(path, zip);
  if (have !== null) return { path, type, bytes: have };

  let job = fetching.get(path);
  if (!job) {
    job = (async () => {
      const map = await prisma.beatMap.findFirst({ where: { hash: { equals: hash, mode: 'insensitive' } }, select: { downloadUrl: true, coverImage: true } });
      if (!map) return null;
      await mkdir(join(dir, kind), { recursive: true });
      const cdn = `https://r2cdn.beatsaver.com/${hash}.${zip ? 'zip' : 'jpg'}`;
      // the address with the hash in it can only ever be this version of the map
      return download(zip ? [cdn, map.downloadUrl ?? ''].filter(Boolean) : [map.coverImage ?? '', cdn].filter(Boolean), path, zip);
    })().finally(() => fetching.delete(path));
    fetching.set(path, job);
  }
  if (!(await job)) return null;
  const bytes = await good(path, zip);
  return bytes === null ? null : { path, type, bytes };
}
