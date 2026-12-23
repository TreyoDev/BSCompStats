/**
 * Kept replays: the worker's code writing them (the real functions, against the
 * test database and a temporary folder) and the running site handing them out.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { replayPath } from '@bscs/core/match';
import { sampleBsor, sampleTarf } from '../../worker/src/replays/samples.js';

const BASE = process.env.TEST_APP_URL ?? 'http://127.0.0.1:3110';
const F = JSON.parse(readFileSync(process.env.FIXTURE_FILE ?? 'apps/web/test/.fixture.json', 'utf8'));
const DIR = process.env.REPLAY_DIR!;
const prisma = new PrismaClient();
const now = Math.floor(Date.now() / 1000);

// BeatLeader, as far as these tests need it. Everything else goes out for real (the site and the TA stand-in below).
let attempts: unknown[] = [];
let blFile: Buffer = Buffer.alloc(0);
const blAsked: string[] = [];
const realFetch = globalThis.fetch;
vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!/^https:\/\/[^/]*beatleader\./.test(url)) return realFetch(input, init);
  blAsked.push(url);
  if (url.includes('cdn.')) return new Response(new Uint8Array(blFile));
  return Response.json(attempts);
});
const { keepReplay, removeDeleted } = await import('../../worker/src/replays/store.js');
const { noteTaRun } = await import('../../worker/src/replays/ta-run.js');
const { take, sweepOnce } = await import('../../worker/src/replays/ta.js');
const { fillFromBeatLeader } = await import('../../worker/src/replays/beatleader.js');
const { readReplay } = await import('../../worker/src/replays/formats.js');
const { getPublisher } = await import('../../worker/src/bus.js');

const signIn = async (userId: string) => {
  const res = await realFetch(`${BASE}/api/dev/login?as=${userId}`, { redirect: 'manual' });
  return res.headers.get('set-cookie')!.split(';')[0]!;
};
const page = async (path: string, cookie = '') => {
  const res = await realFetch(BASE + path, { headers: { cookie } });
  return { status: res.status, html: await res.text() };
};
/** The hidden fields of the page's form that has this field, as a browser would send them. */
function form(html: string, name: string, value: string): Record<string, string> {
  for (const f of html.match(/<form[\s\S]*?<\/form>/g) ?? []) {
    const fields = Object.fromEntries(
      [...f.matchAll(/<input[^>]*>/g)].map(([tag]) => [/name="([^"]*)"/.exec(tag)?.[1] ?? '', /value="([^"]*)"/.exec(tag)?.[1] ?? '']),
    );
    if (fields[name] === value) return fields;
  }
  throw new Error(`no form with ${name}=${value}`);
}
const send = (path: string, fields: Record<string, string>, cookie = '') => {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.append(k, v);
  return realFetch(BASE + path, { method: 'POST', body, headers: { cookie, origin: BASE }, redirect: 'manual' });
};

const tId = F.tournament.id as string;
const allow = (on: boolean, id = tId) => prisma.tournament.update({ where: { id }, data: { storeReplays: on } });
let map: { id: string; matchId: string; hash: string };
let player: { id: string; beatLeaderId: string };
let other: { id: string; beatLeaderId: string };
let ta: Server;
let taFile: Buffer = Buffer.alloc(0);
let taAuth: string | undefined;
let taUrl = '';
let taList: unknown[] = [];

const client = { getReplays: async () => ({ type: 1, details: { oneofKind: 'getReplays', getReplays: { replays: taList, totalCount: taList.length } } }) };
const session = () => ({ tournamentId: tId, slug: 'test', ta: client, taTournament: 'x', ready: true, token: 'the-token' }) as never;
const recording = (over: Record<string, unknown> = {}) => ({
  guid: 'g1', matchId: 'ta-1', platformId: player.beatLeaderId, playerName: 'Name in game', downloadUrl: taUrl, size: 10n, ...over,
});
// (as the real games send them: the score is only in the events)
const tarf = ({ score = 800_000, ...over }: { score?: number; hash?: string } = {}) =>
  sampleTarf({ playerId: player.beatLeaderId, hash: map.hash, score, recordedAt: (now - 1000) * 1000, footer: false, scoreEvents: [[100, 115], [60_000_000, score]], ...over });
const kept = (where = {}) => prisma.replayFile.findMany({ where: { deletedAt: null, ...where }, orderBy: { createdAt: 'asc' } });
const attempt = (p: typeof player, over: Record<string, unknown> = {}) =>
  prisma.matchMapAttempt.create({
    data: { matchMapId: map.id, playerId: p.id, teamId: F.teams.Maroon.id, attempt: 1, score: 800_000, accuracy: 0.9, source: 'TA', timeset: now - 900, ...over },
  });

