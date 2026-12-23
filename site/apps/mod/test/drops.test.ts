import { describe, expect, it } from 'vitest';
import { loadMap, startRun } from '@bscs/mod';
import { pause, until } from './fake-game.js';
import { attempts, erin, four, inState, linkedGame, loadedBy, mapA, ok, organiser, restart, run, server, stateOf } from './harness.js';

describe('lost connections', () => {
  it('someone who drops while everyone holds is waited for, then all begin together', async () => {
    const all = await four();
    all[3].stuck = true;
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id);
    await ok(startRun(id));
    await until('Erin ready', async () => (await stateOf(id, erin)).state === 'ready');
    all[0].drop(true);
    await inState(all[1], 'the drop noticed', (s) => s.run?.players.some((p) => p.id === erin && !p.online));
    all[3].stuck = false;
    await until('the others ready', async () => (await run(id)).players.every((p) => p.state === 'ready'));
    await pause(1300);
    expect((await run(id)).startAt).toBeNull();
    expect(all[1].state!.run!.waitingFor).toBe('Waiting for Erin to connect');
    all[0].autoReconnect = true;
    all[0].connect();
    await until('all began', () => all.every((g) => g.songs.length === 1));
    const began = all.map((g) => g.songs[0]!.began!);
    expect(Math.max(...began) - Math.min(...began)).toBeLessThan(60);
  });

  it('a connection lost and found mid-song leaves the song alone; the result comes later, once', async () => {
    const all = await four();
    const g = all[0];
    g.songMs = 1500;
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id);
    await ok(startRun(id));
    await until('Erin playing', () => g.song?.began);
    g.drop();
    await pause(300);
    g.drop(true); // and now for the rest of the song
    await until('the song is over', () => g.songs[0]!.ended);
    expect(g.songs[0]!.ended! - g.songs[0]!.began!).toBeLessThan(1600);
    expect((await stateOf(id, erin)).state).toBe('playing');
    // (a real mod writes it a moment after the song)
    await until('the result on the disk', () => g.disk.unsent.length > 0, 3000);
    expect(g.disk.unsent).toHaveLength(1);
    const late = g.disk.unsent[0]!;
    g.autoReconnect = true;
    g.connect();
    await until('acknowledged', () => g.disk.unsent.length === 0);
    // the ack was lost: it is sent again, and again
    g.say(late);
    g.say(late);
    await until('three acks', () => g.seen.filter((m) => m.type === 'ack' && m.counted).length === 3);
    // another result for the same run does not count
    g.say({ ...late, id: '11111111-1111-4111-8111-111111111111', score: 899_999 });
    await until('refused', () => g.seen.some((m) => m.type === 'ack' && !m.counted));
    expect((await attempts()).filter((a) => a.playerId === erin).map((a) => a.score)).toEqual([800_000]);
    expect(g.songs).toHaveLength(1);
  });

  it('the server can restart mid-song and nobody notices', async () => {
    const all = await four();
    for (const g of all) g.songMs = 2500;
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id);
    await ok(startRun(id));
    await until('all playing', () => all.every((g) => g.song?.began));
    await restart(500);
    await until('done', async () => (await run(id)).phase === 'done');
    expect(await attempts()).toHaveLength(4);
    for (const g of all) {
      expect(g.songs).toHaveLength(1);
      expect(g.songs[0]!.ended! - g.songs[0]!.began!).toBeLessThan(2600);
    }
  });

  it('the server can restart while everyone holds', async () => {
    const all = await four();
    all[1].stuck = true;
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id);
    await ok(startRun(id));
    await until('three ready', async () => (await run(id)).players.filter((p) => p.state === 'ready').length === 3);
    await restart();
    all[1].stuck = false;
    await until('done', async () => (await run(id)).phase === 'done');
    const began = all.map((g) => g.songs[0]!.began!);
    expect(Math.max(...began) - Math.min(...began)).toBeLessThan(60);
  });

  it('nobody displaces a player during a song, not even while their connection is gone', async () => {
    const all = await four();
    const g = all[0];
    g.songMs = 1500;
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id);
    await ok(startRun(id));
    await until('playing', () => g.song?.began);
    g.drop(true);
    const other = await linkedGame(erin, 'other');
    await inState(other, 'told it is not in use', (s) => !s.active && s.run?.mine === false);
    other.say({ type: 'take' });
    await pause(200);
    expect(other.state!.active).toBe(false);
    g.autoReconnect = true;
    g.connect();
    await until('done', async () => (await run(id)).phase === 'done');
    expect(other.songs).toHaveLength(0);
    expect(await attempts()).toHaveLength(4);
  });
});
