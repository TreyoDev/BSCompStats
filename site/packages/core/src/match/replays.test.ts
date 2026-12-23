import { describe, expect, it } from 'vitest';
import { fileMismatch, linkIsThisRun, playWindow, replayOfRun, replayPath, sameRun, type BeatLeaderRun, type KeptReplay, type WindowInput } from './replays.js';

const T0 = 1_800_000_000;
const at = (s: number) => new Date((T0 + s) * 1000);

/** A TA run: loaded at 100, the 180 s song ended at 300. */
const taRun: WindowInput = {
  attempt: 1, source: 'TA', timeset: T0 + 300, taStartedAt: at(100),
  map: { createdAt: at(0), runOpenedAt: at(0), scoresClosedAt: at(310), replaysCalled: 0 },
};
const window = playWindow(taRun)!;
const bl = (over: Partial<BeatLeaderRun> = {}): BeatLeaderRun => ({
  id: 1, endedAt: T0 + 298, played: 180, baseScore: 900_000, modifiers: '', replayUrl: 'https://cdn.replays.beatleader.com/1.bsor', ...over,
});
const match = { score: 900_000, failed: false, beatLeaderId: null };

describe('when a run was played', () => {
  it('for TA: from the map being loaded to the result', () => {
    expect(window).toEqual({ from: T0 + 100, to: T0 + 330 });
  });
  it('is not known without a TA start, or for a typed score', () => {
    expect(playWindow({ ...taRun, taStartedAt: null })).toBeNull();
    expect(playWindow({ ...taRun, source: 'MANUAL' })).toBeNull();
    expect(playWindow({ ...taRun, timeset: null })).toBeNull();
  });
  it('for a pulled run: while that run of the map was open', () => {
    const pulled = { ...taRun, source: 'AUTO', taStartedAt: null };
    expect(playWindow(pulled)).toEqual({ from: T0, to: T0 + 310 });
    // a replay was called at 400: run 1 was over by then, run 2 opened then
    const again = { ...pulled, map: { ...pulled.map, runOpenedAt: at(400), scoresClosedAt: at(700), replaysCalled: 1 } };
    expect(playWindow(again)).toEqual({ from: T0, to: T0 + 400 });
    expect(playWindow({ ...again, attempt: 2 })).toEqual({ from: T0 + 400, to: T0 + 700 });
    // two called: when run 2 opened is no longer known
    expect(playWindow({ ...again, attempt: 2, map: { ...again.map, replaysCalled: 2 } })).toBeNull();
  });
});

describe("BeatLeader's run of a match run", () => {
  it('is the one with exactly that score, in that window', () => {
    expect(sameRun([bl({ id: 7 }), bl({ id: 8, endedAt: T0 - 5000, baseScore: 950_000 })], match, window)?.id).toBe(7);
  });
  it('is nothing on any doubt', () => {
    expect(sameRun([bl({ baseScore: 900_001 })], match, window), 'another score').toBeNull();
    expect(sameRun([bl({ endedAt: T0 + 3000 })], match, window), 'played later').toBeNull();
    expect(sameRun([bl({ endedAt: T0 + 250 })], match, window), 'began before the map was loaded').toBeNull();
    expect(sameRun([bl({ id: 1 }), bl({ id: 2 })], match, window), 'two that fit').toBeNull();
    expect(sameRun([bl({ replayUrl: null })], match, window), 'no file').toBeNull();
    expect(sameRun([bl({ modifiers: 'NF' })], match, window), 'one died, the other did not').toBeNull();
    expect(sameRun([bl({ id: 1 })], { ...match, beatLeaderId: 2 }, window), 'not the run the score came from').toBeNull();
    expect(sameRun([bl()], match, null), 'window unknown').toBeNull();
  });
  it('compares a failed run by the halved score', () => {
    expect(sameRun([bl({ baseScore: 450_000, modifiers: 'NF' })], { ...match, failed: true }, window)).not.toBeNull();
  });
});