beforeAll(async () => {
  await allow(false);
  ta = createServer((req, res) => {
    taAuth = req.headers.authorization;
    res.end(taFile);
  }).listen(0, '127.0.0.1');
  await new Promise((r) => ta.once('listening', r));
  taUrl = `http://127.0.0.1:${(ta.address() as AddressInfo).port}/f`;

  const poolMap = await prisma.poolMap.findFirstOrThrow({ where: { poolId: F.pools.group }, include: { leaderboard: { include: { map: true } } }, orderBy: { order: 'asc' } });
  const lb = poolMap.leaderboard;
  // the reader takes only what a real hash looks like
  const hash = 'c0'.repeat(20);
  await prisma.beatMap.update({ where: { id: lb.map.id }, data: { hash } });
  const ids = Object.values(F.teams.Maroon.players) as string[];
  [player, other] = (await Promise.all(ids.slice(0, 2).map((id) => prisma.player.findUniqueOrThrow({ where: { id }, select: { id: true, beatLeaderId: true } })))) as [typeof player, typeof other];
  const match = await prisma.match.create({
    data: {
      tournamentId: tId, name: 'Replay match', poolId: F.pools.group, teamAId: F.teams.Maroon.id, teamBId: F.teams.White.id, format: {},
      maps: {
        create: {
          poolMapId: poolMap.id, order: 1, createdAt: new Date((now - 2000) * 1000), runOpenedAt: new Date((now - 2000) * 1000), scoresClosedAt: new Date((now - 890) * 1000),
          lineups: { create: { teamId: F.teams.Maroon.id, slots: { create: [player, other].map((p, i) => ({ playerId: p.id, slot: i })) } } },
        },
      },
    },
    include: { maps: true },
  });
  map = { id: match.maps[0]!.id, matchId: match.id, hash };
  await noteTaRun('ta-1', map.id, 1);
  await prisma.taRun.update({ where: { taMatchId: 'ta-1' }, data: { createdAt: new Date((now - 1100) * 1000) } });
  await attempt(player);
});
afterAll(async () => {
  ta?.close();
  getPublisher().disconnect();
  await prisma.$disconnect();
});

describe('a tournament that is not allowed to keep replays', () => {
  it('keeps nothing, whichever way a replay comes', async () => {
    expect((await prisma.tournament.findUniqueOrThrow({ where: { id: tId } })).storeReplays, 'switched off').toBe(false);
    taFile = tarf();
    taList = [recording()];
    await take(session(), { tournamentId: 'x', replay: recording(), stored: false, data: tarf() } as never);
    await take(session(), { tournamentId: 'x', replay: recording(), stored: true, data: new Uint8Array() } as never);
    await sweepOnce(session(), client as never);
    expect(await fillFromBeatLeader()).toBe(0);
    const bytes = tarf();
    expect(await keepReplay({ tournamentId: tId, source: 'TA', bytes, facts: readReplay(bytes), run: null })).toBeNull();
    expect(await prisma.replayFile.count()).toBe(0);
    expect(taAuth, 'not even fetched').toBeUndefined();
    expect(blAsked).toEqual([]);
  });
});

describe('allowing it', () => {
  it('is for site admins only', async () => {
    const admin = await signIn(F.users.admin);
    const { html } = await page('/admin/replays', admin);
    const fields = form(html, 'tournamentId', tId);
    expect(fields.on).toBe('true');

    // the tournament's own owner, and someone signed out, sending the very same request
    const organiser = await signIn(F.users.organiser);
    expect((await page('/admin/replays', organiser)).html).not.toContain('Keep replays');
    // an admin viewing the site as the organiser sees what the organiser does
    const as = `${admin}; bscs-view-as=${F.users.organiser}`;
    expect((await page('/admin/replays', as)).html).not.toContain('Keep replays');
    const front = (await page('/', as)).html;
    expect(front).toContain('Viewing the site as');
    expect(front).not.toContain('href="/admin/replays"');
    await send('/admin/replays', fields, organiser);
    await send('/admin/replays', fields);
    expect((await prisma.tournament.findUniqueOrThrow({ where: { id: tId } })).storeReplays).toBe(false);

    const others = () => prisma.tournament.findMany({ where: { id: { not: tId } }, select: { id: true, storeReplays: true }, orderBy: { id: 'asc' } });
    const before = await others();
    await send('/admin/replays', fields, admin);
    expect((await prisma.tournament.findUniqueOrThrow({ where: { id: tId } })).storeReplays).toBe(true);
    expect(await others(), 'only that one').toEqual(before);
  });
});

