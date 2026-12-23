import { describe, expect, it } from 'vitest';
import { managed } from './manage.js';
import { NOT_ALLOWED, notReady, whyNotLoad, whyNotStart, type Loadable, type Startable } from './runs.js';
import { rankOf } from './state.js';
import { mayClose, whyNotUndo } from './steps.js';

/** The rules both the site's buttons and an organiser's game go by. */
const match = { state: 'PLAYING', teamAId: 'A', teamBId: 'B', tournament: { modAllowed: true } };
const at = (s: number) => new Date(1_700_000_000_000 + s * 1000);
const map = (more: Partial<Loadable> = {}): Loadable => ({ scoresClosedAt: null, replayCalledByTeamIds: [], lineups: ['A', 'B'].map((teamId) => ({ teamId, slots: [{ playerId: teamId }] })), modRuns: [], attempts: [], ...more });
const past = (phase: string, attempt = 1) => ({ id: phase, attempt, phase, createdAt: at(0), endedAt: phase === 'done' || phase === 'stopped' ? at(100) : null });

describe('loading a map', () => {
  const both = (m: Loadable, of = match) => [whyNotLoad(m, of, false), whyNotLoad(m, of, true)];
  it('once, and again only by restarting it', () => {
    expect(both(map())).toEqual([null, null]);
    expect(both(map({ modRuns: [past('loading')] }))).toEqual([expect.stringContaining('already loaded'), null]);
    expect(both(map({ modRuns: [past('done')] }))).toEqual([expect.stringContaining('has been played'), null]);
    expect(both(map({ modRuns: [past('stopped')] }))).toEqual([null, null]);
    // the go before a replay was called
    expect(both(map({ modRuns: [past('done')], replayCalledByTeamIds: ['A'] }))).toEqual([null, null]);
  });
  it('not over scores a stopped start left', () => {
    const left = (source: string) => map({ modRuns: [past('stopped')], attempts: [{ attempt: 1, source, createdAt: at(50) }] });
    expect(both(left('MANUAL'))).toEqual([expect.stringContaining('still has scores'), null]);
    expect(both(left('TA'))).toEqual([null, null]);
  });
  it('neither way when it is final, over, not allowed, or a side has no lineup', () => {
    for (const [m, of] of [[map({ scoresClosedAt: at(1) }), match], [map(), { ...match, state: 'COMPLETE' }], [map({ lineups: map().lineups.slice(1) }), match], [map({ lineups: [{ teamId: 'A', slots: [] }, map().lineups[1]!] }), match]] as const) expect(both(m, of)).toEqual([expect.any(String), expect.any(String)]);
    expect(both(map(), { ...match, tournament: { modAllowed: false } })).toEqual([NOT_ALLOWED, NOT_ALLOWED]);
  });
});

describe('starting a run', () => {
  const run = (phase: string, ...states: string[]): Startable => ({ phase, players: states.map((state, i) => ({ playerId: `p${i}`, state, waived: false, deviceId: `d${i}`, player: { name: `P${i}` } })) });
  const both = (r: Startable, there: (id: string | null) => boolean = () => true) => [whyNotStart(r, true, false, there), whyNotStart(r, true, true, there)];
  it('when all have it, or without those who do not', () => {
    expect(both(run('loading', 'loaded', 'loaded'))).toEqual([null, null]);
    expect(both(run('loading', 'loaded', 'waiting'))).toEqual(['P1 has not loaded the map yet.', null]);
    expect(both(run('loading', 'waiting', 'failed'))).toEqual(['P0 and P1 have not loaded the map yet.', 'Nobody is ready to play.']);
    expect(both(run('entering', 'ready', 'entering'))).toEqual([expect.stringContaining('going into the song'), null]);
    for (const phase of ['playing', 'done', 'stopped']) expect(both(run(phase, 'loaded'))).toEqual([expect.any(String), expect.any(String)]);
  });
  it('one who has it and is not connected counts as missing for "without them"', () => {
    const r = run('loading', 'loaded', 'loaded');
    expect(notReady(r, true, (id) => id !== 'd1').map((p) => p.playerId)).toEqual(['p1']);
    expect(notReady(r, false, () => false)).toEqual([]);
    expect(both(r, () => false)[1]).toBe('Nobody is ready to play.');
  });
});

describe('undoing', () => {
  const m = (more: object = {}) => ({ poolMapId: 'x', isTiebreaker: false, startRequestedAt: null, scores: 0, inGame: false, ...more });
  const last = { type: 'PICK', poolMapId: 'x' };
  it('a pick nobody has played, a ban always, and nothing under a loaded map or the tiebreaker', () => {
    expect(whyNotUndo({ state: 'PICKBAN', last, maps: [m()] })).toBeNull();
    expect(whyNotUndo({ state: 'PICKBAN', last, maps: [m({ scores: 1 })] })).toMatchObject({ stale: false });
    expect(whyNotUndo({ state: 'PICKBAN', last, maps: [m({ inGame: true })] })).toMatchObject({ stale: false });
    expect(whyNotUndo({ state: 'PICKBAN', last: { type: 'BAN', poolMapId: 'y' }, maps: [m({ scores: 1, inGame: true })] })).toBeNull();
    expect(whyNotUndo({ state: 'PLAYING', last, maps: [m(), m({ poolMapId: 't', isTiebreaker: true, inGame: true })] })).toMatchObject({ stale: false });
    expect(whyNotUndo({ state: 'COMPLETE', last, maps: [] })).toMatchObject({ stale: true });
    expect(whyNotUndo({ state: 'PICKBAN', last: undefined, maps: [] })).toMatchObject({ stale: true });
  });
});

describe('who may', () => {
  it('call scores final', () => {
    const of = (captainsPullScores: boolean, captainsEnterScores = false) => ({ teamAId: 'A', teamBId: 'B', tournament: { captainsPullScores, captainsEnterScores } });
    const captain = { userId: 'u', globalRole: 'USER', captainOfTeamIds: ['B'] } as const;
    expect(mayClose({ ...captain, tournamentRole: 'ORGANIZER' }, of(false))).toBe('any');
    expect([mayClose(captain, of(true)), mayClose(captain, of(false, true)), mayClose(captain, of(false))]).toEqual(['scored', 'scored', null]);
  });
  it('run matches from a game: only with the word of the account the player belongs to', () => {
    expect(managed({ managedByUserId: 'u' }, { userId: 'u' })).toBe(true);
    for (const [by, of] of [[null, null], [null, 'u'], ['u', null], ['u', 'v']] as const) expect(managed({ managedByUserId: by }, { userId: of })).toBe(false);
  });
});

it('puts what is under way first, then to come, over, and what nobody closed', () => {
  const now = at(0).getTime(), hours = (h: number) => new Date(now + h * 3_600_000);
  const m = (state: 'SETUP' | 'PICKBAN' | 'PLAYING' | 'COMPLETE', created: number, due: number | null = null) => rankOf({ state, createdAt: hours(created), startedAt: null, completedAt: state === 'COMPLETE' ? hours(created) : null, scheduledAt: due === null ? null : hours(due), bracketNode: null, actions: [] }, now)[0];
  expect([m('PLAYING', -1), m('PICKBAN', -11), m('SETUP', -100, 3), m('SETUP', -1), m('COMPLETE', -1), m('PLAYING', -13), m('SETUP', -100, -13)]).toEqual([0, 0, 1, 1, 2, 3, 3]);
});
