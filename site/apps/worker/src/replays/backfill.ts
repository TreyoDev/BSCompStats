import { fileMismatch, replayOfRun, shownScore, type PlayWindow } from '@bscs/core/match';
import { prisma } from '@bscs/db';
import { log } from '../log.js';
import { beatLeader, download, RUN, runsOf, type Wanting } from './beatleader.js';
import { readReplay } from './formats.js';
import { keepReplay } from './store.js';

/**
 * Once, by hand, for matches from before replays were kept: BeatLeader's replay of every run that has none.
 *
 *   node apps/worker/dist/replays/backfill.js [--dry]
 *
 * The rules for a match being played (beatleader.ts) need to know when a run was played, and an old one, or a typed
 * score, does not say. Here a run is the same play when it is that player's, on that map, with exactly that score,
 * within two days of the match, and the only one that is. Running it again only looks for what is still missing.
 */
const DAYS = 2 * 86_400;

async function find(run: Wanting): Promise<{ why: string } | { bytes: Uint8Array; facts: ReturnType<typeof readReplay> }> {
  const { matchMap, player } = run;
  const lb = matchMap.poolMap.leaderboard;
  const made = Math.floor(matchMap.createdAt.getTime() / 1000);
  const window: PlayWindow = { from: made - DAYS, to: made + DAYS };
  const id = run.beatLeaderScoreId ?? run.beatLeaderAttemptId;
  const runs = await runsOf(run);
  // BeatLeader lists a failed run with or without No Fail's halving, and a private player's without saying it failed
  const scores = [run.score, shownScore(run)];
  const fits = runs.filter((r) => scores.includes(r.baseScore) && r.endedAt >= window.from && r.endedAt <= window.to);
  const found = fits.length === 1 ? fits[0]! : fits.find((r) => r.id === id);
  if (found && !found.replayUrl) return { why: 'BeatLeader never got the file' };
  if (!found) return { why: runs.length ? 'BeatLeader has no run with this score from then' : 'BeatLeader has no runs on this map' };
  const bytes = await download(found.replayUrl!);
  const facts = readReplay(bytes);
  if (facts.ext !== 'bsor') return { why: 'not a BeatLeader file' };
  // the file names whichever of their ids they played with
  const profile = await beatLeader.getPlayer(player.beatLeaderId).catch(() => null);
  const linked = [profile?.id, profile?.linkedIds?.steamId, profile?.linkedIds?.oculusPCId, profile?.linkedIds?.questId];
  const playerIds = [player.beatLeaderId, player.taPlatformId, ...linked].filter(Boolean).map(String);
  const wrong = fileMismatch(facts, { playerIds, hash: lb.map.hash, difficulty: lb.difficultyName, mode: lb.modeName, score: run.score, failed: run.failed }, window);
  return wrong ? { why: `the file is of ${wrong}` } : { bytes, facts };
}

async function main() {
  const dry = process.argv.includes('--dry');
  const runs = await prisma.matchMapAttempt.findMany({ where: { source: { not: 'MOD' } }, orderBy: { createdAt: 'asc' }, select: RUN });
  const done = new Set<string>();
  let kept = 0, had = 0, bytes = 0;
  const missing: string[] = [];
  for (const run of runs) {
    const { matchMap, player } = run;
    const key = `${matchMap.id}:${player.id}:${run.attempt}`;
    if (done.has(key)) continue; // fielded by both teams, played once
    done.add(key);
    if (replayOfRun(matchMap.replayFiles, { ...run, playerId: player.id }, matchMap.taRuns.find((r) => r.attempt === run.attempt)?.taMatchId ?? null)) {
      had++;
      continue;
    }
    const mapName = matchMap.poolMap.leaderboard.map.name;
    const what = `${player.name}, ${mapName}, ${matchMap.match.name} (run ${run.attempt}, ${shownScore(run)})`;
    try {
      const got = await find(run);
      if ('why' in got) {
        missing.push(`${what}: ${got.why}`);
        continue;
      }
      const id = dry || (await keepReplay({
        tournamentId: matchMap.match.tournamentId, source: 'BL', ...got,
        run: { matchMapId: matchMap.id, attempt: run.attempt, playerId: player.id, playerName: player.name, matchId: matchMap.match.id, matchName: matchMap.match.name, mapName },
      }));
      if (id) {
        kept++;
        bytes += got.bytes.length;
      } else missing.push(`${what}: here already, or not allowed`);
    } catch (err) {
      missing.push(`${what}: ${err instanceof Error ? err.message : err}`);
    }
  }
  for (const m of missing) log.info(`no replay: ${m}`);
  log.info(`${dry ? 'would keep' : 'kept'} ${kept} replays, ${(bytes / 1048576).toFixed(0)} MB; ${had} were here; ${missing.length} not found`);
}

await main().then(() => process.exit(0), (err) => {
  log.error('backfill failed', err);
  process.exit(1);
});
