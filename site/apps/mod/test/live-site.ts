/**
 * A whole match on the live site by its public name, with a copy of the overlay following it: node --import tsx test/live-site.ts <setup.json> <ctl.sh>
 * setup.json: a private test tournament's ids and keys. ctl.sh presses the organiser's buttons. Not a part of any suite.
 */
import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { readPlayBatch, unwrapForViewer, type PlayBatch } from '@bscs/mod';
import { FakeGame, pause, until } from './fake-game.js';
import { makeGame } from './sim-game.js';

const HOST = 'bs.treyo.dev', SITE = `https://${HOST}`, PORT = 18_096;
const setup = JSON.parse(readFileSync(process.argv[2]!, 'utf8'));
// POOL=7 or 11 with POOLS=<file>: that match instead, whose map MAP may be out of its order
if (process.env.POOL) {
  const p = JSON.parse(readFileSync(process.env.POOLS!, 'utf8')), m = p.matches.find((x: any) => x.pool === Number(process.env.POOL)), odd = Number(process.env.MAP ?? 0) % 2;
  Object.assign(setup, { matchId: m.matchId, maps: m.maps, songs: m.songs });
  if (odd) setup.players = p.added;
}
const MAP = Number(process.env.MAP ?? 0), SONG_MS = Number(process.env.SONG_MS ?? 30_000);
const ctl = (op: string) => new Promise<any>((ok, no) => execFile(process.argv[3]!, [op], { maxBuffer: 1e7 }, (e, out, err) => (e ? no(new Error(err.slice(0, 500))) : ok(JSON.parse(out)))));
const checks: Array<[boolean, string]> = [];
const check = (good: boolean, what: string) => { checks.push([good, what]); console.log(`${good ? 'ok   ' : 'WRONG'} ${what}`); };

const players = setup.players.map((p: any) => p.id) as string[];
const sims = (process.env.SIMS ?? '').split(',').filter(Boolean);
const games: FakeGame[] = setup.players.map((p: any, i: number) => {
  if (sims[i]) process.env.SIM = sims[i]; else delete process.env.SIM;
  const g = makeGame(FakeGame, `wss://${HOST}/mod/ws`, p.key, p.name) as FakeGame;
  Object.assign(g, { songMs: SONG_MS, uploads: true, batchMs: 250 });
  return g.connect();
});
const pings = setInterval(() => games.forEach((g, i) => { if (!sims[i]) g.say({ type: 'ping', t: Date.now() }); }), 2000);

const data = mkdtempSync(join(tmpdir(), 'overlay-live-'));
chmodSync(data, 0o777);
writeFileSync(join(data, 'bscompstats.json'), JSON.stringify({ match: setup.matchId, tournament: setup.slug, configured: setup.slug }));
const envFile = join(data, '..', `overlay-live-${process.pid}.env`);
writeFileSync(envFile, Object.entries({ KIT_DATA: '/data', PORT, HOST_CODE: 'testtesttest', KIT_SOURCE: 'bscompstats', BSCS_URL: SITE, BSCS_KEY: setup.apiKey, BSCS_TOURNAMENT: setup.slug, NO_COLOR: 1 }).map(([k, v]) => `${k}=${v}`).join('\n'), { mode: 0o600 });
const container = `one-fifteen-live-overlay-${process.pid}`;
const overlay = spawn('docker', ['run', '--rm', '--name', container, '--network', 'host', '-m', '1g', '-v', `${process.env.OVERLAY_DIR}:/o:ro`, '-v', `${data}:/data`, '-v', 'one-fifteen-test-deno:/deno-dir', '-w', '/o', '--env-file', envFile, 'denoland/deno:alpine-2.5.6', 'deno', 'run', '-A', 'server/main.ts'], { stdio: ['ignore', 'pipe', 'pipe'] });
let said = '';
for (const s of [overlay.stdout!, overlay.stderr!]) s.on('data', (d) => { said += d; });
const states: any[] = [];
const pictures: Record<string, PlayBatch[]> = {};
let pageRun = '', wrong = 0, clean = false;
const finish = (code: number) => {
  if (clean) return; clean = true;
  clearInterval(pings); for (const g of games) g.close();
  if (!process.env.KEEP) spawnSync('docker', ['stop', '-t', '2', container]);
  writeFileSync(envFile, '');
  process.exit(code);
};

