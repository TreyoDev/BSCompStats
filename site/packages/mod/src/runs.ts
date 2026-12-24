import { prisma, Prisma } from '@bscs/db';
import { FINAL_STATES, OPEN_PHASES, type PlayerState, type Progress, type Result } from './protocol.js';

/**
 * A run: one start of a match map, from "load it" to everyone's result.
 *
 *   loading   by itself some seconds after the pick (next.ts), or by an
 *             organiser: every game downloads the map and gets it into memory
 *   entering  an organiser pressed Start, or everyone Ready where the match
 *             starts by itself: every game goes into the song and
 *             holds it before the first note
 *   playing   `startAt` is set, once: the song begins for everyone at that moment
 *   done      nobody is playing any more
 *   stopped   an organiser stopped it: its results do not count
 *
 * Everything that lines players up is over once `startAt` has passed. Nothing
 * here can change a song that is being played, except an organiser's stop.
 */

/** From "everyone is ready" to the first moment of the song: time for the news to reach every game. */
export const START_LEAD_MS = 3000;
/** A result is still expected this long after the song should be over. */
export const RESULT_GRACE_MS = 90_000;

export type Outcome = { ok: true; runId: string } | { ok: false; error: string };
const no = (error: string): Outcome => ({ ok: false, error });
export const NOT_ALLOWED = 'A site admin has to allow the One Fifteen mod for this tournament first.';

type Tx = Prisma.TransactionClient;

