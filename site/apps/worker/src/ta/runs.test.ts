import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Push_SongFinished_CompletionType as End, Response_ResponseType, User_ClientTypes, User_PlayStates } from 'moons-ta-client';

const db = vi.hoisted(() => ({ rows: [] as unknown[], upserts: [] as { create: { score: number; playerId: string } }[], statuses: [] as { phase: string; message?: string }[], closed: 0 }));
vi.mock('@bscs/db', () => ({
  Prisma: {},
  prisma: {
    matchMap: {
      findMany: async () => db.rows,
      count: async () => 1,
      updateMany: (a: { data: { taStatus?: { phase: string }; scoresClosedAt?: Date } }) => {
        if (a.data.taStatus) db.statuses.push(a.data.taStatus);
        if (a.data.scoresClosedAt) db.closed++;
        return Promise.resolve({ count: 1 });
      },
    },
    matchMapAttempt: { deleteMany: async () => ({}), upsert: (a: never) => { db.upserts.push(a); return a; } },
    $transaction: async (w: unknown[]) => w,
  },
}));
vi.mock('../bus.js', () => ({ getPublisher: () => ({ publish: async () => 1 }) }));
vi.mock('../log.js', () => ({ log: { info: () => {}, warn: () => {}, error: (...a: unknown[]) => { throw new Error(a.join(' ')); } } }));

import { MapRuns, notReachedYet } from './runs.js';
import { forgetJoins } from './room-entry.js';

const DURATION = 100;
const MAX = 1000;
const LEVEL = 'custom_level_ABC';

/** Two stock games (a, b) in a 1v1, a TA server that does as told, and the site's request for one map. */
function setup() {
  const users = ['a', 'b'].map((id) => ({ guid: id, platformId: id, name: id, clientType: User_ClientTypes.Player, playState: User_PlayStates.WaitingForCoordinator as number, modList: [] }));
  const matches = new Set<string>();
  let n = 0;
  const calls = { menu: [] as string[][], go: [] as string[][], played: 0 };
  const loadSong = vi.fn(async (_t: string, _l: string, guids: string[]) => guids.map((userId) => ({ userId, response: { type: Response_ResponseType.Success, details: { oneofKind: 'loadSong', loadSong: { message: '' } } } })));
  const ta = {
    isConnected: true,
    stateManager: { getSelfGuid: () => 'self', getMatch: (_t: string, id: string) => (matches.has(id) ? {} : undefined), getMatches: () => [] },
    createMatch: async () => { const guid = `match${++n}`; matches.add(guid); return { type: Response_ResponseType.Success, details: { oneofKind: 'createMatch', createMatch: { match: { guid } } } }; },
    setMatchMap: async () => {}, loadSong,
    deleteMatch: async (_t: string, id: string) => { matches.delete(id); },
    playSong: () => { calls.played++; },
    delayTestFinished: (_t: string, g: string[]) => { calls.go.push(g); },
    returnToMenu: (_t: string, g: string[]) => { calls.menu.push(g); for (const u of users) if (g.includes(u.guid)) u.playState = User_PlayStates.WaitingForCoordinator; },
  };
  const session = {
    ready: true, tournamentId: 't', slug: 't', taTournament: 'tat', ta, users: () => users, publish: async () => {}, room: { playing: () => false },
    options: { disableFail: true, modifiers: [], autoClose: true },
  };
  const player = (id: string) => ({ slot: 0, player: { id, name: id, taPlatformId: id, beatLeaderId: null } });
  const row = {
    id: 'mm', startRequestedAt: new Date(1), playRequestedAt: null as Date | null, taStatus: null, replayCalledByTeamIds: [],
    match: { id: 'm', name: 'A vs B', doubleFailedRuns: false, teamAId: 'A', teamBId: 'B', format: null, tournament: { defaultFormat: { playersPerMap: 1 } } },
    lineups: [{ teamId: 'A', slots: [player('a')] }, { teamId: 'B', slots: [player('b')] }],
    poolMap: { leaderboard: { maxScore: MAX, duration: DURATION, modeName: 'Standard', difficultyName: 'Expert', map: { name: 'Song', hash: 'abc', duration: DURATION } } },
  };
  db.rows = [row];
  const runs = new MapRuns(session as never);
  const wait = (s: number) => vi.advanceTimersByTimeAsync(s * 1000);
  const live = (guid: string, songPosition: number, maxScore: number, score = maxScore) =>
    runs.onScore({ userGuid: guid, songPosition, maxScore, score, scoreWithModifiers: score, notesMissed: 0, badCuts: 0, accuracy: 1, playerHealth: 1, combo: 1 } as never);
  const result = (guid: string, matchId: string, type: End, endTime: number, score: number) =>
    runs.onFinished({ player: { guid }, matchId, type, endTime, score, misses: 0, badCuts: 0, accuracy: 1, beatmap: { levelId: runsLevel() } } as never);
  const runsLevel = () => (runs as unknown as { runs: Map<string, { params: { beatmap: { levelId: string } } }> }).runs.get('mm')?.params.beatmap.levelId ?? LEVEL;
  const press = () => { row.playRequestedAt = new Date(Date.now()); };
  const restart = () => { row.startRequestedAt = new Date(Date.now()); row.playRequestedAt = null; row.taStatus = null; };
  const inGame = (...ids: string[]) => { for (const u of users) if (ids.includes(u.guid)) u.playState = User_PlayStates.InGame; };
  const status = () => db.statuses.at(-1)!;
  return { runs, users, calls, loadSong, wait, live, result, press, restart, inGame, status };
}
let t: ReturnType<typeof setup>;

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  Object.assign(db, { rows: [], upserts: [], statuses: [], closed: 0 });
  forgetJoins();
  t = setup();
});
afterEach(() => { t.runs.stop(); vi.useRealTimers(); });