describe("TournamentAssistant's recordings", () => {
  it('are fetched, kept once, and put on the match run', async () => {
    taFile = tarf();
    taList = [recording()];
    await take(session(), { tournamentId: 'x', replay: recording(), stored: true, data: new Uint8Array() } as never);
    expect(taAuth).toBe('Bearer the-token');
    await sweepOnce(session(), client as never);
    const [row, ...more] = await kept();
    expect(more).toEqual([]);
    expect(row).toMatchObject({ matchMapId: map.id, playerId: player.id, attempt: 1, source: 'TA', taGuid: 'g1', score: 800_000, matchName: 'Replay match', bytes: taFile.length });
    expect(readFileSync(replayPath(DIR, row!.id, 'TA')).equals(taFile)).toBe(true);
  });
  it('made before keeping was allowed are fetched from TA\'s list, if of a match this site ran', async () => {
    // both only ever seen in the list: the message came while nothing was kept
    taFile = tarf({ score: 799_000 });
    taList = [recording({ guid: 'g-missed' }), recording({ guid: 'g-elsewhere', matchId: 'not-ours' })];
    await sweepOnce(session(), client as never);
    expect(await kept({ taGuid: 'g-missed' })).toMatchObject([{ matchMapId: map.id, attempt: 1, playerId: player.id }]);
    expect(await kept({ taGuid: 'g-elsewhere' })).toEqual([]);
    await prisma.replayFile.deleteMany({ where: { taGuid: 'g-missed' } });
    taFile = tarf();
    taList = [recording()];
  });
  it('sent inside the message are kept too, and are not put on a run they are not of', async () => {
    const push = (over: Record<string, unknown>, data: Buffer) => take(session(), { tournamentId: 'x', replay: recording({ guid: '', ...over }), stored: false, data } as never);
    await push({}, tarf({ hash: 'dd'.repeat(20), score: 1 }));
    await push({ platformId: '999' }, tarf({ score: 2 }));
    await push({ matchId: '' }, tarf({ score: 3 }));
    const loose = await kept({ matchMapId: null });
    expect(loose.map((r) => r.score)).toEqual([1, 2, 3]);
    await expect(push({}, tarf({ score: 4 }).subarray(0, 100))).rejects.toThrow();
    expect(await kept({ score: 4 })).toEqual([]);
  });
});