describe('the BeatLeader file itself', () => {
  const file = { playerId: '7656', hash: 'ABC', difficulty: 'ExpertPlus', mode: 'Standard', score: 900_000, recordedAt: (T0 + 118) * 1000, practice: false };
  const run = { playerIds: ['7656'], hash: 'abc', difficulty: 'ExpertPlus', mode: 'Standard', score: 900_000, failed: false };
  it('must be of the same play in every respect', () => {
    expect(fileMismatch(file, run, window)).toBeNull();
    for (const wrong of [
      { playerId: '1' }, { hash: 'DEF' }, { difficulty: 'Expert' }, { mode: 'Lawless' }, { score: 899_999 }, { score: null }, { practice: true },
      { recordedAt: (T0 - 90_000) * 1000 }, { recordedAt: (T0 + 9000) * 1000 },
    ]) expect(fileMismatch({ ...file, ...wrong }, run, window), JSON.stringify(wrong)).not.toBeNull();
  });
});

describe('the kept replay shown for a run', () => {
  const run = { playerId: 'p', attempt: 1, score: 900_000, failed: false, source: 'TA' };
  const kept = (over: Partial<KeptReplay> = {}): KeptReplay => ({
    source: 'TA', playerId: 'p', attempt: 1, taMatchId: 'last', endType: 'CLEAR', score: 900_000, recordedAt: at(300), ...over,
  });
  it("is TA's recording of the last start", () => {
    const good = kept();
    expect(replayOfRun([kept({ taMatchId: 'restarted' }), good, kept({ endType: 'QUIT', score: 5 })], run, 'last')).toBe(good);
  });
  it('counts a recording that does not say how the song ended (TA 1.5.0 never does)', () => {
    const good = kept({ endType: 'INCOMPLETE' });
    expect(replayOfRun([good], run, 'last')).toBe(good);
    // two from one start: the one with the score, or neither
    const cut = kept({ endType: 'INCOMPLETE', score: 100, recordedAt: at(301) });
    expect(replayOfRun([cut, good], run, 'last')).toBe(good);
    expect(replayOfRun([cut, kept({ score: 200 })], run, 'last')).toBeNull();
    // left after the last note: the song was played, and TA's score is this one
    const left = kept({ endType: 'QUIT' });
    expect(replayOfRun([left], run, 'last')).toBe(left);
    expect(replayOfRun([kept({ endType: 'QUIT', score: 5 })], run, 'last')).toBeNull();
    // one, whose own score is without the modifiers TA counted
    expect(replayOfRun([cut], run, 'last')).toBe(cut);
  });
  it('is never one of another player, run or start', () => {
    expect(replayOfRun([kept({ playerId: 'q' }), kept({ attempt: 2 }), kept({ taMatchId: 'restarted', score: 5 }), kept({ taMatchId: null })], run, 'last')).toBeNull();
    expect(replayOfRun([kept({ taMatchId: null })], run, null)).toBeNull();
  });
  it('is an earlier start only with exactly the score that counted', () => {
    const first = kept({ taMatchId: 'first' });
    expect(replayOfRun([kept({ taMatchId: 'other', score: 5 }), first], run, 'loaded-again')).toBe(first);
  });
  it('must have the score where the score did not come from TA', () => {
    expect(replayOfRun([kept({ score: 5 })], { ...run, source: 'MANUAL' }, 'last')).toBeNull();
    expect(replayOfRun([kept()], { ...run, source: 'MANUAL' }, 'last')).not.toBeNull();
  });
  it("falls back to BeatLeader's with the same score", () => {
    const from = kept({ source: 'BL', taMatchId: null });
    expect(replayOfRun([from], run, 'last')).toBe(from);
    expect(replayOfRun([kept({ source: 'BL', taMatchId: null, score: 1 })], run, 'last')).toBeNull();
  });
});

describe('a link to a pulled run', () => {
  const pulled = { ...taRun, source: 'AUTO', replayUrl: 'https://x/1.bsor' };
  it('is given only for one played while the map was open', () => {
    expect(linkIsThisRun(pulled)).toBe(true);
    expect(linkIsThisRun({ ...pulled, timeset: T0 - 86_400 })).toBe(false);
    expect(linkIsThisRun({ ...pulled, timeset: T0 + 9000 })).toBe(false);
    expect(linkIsThisRun({ ...pulled, source: 'MANUAL' })).toBe(false);
    expect(linkIsThisRun({ ...pulled, replayUrl: null })).toBe(false);
  });
});

it('finds files by id only', () => {
  expect(replayPath('/r/', '0f8fad5b-d9cb-469f-a165-70867728950e', 'TA')).toBe('/r/0f/0f8fad5b-d9cb-469f-a165-70867728950e.tarf');
  expect(() => replayPath('/r', '../../../../etc/passwd/aaaaaaaaaaaaaa', 'TA')).toThrow();
});
