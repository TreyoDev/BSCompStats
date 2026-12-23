// npx vitest run apps/worker/src/ta/room-entry.test.ts   (not part of `npm test`, which runs the core package's)
import { beforeEach, describe, expect, it } from 'vitest';
import { User_PlayStates } from 'moons-ta-client';
import { MATCH_GONE_SETTLE_MS, ROOM_SETTLE_MS, forgetJoins, inRoom, leavingMatch, noteJoined, noteLeft, noteMatchGone, settleIn } from './room-entry.js';

const menu = (guid: string) => ({ guid, playState: User_PlayStates.InMenu });
const waiting = (guid: string) => ({ guid, playState: User_PlayStates.WaitingForCoordinator });
beforeEach(() => forgetJoins());

describe('a game that has just joined the TA tournament', () => {
  it('is not put in a match until its room is open', () => {
    noteJoined('a', 1_000);
    expect(inRoom(menu('a'), 1_130)).toBe(false); // the moment the lost run's match was made
    expect(inRoom(waiting('a'), 1_260)).toBe(true); // its room opened: the plugin says so
  });

  it('is taken as ready after a few seconds even if it never says so', () => {
    noteJoined('q', 1_000);
    expect(inRoom(menu('q'), 1_000 + ROOM_SETTLE_MS - 1)).toBe(false);
    expect(inRoom(menu('q'), 1_000 + ROOM_SETTLE_MS)).toBe(true);
    expect(settleIn([menu('q'), waiting('w')], 2_000)).toBe(ROOM_SETTLE_MS - 1_000);
    expect(settleIn([menu('q')], 1_000 + ROOM_SETTLE_MS)).toBe(0);
  });

  it('is ready at once when it was there before the worker connected, or between songs', () => {
    expect(inRoom(menu('old'), 5)).toBe(true); // never seen joining: nothing to wait for
    noteJoined('b', 1_000);
    expect(inRoom(menu('b'), 60_000)).toBe(true); // a Quest game between songs says "in menu"
  });

  it('starts over on a new connection, and keeps the first time for the same one', () => {
    noteJoined('c', 1_000);
    noteJoined('c', 9_000); // the same connection reported again
    expect(inRoom(menu('c'), 1_000 + ROOM_SETTLE_MS)).toBe(true);
    noteLeft('c');
    noteJoined('c2', 20_000); // reopening TA in game is a new guid
    expect(inRoom(menu('c2'), 20_100)).toBe(false);
  });
});

describe('a game whose TA match was just deleted', () => {
  it('is not put in a new match until it has finished leaving the old one', () => {
    noteMatchGone(['r'], 10_000);
    expect(inRoom(waiting('r'), 10_004)).toBe(false); // Restart on a ready map made the new match 4 ms later
    expect(leavingMatch('r', 10_004)).toBe(true);
    expect(settleIn([waiting('r'), waiting('other')], 10_500)).toBe(MATCH_GONE_SETTLE_MS - 500);
    expect(inRoom(waiting('r'), 10_000 + MATCH_GONE_SETTLE_MS)).toBe(true);
    expect(leavingMatch('r', 10_000 + MATCH_GONE_SETTLE_MS)).toBe(false);
  });

  it('is forgotten when the connection goes', () => {
    noteMatchGone(['gone'], 10_000);
    noteLeft('gone');
    expect(inRoom(waiting('gone'), 10_001)).toBe(true);
  });
});
