/**
 * Replays of match runs: which one belongs to a run, and whether BeatLeader's
 * is provably of the same play.
 *
 * A replay on a match run is only worth anything if it is what was played in
 * the match. A player's best on the map, a warm-up or a later go is not. So
 * every rule here answers "yes" or nothing: any doubt means no replay.
 */

/** Where a kept replay's file is. By its own id, so it stays findable when the match or tournament is gone. */
export function replayPath(dir: string, id: string, source: string): string {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('not a replay id');
  return `${dir.replace(/\/+$/, '')}/${id.slice(0, 2)}/${id}.${replayExt(source)}`;
}

export const replayExt = (source: string): 'bsor' | 'tarf' => (source === 'TA' ? 'tarf' : 'bsor');

/** The score as the game showed it: a failed run is stored doubled back from No Fail's halving. */
export const shownScore = (run: { score: number; failed: boolean }): number => (run.failed ? Math.round(run.score / 2) : run.score);

/** Between when a run's result was in and when BeatLeader had received it. */
const UPLOAD_SECONDS = 30;

/** The moments a run was played between, in Unix seconds. */
export interface PlayWindow {
  /** Nobody can have started it earlier. */
  from: number;
  /** Its result was known by then. */
  to: number;
}

const seconds = (d: Date) => Math.floor(d.getTime() / 1000);

export interface WindowInput {
  /** Which run: 1, or more once replays were called. */
  attempt: number;
  /** Where the run's score came from: TA, AUTO (BeatLeader) or MANUAL. */
  source: string;
  /** Unix seconds the run ended, as its source has it. */
  timeset: number | null;
  map: { createdAt: Date; runOpenedAt: Date; scoresClosedAt: Date | null; replaysCalled: number };
  /** When TA last loaded the map for this run; null where TA did not run it. */
  taStartedAt: Date | null;
}

/**
 * When a run was played, or null where the site does not know well enough: a
 * score typed in by hand says nothing about when.
 */
export function playWindow(run: WindowInput): PlayWindow | null {
  if (run.timeset == null) return null;
  if (run.source === 'TA') {
    // From the map being loaded for the players to their results: one play of the song, no room for another.
    return run.taStartedAt ? { from: seconds(run.taStartedAt), to: run.timeset + UPLOAD_SECONDS } : null;
  }
  if (run.source !== 'AUTO') return null;
  const latest = run.attempt === run.map.replaysCalled + 1;
  if (latest) return { from: seconds(run.map.runOpenedAt), to: run.map.scoresClosedAt ? seconds(run.map.scoresClosedAt) : run.timeset };
  // An earlier run was over before the replay was called. Only the first one's opening is still known.
  if (run.attempt === 1) return { from: seconds(run.map.createdAt), to: seconds(run.map.runOpenedAt) };
  return null;
}

/** A run or score as BeatLeader lists it. */
export interface BeatLeaderRun {
  id: number;
  /** Unix seconds it was received, which is right after it ended. */
  endedAt: number;
  /** Seconds into the song it ended. */
  played: number;
  baseScore: number;
  modifiers: string;
  replayUrl: string | null;
}

export const diedUnderNoFail = (modifiers: string): boolean => modifiers.split(',').some((m) => m.trim().toUpperCase() === 'NF');

const inWindow = (run: { endedAt: number; played: number }, window: PlayWindow) =>
  run.endedAt - Math.max(0, run.played) >= window.from && run.endedAt <= window.to;

/**
 * BeatLeader's record of a match run, or null. Same player and map are the
 * caller's: it asked for that player's runs on that map. Here: played inside
 * the run's window, exactly its score, and the only one that is.
 */
export function sameRun(
  runs: readonly BeatLeaderRun[],
  match: { score: number; failed: boolean; beatLeaderId: number | null },
  window: PlayWindow | null,
): BeatLeaderRun | null {
  if (!window) return null;
  const fits = runs.filter(
    (r) =>
      inWindow(r, window) &&
      r.baseScore === shownScore(match) &&
      diedUnderNoFail(r.modifiers) === match.failed &&
      (match.beatLeaderId == null || r.id === match.beatLeaderId),
  );
  return fits.length === 1 && fits[0]!.replayUrl ? fits[0]! : null;
}

