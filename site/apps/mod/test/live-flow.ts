/**
 * A whole match on the live site in the order of match day: a map is picked, played, and only then is the next step taken. Picks, lineups and closing
 * go through the site's API, so by its rules. Four simulated games and a copy of the overlay follow it, and what they show is checked at every step.
 * live-flow.ts <setup.json> <write.json> <ctl.sh> <shot.py> <out>    POOL=7|11   setup.json, ctl.sh: as for live-site.ts. Not a part of any suite.
 */
import { execFile, spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { FakeGame, pause, until } from './fake-game.js';

const [setup, write] = [2, 3].map((i) => JSON.parse(readFileSync(process.argv[i]!, 'utf8')));
const [ctlSh, shotPy, OUT] = process.argv.slice(4) as [string, string, string];
const SITE = 'https://bs.treyo.dev', PORT = 18_098, POOL = Number(process.env.POOL ?? 7);
mkdirSync(OUT, { recursive: true });
const ctl = (op: string) => new Promise<any>((ok, no) => execFile(ctlSh, [op], { maxBuffer: 1e7 }, (e, out, err) => (e ? no(new Error(err.slice(0, 500))) : ok(JSON.parse(out)))));
let bad = 0;
const check = (good: boolean, what: string) => { if (!good) bad++; console.log(`${good ? 'ok   ' : 'WRONG'} ${what}`); };
const post = async (path: string, body: object) => { const r = await fetch(`${SITE}/api/v1${path}`, { method: 'POST', headers: { authorization: `Bearer ${write.key}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { http: r.status, ...((await r.json()) as any) }; };
const done = async (path: string, body: object) => { const r = await post(path, body); if (r.http >= 300) throw new Error(`${JSON.stringify(body)}: ${r.http} ${r.error}`); return r.match; };
const [red, blue] = ['Test Red', 'Test Blue'].map((n) => write.teams.find((t: any) => t.name === n)) as [any, any];

let match = await done(`/tournaments/${setup.slug}/matches`, { poolId: write.pools.find((p: any) => p.maps === POOL).id, teamAId: red.id, teamBId: blue.id, coinFlip: 'A', playOrder: 'PLAY_EACH_PICK', taMode: false, name: `In turn (${POOL} maps)` });
const id = match.id as string, act = async (body: object) => (match = await done(`/matches/${id}/actions`, body));
await ctl(`only ${id} PICKBAN`);

const games = setup.players.map((p: any, i: number) => { const g = new FakeGame('wss://bs.treyo.dev/mod/ws', p.key, p.name); return Object.assign(g, { songMs: 7000, batchMs: 250, enterMs: 300, score: 0, side: i < 2 ? red.id : blue.id }).connect(); }) as Array<FakeGame & { side: string }>;
const pings = setInterval(() => games.forEach((g) => g.say({ type: 'ping', t: Date.now() })), 2000);
const data = mkdtempSync(join(tmpdir(), 'overlay-flow-')); chmodSync(data, 0o777);
writeFileSync(join(data, 'bscompstats.json'), JSON.stringify({ match: id, tournament: setup.slug, configured: setup.slug }));
const envFile = `${data}.env`;
writeFileSync(envFile, Object.entries({ KIT_DATA: '/data', PORT, HOST_CODE: 'testtesttest', KIT_SOURCE: 'bscompstats', BSCS_URL: SITE, BSCS_KEY: setup.apiKey, BSCS_TOURNAMENT: setup.slug, NO_COLOR: 1 }).map(([k, v]) => `${k}=${v}`).join('\n'), { mode: 0o600 });
const container = `one-fifteen-live-flow-${process.pid}`;
spawn('docker', ['run', '--rm', '--name', container, '--network', 'host', '-m', '1g', '-v', `${process.env.OVERLAY_DIR}:/o:ro`, '-v', `${data}:/data`, '-v', 'one-fifteen-test-deno:/deno-dir', '-w', '/o', '--env-file', envFile, 'denoland/deno:alpine-2.5.6', 'deno', 'run', '-A', 'server/main.ts'], { stdio: 'ignore' });
let o: any = null; const scenes: string[] = [];
const shots: Promise<void>[] = [];
const shot = (n: string) => shots.push(new Promise((ok) => execFile('python3', [shotPy, `http://127.0.0.1:${PORT}/overlay`, join(OUT, `${n}.png`), '1280', '720', '3'], { timeout: 40_000 }, () => ok())));

try {
  await until('every game sees the match', () => games.every((g) => g.state?.match?.id === id), 20_000);
  await until('the overlay is up', () => fetch(`http://127.0.0.1:${PORT}/healthz`).then((r) => r.ok, () => false), 60_000);
  new WebSocket(`ws://127.0.0.1:${PORT}/ws/overlay`).on('message', (raw) => { const m = JSON.parse(String(raw)); if (m.type === 'state') { o = m; if (scenes.at(-1) !== m.show.scene) scenes.push(m.show.scene); } }).on('error', () => {});
  await until('the overlay has the match', () => o?.data?.pool?.length === POOL, 20_000);

  const g = () => games[0]!.state!.match!, name = (x: string) => (x === red.id ? 'Red' : 'Blue');
  const listed = () => g().maps.filter((m) => m.order !== null || m.status === 'tiebreaker').sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  let played = 0, picked = 0; const wins: Record<string, number> = { [red.id]: 0, [blue.id]: 0 };
  /** The map that is up: loaded, played, seen, closed. */
  const play = async (what: string) => {
    const pm = match.plannedMaps.find((p: any) => !p.scoresClosed), n = ++played, winner = n % 2 ? red.id : blue.id;
    for (const [team, at] of [[red, 0], [blue, 2]] as const) await act({ action: 'lineup', matchMapId: pm.matchMapId, teamId: team.id, playerIds: setup.players.slice(at, at + 2).map((p: any) => p.id) });
    await until('the overlay on Getting Ready', () => o.show.scene === 'ready', 30_000).catch(() => {});
    check(o.show.scene === 'ready' && o.data.next?.map.name === pm.map.name && o.data.next.number === n, `${what}: the overlay has map ${o.data.next?.number} "${o.data.next?.map.name}" on "${o.show.scene}"`);
    if (n < 3) shot(`${n}-a-ready`);
    for (const x of games) x.score = x.side === winner ? 850_000 : 800_000;
    const { runId, error } = await ctl(`load ${pm.matchMapId}`); if (!runId) throw new Error(error);
    await until('loaded', async () => (await ctl(`run ${runId}`)).players.every((p: any) => p.state === 'loaded'), 30_000);
    const early = await post(`/matches/${id}/actions`, { action: 'pick', teamId: red.id, poolMapId: pm.poolMapId }); check(early.http >= 400, 'nobody can pick while the map is open');
    await ctl(`start ${runId}`);
    await until('the overlay on Match', () => o.show.scene === 'match', 30_000).catch(() => {});
    check(o.show.scene === 'match' && o.data.map?.name === pm.map.name && o.data.match.mapNumber === n, `the overlay shows map ${o.data.match.mapNumber} "${o.data.map?.name}" being played, on "${o.show.scene}"`);
    await until('the games know the result', () => g().maps.find((m) => m.id === pm.poolMapId)!.winnerId === winner && games[0]!.state!.run === null, 40_000); wins[winner]!++;
    check(g().teams[0]!.wins === wins[red.id] && g().teams[1]!.wins === wins[blue.id], `${name(winner)} won it: ${g().teams[0]!.wins}-${g().teams[1]!.wins} in the game`);
    const t = g().turn; if (t) check(t.waitingForMapId === pm.poolMapId, `its scores are not closed: ${name(t.teamId)} to ${t.action.toLowerCase()} once they are`);
    await until('the overlay has left the match', () => o.show.scene === 'recap' || o.show.scene === 'picks', 25_000).catch(() => {});
    check(o.data.a.points === wins[red.id] && o.data.b.points === wins[blue.id] && o.data.last?.map.name === pm.map.name, `the overlay: ${o.data.a.points}-${o.data.b.points}, last "${o.data.last?.map.name}", on "${o.show.scene}"`);
    if (n < 3) shot(`${n}-b-over`);
    await act({ action: 'closeMap', matchMapId: pm.matchMapId });
    await until('the games know it is closed', () => g().maps.find((m) => m.id === pm.poolMapId)!.played && g().turn?.waitingForMapId == null, 10_000);
    check(o.data.a.points === wins[red.id] && o.data.b.points === wins[blue.id], `closed: the overlay still says ${o.data.a.points}-${o.data.b.points}`);
  };

  while (match.pending && Math.max(...Object.values(wins)) < 4) {
    const p = match.pending, free = match.pool.maps.find((m: any) => !m.isTiebreaker && !match.actions.some((a: any) => a.poolMapId === m.poolMapId));
    await until('the game says whose turn it is', () => g().turn?.teamId === p.teamId && g().turn?.action === p.type && !g().turn!.waitingForMapId, 10_000);
    await until('the overlay on Picks & Bans', () => o.show.scene === 'picks' && o.data.picks.next?.byName === (p.teamId === red.id ? 'Test Red' : 'Test Blue'), 25_000).catch(() => {});
    check(o.data.picks.next?.type === p.type.toLowerCase() && o.show.scene === (match.actions.length ? 'picks' : o.show.scene), `${name(p.teamId)} to ${p.type.toLowerCase()}: the overlay says ${o.data.picks.next?.byName} is ${o.data.picks.next?.verb}, on "${o.show.scene}"`);
    if (match.actions.length < 5) shot(`${played}-c-turn-${match.actions.length}`);
    await act({ action: p.type.toLowerCase(), teamId: p.teamId, poolMapId: free.poolMapId });
    if (p.type === 'PICK') picked++;
    await until('the game has it', () => g().maps.find((m) => m.id === free.poolMapId)!.status === (p.type === 'PICK' ? 'picked' : 'banned'), 10_000);
    check(listed().length === picked + 1 && listed().filter((m) => m.status === 'picked').length === picked, `the game lists ${listed().map((m) => `${m.order ?? '-'} ${m.name}`).join(', ')}`);
    if (p.type === 'PICK') await play(`${name(p.teamId)} picked ${free.name}`);
  }
  await play('the tiebreaker');
  console.log('scenes:', scenes.join(' > '));
} catch (e) { bad++; console.log(`WRONG ${(e as Error).message}`); console.log('overlay:', o?.show?.scene, JSON.stringify(o?.data?.match)?.slice(0, 300), 'scenes:', scenes.join(' > ')); }
await Promise.all(shots); await pause(200);
clearInterval(pings); for (const x of games) x.close();
spawnSync('docker', ['stop', '-t', '2', container]); writeFileSync(envFile, '');
process.exit(bad ? 1 : 0);
