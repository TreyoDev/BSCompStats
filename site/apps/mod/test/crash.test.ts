import { describe, expect, it } from 'vitest';
import { loadMap, startRun, stopRun } from '@bscs/mod';
import { pause, until } from './fake-game.js';
import { erin, organiser, mapA, game, run, stateOf, attempts, ok, four, loadedBy, restart } from './harness.js';

describe('crashes, stops and restarts', () => {
  it('a game that crashed is not put back into the song', async () => {
    const all = await four();
    for (const g of all) g.songMs = 1200;
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id);
    await ok(startRun(id));
    await until('playing', () => all.every((g) => g.song?.began));
    all[0].crash();
    await pause(100);
    all[0].connect();
    await until('lost', async () => (await stateOf(id, erin)).state === 'lost');
    await until('done', async () => (await run(id)).phase === 'done');
    expect(all[0].songs).toHaveLength(1);
    expect(await attempts()).toHaveLength(3);
  });

  it('a game that crashed after loading loads the map again', async () => {
    const all = await four();
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id);
    all[0].loadMs = 500;
    all[0].crash();
    all[0].connect();
    await until('not loaded any more', async () => (await stateOf(id, erin)).state !== 'loaded');
    expect(await startRun(id)).toMatchObject({ ok: false });
    await loadedBy(id);
    await ok(startRun(id));
    await until('all began', () => all.every((g) => g.songs.length === 1));
  });

  it('stopping ends the song for everyone, also for someone who was away, and nothing counts', async () => {
    const all = await four();
    for (const g of all) g.songMs = 60_000;
    all[1].songMs = 100; // finished before the stop: taken back too
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id);
    await ok(startRun(id));
    await until('one score', async () => (await attempts()).length === 1);
    all[0].drop(true);
    await ok(stopRun(id));
    await until('the others left', () => all[2].songs[0]?.ended && all[3].songs[0]?.ended);
    expect(all[0].song).not.toBeNull();
    all[0].autoReconnect = true;
    all[0].connect();
    await until('Erin left too', () => all[0].songs[0]!.ended);
    await until('nothing unsent', () => all.every((g) => g.disk.unsent.length === 0));
    expect(await attempts()).toHaveLength(0);

    // and the map can be played again from here, as the same go
    for (const g of all) g.songMs = 200;
    const again = await ok(loadMap(mapA, organiser, true));
    await loadedBy(again);
    await ok(startRun(again));
    await until('done', async () => (await run(again)).phase === 'done');
    expect((await attempts()).map((a) => a.attempt)).toEqual([1, 1, 1, 1]);
  });

  it('a restart mid-song pulls everyone into the new run, once', async () => {
    const all = await four();
    for (const g of all) g.songMs = 60_000;
    const first = await ok(loadMap(mapA, organiser));
    await loadedBy(first);
    await ok(startRun(first));
    await until('playing', () => all.every((g) => g.song?.began));
    for (const g of all) g.songMs = 200;
    const second = await ok(loadMap(mapA, organiser, true));
    await loadedBy(second);
    await ok(startRun(second));
    await until('done', async () => (await run(second)).phase === 'done');
    for (const g of all) expect(g.songs.map((s) => s.runId)).toEqual([first, second]);
    expect(await attempts()).toHaveLength(4);
  });
});
