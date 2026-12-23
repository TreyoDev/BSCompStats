// The logo editor in a real browser (chromium), with pictures of it in OUT. PIC: a 400x200 PNG, red and blue halves (208,32,48 and 32,80,208). NOT_A_PIC: a file that is none.
// OUT=... PIC=... NOT_A_PIC=... RUN='node apps/web/test/logo-ui.mjs' scripts/test-integration.sh
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
const { WebSocket } = createRequire(process.cwd() + '/apps/mod/')('ws');
const OUT = process.env.OUT, BASE = process.env.APP_URL, fx = JSON.parse(readFileSync(process.env.FIXTURE_FILE, 'utf8'));
const db = (q) => execFileSync('docker', ['compose', '-f', 'docker-compose.test.yml', 'exec', '-T', 'postgres', 'psql', '-U', 'bscs_test', '-d', 'bscs_test', '-At', '-c', q], { encoding: 'utf8' }).trim();
const team = Object.values(fx.teams)[0].id, player = Object.values(Object.values(fx.teams)[0].players)[0];
const b = spawn('chromium', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=19333', '--remote-allow-origins=*', `--user-data-dir=${mkdtempSync(OUT + '/b-')}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0; const check = (ok, what) => { console.log(ok ? 'ok   ' : 'WRONG', what); if (!ok) bad = 1; };
try {
  let page; for (let i = 0; !page && i < 60; i++) { await sleep(250); page = await fetch('http://127.0.0.1:19333/json').then((r) => r.json()).then((l) => l.find((x) => x.type === 'page'), () => null); }
  const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r) => ws.once('open', r));
  let n = 0; const asked = new Map(); ws.on('message', (m) => { m = JSON.parse(m); if (m.id) { asked.get(m.id)(m); asked.delete(m.id); } else if (m.method === 'Runtime.exceptionThrown') console.log('page error', JSON.stringify(m.params.exceptionDetails).slice(0, 400)); });
  const call = (method, params = {}) => new Promise((r) => { asked.set(++n, (m) => r(m.result ?? (console.log(method, m.error), {}))); ws.send(JSON.stringify({ id: n, method, params })); });
  const run = async (e) => { const r = await call('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) console.log(JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result?.value; };
  const until = async (what, e) => { for (let i = 0; i < 120; i++) { if (await run(e)) return; await sleep(250); } throw new Error('waited for ' + what); };
  const go = async (u) => { await call('Page.navigate', { url: BASE + u }); await sleep(500); await until('loaded', 'document.readyState === "complete"'); };
  const shot = async (f) => { const r = await call('Page.captureScreenshot', { format: 'png' }); writeFileSync(`${OUT}/${f}.png`, Buffer.from(r.data, 'base64')); };
  const mouse = (type, x, y, o = {}) => call('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...o });
  await call('Page.enable'); await call('Runtime.enable'); await call('DOM.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 1100, height: 900, deviceScaleFactor: 1, mobile: false });
  await go(`/api/dev/login?as=${fx.users.organiser ?? Object.values(fx.users)[0]}`);
  const F = `[...document.querySelectorAll('form')].find((f) => f.querySelector('[name=teamId][value="${team}"]') && f.querySelector('[name=logo]'))`;
  const open = async () => { await go(`/t/${fx.tournament.slug}/teams?team=${team}`); await until('the form', `!!${F}`); await sleep(2500); await run(`(() => { for (let e = ${F}; e; e = e.parentElement) if (e.tagName === 'DETAILS') e.open = true; ${F}.scrollIntoView({ block: 'center' }); })()`); await sleep(300); };
  const choose = async (file) => { const r = await call('Runtime.evaluate', { expression: `${F}.querySelector('[type=file]')` }); await call('DOM.setFileInputFiles', { files: [file], objectId: r.result.objectId }); await until('the square', `!!${F}.querySelector('[role=group]')`); await run(`${F}.scrollIntoView({ block: 'center' })`); await sleep(300); };
  const box = () => run(`(() => { const r = ${F}.querySelector('[role=group]').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width }; })()`);
  const save = async () => { const was = db(`select coalesce(logo,'') from "Team" where id='${team}'`); await run(`[...${F}.querySelectorAll('button')].find((b) => b.type === 'submit').click()`); for (let i = 0; i < 80; i++) { await sleep(250); const l = db(`select coalesce(logo,'') from "Team" where id='${team}'`); if (l !== was) return l; } throw new Error('nothing was saved'); };
  const get = async (l, f) => { const r = await fetch(BASE + l); writeFileSync(`${OUT}/${f}`, Buffer.from(await r.arrayBuffer())); return r.headers.get('content-type'); };
  const px = (f, x, y) => execFileSync('magick', [`${OUT}/${f}`, '-format', `%[pixel:p{${x},${y}}]`, 'info:'], { encoding: 'utf8' });
  const red = /208,32,48,1\)|208,32,48\)|#D02030/i, blue = /32,80,208/;

  await open(); await choose(process.env.PIC); await shot('1-chosen');
  let l = await save(); await get(l, 'same.png');
  check(readFileSync(`${OUT}/same.png`).equals(readFileSync(process.env.PIC)), 'left as it was, the very file is kept');

  await open(); await choose(process.env.PIC);
  let r = await box(); const cx = r.x + r.w / 2, cy = r.y + r.w / 2;
  await run(`[...${F}.querySelectorAll('button')].find((b) => b.textContent === 'Fill the square').click()`); await sleep(150);
  await mouse('mousePressed', cx, cy); for (let i = 1; i <= 8; i++) await mouse('mouseMoved', cx + i * r.w / 32, cy); await mouse('mouseReleased', cx + r.w / 4, cy);
  await sleep(200); await shot('2-moved');
  l = await save(); check(await get(l, 'moved.png') === 'image/png', 'moved, a PNG is kept');
  const size = execFileSync('magick', ['identify', '-format', '%wx%h', `${OUT}/moved.png`], { encoding: 'utf8' }); check(size === '512x512', `it is ${size}`);
  console.log(px('moved.png', 370, 256), px('moved.png', 398, 256)); check(red.test(px('moved.png', 370, 256)) && blue.test(px('moved.png', 398, 256)), 'cut exactly where it was dragged to: a quarter to the right');

  await open();
  await run(`[...${F}.querySelectorAll('button')].find((b) => b.textContent === 'Adjust').click()`); await until('the square again', `!!${F}.querySelector('[role=group]')`); await run(`${F}.scrollIntoView({ block: 'center' })`); await sleep(300);
  r = await box(); const y0 = await run('scrollY'); await call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: r.x + r.w / 2, y: r.y + r.w / 2, deltaX: 0, deltaY: 100 }); await call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: r.x + r.w / 2, y: r.y + r.w / 2, deltaX: 0, deltaY: 100 }); await sleep(300);
  check(await run('scrollY') === y0, 'the page stays while the wheel sizes the picture'); await shot('3-adjusted');
  l = await save(); await get(l, 'smaller.png'); check(/,0\)|none/.test(px('smaller.png', 5, 5)), `adjusted without a file: smaller, see-through around it (${px('smaller.png', 5, 5)})`);
  check(db('select count(*) from "Upload"') === '1', 'the pictures before it are gone');

  await open(); await choose(process.env.NOT_A_PIC).catch(() => {}); check(await run(`/cannot be opened/.test(${F}.textContent)`), 'what is no picture is said so at once');
  await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 2, mobile: true }); await open(); await choose(process.env.PIC); await shot('4-phone');
  check(await run('document.documentElement.scrollWidth <= innerWidth'), 'nothing sticks out on a phone');
} catch (e) { bad = 1; console.log('WRONG', e.message); } finally { b.kill(); }
process.exit(bad);
