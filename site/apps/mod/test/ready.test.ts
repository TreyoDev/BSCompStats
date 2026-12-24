import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@bscs/db';
import { loadMap, startRun } from '@bscs/mod';
import { pause, until, type FakeGame } from './fake-game.js';
import { attempts, erin, four, inState, kaiden, loadedBy, mapA, matchId, ok, organiser, poke, run, stateOf, trey } from './harness.js';

/** The button in the game: a real mod's code decides by itself whether it can be pressed. */
const ready = (g: FakeGame, runId: string, on = true) =>
  process.env.SIM ? (g as unknown as { tell(line: string): void }).tell(`ready ${on ? 'on' : 'off'}`) : g.say({ type: 'ready', runId, ready: on });
const byItself = (on: boolean) => prisma.match.update({ where: { id: matchId }, data: { autoStart: on } });
const readied = async (id: string) => (await run(id)).players.filter((p) => p.readied).length;
const load = async () => {
  const all = await four();
  const id = await ok(loadMap(mapA, organiser));
  await loadedBy(id);
  // the state with everyone's map in it is there too: what the button is offered by
  await Promise.all(all.map((g) => inState(g, 'the map', (s) => s.run?.players.every((p) => p.state === 'loaded'))));
  return { all, id };
};

describe('Ready', () => {
  beforeEach(() => byItself(true));

  it('starts the map by itself once everyone has pressed it, for all at the same moment', async () => {
    const { all, id } = await load();
    for (const g of all.slice(0, 3)) ready(g, id);
    await inState(all[3], 'who is left', (s) => s.run?.waitingFor === 'Waiting for Kadence to press Ready' && s.run.autoStart && s.run.players.filter((p) => p.readied).length === 3);
    await pause(1200);
    expect((await run(id)).phase).toBe('loading');
    ready(all[3], id);
    await until('done', async () => (await run(id)).phase === 'done');
    const began = all.map((g) => g.songs[0]!.began!);
    expect(Math.max(...began) - Math.min(...began)).toBeLessThan(60);
    expect(await attempts()).toHaveLength(4);
  });

  it('can be taken back, and is gone with the connection waited for and with a game that was closed', async () => {
    const { all, id } = await load();
    for (const g of all.slice(0, 3)) ready(g, id);
    await until('three', async () => (await readied(id)) === 3);
    await inState(all[0], 'their own', (s) => s.run?.players.find((p) => p.id === erin)?.readied);
    ready(all[0], id, false);
    await until('taken back', async () => !(await stateOf(id, erin)).readied);
    // everyone else is ready, but one of them is not there: nobody goes in without them
    all[1].drop(true);
    await inState(all[0], 'the drop noticed', (s) => s.run?.players.some((p) => p.id === trey && !p.online));
    ready(all[0], id); ready(all[3], id);
    await until('all four', async () => (await readied(id)) === 4);
    await pause(1200);
    expect((await run(id)).phase).toBe('loading');
    // a game that was closed has no map any more: Ready again, once it has
    all[2].crash();
    await inState(all[0], 'the crash noticed', (s) => s.run?.players.some((p) => p.id === kaiden && !p.online));
    all[1].connect();
    all[2].connect();
    await until('loaded again, not ready', async () => { const p = await stateOf(id, kaiden); return p.state === 'loaded' && !p.readied; });
    await pause(800);
    expect((await run(id)).phase).toBe('loading');
    await inState(all[2], 'the map', (s) => s.run?.players.find((p) => p.id === kaiden)?.state === 'loaded');
    ready(all[2], id);
    await until('done', async () => (await run(id)).phase === 'done');
    expect(await attempts()).toHaveLength(4);
  });

  it('starts nothing where an organiser does it, who may start without it all the same; switched on, it does at once', async () => {
    await byItself(false);
    const { all, id } = await load();
    for (const g of all) ready(g, id);
    await inState(all[0], 'an organiser starts', (s) => s.run?.waitingFor === 'Everyone has the map. An organiser starts it' && !s.run.autoStart && s.run.players.every((p) => p.readied));
    await pause(1200);
    expect((await run(id)).phase).toBe('loading');
    await byItself(true);
    await poke();
    await until('done', async () => (await run(id)).phase === 'done');
  });

  it('an organiser starts it before everyone has pressed it', async () => {
    const { all, id } = await load();
    ready(all[0], id);
    await ok(startRun(id));
    await until('done', async () => (await run(id)).phase === 'done');
    expect(await attempts()).toHaveLength(4);
  });
});
