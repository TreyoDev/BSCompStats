/**
 * One real game (m1 of the test rig, which is not in this repo) and three simulated ones on the live site, in a match with a real pool, with a copy of the
 * overlay; pictures of both at every step. live-ui.ts <setup.json> <pools.json> <ctl.sh> <shot.py> <out>   POOL=7|11, STOP_AFTER seconds
 */
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeGame, pause, until } from './fake-game.js';

const [setup, pools] = [2, 3].map((i) => JSON.parse(readFileSync(process.argv[i]!, 'utf8')));
const [ctlSh, shotPy, OUT] = process.argv.slice(4) as [string, string, string];
const SITE = 'https://bs.treyo.dev', PORT = 18_097, POOL = Number(process.env.POOL ?? 7), STOP = Number(process.env.STOP_AFTER ?? 0), SONG = process.env.SONG;
const match = pools.matches.find((m: any) => m.pool === POOL), order = Math.max(0, match.songs.findIndex((s: any) => s.name === SONG));
const RIG = join(homedir(), 'msu-gametest'), I = join(RIG, 'inst/m1');
mkdirSync(OUT, { recursive: true });
const ctl = (op: string) => new Promise<any>((ok, no) => execFile(ctlSh, [op], { maxBuffer: 1e7 }, (e, out, err) => (e ? no(new Error(err.slice(0, 500))) : ok(JSON.parse(out)))));
const say = (s: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${s}`);
const events = () => { const f = join(I, 'UserData/OneFifteenTest/events.jsonl'); return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; };
const last = (ev: string) => events().filter((e) => e.ev === ev).at(-1), count = (ev: string) => events().filter((e) => e.ev === ev).length;
const tell = async (what: string) => { const f = join(I, 'UserData/OneFifteenTest/do.txt'), n = count('do'); writeFileSync(f, what); await until(what, () => count('do') > n, 10_000); };
const gameShot = (n: string) => { try { execFileSync(join(RIG, 'bin/shot.sh'), ['m1', join(OUT, `game-${n}.png`)], { env: { ...process.env, SHOT_W: '1920' }, stdio: 'ignore' }); } catch { say(`no picture ${n}`); } };
const overlayShot = (n: string, wait = 4) => new Promise<void>((ok) => execFile('python3', [shotPy, `http://127.0.0.1:${PORT}/overlay`, join(OUT, `overlay-${n}.png`), '1920', '1080', String(wait)], { timeout: 60_000 }, (e) => { if (e) say(`no overlay picture ${n}`); ok(); }));
const action = (a: object) => fetch(`http://127.0.0.1:${PORT}/api/action`, { method: 'POST', headers: { authorization: 'Bearer testtesttest', 'content-type': 'application/json' }, body: JSON.stringify(a) }).then((r) => r.json());

const roster = (red: boolean) => [...setup.players.slice(red ? 0 : 2, red ? 2 : 4), ...pools.added.slice(red ? 0 : 2, red ? 2 : 4)];
const playing = [...roster(true).slice(order % 2 ? 2 : 0, order % 2 ? 4 : 2), ...roster(false).slice(order % 2 ? 2 : 0, order % 2 ? 4 : 2)];
const data = mkdtempSync(join(tmpdir(), 'overlay-live-')); chmodSync(data, 0o777);
writeFileSync(join(data, 'bscompstats.json'), JSON.stringify({ match: match.matchId, tournament: setup.slug, configured: setup.slug }));
const envFile = `${data}.env`;
writeFileSync(envFile, Object.entries({ KIT_DATA: '/data', PORT, HOST_CODE: 'testtesttest', KIT_SOURCE: 'bscompstats', BSCS_URL: SITE, BSCS_KEY: setup.apiKey, BSCS_TOURNAMENT: setup.slug, CHROVIEWER_URL: 'https://viewer{n}.treyo.dev', NO_COLOR: 1 }).map(([k, v]) => `${k}=${v}`).join('\n'), { mode: 0o600 });
const container = `one-fifteen-live-ui-${process.pid}`;
let said = '', bad = 0;
const games: FakeGame[] = [];
let pings: NodeJS.Timeout | null = null;
try {
  await ctl(`only ${match.matchId}`);
  const o = spawn('docker', ['run', '--rm', '--name', container, '--network', 'host', '-m', '1g', '-v', `${process.env.OVERLAY_DIR}:/o:ro`, '-v', `${data}:/data`, '-v', 'one-fifteen-test-deno:/deno-dir', '-w', '/o', '--env-file', envFile, 'denoland/deno:alpine-2.5.6', 'deno', 'run', '-A', 'server/main.ts'], { stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [o.stdout!, o.stderr!]) s.on('data', (d) => { said += d; });
  // the real game signs in as the first of them, the way a linked game does
  writeFileSync(join(I, 'UserData/OneFifteen/device.key'), playing[0].key, { mode: 0o600 });
  execFileSync(join(RIG, 'bin/launch.sh'), ['m1'], { stdio: 'ignore', env: { ...process.env, GS_W: '1920', GS_H: '1080', GS_R: '60' } });
  for (const p of playing.slice(1)) { const g = new FakeGame('wss://bs.treyo.dev/mod/ws', p.key, p.name); Object.assign(g, { songMs: Number(process.env.SONG_MS ?? 118_000), uploads: true, batchMs: 250, loadMs: 3000 }); games.push(g.connect()); }
  pings = setInterval(() => games.forEach((g) => g.say({ type: 'ping', t: Date.now() })), 2000);
  await until('menu', () => count('menu') > 0, 180_000);
  await pause(5000); await tell('hands saber'); await tell('room');
  await until('the game has the match', () => last('session')?.data.includes(match.matchId), 30_000);
  say(`the real game is ${playing[0].name}, signed in through the public name`);
  await pause(5000); gameShot('1-room');
  for (const scene of ['intro', 'picks', 'ready', 'schedule', 'final']) { say(`overlay ${scene}: ${JSON.stringify(await action({ action: 'scene', scene }))}`); await pause(1500); await overlayShot(`1-${scene}`); }
  await action({ action: 'auto', on: true }); await action({ action: 'scene', scene: 'picks' });
  const { runId, error } = await ctl(`load ${match.maps[order]}`);
  if (!runId) throw new Error(error);
  const t = Date.now(); await pause(700); gameShot('2-loading');
  await until('loaded', async () => (await ctl(`run ${runId}`)).players.every((p: any) => p.state === 'loaded'), 90_000);
  say(`the real game got the map over the internet and loaded it: ${Date.now() - t} ms`); await pause(1000); gameShot('3-loaded');
  await ctl(`start ${runId}`);
  await until('in the song', () => count('song.in') > 0, 40_000);
  await pause(1000); gameShot('4-held');
  let at = NaN;
  await until('a start', async () => !Number.isNaN(at = Date.parse((await ctl(`run ${runId}`)).startAt ?? '')), 30_000);
  for (const s of [4, 12, 24]) { await pause(Math.max(0, at + s * 1000 - Date.now())); gameShot(`4-playing-${s}`); }
  await overlayShot('4-playing', 9);
  if (STOP) { await pause(Math.max(0, at + STOP * 1000 - Date.now())); say(`stop: ${JSON.stringify(await ctl(`stop ${runId}`))}`); }
  await until('song over', () => count('song.out') > 0, 330_000);
  await pause(6000); gameShot('5-after'); await overlayShot('5-after');
  await pause(5000);
  for (const scene of ['recap', 'picks']) { await action({ action: 'scene', scene }); await pause(1500); await overlayShot(`6-${scene}`); }
  const r = await ctl(`results ${match.maps[order]}`), mine = (x: any) => x.playerId === playing[0].id;
  say(`results ${r.attempts.length}, the real game's ${r.attempts.some(mine)}; replays ${r.replays.length}, the real game's ${r.replays.find(mine)?.bytes ?? 'missing'} bytes`);
  // (the simulated games send a made-up replay of no real map, which the site rightly does not keep)
  if (!STOP && (r.attempts.length !== 4 || !r.replays.some(mine))) bad = 1;
  if (STOP && r.attempts.length) bad = 1;
} catch (e) { bad = 1; say(`WRONG ${(e as Error).message}`); console.log(said.slice(-1500)); }
if (pings) clearInterval(pings);
for (const g of games) g.close();
try { execFileSync(join(RIG, 'bin/stopgame.sh'), ['m1']); } catch { /* it had stopped */ }
spawnSync('docker', ['stop', '-t', '2', container]);
writeFileSync(envFile, '');
process.exit(bad);
