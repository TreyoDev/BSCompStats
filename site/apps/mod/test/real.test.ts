import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { connect, createServer, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@bscs/db';
import { claimLink, loadMap, startRun, stopRun } from '@bscs/mod';
import { until } from './fake-game.js';
import { attempts, device, erin, filesDir, inState, kadence, kaiden, linkedGame, mapA, mapB, matchId, ok, organiser, poke, run, server, stateOf, trey } from './harness.js';

/**
 * Two real games (m1 and m2 of the test rig, which is not in this repo, address below) and two pretend ones in one match. The real ones reach the
 * server through a line this test cuts, slows and freezes. Not in the usual list: scripts/test-mod.sh real, about five minutes.
 */
const PORT = 39115;
const RIG = join(homedir(), 'msu-gametest');
const OUT = process.env.REAL_OUT ?? join(RIG, 'out-onefifteen');
const NAMES = ['m1', 'm2'] as const;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const inst = (n: string) => join(RIG, 'inst', n);
const events = (n: string): Array<{ at: number; ev: string; data: any }> => {
  const f = join(inst(n), 'UserData/OneFifteenTest/events.jsonl');
  return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const tell = (n: string, what: string) => writeFileSync(join(inst(n), 'UserData/OneFifteenTest/do.txt'), what);
const shot = (n: string, name: string) => { try { execFileSync(join(RIG, 'bin/shot.sh'), [n, join(OUT, `${name}.jpg`)], { env: { ...process.env, SHOT_W: '1280' } }); } catch { /* a picture is not the test */ } };
const notes: string[] = [];
const note = (s: string) => { notes.push(`${new Date().toISOString().slice(11, 23)} ${s}`); writeFileSync(join(OUT, 'notes.txt'), notes.join('\n') + '\n'); };

const line = {
  open: true, delay: 0, frozen: false, pairs: new Set<[Socket, Socket]>(),
  cut() { for (const [a, b] of this.pairs) { a.destroy(); b.destroy(); } },
};
const proxy = createServer((a) => {
  if (!line.open) return void a.destroy();
  const b = connect(server.port, '127.0.0.1');
  const pair: [Socket, Socket] = [a, b];
  line.pairs.add(pair);
  const over = () => { a.destroy(); b.destroy(); line.pairs.delete(pair); };
  for (const [from, to] of [[a, b], [b, a]] as const) {
    from.on('data', (d) => { if (!line.frozen) setTimeout(() => to.writable && to.write(d), line.delay); });
    from.on('error', over);
    from.on('close', () => setTimeout(over, line.delay));
  }
});

const hashes = { a: '450b2f57ebebb0893d3fd0a3b4b2db5221d0c102', b: '96cb41413ab0def83276c31dd2567940aade4a24' };
async function useMap(matchMapId: string, hash: string, name: string, seconds: number) {
  const folder = join(RIG, 'inst/g1/Beat Saber_Data/CustomLevels', hash);
  const mm = await prisma.matchMap.findUniqueOrThrow({ where: { id: matchMapId }, include: { poolMap: { include: { leaderboard: true } } } });
  await prisma.beatMap.update({ where: { id: mm.poolMap.leaderboard.mapId }, data: { hash, name, duration: seconds } });
  await prisma.leaderboard.update({ where: { id: mm.poolMap.leaderboardId }, data: { difficultyName: 'Hard', difficultyValue: 5, mode: 1, modeName: 'Standard' } });
  mkdirSync(join(filesDir, 'maps'), { recursive: true });
  mkdirSync(join(filesDir, 'covers'), { recursive: true });
  execFileSync('python3', ['-I', '-c', 'import sys,zipfile,os\nz=zipfile.ZipFile(sys.argv[2],"w")\nfor f in os.listdir(sys.argv[1]): z.write(os.path.join(sys.argv[1],f),f)\nz.close()', folder, join(filesDir, 'maps', `${hash}.zip`)]);
  copyFileSync(join(folder, readdirSync(folder).find((f) => /cover/i.test(f))!), join(filesDir, 'covers', hash));
}

/** Song time against real time, from the frames the driver wrote. */
function timing(n: string, song: number) {
  const rows = readFileSync(join(inst(n), `UserData/OneFifteenTest/songs/${song}.csv`), 'utf8').trim().split('\n').map((l) => l.split(',').map(Number) as [number, number, number, number, number]);
  const first = rows.findIndex((r, i) => i > 0 && r[2] > rows[i - 1]![2] && r[2] > 0);
  const on = rows.slice(first);
  // past the first second, in which every song finds its sound's own clock
  const from = on.findIndex((r) => r[0] - on[0]![0] > 1000);
  const base = on[from]![0] - on[from]![2] * 1000;
  let drift = 0, back = 0;
  const long: Array<[number, number]> = [];
  const gaps: number[] = [];
  for (let i = from + 1; i < on.length; i++) {
    if (on[i]![2] === on[i - 1]![2]) continue; // the end: the song stands still
    // the game's own first block after it was started, 3 seconds in: a frame of 60 to 80 ms, played alone and without the mod's doing just the same
    if (on[i]![2] < 2.9 || on[i]![2] > 3.2) drift = Math.max(drift, Math.abs(on[i]![0] - on[i]![2] * 1000 - base));
    if (on[i]![0] - on[i - 1]![0] > 45) long.push([+on[i]![2].toFixed(2), Math.round(on[i]![0] - on[i - 1]![0])]);
    if (on[i]![2] < on[i - 1]![2]) back++;
    gaps.push(on[i]![0] - on[i - 1]![0]);
  }
  gaps.sort((a, b) => a - b);
  return { beganAt: on[0]![1], heldMs: Math.round(on[0]![0] - rows[0]![0]), seconds: +on[on.length - 1]![2].toFixed(1), driftMs: +drift.toFixed(1), back, long, scale: [...new Set(on.map((r) => r[4]))],
    frames: gaps.length, p50: +gaps[gaps.length >> 1]!.toFixed(1), p99: +gaps[Math.floor(gaps.length * 0.99)]!.toFixed(1), worst: +gaps[gaps.length - 1]!.toFixed(1) };
}

/** The same song started without us, for what a frame costs then. ALONE_FIRST=1 does it before the match: whatever plays first also loads things. */
async function alone(song: number) {
  for (const n of NAMES) tell(n, `solo ${hashes.a}`);
  await until('both played it alone', () => NAMES.every((n) => events(n).filter((e) => e.ev === 'song.out').length === song), 180_000);
  writeFileSync(join(OUT, 'alone.json'), JSON.stringify(NAMES.map((n) => ({ n, ...timing(n, song) })), null, 1));
  note('played alone');
  await wait(4000);
}

describe.skipIf(!process.env.REAL)('real games', () => {
  beforeAll(async () => {
    mkdirSync(OUT, { recursive: true });
    await new Promise<void>((r) => proxy.listen(PORT, '127.0.0.1', r));
  });
  afterAll(() => {
    execFileSync(join(RIG, 'bin/stopgame.sh'), [...NAMES]);
    line.cut();
    proxy.close();
  });

  it('link, download, begin together, are left alone by a bad line, and stop when told', async () => {
    await useMap(mapA, hashes.a, 'Konpeito Extremists', 121);
    await useMap(mapB, hashes.b, 'Sentiment', 189);
    writeFileSync(join(inst('m2'), 'UserData/OneFifteen/device.key'), (await device(kaiden)).key);
    const fakes = await Promise.all([linkedGame(trey), linkedGame(kadence)]);
    for (const f of fakes) { f.songMs = 60_000; await inState(f, 'the match', (s) => s.match?.id === matchId); }

    // one after the other: asked for by two games at the same moment, the graphics card is refused to both
    for (const n of NAMES) {
      execFileSync(join(RIG, 'bin/launch.sh'), [n], { stdio: 'ignore' });
      await until(`${n} in the menu`, () => events(n).some((e) => e.ev === 'menu'), 120_000);
    }
    note('launched');
    await until('both games in the menu', () => NAMES.every((n) => events(n).some((e) => e.ev === 'menu')), 180_000);
    note('both in the menu');
    for (const n of NAMES) tell(n, 'room');
    const code = await until('a code', () => events('m1').findLast((e) => e.ev === 'code' && e.data)?.data as string, 20_000);
    await wait(3000);
    shot('m1', '1-code');
    expect(await claimLink(code, erin, organiser)).toMatchObject({ ok: true });
    await poke();
    await until('m1 is linked', () => events('m1').some((e) => e.ev === 'session' && e.data.includes('linked=True') && e.data.includes(matchId)), 20_000);
    note('m1 linked by code');
    await wait(3000);
    shot('m1', '2-match');
    shot('m2', '2-match-other');

    const id = await ok(loadMap(mapA, organiser));
    note('map asked for');
    await until('everyone has it', async () => {
      const r = await run(id);
      const bad = r.players.find((p) => p.state === 'failed');
      if (bad) throw new Error(`could not load: ${bad.error}`);
      return r.players.every((p) => p.state === 'loaded');
    }, 90_000);
    note('loaded by all');
    shot('m2', '3-loaded');
    if (process.env.ALONE_FIRST) await alone(1);
    await ok(startRun(id));
    await until('m1 is held', async () => (await stateOf(id, erin)).state === 'ready', 30_000);
    await wait(700);
    shot('m1', '4-held');
    await until('a start is set', async () => (await run(id)).startAt, 60_000);
    const startAt = (await run(id)).startAt!.getTime();
    note(`start set, ${startAt - Date.now()} ms ahead`);
    const at = (s: number) => wait(startAt + s * 1000 - Date.now());
    await at(10); note('line cut for 8 s'); line.open = false; line.cut();
    await at(18); line.open = true; note('line back');
    await at(28); shot('m1', '5-playing');
    await at(32); note('1.5 s late each way'); line.delay = 1500;
    await at(50); line.delay = 0; note('no delay');
    await at(56); note('frozen: open, but nothing gets through, 15 s'); line.frozen = true;
    await at(71); line.frozen = false; line.cut(); note('thawed');
    for (let i = 0; i < 6; i++) { await at(80 + i * 2); line.cut(); }
    note('cut six times in 12 s');
    await until('done', async () => (await run(id)).phase === 'done', 120_000);
    note('done');
    await wait(4000);
    shot('m1', '6-after');
    const times = NAMES.map((n) => ({ n, ...timing(n, process.env.ALONE_FIRST ? 2 : 1) }));
    const scores = await attempts(mapA);
    writeFileSync(join(OUT, 'result.json'), JSON.stringify({ startAt, times: times.map((t) => ({ ...t, offMs: t.beganAt - startAt })), scores }, null, 1));

    if (!process.env.ALONE_FIRST) await alone(2);

    const second = await ok(loadMap(mapB, organiser));
    await until('everyone has the second', async () => (await run(second)).players.every((p) => p.state === 'loaded'), 90_000);
    await ok(startRun(second));
    await until('playing', async () => (await run(second)).players.every((p) => p.state === 'playing'), 60_000);
    await wait(8000);
    await ok(stopRun(second));
    await until('both out of the song', () => NAMES.every((n) => events(n).filter((e) => e.ev === 'song.out').length === 3), 20_000);
    note('stopped the second');
    await wait(3000);
    shot('m2', '7-stopped');

    expect(scores).toHaveLength(4);
    for (const p of [erin, kaiden]) expect((await stateOf(id, p)).state).toBe('finished');
    for (const t of times) {
      expect(t.scale).toEqual([1]);
      expect(t.back).toBe(0);
      expect(t.driftMs).toBeLessThan(60);
      expect(Math.abs(t.beganAt - startAt)).toBeLessThan(80);
    }
    expect((await attempts(mapB)).length).toBe(0);
  }, 600_000);
});
