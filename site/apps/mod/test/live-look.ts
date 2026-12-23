/** What a linked game sees of the live site by its public name; it only looks. live-look.ts <setup.json>, bundled as live-site.ts is */
import { readFileSync } from 'node:fs';
import { WebSocket } from 'ws';
import { FakeGame, until } from './fake-game.js';

const setup = JSON.parse(readFileSync(process.argv[2]!, 'utf8')), key = setup.players[0].key, SITE = 'https://bs.treyo.dev';
const g = new FakeGame('wss://bs.treyo.dev/mod/ws', key, 'look').connect();
const open = async (at: any) => { const t = Date.now(); g.page = null as any; g.look(at); const p = await until(`page ${at.page}`, () => g.page, 15_000) as any; console.log(`${at.page}: ${p.page} in ${Date.now() - t} ms`); return p; };
let bad = 0;
try {
  await until('welcome', () => g.site, 15_000);
  console.log('site', JSON.stringify(g.site));
  const home = await open({ page: 'home' });
  for (const t of home.tournaments) console.log(`  ${t.name}: ${t.matches} matches, ${t.live} live${t.mine ? ', theirs' : ''}${t.manage ? ', MANAGES' : ''}`);
  let got = 0;
  for (const t of home.tournaments) {
    const cup = await open({ page: 'tournament', id: t.id });
    for (const m of (cup.matches ?? []).filter((m: any) => m.state === 'COMPLETE').slice(0, 4)) {
      const p = await open({ page: 'match', id: m.id });
      if (p.manage) { bad = 1; console.log('WRONG: a player may run it'); }
      for (const mm of (p.match?.maps ?? []).filter((x: any) => x.plays?.length)) {
        const at = Date.now(), r = await fetch(`${SITE}/mod/plays/${mm.matchMapId}/${mm.plays[0]}`, { headers: { authorization: `Bearer ${key}` } }), b = await r.arrayBuffer();
        const none = await fetch(`${SITE}/mod/plays/${mm.matchMapId}/${mm.plays[0]}`);
        console.log(`  ${mm.plays.length} plays; the first: ${r.status}, ${(b.byteLength / 1e3).toFixed(0)} kB in ${Date.now() - at} ms; without a key ${none.status}`);
        if (r.status !== 200 || none.status !== 401) bad = 1;
        got++; break;
      }
      if (got >= 3) break;
    }
    if (got >= 3) break;
  }
  if (!got) { bad = 1; console.log('WRONG: no plays anywhere'); }
  const code = await new Promise((ok) => { const w = new WebSocket('wss://bs.treyo.dev/mod/watch', { headers: { authorization: `Bearer ${key}` } }); w.on('open', () => ok('open')); w.on('unexpected-response', (_q, r) => ok(r.statusCode)); w.on('error', (e) => ok(e.message)); setTimeout(() => { w.close(); }, 3000); });
  console.log('watching connection:', code); if (code !== 'open') bad = 1;
} catch (e) { bad = 1; console.log(`WRONG ${(e as Error).message}`); }
g.close();
setTimeout(() => process.exit(bad), 500);