export interface FileFacts {
  playerId: string;
  hash: string;
  difficulty: string;
  mode: string;
  score: number | null;
  recordedAt: number;
  practice: boolean;
}

/**
 * The last check, on the BeatLeader file itself: what is wrong with it as this
 * run's replay, or null when nothing is. BeatLeader writes the time the song
 * began in it, by the player's clock.
 */
export function fileMismatch(
  file: FileFacts,
  run: { playerIds: readonly string[]; hash: string; difficulty: string; mode: string; score: number; failed: boolean },
  window: PlayWindow,
): string | null {
  if (!run.playerIds.includes(file.playerId)) return 'another player';
  if (file.hash.toUpperCase() !== run.hash.toUpperCase()) return 'another map';
  if (file.difficulty !== run.difficulty || file.mode !== run.mode) return 'another difficulty';
  if (file.practice) return 'a practice run';
  if (file.score !== shownScore(run)) return 'another score';
  const began = file.recordedAt / 1000;
  if (!(began >= window.from && began <= window.to)) return 'played at another time';
  return null;
}

export interface KeptReplay {
  source: string;
  playerId: string | null;
  attempt: number | null;
  taMatchId: string | null;
  modRunId?: string | null;
  endType: string;
  score: number | null;
  recordedAt: Date;
}

/**
 * The kept replay to show for a run, or null.
 *
 * TA's recording names the TA match it was made in, and every start makes a
 * new one: the last start of this run is the play that counted (an earlier one
 * was restarted, and its scores were thrown away with it). A recording of an
 * earlier start (the map was loaded once more and then not played), one of
 * several of the same start, or of a run whose score is not TA's, must have
 * exactly the run's score.
 *
 * Our own mod's names the start it was made in (`modRunId`, the one of this go
 * that was not stopped), and there is one per player and start.
 */
export function replayOfRun<T extends KeptReplay>(
  kept: readonly T[],
  run: { playerId: string; attempt: number; score: number; failed: boolean; source: string },
  lastTaMatchId: string | null,
  modRunId: string | null = null,
): T | null {
  const mine = kept.filter((r) => r.playerId === run.playerId && r.attempt === run.attempt);
  const ours = modRunId != null && mine.find((r) => r.source === 'MOD' && r.modRunId === modRunId);
  // (a score typed in from what the mod reported is the same play, if it is the same score)
  if (ours && (run.source === 'MOD' || (run.source === 'MANUAL' && ours.score === shownScore(run)))) return ours;
  const recorded = mine
    .filter((r) => r.source === 'TA' && r.taMatchId != null)
    .sort((a, b) => Number(b.taMatchId === lastTaMatchId) - Number(a.taMatchId === lastTaMatchId) || b.recordedAt.getTime() - a.recordedAt.getTime());
  // (even one that says QUIT: players sent to the menu after the last note have played the song, and it counts)
  const exact = recorded.find((r) => r.score != null && (r.score === run.score || r.score === shownScore(run)));
  if (exact) return exact;
  // Modifiers can make TA's score differ from the notes' own. Then only the one recording of the start TA scored will do.
  const last = recorded.filter((r) => r.taMatchId === lastTaMatchId && r.endType !== 'QUIT');
  if (run.source === 'TA' && last.length === 1) return last[0]!;
  return mine.find((r) => r.source === 'BL' && r.score === shownScore(run)) ?? null;
}

/**
 * Whether the BeatLeader run a score was pulled from may be linked as this
 * run's replay without the file having been checked. The score is that run's
 * by definition; what is asked is that it was played as part of this map.
 */
export function linkIsThisRun(run: WindowInput & { replayUrl: string | null }): boolean {
  if (run.source !== 'AUTO' || !run.replayUrl || run.timeset == null) return false;
  const window = playWindow(run);
  return !!window && run.timeset >= window.from && run.timeset <= window.to;
}