/** Loads and starts the song; both games in it and let go. The song starts at the moment this returns, give or take 1 s. */
async function playing() {
  await t.wait(6);
  expect(t.status().phase).toBe('ready');
  t.press();
  await t.wait(3);
  expect(t.calls.played).toBeGreaterThan(0);
  t.inGame('a', 'b');
  while (!t.calls.go.length) await t.wait(0.5);
}
const scores = () => Object.fromEntries(db.upserts.map((u) => [u.create.playerId, u.create.score]));

describe('starting together', () => {
  it('waits for a slow game, and tells it again until its song moves', async () => {
    await t.wait(6); t.press(); await t.wait(3);
    t.inGame('a');
    await t.wait(20);
    expect(t.calls.go).toEqual([]);
    t.inGame('b');
    await t.wait(11);
    expect(t.calls.go[0]).toEqual(['a', 'b']);
    t.live('a', 1, 10);
    await t.wait(3);
    expect(t.calls.go.at(-1)).toEqual(['b']);
    t.live('b', 1, 10);
    await t.wait(1.5);
    const said = t.calls.go.length;
    await t.wait(5);
    expect(t.calls.go.length).toBe(said);
  });

  it('starts without a game that is slower than the limit', async () => {
    await t.wait(6); t.press(); await t.wait(3);
    t.inGame('a');
    await t.wait(42);
    expect(t.calls.go.length).toBeGreaterThan(0);
  });
});

