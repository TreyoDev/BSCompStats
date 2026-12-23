import { describe, expect, it } from 'vitest';
import { loadMap, startRun } from '@bscs/mod';
import { pause, until, type FakeGame } from './fake-game.js';
import { erin, four, inState, loadedBy, mapA, ok, organiser, run, stateOf } from './harness.js';

/** Only a real mod's code can leave a held song by hand: SIM="mono ../onefifteen-mod/build/sim/sim.exe" scripts/test-mod.sh leaving */
const press = (g: FakeGame, what: 'stepout' | 'stepin') => (g as unknown as { tell(line: string): void }).tell(what);

describe.skipIf(!process.env.SIM)('leaving a held song', () => {
  it('while the connection is gone: nobody starts without them, and they can go back in', async () => {
    const all = await four();
    all[3].stuck = true;
    const id = await ok(loadMap(mapA, organiser));
    await loadedBy(id);
    await ok(startRun(id));
    await until('Erin ready', async () => (await stateOf(id, erin)).state === 'ready');
    all[0].drop(true);
    await inState(all[1], 'the drop noticed', (s) => s.run?.players.some((p) => p.id === erin && !p.online));
    all[3].stuck = false;
    await until('all ready, as far as anybody knows', async () => (await run(id)).players.every((p) => p.state === 'ready'));
    press(all[0], 'stepout');
    await until('Erin out', () => all[0].songs[0]?.ended);
    await pause(300); // the map is in memory again
    all[0].connect();
    await until('Erin loaded', async () => (await stateOf(id, erin)).state === 'loaded');
    await pause(1500);
    expect((await run(id)).startAt).toBeNull();
    press(all[0], 'stepin');
    await until('all began', () => all.every((g) => g.songs.at(-1)?.began));
    const began = all.map((g) => g.songs.at(-1)!.began!);
    expect(Math.max(...began) - Math.min(...began)).toBeLessThan(60);
  });
});
