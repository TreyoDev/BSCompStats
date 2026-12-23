import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { prisma } from '@bscs/db';
import { readPlayBatch, unwrapForViewer, type PlayBatch } from '@bscs/mod';
import { pause, until, type FakeGame } from './fake-game.js';
import { attempts, erin, fixture, inState, kadence, kaiden, linkedGame, loadedBy, mapA, matchId, organiser, restart, run, server, trey } from './harness.js';

/**
 * All of it together, but for the game and the picture on the screen: an organiser presses the site's buttons, four games play (SIMS: the
 * real mods' own code), lines drop and the server restarts, the real overlay server follows the match, and the replays end up on
 * the match page. scripts/test-overlay.sh runs it: it needs the site, and the overlay's folder beside this repository.
 */
const SITE = process.env.TEST_APP_URL!;
const PORT = 18_095;
const container = `one-fifteen-test-overlay-${process.pid}`;
let overlay: ChildProcess | null = null;
afterEach(() => { if (overlay) spawnSync('docker', ['stop', '-t', '2', container]); });

function startOverlay() {
  const data = mkdtempSync(join(tmpdir(), 'overlay-'));
  chmodSync(data, 0o777);
  const { slug } = fixture.tournament;
  writeFileSync(join(data, 'bscompstats.json'), JSON.stringify({ match: matchId, tournament: slug, configured: slug }));
  const env = { KIT_DATA: '/data', PORT, HOST_CODE: 'testtesttest', KIT_SOURCE: 'bscompstats', BSCS_URL: SITE, BSCS_MOD_URL: `ws://127.0.0.1:${server.port}/mod/watch`, BSCS_KEY: fixture.keys.organiserRead, BSCS_TOURNAMENT: slug, NO_COLOR: 1 };
  overlay = spawn('docker', ['run', '--rm', '--name', container, '--network', 'host', '-m', '1g', '-v', `${process.env.OVERLAY_DIR}:/o:ro`, '-v', `${data}:/data`, '-v', 'one-fifteen-test-deno:/deno-dir', '-w', '/o',
    ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), 'denoland/deno:alpine-2.5.6', 'deno', 'run', '-A', 'server/main.ts'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const said = { text: '' };
  overlay.stdout!.on('data', (d) => { said.text += d; });
  overlay.stderr!.on('data', (d) => { said.text += d; });
  return said;
}

/** What web/engine/play.js does in an overlay page: takes every player's batches, and says what it has when it comes back. */
class Page {
  run = '';
  pictures: Record<string, PlayBatch[]> = {};
  wrong = 0;
  ws: WebSocket | null = null;
  connect() {
    const ws = (this.ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/play`));
    ws.on('error', () => {});
    ws.on('open', () => ws.send(JSON.stringify({ runId: this.run, have: Object.fromEntries(Object.entries(this.pictures).map(([id, l]) => [id, l.length])) })));
    ws.on('message', (raw, binary) => {
      if (!binary) {
        const m = JSON.parse(String(raw));
        if (m.runId !== this.run) this.pictures = {};
        this.run = m.runId;
        for (const [id, l] of Object.entries(this.pictures)) l.length = Math.min(l.length, m.from?.[id] ?? 0);
        return;
      }
      const { playerId, batch } = unwrapForViewer(raw as Buffer)!;
      const b = readPlayBatch(batch)!;
      const list = (this.pictures[playerId] ??= []);
      if (b.seq === list.length) list.push(b); else this.wrong++;
    });
    return this;
  }
}

it('a match from the site’s buttons to the overlay and the replays, with lines dropping', async () => {
  await prisma.tournament.update({ where: { id: fixture.tournament.id }, data: { storeReplays: true } });
  const said = startOverlay();
  const sims = (process.env.SIMS ?? '').split(',').filter(Boolean);
  const all: FakeGame[] = [];
  const players = [erin, trey, kaiden, kadence];
  for (const [i, p] of players.entries()) {
    if (sims.length) process.env.SIM = sims[i % sims.length]!; else delete process.env.SIM;
    const g = await linkedGame(p);
    Object.assign(g, { songMs: 25_000, uploads: true, batchMs: 250 });
    all.push(g);
  }
  await Promise.all(all.map((g) => inState(g, 'the match', (s) => s.match?.id === matchId)));

  const states: any[] = [];
  let watching: WebSocket | null = null;
  await until('the overlay is up', () => fetch(`http://127.0.0.1:${PORT}/healthz`).then((r) => r.ok, () => false), 60_000).catch((e) => { throw new Error(`${e.message}\n${said.text}`); });
  watching = new WebSocket(`ws://127.0.0.1:${PORT}/ws/overlay`);
  watching.on('message', (raw) => { const m = JSON.parse(String(raw)); if (m.type === 'state') states.push(m); });
  const page = new Page().connect();

  // the site's own buttons, as a browser presses them
  const cookie = (await fetch(`${SITE}/api/dev/login?as=${organiser}`, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0]!;
  const path = `${SITE}/t/${fixture.tournament.slug}/match/${matchId}?view=detailed`;
  const press = async (what: string) => {
    const html = await (await fetch(path, { headers: { cookie } })).text();
    const form = (html.match(/<form[\s\S]*?<\/form>/g) ?? []).find((f) => f.includes(`value="${what}"`) && f.includes('name="do"'));
    if (!form) throw new Error(`no "${what}" on the match page`);
    const body = new FormData();
    for (const [t] of form.matchAll(/<input[^>]*>/g)) body.append(/name="([^"]*)"/.exec(t)?.[1] ?? '', /value="([^"]*)"/.exec(t)?.[1] ?? '');
    const to = decodeURIComponent((await fetch(path, { method: 'POST', body, headers: { cookie, origin: SITE }, redirect: 'manual' })).headers.get('location') ?? '');
    expect(to).not.toContain('error');
  };
  await press('load');
  const { id } = await until('a run', () => prisma.modRun.findFirst({ where: { matchMapId: mapA } }));
  await loadedBy(id);
  await press('start');
  await until('all playing', () => all.every((g) => g.song?.began), 20_000);

  await pause(3000);
  all[0]!.drop();
  await pause(2000);
  all[1]!.drop(true);
  await pause(1500);
  all[1]!.autoReconnect = true;
  all[1]!.connect();
  await pause(2500);
  await restart(500);
  await pause(3000);
  page.ws!.terminate();
  await pause(500);
  page.connect();
  await until('done', async () => (await run(id)).phase === 'done', 40_000);
  const whole = (p: string) => page.pictures[p]?.at(-1)?.last === true;
  await until('every picture on the page, whole', () => page.run === id && players.every(whole), 15_000).catch((e) => { throw new Error(`${e.message}\n${said.text}`); });
  await pause(8000); // the end of the song as the overlay shows it
  watching.close();
  page.ws!.close();

  // the songs: nothing that happened to the lines touched them, and all began together
  for (const g of all) {
    expect(g.songs).toHaveLength(1);
    expect(Math.abs(g.songs[0]!.ended! - g.songs[0]!.began! - 25_000)).toBeLessThan(150);
  }
  const began = all.map((g) => g.songs[0]!.began!);
  expect(Math.max(...began) - Math.min(...began)).toBeLessThan(60);

  // the pictures: from the first batch to the last, without a hole
  expect(page.wrong).toBe(0);
  for (const p of players) {
    const list = page.pictures[p]!;
    expect(list[0]!.begin).not.toBeNull();
    expect(list.every((b, i) => b.seq === i && (i === 0 || b.from === list[i - 1]!.to))).toBe(true);
    expect(list.at(-1)!.to).toBeGreaterThan(24.9);
  }

  // the numbers on screen are those of the song time on screen, for everyone, all through the drops
  let looked = 0, worst = 0;
  const zeros = new Set<number>();
  for (const s of states) {
    if (s.play?.runId !== id || !s.play.zeroAt) continue;
    zeros.add(s.play.zeroAt);
    const time = (s.now + s.play.clock - s.play.zeroAt) / 1000;
    if (time < 1 || time > 24) continue;
    expect(s.show.scene).toBe('match');
    for (const [i, shown] of [...s.data.a.players, ...s.data.b.players].entries()) {
      expect(shown.playId).toBe(players[i]);
      const numbers = page.pictures[players[i]!]!.flatMap((b) => b.numbers);
      // which moment of the song has this score: at most as far away as the state was old
      const same = numbers.filter((n) => n.score === shown.score).map((n) => n.time);
      const next = numbers.find((n) => n.score > shown.score)?.time ?? 99;
      const off = same.length ? Math.max(0, Math.min(...same) - time, time - next) : 99;
      worst = Math.max(worst, off);
      looked++;
    }
  }
  console.log(`${looked} scores on screen looked at, the worst was ${Math.round(worst * 1000)} ms off its song time`);
  expect(looked).toBeGreaterThan(200);
  expect(worst).toBeLessThan(0.5);
  expect(zeros.size).toBe(1);

  // the results and the replays, on the match page
  expect((await attempts()).map((a) => a.source)).toEqual(['MOD', 'MOD', 'MOD', 'MOD']);
  await until('four replays', async () => (await prisma.replayFile.count({ where: { modRunId: id } })) === 4, 30_000);
  const html = await (await fetch(path, { headers: { cookie } })).text();
  const { match } = (await (await fetch(`${SITE}/api/v1/matches/${matchId}`, { headers: { authorization: `Bearer ${fixture.keys.organiserRead}` } })).json()) as { match: any };
  const scores = Object.values(match.plannedMaps[0].scores).flat() as any[];
  expect(scores).toHaveLength(4);
  for (const s of scores) {
    const row = await prisma.replayFile.findFirstOrThrow({ where: { modRunId: id, playerId: s.playerId } });
    expect(s.replay).toMatchObject({ id: row.id, source: 'MOD' });
    expect(html).toContain(`/api/replays/${row.id}`);
    const file = Buffer.from(await (await fetch(s.replay.download)).arrayBuffer());
    expect(createHash('sha256').update(file).digest('hex')).toBe(row.sha256);
    expect(file.readInt32LE(0)).toBe(0x442d3d69);
  }
}, 240_000);