describe('results of an older song', () => {
  it('a quit from before a Restart is not taken for the song running now', async () => {
    await playing();
    t.live('a', 5, 10); t.live('b', 5, 10);
    t.restart();
    await t.wait(3);
    expect(t.result('a', 'match1', End.Quit, 5, 10)).toBe(null); // while the next one loads
    t.calls.go.length = 0;
    await playing();
    expect(t.result('b', 'match1', End.Quit, 5, 10)).toBe(null); // and after it started
    expect(t.result('b', 'match1', End.Passed, 90, 500)).toBe(null);
    await t.wait(DURATION);
    expect(t.result('a', 'match2', End.Passed, DURATION, 700)).toBe(true);
    expect(t.result('b', 'match2', End.Passed, DURATION, 800)).toBe(true);
    await t.wait(1);
    expect(scores()).toEqual({ a: 700, b: 800 });
    expect(db.closed).toBe(1);
  });

  it('a real result under a deleted match still counts', async () => {
    await playing();
    t.restart(); await t.wait(3); t.calls.go.length = 0;
    await playing();
    await t.wait(DURATION);
    expect(t.result('a', 'match1', End.Passed, DURATION, 700)).toBe(true);
  });

  it('knows an end the song cannot have reached', () => {
    expect(notReachedYet(90, 0, 10_000)).toBe(true);
    expect(notReachedYet(90, 0, 90_000)).toBe(false);
  });
});

describe('a player who sends no result', () => {
  it('with every note judged: the map closes on the score they earned, soon after the song', async () => {
    await playing();
    t.live('b', 80, MAX, 900);
    await t.wait(DURATION - 5);
    expect(db.upserts).toEqual([]); // not before the song is over: the game may still send it
    t.live('a', 95, 990, 600);
    await t.wait(5);
    t.result('a', 'match1', End.Passed, DURATION, 610);
    await t.wait(9);
    expect(scores()).toEqual({ a: 610, b: 900 });
    expect(db.closed).toBe(1);
    expect(t.calls.menu).toContainEqual(['b']);
  });

  it('with notes left: waited for to the deadline, and the map left for the referee', async () => {
    await playing();
    t.live('b', 80, MAX - 10, 900);
    await t.wait(DURATION);
    t.result('a', 'match1', End.Passed, DURATION, 610);
    await t.wait(9);
    expect(db.upserts).toEqual([]);
    await t.wait(20);
    expect(db.closed).toBe(0);
    expect(t.status().message).toContain('Check it, then close the map');
  });

  it('who started late is waited for by their own clock', async () => {
    await playing();
    await t.wait(40);
    t.live('b', 10, 100); // 30 s behind
    await t.wait(DURATION - 40);
    t.result('a', 'match1', End.Passed, DURATION, 610);
    await t.wait(28);
    expect(t.status().phase).toBe('playing');
    expect(t.result('b', 'match1', End.Passed, DURATION, 900)).toBe(true);
    await t.wait(1);
    expect(db.closed).toBe(1);
  });
});

describe('a load while a player is still in a song', () => {
  it('sends them out of the last song first', async () => {
    await playing();
    t.restart();
    await t.wait(1);
    t.inGame('a'); // the first "back to the menu" did not take
    const before = t.loadSong.mock.calls.length;
    expect(t.calls.menu.length).toBe(1); // (not said twice at once)
    t.calls.menu.length = 0;
    await t.wait(10);
    expect(t.calls.menu).toContainEqual(['a']);
    expect(t.loadSong.mock.calls.length).toBe(before + 1);
    expect(t.status().phase).toBe('ready');
  });

  it('does not pull a player out of a song of their own, and says so', async () => {
    t.inGame('a');
    await t.wait(6);
    expect(t.calls.menu).toEqual([]);
    expect(t.loadSong).not.toHaveBeenCalled();
    expect(t.status().message).toContain('a is in a song of their own');
    t.users[0]!.playState = User_PlayStates.WaitingForCoordinator;
    await t.wait(6);
    expect(t.status().phase).toBe('ready');
  });

  it('tells the reason the game gave', async () => {
    t.loadSong.mockResolvedValueOnce(['a', 'b'].map((userId) => ({ userId, response: { type: userId === 'a' ? Response_ResponseType.Fail : Response_ResponseType.Success, details: { oneofKind: 'loadSong', loadSong: { message: "You cannot have a player download a map while they're playing" } } } })) as never);
    await t.wait(6);
    expect(t.status().message).toContain('a: still in a song');
    expect(t.status().message).not.toContain('download it');
  });
});
