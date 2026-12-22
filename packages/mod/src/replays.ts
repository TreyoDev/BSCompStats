import { readReplayInfo } from '@bscs/core';
import { replayPath } from '@bscs/core/match';
import { prisma } from '@bscs/db';
import { replaysAllowed, storeReplay } from '@bscs/db/replays';
import type { ReplayAnswer } from './protocol.js';

/**
 * A replay the mod recorded: whether it is wanted, and keeping it. The cases
 * and their order are the table in ../protocol/PROTOCOL.md ("Replays").
 */
export interface Answer { http: number; body: ReplayAnswer }

const notKept = (reason: string, http = 200): Answer => ({ http, body: { status: 'not-kept', reason } });
export const tryAgain = (reason: string, http = 503): Answer => ({ http, body: { status: 'again', reason } });
const NOT_STORED = 'This tournament does not keep replays.';

/** What is to be said before the file itself matters. `sha256` is that of the file about to be sent; null when only asking. */
export async function replayWanted(runId: string, playerId: string, sha256: string | null): Promise<Answer> {
  const p = await prisma.modRunPlayer.findUnique({
    where: { runId_playerId: { runId, playerId } },
    select: { resultId: true, run: { select: { phase: true, matchMap: { select: { match: { select: { tournamentId: true } } } } } } },
  });
  if (!p) return notKept('This player was not in that run.');
  const there = await prisma.replayFile.findUnique({ where: { modRunId_playerId: { modRunId: runId, playerId } }, select: { sha256: true, deletedAt: true } });
  if (there?.deletedAt) return notKept('An admin deleted this replay.');
  if (there) return sha256 === null || sha256 === there.sha256 ? { http: 200, body: { status: 'kept', sha256: there.sha256 } } : notKept('There is already a replay of this run.');
  if (p.run.phase === 'stopped') return notKept('An organiser stopped this map.');
  if (!(await replaysAllowed(p.run.matchMap.match.tournamentId))) return notKept(NOT_STORED);
  if (!p.resultId) return tryAgain('The result of this run has not arrived yet.', 409);
  return { http: 200, body: { status: 'wanted' } };
}

const ENDS: Record<string, string> = { clear: 'CLEAR', fail: 'FAIL', quit: 'QUIT' };

/** Keep a whole file that `replayWanted` was asked about and that has this hash. `matchId` when there is something new to see. */
export async function keepModReplay(disk: { dir: string; minFreeGb: number }, runId: string, playerId: string, bytes: Uint8Array, sha256: string): Promise<Answer & { matchId?: string }> {
  // asked again: a stop, another upload or the tournament's permission may have come in the meantime
  const before = await replayWanted(runId, playerId, sha256);
  if (before.body.status !== 'wanted') return before;

  const { run, result, player } = await prisma.modRunPlayer.findUniqueOrThrow({
    where: { runId_playerId: { runId, playerId } },
    select: { result: true, player: { select: { name: true } }, run: { select: { attempt: true, matchMap: { select: { id: true, match: { select: { id: true, name: true, tournamentId: true } }, poolMap: { select: { leaderboard: { include: { map: true } } } } } } } } },
  });
  const { match, poolMap: { leaderboard: board } } = run.matchMap;
  const info = readReplayInfo(bytes);
  if (!info) return notKept('That is not a replay.');
  if (info.hash !== board.map.hash.toLowerCase() || info.difficulty !== board.difficultyName || info.mode !== board.modeName) return notKept('It is a replay of another map.');

  const { end, startedAt } = result as { end: string; startedAt: number };
  const done = await storeReplay(
    { ...disk, path: (id) => replayPath(disk.dir, id, 'MOD') },
    {
      tournamentId: match.tournamentId, source: 'MOD', bytes, modRunId: runId,
      endType: ENDS[end] ?? 'INCOMPLETE', score: info.score, recordedAt: new Date(startedAt), mapName: board.map.name, playerName: player.name,
      run: { matchMapId: run.matchMap.id, attempt: run.attempt, playerId, matchName: match.name },
    },
  );
  if (done.status === 'not-allowed') return notKept(NOT_STORED);
  if (done.status === 'kept') return { http: 200, body: { status: 'kept', sha256: done.sha256 }, matchId: match.id };
  // kept a moment ago by another connection, or the very same file for another run
  const now = await replayWanted(runId, playerId, sha256);
  return now.body.status === 'wanted' ? notKept('This file is already the replay of another run.') : now;
}
