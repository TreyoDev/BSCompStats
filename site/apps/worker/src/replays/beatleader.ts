import { BeatLeaderClient } from '@bscs/core/beatleader';
import { fileMismatch, playWindow, replayOfRun, sameRun, type BeatLeaderRun } from '@bscs/core/match';
import { prisma } from '@bscs/db';
import { config } from '../config.js';
import { log } from '../log.js';
import { readReplay } from './formats.js';
import { keepReplay } from './store.js';
import { readBody } from './ta.js';

/**
 * BeatLeader's replay of a match run, where TournamentAssistant left none.
 *
 * Only when it is provably the same play: see core match/replays. A player's
 * best on the map is not a match replay, and is never used as one.
 */

export const beatLeader = new BeatLeaderClient({ baseUrl: config.BEATLEADER_API_URL, concurrency: 2 });
/** TA's own recording gets this long to arrive before BeatLeader is asked. */
const WAIT_MS = 5 * 60_000;
/** BeatLeader is asked again this often, until this long after the map's scores were closed. */
const AGAIN_MS = 30 * 60_000;
const GIVE_UP_MS = 24 * 3600_000;
const asked = new Map<string, number>();

/** What is read of a run to find its replay. */
export const RUN = {
  attempt: true, score: true, failed: true, source: true, timeset: true, beatLeaderScoreId: true, beatLeaderAttemptId: true,
  player: { select: { id: true, name: true, beatLeaderId: true, taPlatformId: true } },
  matchMap: {
    select: {
      id: true, createdAt: true, runOpenedAt: true, scoresClosedAt: true, replayCalledByTeamIds: true,
      match: { select: { id: true, name: true, tournamentId: true } },
      poolMap: { select: { leaderboard: { select: { id: true, difficultyName: true, modeName: true, duration: true, map: { select: { hash: true, name: true } } } } } },
      taRuns: { orderBy: { createdAt: 'desc' }, select: { taMatchId: true, attempt: true, createdAt: true } },
      replayFiles: { select: { playerId: true, attempt: true, source: true, taMatchId: true, endType: true, score: true, recordedAt: true } },
    },
  },
} as const;

const runsWithoutReplay = (now: number) =>
  prisma.matchMapAttempt.findMany({
    where: {
      source: { in: ['TA', 'AUTO'] },
      timeset: { not: null },
      matchMap: {
        scoresClosedAt: { lt: new Date(now - WAIT_MS), gt: new Date(now - GIVE_UP_MS) },
        match: { tournament: { storeReplays: true } },
      },
    },
    select: RUN,
  });
export type Wanting = Awaited<ReturnType<typeof runsWithoutReplay>>[number];

export async function fillFromBeatLeader(now = Date.now()): Promise<number> {
  let kept = 0;
  const done = new Set<string>();
  for (const run of await runsWithoutReplay(now)) {
    const { matchMap, player } = run;
    // A player fielded by both teams played once.
    const key = `${matchMap.id}:${player.id}:${run.attempt}`;
    if (done.has(key)) continue;
    done.add(key);
    const taRun = matchMap.taRuns.find((r) => r.attempt === run.attempt);
    // (one a site admin deleted counts as there: it is not fetched again)
    const has = replayOfRun(matchMap.replayFiles, { ...run, playerId: player.id }, taRun?.taMatchId ?? null);
    if (has || now - (asked.get(key) ?? 0) < AGAIN_MS) continue;
    asked.set(key, now);
    try {
      if (await fill(run, taRun?.createdAt ?? null)) kept++;
    } catch (err) {
      log.warn(`replays: could not get ${player.name}'s run of ${matchMap.poolMap.leaderboard.map.name} from BeatLeader`, err);
    }
  }
  for (const [key, at] of asked) if (now - at > GIVE_UP_MS) asked.delete(key);
  return kept;
}

async function fill(run: Wanting, taStartedAt: Date | null): Promise<boolean> {
  const { matchMap, player } = run;
  const lb = matchMap.poolMap.leaderboard;
  const window = playWindow({
    attempt: run.attempt, source: run.source, timeset: run.timeset, taStartedAt,
    map: { ...matchMap, replaysCalled: matchMap.replayCalledByTeamIds.length },
  });
  if (!window) return false;
  const found = sameRun(await runsOf(run), { score: run.score, failed: run.failed, beatLeaderId: run.beatLeaderScoreId ?? run.beatLeaderAttemptId }, window);
  if (!found) return false;

  const bytes = await download(found.replayUrl!);
  const facts = readReplay(bytes);
  const wrong =
    facts.ext !== 'bsor'
      ? 'not a BeatLeader file'
      : fileMismatch(
          facts,
          {
            playerIds: [player.beatLeaderId, player.taPlatformId].filter((id): id is string => !!id),
            hash: lb.map.hash, difficulty: lb.difficultyName, mode: lb.modeName, score: run.score, failed: run.failed,
          },
          window,
        );
  if (wrong) {
    log.info(`replays: BeatLeader's file for ${player.name} on ${lb.map.name} is not the match run (${wrong}); not kept`);
    return false;
  }
  const id = await keepReplay({
    tournamentId: matchMap.match.tournamentId,
    source: 'BL',
    bytes,
    facts,
    run: { matchMapId: matchMap.id, attempt: run.attempt, playerId: player.id, playerName: player.name, matchId: matchMap.match.id, matchName: matchMap.match.name, mapName: lb.map.name },
  });
  if (id) log.info(`replays: kept BeatLeader's replay of ${player.name} on ${lb.map.name} (${matchMap.match.name}, run ${run.attempt})`);
  return !!id;
}

/** The player's runs on the map. For someone who keeps theirs private, their leaderboard score is all there is. */
export async function runsOf({ player, matchMap }: Wanting): Promise<BeatLeaderRun[]> {
  const lb = matchMap.poolMap.leaderboard;
  const attempts = await beatLeader.getPlayerMapAttempts(player.beatLeaderId, lb.id);
  if (attempts !== 'private') {
    return attempts.map((a) => ({
      id: a.id, endedAt: a.timepost || a.timeset, played: a.time, baseScore: a.baseScore, modifiers: a.modifiers ?? '', replayUrl: a.replay ?? null,
    }));
  }
  const best = await beatLeader.getPlayerScore(player.beatLeaderId, lb.map.hash, lb.difficultyName, lb.modeName);
  if (!best) return [];
  return [{ id: best.id, endedAt: Number(best.timeset) || 0, played: lb.duration, baseScore: best.baseScore, modifiers: best.modifiers ?? '', replayUrl: best.replay ?? null }];
}

export async function download(url: string): Promise<Uint8Array> {
  let next = url;
  // Followed by hand: BeatLeader's older addresses point on to its file host, and nowhere else is fetched from.
  for (let hop = 0; hop < 4; hop++) {
    const at = new URL(next);
    if (at.protocol !== 'https:' || !/(^|\.)beatleader\.(com|xyz|net)$/.test(at.hostname)) throw new Error('not a BeatLeader address');
    const res = await fetch(at, { redirect: 'manual', signal: AbortSignal.timeout(60_000) });
    const to = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && to) {
      next = new URL(to, at).toString();
      continue;
    }
    if (!res.ok) throw new Error(`BeatLeader answered ${res.status} for the file`);
    return readBody(res);
  }
  throw new Error('too many redirects');
}