describe('watching and downloading', () => {
  it('is open to everyone, and from the viewer\'s own site', async () => {
    const row = (await kept({ matchMapId: map.id }))[0]!;
    const res = await realFetch(`${BASE}/api/replays/${row.id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('content-disposition')).toMatch(/\.tarf"$/);
    expect(Buffer.from(await res.arrayBuffer()).equals(taFile)).toBe(true);

    const { html } = await page(`/t/${F.tournament.slug}/match/${map.matchId}`);
    expect(html).toContain(`/api/replays/${row.id}`);
    expect(html, 'no delete for the public').not.toContain('replayId');
    expect((await page(`/t/${F.tournament.slug}/match/${map.matchId}?view=detailed`, await signIn(F.users.organiser))).html, 'nor for its staff').not.toContain('name="replayId"');
    expect((await page(`/t/${F.tournament.slug}/match/${map.matchId}?view=detailed`, await signIn(F.users.admin))).html, 'only for site admins').toContain('name="replayId"');
  });
  it('answers nonsense with 404', async () => {
    for (const id of ['nope', '..%2f..%2fetc%2fpasswd', '0f8fad5b-d9cb-469f-a165-70867728950e']) expect((await realFetch(`${BASE}/api/replays/${id}`)).status, id).toBe(404);
  });
  it('follows a private tournament: its people, or a link one of them was given', async () => {
    const row = (await kept({ matchMapId: map.id }))[0]!;
    const url = `${BASE}/api/replays/${row.id}`;
    await prisma.tournament.update({ where: { id: tId }, data: { isPublic: false } });
    try {
      expect((await realFetch(url)).status).toBe(404);
      expect((await realFetch(url, { headers: { cookie: await signIn(F.users.outsider) } })).status).toBe(404);
      const cookie = await signIn(F.users.viewer);
      expect((await realFetch(url, { headers: { cookie } })).status).toBe(200);
      const key = new RegExp(`${row.id}\\?k=([\\w.-]+)`).exec((await page(`/t/${F.tournament.slug}/match/${map.matchId}`, cookie)).html)![1]!;
      expect((await realFetch(`${url}?k=${key}`)).status, 'as the viewer fetches it').toBe(200);
      expect((await realFetch(`${url}?k=${key.slice(0, -2)}`)).status).toBe(404);
      expect((await realFetch(`${url}?k=1${key}`)).status, 'another time').toBe(404);
      const second = (await kept({ matchMapId: null }))[0]!;
      expect((await realFetch(`${BASE}/api/replays/${second.id}?k=${key}`)).status, 'another replay').toBe(404);
    } finally {
      await prisma.tournament.update({ where: { id: tId }, data: { isPublic: true } });
    }
  });
});

describe("BeatLeader's replay, where TA left none", () => {
  const run = (over = {}) => ({
    id: 5, time: 60, timeset: now - 905, timepost: now - 903, baseScore: 800_000, modifiers: '', replay: 'https://cdn.replays.beatleader.com/5.bsor', ...over,
  });
  const file = (over = {}) => sampleBsor({ playerId: other.beatLeaderId, hash: map.hash, score: 800_000, recordedAt: (now - 1000) * 1000, ...over });
  const later = (n: number) => Date.now() + n * 31 * 60_000; // past the pause between two tries

  it('is not used on any doubt', async () => {
    await attempt(other);
    let n = 0;
    for (const [why, a, f] of [
      ['no such run', [], file()],
      ['another score', [run({ baseScore: 850_000 })], file()],
      ['played the day before', [run({ timeset: now - 90_000, timepost: now - 90_000 })], file()],
      ['two that fit', [run(), run({ id: 6 })], file()],
      ['a file of another player', [run()], file({ playerId: player.beatLeaderId })],
      ['a file with another score', [run()], file({ score: 850_000 })],
      ['a file of another map', [run()], file({ hash: 'ee'.repeat(20) })],
      ['a practice file', [run()], file({ practice: true })],
    ] as Array<[string, unknown[], Buffer]>) {
      [attempts, blFile] = [a, f];
      expect(await fillFromBeatLeader(later(n++)), why).toBe(0);
    }
    expect(await kept({ source: 'BL' })).toEqual([]);
    expect(blAsked.length, 'it was asked').toBeGreaterThan(0);
  });
  it('is kept when it is the very same play, and only for the player without one', async () => {
    attempts = [run(), run({ id: 6, baseScore: 850_000, timeset: now - 90_000, timepost: now - 90_000 })];
    blFile = file();
    expect(await fillFromBeatLeader(later(20))).toBe(1);
    const rows = await kept({ source: 'BL' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ playerId: other.id, matchMapId: map.id, attempt: 1 });
    expect(await fillFromBeatLeader(later(22))).toBe(0);
    const { html } = await page(`/t/${F.tournament.slug}/match/${map.matchId}`);
    expect(html).toContain(encodeURIComponent(`/api/replays/${rows[0]!.id}`));
  });
  it('never links a pulled score to a run from outside the map', async () => {
    const replayUrl = 'https://cdn.replays.beatleader.com/77.bsor';
    const mine = { matchMapId: map.id, playerId: other.id };
    await prisma.replayFile.updateMany({ where: { playerId: other.id }, data: { attempt: 9 } });
    const shows = async (timeset: number) => {
      await prisma.matchMapAttempt.updateMany({ where: mine, data: { source: 'AUTO', replayUrl, beatLeaderScoreId: 77, timeset } });
      return (await page(`/t/${F.tournament.slug}/match/${map.matchId}`)).html;
    };
    expect(await shows(now - 90_000)).not.toContain('77.bsor');
    const html = await shows(now - 900);
    expect(html).toContain('77.bsor');
    expect(html, 'by its file, not by a score id that can move on').not.toContain('scoreId=77');
    await prisma.replayFile.updateMany({ where: { playerId: other.id }, data: { attempt: 1 } });
  });
});

describe('deleting', () => {
  it('is for site admins only, and for good', async () => {
    const row = (await kept({ matchMapId: map.id, source: 'TA' }))[0]!;
    const path = replayPath(DIR, row.id, 'TA');
    const admin = await signIn(F.users.admin);
    const fields = form((await page('/admin/replays', admin)).html, 'replayId', row.id);
    await send('/admin/replays', fields, await signIn(F.users.organiser));
    await send('/admin/replays', fields);
    expect(await kept({ id: row.id })).toHaveLength(1);

    await send('/admin/replays', fields, admin);
    expect(await kept({ id: row.id })).toHaveLength(0);
    expect((await realFetch(`${BASE}/api/replays/${row.id}`)).status, 'gone at once').toBe(404);
    expect(existsSync(path)).toBe(true);
    expect(await removeDeleted()).toBe(1);
    expect(existsSync(path)).toBe(false);

    // still in TA's list, and TA may send it again: it stays deleted
    await sweepOnce(session(), client as never);
    await take(session(), { tournamentId: 'x', replay: recording({ guid: '' }), stored: false, data: taFile } as never);
    expect(await kept({ matchMapId: map.id, source: 'TA' })).toEqual([]);
  });
  it('a match does not delete its replays', async () => {
    const before = await kept();
    await prisma.match.delete({ where: { id: map.matchId } });
    const after = await kept();
    expect(after.map((r) => r.id)).toEqual(before.map((r) => r.id));
    expect(after.every((r) => r.matchMapId === null && existsSync(replayPath(DIR, r.id, r.source)))).toBe(true);
  });
});