/** Every change to a run goes through here one at a time: two organisers, or a game and an organiser, never interleave. */
function locked<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(115115)`;
      return work(tx);
    },
    { timeout: 15_000, maxWait: 15_000 },
  );
}

const final = (state: string) => (FINAL_STATES as readonly string[]).includes(state);
const names = (list: string[]) => (list.length < 2 ? (list[0] ?? '') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);

async function stopWithin(tx: Tx, runId: string): Promise<void> {
  await tx.modRun.update({ where: { id: runId }, data: { phase: 'stopped', endedAt: new Date() } });
  const run = await tx.modRun.findUniqueOrThrow({ where: { id: runId }, include: { players: true, matchMap: { select: { scoresClosedAt: true } } } });
  // scores someone has called final stay: this only ends the song
  if (run.matchMap.scoresClosedAt) return;
  for (const p of run.players.filter((p) => p.counted)) {
    await tx.matchMapAttempt.deleteMany({ where: { matchMapId: run.matchMapId, playerId: p.playerId, attempt: run.attempt, source: 'MOD' } });
  }
  await tx.modRunPlayer.updateMany({ where: { runId, counted: true }, data: { counted: false, notCounted: 'An organiser stopped this map.' } });
}

/** What decides whether a map can be loaded, as the database has it. */
export interface Loadable {
  scoresClosedAt: Date | null;
  replayCalledByTeamIds: string[];
  lineups: Array<{ teamId: string; slots: Array<{ playerId: string }> }>;
  modRuns: Array<{ id: string; attempt: number; phase: string; createdAt: Date; endedAt: Date | null }>;
  attempts: Array<{ attempt: number; source: string; createdAt: Date }>;
}
const isOpen = (r: { phase: string }) => (OPEN_PHASES as string[]).includes(r.phase);
/** Runs a restart puts an end to: those of this go, and any still open. */
const currentRuns = <R extends Loadable['modRuns'][number]>(map: { replayCalledByTeamIds: string[]; modRuns: R[] }): R[] =>
  map.modRuns.filter((r) => r.phase !== 'stopped' && (r.attempt === 1 + map.replayCalledByTeamIds.length || isOpen(r)));

/** Why this map cannot be loaded (or, with `restart`, played again) now. Null: it can, unless one of its players is busy (`busyPlayer`). */
export function whyNotLoad(map: Loadable, match: { state: string; teamAId: string; teamBId: string; tournament: { modAllowed: boolean } }, restart: boolean): string | null {
  if (!match.tournament.modAllowed) return NOT_ALLOWED;
  if (match.state === 'COMPLETE') return 'This match is complete.';
  if (map.scoresClosedAt) return "This map's scores are final. Reopen them to play it again.";
  if (!restart) {
    const attempt = 1 + map.replayCalledByTeamIds.length;
    const current = currentRuns(map);
    if (current.some(isOpen)) return 'This map is already loaded for the players.';
    if (current.length) return 'This map has been played. Restart it to play it again.';
    // Scores a stopped start left behind (typed in, or final when it was stopped): those players would play the whole map
    // and find it does not count. One TournamentAssistant reported is different: someone may be playing it there.
    const left = map.modRuns.some((r) => r.attempt === attempt && map.attempts.some((a) => a.source !== 'TA' && a.attempt === attempt && a.createdAt >= r.createdAt && a.createdAt <= r.endedAt!));
    if (left) return 'This map still has scores. Restart it to play it again.';
  }
  if ([match.teamAId, match.teamBId].some((teamId) => !map.lineups.find((l) => l.teamId === teamId)?.slots.length)) return 'Both teams need a lineup for this map first.';
  return null;
}

/** Why these players cannot be given this map now: one of them is still in another. Null: they can. */
export async function busyPlayer(db: Tx | typeof prisma, playerIds: string[], matchMapId: string, matchId: string): Promise<string | null> {
  const elsewhere = await db.modRunPlayer.findFirst({
    where: { playerId: { in: playerIds }, run: { phase: { in: OPEN_PHASES }, matchMapId: { not: matchMapId }, matchMap: { match: { state: { not: 'COMPLETE' } } }, OR: [{ phase: 'playing' }, { matchMap: { match: { tournament: { modAllowed: true } } } }] }, state: { notIn: [...FINAL_STATES] } },
    include: { player: { select: { name: true } }, run: { select: { matchMap: { select: { match: { select: { id: true, name: true } } } } } } },
  });
  if (!elsewhere) return null;
  const where = elsewhere.run.matchMap.match;
  return where.id === matchId ? 'Another map of this match is still going. Stop it first.' : `${elsewhere.player.name} is still playing in ${where.name}.`;
}

/**
 * Ask everyone in the map's lineups to load it. With `restart`, whatever was
 * going on with this map is stopped first, and every score of this go is
 * taken back, wherever it came from: everyone plays it from the beginning.
 */
export function loadMap(matchMapId: string, byUserId: string | null, restart = false): Promise<Outcome> {
  return locked(async (tx) => {
    const map = await tx.matchMap.findUnique({
      where: { id: matchMapId },
      include: {
        match: { select: { id: true, state: true, teamAId: true, teamBId: true, tournament: { select: { modAllowed: true } } } },
        lineups: { include: { slots: true } },
        modRuns: { orderBy: { createdAt: 'desc' } },
        attempts: true,
      },
    });
    if (!map) return no('That map is not part of a match.');
    const refused = whyNotLoad(map, map.match, restart);
    if (refused) return no(refused);

    const attempt = 1 + map.replayCalledByTeamIds.length;
    const teams = new Map<string, string[]>();
    for (const teamId of [map.match.teamAId, map.match.teamBId]) {
      for (const s of map.lineups.find((l) => l.teamId === teamId)!.slots) teams.set(s.playerId, [...(teams.get(s.playerId) ?? []), teamId]);
    }
    const busy = await busyPlayer(tx, [...teams.keys()], matchMapId, map.match.id);
    if (busy) return no(busy);

    for (const r of currentRuns(map)) await stopWithin(tx, r.id);
    if (restart) await tx.matchMapAttempt.deleteMany({ where: { matchMapId, attempt } });
    const run = await tx.modRun.create({
      data: {
        matchMapId, attempt, startedById: byUserId,
        players: { create: [...teams].map(([playerId, teamIds]) => ({ playerId, teamIds })) },
      },
    });
    return { ok: true, runId: run.id };
  });
}

/** What decides whether a run can be started. */
export interface Startable {
  phase: string;
  players: Array<{ playerId: string; state: string; waived: boolean; deviceId: string | null; player: { name: string } }>;
}
/** Those a start is waiting for and does not have; for `anyway` that is also who is ready but not connected. */
export function notReady(run: Startable, anyway: boolean, isOnline: (deviceId: string | null) => boolean) {
  const good = run.phase === 'loading' ? 'loaded' : 'ready';
  return run.players.filter((p) => !p.waived && (p.state !== good || (anyway && !isOnline(p.deviceId))));
}
/** Why this run cannot be started now. Null: it can. */
export function whyNotStart(run: Startable, modAllowed: boolean, anyway: boolean, isOnline: (deviceId: string | null) => boolean): string | null {
  if (!modAllowed) return NOT_ALLOWED;
  if (run.phase === 'stopped') return 'This map was stopped. Load it again.';
  if (run.phase === 'playing' || run.phase === 'done') return 'This map has already started.';
  if (run.phase === 'entering' && !anyway) return 'The players are going into the song. It starts when all of them are there.';
  const late = notReady(run, anyway, isOnline);
  if (late.length && !anyway) return `${names(late.map((p) => p.player.name))} ${late.length > 1 ? 'have' : 'has'} not loaded the map yet.`;
  if (late.length === run.players.filter((p) => !p.waived).length) return 'Nobody is ready to play.';
  return null;
}

/**
 * Start the loaded map. Everyone goes into the song and holds; it begins for
 * all of them together once the last one is there. `anyway` stops waiting for
 * whoever is not ready at this moment, or not connected (`isOnline`).
 */
export function startRun(runId: string, anyway = false, isOnline: (deviceId: string | null) => boolean = () => true): Promise<Outcome> {
  return locked(async (tx) => {
    const run = await tx.modRun.findUnique({ where: { id: runId }, include: { players: { include: { player: { select: { name: true } } } }, matchMap: { select: { match: { select: { tournament: { select: { modAllowed: true } } } } } } } });
    if (!run) return no('That start is gone.');
    const refused = whyNotStart(run, run.matchMap.match.tournament.modAllowed, anyway, isOnline);
    if (refused) return no(refused);

    const late = notReady(run, anyway, isOnline);
    if (late.length) await tx.modRunPlayer.updateMany({ where: { runId, playerId: { in: late.map((p) => p.playerId) } }, data: { waived: true } });
    if (run.phase === 'loading') await tx.modRun.update({ where: { id: runId }, data: { phase: 'entering' } });
    return { ok: true, runId };
  });
}

/** Stop a map: whoever is in the song leaves it, and nothing from this run counts. */
export function stopRun(runId: string): Promise<Outcome> {
  return locked(async (tx) => {
    const run = await tx.modRun.findUnique({ where: { id: runId } });
    if (!run) return no('That start is gone.');
    if (run.phase === 'done') return no('Everyone has finished this map. Restart it to play it again.');
    if (run.phase !== 'stopped') await stopWithin(tx, runId);
    return { ok: true, runId };
  });
}

/**
 * Stop what has not begun yet: of a match that is over, of one map whose
 * players or go have changed, or of a tournament the mod is taken away from.
 * A song that is being played goes on.
 */
export function stopWaiting(where: { matchId: string } | { matchMapId: string } | { tournamentId: string }): Promise<number> {
  const matchMap = 'matchId' in where ? { matchId: where.matchId } : 'matchMapId' in where ? { id: where.matchMapId } : { match: { tournamentId: where.tournamentId } };
  return locked(async (tx) => {
    const runs = await tx.modRun.findMany({ where: { phase: { in: ['loading', 'entering'] }, matchMap }, select: { id: true } });
    for (const r of runs) await stopWithin(tx, r.id);
    return runs.length;
  });
}

/** Is this map in the players' games right now? "loading": nobody is in the song yet. */
export async function mapInGame(matchMapId: string): Promise<'playing' | 'loading' | null> {
  const runs = await prisma.modRun.findMany({ where: { matchMapId, phase: { in: OPEN_PHASES } }, select: { phase: true } });
  return runs.some((r) => r.phase !== 'loading') ? 'playing' : runs.length ? 'loading' : null;
}

/** What a game says about where it is. False when it no longer matters. */
export function recordProgress(deviceId: string, playerId: string, msg: Progress): Promise<boolean> {
  return locked(async (tx) => {
    const p = await tx.modRunPlayer.findUnique({ where: { runId_playerId: { runId: msg.runId, playerId } }, include: { run: true } });
    if (!p || final(p.state) || !(OPEN_PHASES as string[]).includes(p.run.phase)) return false;
    // the song is this device's alone, once begun
    if (p.state === 'playing' && p.deviceId && p.deviceId !== deviceId) return false;
    // said before it heard that the song had begun, or arriving out of order
    if (p.state === 'playing' && msg.state !== 'left') return false;
    if (p.state === msg.state && p.deviceId === deviceId && p.error === (msg.error ?? null)) return false;
    // nobody goes into a song they were not waited for, once it has begun
    if (p.run.startAt && msg.state === 'entering') return false;
    // leaving before the song began is not the end of it: they can still come back
    const state: PlayerState = msg.state === 'left' && !p.run.startAt ? 'waiting' : msg.state;
    await tx.modRunPlayer.update({
      where: { runId_playerId: { runId: msg.runId, playerId } },
      // whoever has to load it again presses Ready again, and so on another game
      data: { state, error: state === 'failed' ? (msg.error ?? 'The map did not load.') : null, stateAt: new Date(), deviceId, ...(state === 'loaded' && p.deviceId === deviceId ? {} : { readied: false }) },
    });
    return true;
  });
}

/** The player pressed Ready, or took it back. Only while their game has the map and nobody has started it. False when it changes nothing. */
export function readyUp(deviceId: string, playerId: string, runId: string, ready: boolean): Promise<boolean> {
  return locked(async (tx) => {
    const { count } = await tx.modRunPlayer.updateMany({ where: { runId, playerId, deviceId, state: 'loaded', readied: !ready, run: { phase: 'loading' } }, data: { readied: ready } });
    return count > 0;
  });
}

/**
 * A game has (re)connected and said what it is doing. If it is not in the run
 * we thought it was, that game was closed or crashed.
 */
export function reconcile(deviceId: string, playerId: string, inRunId: string | null, unsent: readonly string[]): Promise<boolean> {
  return locked(async (tx) => {
    const open = await tx.modRunPlayer.findMany({
      where: { playerId, deviceId, run: { phase: { in: OPEN_PHASES } }, runId: { notIn: [...unsent, ...(inRunId ? [inRunId] : [])] }, state: { notIn: ['waiting', ...FINAL_STATES] } },
      include: { run: { select: { startAt: true } } },
    });
    for (const p of open) {
      // the map is in the memory of a game that is gone; a new one has to load it again
      const state: PlayerState = p.run.startAt && ['entering', 'ready', 'playing'].includes(p.state) ? 'lost' : 'waiting';
      await tx.modRunPlayer.update({ where: { runId_playerId: { runId: p.runId, playerId } }, data: { state, stateAt: new Date(), error: null, readied: false } });
    }
    return open.length > 0;
  });
}

export interface Ack {
  counted: boolean;
  reason: string | null;
  /** Something changed: false for a repeat. */
  fresh: boolean;
  matchId: string | null;
}

/** Take a finished run in. The same result again changes nothing and gets the same answer. */
export function recordResult(deviceId: string, playerId: string, r: Result): Promise<Ack> {
  return locked(async (tx) => {
    const p = await tx.modRunPlayer.findUnique({
      where: { runId_playerId: { runId: r.runId, playerId } },
      include: { run: { include: { matchMap: { include: { lineups: { select: { teamId: true, slots: { select: { playerId: true } } } }, poolMap: { include: { leaderboard: { include: { map: true } } } } } } } } },
    });
    const nothing = (reason: string): Ack => ({ counted: false, reason, fresh: false, matchId: null });
    if (!p) return nothing('This player was not in that run.');
    const { run } = p;
    const { matchMap } = run;
    if (p.resultId) return { ...(p.resultId === r.id ? { counted: p.counted, reason: p.notCounted } : { counted: false, reason: 'There is already a result for this run.' }), fresh: false, matchId: matchMap.matchId };

    // an id is one result's for ever: a second game's with the same can only be refused, not stored
    if (await tx.modRunPlayer.findUnique({ where: { resultId: r.id }, select: { runId: true } })) return nothing('That result belongs to another run.');

    const board = matchMap.poolMap.leaderboard;
    // for the teams that still field them
    let teamIds = p.teamIds.filter((id) => matchMap.lineups.some((l) => l.teamId === id && l.slots.some((s) => s.playerId === playerId)));
    let reason: string | null = null;
    if (run.phase === 'stopped') reason = 'An organiser stopped this map.';
    else if (r.end !== 'clear') reason = r.end === 'stopped' ? 'An organiser stopped this map.' : 'The song was not played to the end.';
    else if (r.hash !== board.map.hash.toLowerCase()) reason = 'It was another version of the map.';
    else if (r.score > Math.max(r.maxScore, board.maxScore)) reason = "The score does not fit the map's highest possible score.";
    else if (run.attempt > 1 + matchMap.replayCalledByTeamIds.length) reason = 'The replay it was played for has been cancelled.';
    else if (!teamIds.length) reason = 'This player is not in the lineup any more.';
    else if (matchMap.scoresClosedAt) reason = "The map's scores were already final.";
    else {
      // fielded by both sides, they may have a score for one of them already
      const there = await tx.matchMapAttempt.findMany({ where: { matchMapId: matchMap.id, playerId, attempt: run.attempt }, select: { teamId: true } });
      teamIds = teamIds.filter((id) => !there.some((a) => a.teamId === id));
      if (!teamIds.length) reason = 'There was already a score for this player.';
    }

    if (!reason) {
      // The hash says it is the right map. Should the site's figure and the game's ever differ, the score still counts.
      const maxScore = r.score > board.maxScore ? r.maxScore : board.maxScore;
      if (maxScore !== r.maxScore) console.warn(`highest possible score of ${r.hash} ${board.difficultyName}: ${board.maxScore} here, ${r.maxScore} in the game`);
      await tx.matchMapAttempt.createMany({
        data: teamIds.map((teamId) => ({
          matchMapId: matchMap.id, teamId, playerId, attempt: run.attempt,
          // before No Fail's halving, as every other source is kept
          score: r.score, accuracy: r.score / maxScore, failed: r.failed,
          misses: r.misses + r.badCuts, source: 'MOD', endType: 'CLEAR', timeset: Math.floor(r.endedAt / 1000),
        })),
      });
    }
    await tx.modRunPlayer.update({
      where: { runId_playerId: { runId: r.runId, playerId } },
      data: { state: r.end === 'quit' ? 'left' : 'finished', stateAt: new Date(), error: null, deviceId, resultId: r.id, result: r as unknown as Prisma.InputJsonValue, receivedAt: new Date(), counted: !reason, notCounted: reason },
    });
    return { counted: !reason, reason, fresh: true, matchId: matchMap.matchId };
  });
}

/**
 * Move open runs along: send everyone into the song once all have pressed
 * Ready, where the match starts by itself; set the start time once everyone
 * waited for is there and can hear it; and close runs that are over. Returns the matches changed.
 */
export function advance(isOnline: (deviceId: string | null) => boolean, now = Date.now()): Promise<string[]> {
  return locked(async (tx) => {
    const changed: string[] = [];
    const loaded = await tx.modRun.findMany({
      where: { phase: 'loading', matchMap: { match: { autoStart: true, state: { not: 'COMPLETE' }, tournament: { modAllowed: true } } } },
      include: { players: true, matchMap: { select: { matchId: true } } },
    });
    for (const run of loaded) {
      if (!run.players.length || !run.players.every((p) => p.waived || (p.state === 'loaded' && p.readied && isOnline(p.deviceId)))) continue;
      await tx.modRun.update({ where: { id: run.id }, data: { phase: 'entering' } });
      changed.push(run.matchMap.matchId);
    }
    const runs = await tx.modRun.findMany({
      where: { phase: { in: ['entering', 'playing'] } },
      include: { players: true, matchMap: { select: { matchId: true, poolMap: { select: { leaderboard: { select: { duration: true, map: { select: { duration: true } } } } } } } } },
    });
    for (const run of runs) {
      if (run.phase === 'entering') {
        const waitedFor = run.players.filter((p) => !p.waived);
        // someone ready with a dropped connection would not hear the start: they are waited for too
        if (waitedFor.length && waitedFor.every((p) => p.state === 'ready' && isOnline(p.deviceId))) {
          await tx.modRun.update({ where: { id: run.id }, data: { phase: 'playing', startAt: new Date(now + START_LEAD_MS) } });
          changed.push(run.matchMap.matchId);
        }
        continue;
      }
      const board = run.matchMap.poolMap.leaderboard;
      const songMs = (board.duration || board.map.duration || 600) * 1000;
      const overdue = now > run.startAt!.getTime() + songMs + RESULT_GRACE_MS;
      const going = run.players.filter((p) => !final(p.state));
      const othersDone = run.players.every((p) => p.waived || final(p.state));
      // a waived player who never got into the song is not playing it; one who was held and has not come back is not waited for at the end either
      const absent = going.filter((p) => overdue || (p.waived && (!['entering', 'ready', 'playing'].includes(p.state) || (p.state !== 'playing' && othersDone && !isOnline(p.deviceId)))));
      for (const p of absent) {
        await tx.modRunPlayer.update({ where: { runId_playerId: { runId: run.id, playerId: p.playerId } }, data: { state: 'lost', stateAt: new Date(now) } });
      }
      if (absent.length === going.length) {
        await tx.modRun.update({ where: { id: run.id }, data: { phase: 'done', endedAt: new Date(now) } });
        if (!absent.length) await closeClean(tx, run, new Date(now));
      }
      if (absent.length || !going.length) changed.push(run.matchMap.matchId);
    }
    return changed;
  });
}

/**
 * A map that went as it should closes by itself, which opens the next pick or ban: everyone in both lineups, as they are now, played this run
 * to the end and has that score. Anything else is left for an organiser. One who reopens it has the last word: a run ends only once.
 */
async function closeClean(tx: Tx, run: { matchMapId: string; attempt: number; players: Array<{ playerId: string; state: string; counted: boolean }> }, at: Date): Promise<void> {
  const map = await tx.matchMap.findUniqueOrThrow({
    where: { id: run.matchMapId },
    include: { match: { select: { teamAId: true, teamBId: true } }, lineups: { include: { slots: true } }, attempts: { where: { attempt: run.attempt } } },
  });
  // a replay called while this was being played is still to come
  if (map.scoresClosedAt || run.attempt !== 1 + map.replayCalledByTeamIds.length) return;
  const clean = [map.match.teamAId, map.match.teamBId].every((teamId) => {
    const slots = map.lineups.find((l) => l.teamId === teamId)?.slots ?? [];
    return slots.length > 0 && slots.every(({ playerId }) =>
      run.players.some((p) => p.playerId === playerId && p.state === 'finished' && p.counted) && map.attempts.some((a) => a.playerId === playerId && a.teamId === teamId && a.source === 'MOD'));
  });
  if (clean) await tx.matchMap.update({ where: { id: map.id }, data: { scoresClosedAt: at } });
}

/** Which of these players are in a song of ours right now, or held before one. */
export async function playersInSong(playerIds: string[]): Promise<Set<string>> {
  if (!playerIds.length) return new Set();
  const rows = await prisma.modRunPlayer.findMany({
    where: { playerId: { in: playerIds }, state: { in: ['entering', 'ready', 'playing'] }, run: { phase: { in: ['entering', 'playing'] } } },
    select: { playerId: true },
  });
  return new Set(rows.map((r) => r.playerId));
}

/** The device a player is playing a song on right now: no other game of theirs may take over from it. */
export async function deviceInSong(playerId: string): Promise<string | null> {
  const p = await prisma.modRunPlayer.findFirst({
    where: { playerId, state: { in: ['entering', 'ready', 'playing'] }, run: { phase: { in: ['entering', 'playing'] } } },
    orderBy: { run: { createdAt: 'desc' } },
    select: { deviceId: true },
  });
  if (!p?.deviceId) return null;
  // one that was unlinked meanwhile can hold nobody up
  return (await prisma.modDevice.count({ where: { id: p.deviceId, unlinkedAt: null } })) ? p.deviceId : null;
}

/** The run whose live picture this game has: `runId` if it plays that, else the one it is playing or came out of in the last two minutes. */
export async function pictureRun(deviceId: string, playerId: string, runId?: string): Promise<string | null> {
  const p = await prisma.modRunPlayer.findFirst({
    where: {
      playerId, deviceId, ...(runId ? { runId } : {}), run: { phase: { not: 'stopped' }, startAt: { not: null } },
      OR: [{ state: 'playing' }, { state: { in: [...FINAL_STATES] }, stateAt: { gt: new Date(Date.now() - 120_000) } }],
    },
    orderBy: { run: { createdAt: 'desc' } },
    select: { runId: true },
  });
  return p?.runId ?? null;
}