try {
  await until('every game sees the match', () => games.every((g) => g.state?.match?.id === setup.matchId), 20_000);
  check(true, 'all four games are signed in and see the match, by public name');
  await until('the overlay is up', () => fetch(`http://127.0.0.1:${PORT}/healthz`).then((r) => r.ok, () => false), 60_000);
  new WebSocket(`ws://127.0.0.1:${PORT}/ws/overlay`).on('message', (raw) => { const m = JSON.parse(String(raw)); if (m.type === 'state') states.push(m); }).on('error', () => {});
  const page = new WebSocket(`ws://127.0.0.1:${PORT}/ws/play`);
  page.on('open', () => page.send(JSON.stringify({ runId: '', have: {} }))).on('error', () => {});
  page.on('message', (raw, binary) => {
    if (!binary) { const m = JSON.parse(String(raw)); if (m.runId !== pageRun) for (const k of Object.keys(pictures)) delete pictures[k]; pageRun = m.runId; for (const [id, l] of Object.entries(pictures)) l.length = Math.min(l.length, m.from?.[id] ?? 0); return; }
    const { playerId, batch } = unwrapForViewer(raw as Buffer)!, b = readPlayBatch(batch)!, list = (pictures[playerId] ??= []);
    if (b.seq === list.length) list.push(b); else wrong++;
  });

  const began = Date.now();
  const file = await fetch(`${SITE}/mod/maps/${setup.songs[MAP].hash}.zip`, { headers: { authorization: `Bearer ${setup.players[0].key}` } });
  const zip = Buffer.from(await file.arrayBuffer());
  check(file.status === 200 && zip.readUInt32LE(0) === 0x04034b50, `the map downloads: ${file.status}, ${(zip.length / 1e6).toFixed(1)} MB in ${Date.now() - began} ms`);
  check((await fetch(`${SITE}/mod/maps/${setup.songs[MAP].hash}.zip`)).status === 401, 'without a key it does not');

  const load = await ctl(`load ${setup.maps[MAP]}`);
  if (!load.ok) throw new Error(load.error);
  const id = load.runId as string;
  await until('loaded', async () => (await ctl(`run ${id}`)).players.every((p: any) => p.state === 'loaded'), 40_000);
  const start = await ctl(`start ${id}`);
  if (!start.ok) throw new Error(start.error);
  await until('all playing', () => games.every((g) => g.song?.began), 25_000);
  await pause(5000); games[0]!.drop();
  await pause(3000); games[3]!.drop(true);
  await pause(4000); games[3]!.autoReconnect = true; games[3]!.connect();
  console.log('two lines dropped, one for 4 s');
  await until('songs over', () => games.every((g) => g.songs[0]?.ended), SONG_MS + 20_000);
  await until('the run is done', async () => (await ctl(`run ${id}`)).phase === 'done', 40_000);
  await until('whole pictures', () => pageRun === id && players.every((p) => pictures[p]?.at(-1)?.last), 20_000).catch(() => {});
  await pause(8000);

  const starts = games.map((g) => g.songs[0]!.began!), lengths = games.map((g) => g.songs[0]!.ended! - g.songs[0]!.began!);
  check(Math.max(...starts) - Math.min(...starts) < 100, `all began within ${Math.max(...starts) - Math.min(...starts)} ms of each other`);
  check(lengths.every((l) => Math.abs(l - SONG_MS) < 200), `the drops did not touch the song: off by at most ${Math.max(...lengths.map((l) => Math.abs(l - SONG_MS)))} ms`);
  check(wrong === 0 && players.every((p) => pictures[p]?.at(-1)?.last && pictures[p]!.every((b, i) => b.seq === i)), `the overlay has every player's picture without a hole (${players.map((p) => pictures[p]?.length ?? 0).join(', ')} pieces)`);
  let looked = 0, worst = 0; const zeros = new Set<number>(), scenes = new Set<string>();
  for (const s of states) {
    if (s.play?.runId !== id || !s.play.zeroAt) continue;
    zeros.add(s.play.zeroAt);
    const time = (s.now + s.play.clock - s.play.zeroAt) / 1000;
    if (time < 1 || time > SONG_MS / 1000 - 1) continue;
    scenes.add(s.show.scene);
    for (const shown of [...s.data.a.players, ...s.data.b.players]) {
      const n = (pictures[shown.playId] ?? []).flatMap((b) => b.numbers), same = n.filter((x) => x.score === shown.score).map((x) => x.time), next = n.find((x) => x.score > shown.score)?.time ?? 99;
      worst = Math.max(worst, same.length ? Math.max(0, Math.min(...same) - time, time - next) : 99); looked++;
    }
  }
  check(looked > 200 && worst < 0.5, `scores on the overlay fit the song time on it: ${looked} looked at, worst ${Math.round(worst * 1000)} ms off`);
  check(zeros.size === 1 && scenes.size === 1 && scenes.has('match'), `the overlay went to the match scene by itself and its picture never jumped (scenes: ${[...scenes]}, starts: ${zeros.size})`);
  console.log('the overlay is now on:', states.at(-1)?.show?.scene);
  const site = (await (await fetch(`${SITE}/api/v1/matches/${setup.matchId}`, { headers: { authorization: `Bearer ${setup.apiKey}` } })).json() as any).match.scoreboard, d = states.at(-1)?.data;
  check(d?.a.points === site.a && d?.b.points === site.b, `the overlay's score is the site's: ${d?.a.points}-${d?.b.points}, ${site.a}-${site.b}`);

  let r: any;
  await until('four replays', async () => (r = await ctl(`results ${setup.maps[MAP]}`)).replays.length === 4, 40_000).catch(() => {});
  check(r.attempts.length === 4 && r.attempts.every((a: any) => a.source === 'MOD' && !a.otherResult), 'four results, one each');
  check(r.replays.length === 4, `${r.replays.length} replays uploaded and kept (${r.replays.map((x: any) => `${Math.round(x.bytes / 1000)} kB`).join(', ')})`);
  const res = await fetch(`${SITE}/api/v1/matches/${setup.matchId}`, { headers: { authorization: `Bearer ${setup.apiKey}` } });
  const scores = Object.values(((await res.json()) as any).match.plannedMaps[MAP].scores).flat() as any[];
  let same = 0;
  for (const s of scores) if (s.replay) { const f = Buffer.from(await (await fetch(s.replay.download)).arrayBuffer()); if (r.replays.some((x: any) => x.playerId === s.playerId && x.sha256 === createHash('sha256').update(f).digest('hex'))) same++; }
  check(same === 4, `${same} replays download from the site just as they were sent`);
  check((await fetch(`${SITE}/api/v1/matches/${setup.matchId}`)).status !== 200 && (await fetch(`${SITE}/t/${setup.slug}`)).status !== 200, 'nobody without a key can see the tournament');
} catch (e) {
  check(false, (e as Error).message); console.log('overlay said:', said.slice(-1500));
}
finish(checks.every(([g]) => g) ? 0 : 1);
