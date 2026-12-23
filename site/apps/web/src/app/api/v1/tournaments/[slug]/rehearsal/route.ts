import { prisma } from '@bscs/db';
import { can, parsePointsCurve, parseReplayCounting, parseScoringMode } from '@bscs/core/match';
import { ApiError, apiRoute, json } from '@/server/api';
import { tournamentAliases } from '@/server/aliases';
import { loadBracket } from '@/server/brackets';
import { displayDifficulty, parseFormat } from '@/server/match-helpers';
import { toTeamView } from '@/server/matches';
import { perfectAccOf } from '@/server/match-summary';
import { getActorOrAnonymous } from '@/server/session';

export const dynamic = 'force-dynamic';

/**
 * Everything an overlay needs to rehearse a match of this tournament without one being made: a pool's maps, the
 * teams with their players, how a match here is played and scored, who would meet whom, and each player's best
 * known run on each map (its accuracy, and the BeatLeader replay where there is one).
 *
 *   ?bracket=<id>   the pairings are that bracket's slots whose two teams are known; its pool, unless ?pool= says another
 *   ?pool=<id>      that pool; with no bracket the teams meet in the order they are listed (1 v 2, 3 v 4, …)
 *   neither         the tournament's first bracket, else its first pool
 *
 * Read-only: nothing is made or changed, and no match appears on the site.
 */
export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const query = new URL(request.url).searchParams;
  return apiRoute(request, {}, async ({ inTournament }) => {
    const t = await prisma.tournament.findUnique({
      where: { slug },
      select: {
        id: true, slug: true, name: true, isPublic: true, defaultFormat: true, perfectFromBeatLeader: true,
        matchScoring: true, pointsCurve: true, replayCounting: true, doubleFailedRuns: true,
      },
    });
    if (!t) throw new ApiError(404, 'Not found.');
    inTournament(t.id);
    const actor = await getActorOrAnonymous(t.id);
    if (!can(actor, 'VIEW', { isPublic: t.isPublic })) throw new ApiError(404, 'Not found.');

    const [brackets, pools] = await Promise.all([
      prisma.bracket.findMany({ where: { tournamentId: t.id }, orderBy: { order: 'asc' }, select: { id: true, name: true, poolId: true } }),
      prisma.mapPool.findMany({ where: { tournamentId: t.id }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true } }),
    ]);
    const wantBracket = query.get('bracket'), wantPool = query.get('pool');
    const bracketRow = wantBracket ? brackets.find((b) => b.id === wantBracket) : wantPool ? undefined : brackets[0];
    if (wantBracket && !bracketRow) throw new ApiError(404, 'No such bracket in this tournament.');
    const poolId = wantPool ?? bracketRow?.poolId ?? pools[0]?.id;
    if (wantPool && !pools.some((p) => p.id === wantPool)) throw new ApiError(404, 'No such pool in this tournament.');
    if (!poolId) throw new ApiError(409, 'This tournament has no map pool yet.');

    const [pool, teamRows, aliases, bracket] = await Promise.all([
      prisma.mapPool.findUniqueOrThrow({
        where: { id: poolId },
        select: { id: true, name: true, maps: { orderBy: { order: 'asc' }, include: { leaderboard: { include: { map: true } } } } },
      }),
      prisma.team.findMany({
        where: { division: { tournamentId: t.id }, adHoc: false, playerPool: false },
        orderBy: { name: 'asc' },
        include: { members: { orderBy: { order: 'asc' }, include: { player: true } } },
      }),
      tournamentAliases(t.id),
      bracketRow ? loadBracket(bracketRow.id) : null,
    ]);
    const teams = teamRows.map((team) => toTeamView(team, false, aliases)).filter((team) => team.players.length > 0);

    const maps = pool.maps.map((pm) => {
      const perfect = perfectAccOf(pm, t.perfectFromBeatLeader);
      return {
        poolMapId: pm.id, leaderboardId: pm.leaderboardId, name: pm.leaderboard.map.name, mapper: pm.leaderboard.map.mapper,
        coverImage: pm.leaderboard.map.coverImage, difficultyValue: pm.leaderboard.difficultyValue,
        difficultyLabel: pm.label ?? displayDifficulty(pm.leaderboard.difficultyValue, pm.leaderboard.customName),
        maxScore: pm.leaderboard.maxScore, isTiebreaker: pm.isTiebreaker, duration: pm.leaderboard.duration || pm.leaderboard.map.duration,
        category: pm.category, artist: pm.leaderboard.map.author, hash: pm.leaderboard.map.hash, bpm: pm.leaderboard.map.bpm,
        difficultyName: pm.leaderboard.difficultyName, modeName: pm.leaderboard.modeName, perfectAcc: perfect.value, perfectSource: perfect.source,
      };
    });

    // Who would meet whom: the bracket's slots with both teams known and something to play, first round first;
    // else the teams in pairs as listed.
    const entered = new Set(teams.map((team) => team.id));
    const fromBracket = (bracket?.slots ?? [])
      .filter((s) => !s.passThrough && s.teamA && s.teamB && entered.has(s.teamA.id) && entered.has(s.teamB.id))
      .map((s) => ({ name: s.key, a: s.teamA!.id, b: s.teamB!.id }));
    const inPairs = [];
    for (let i = 0; i + 1 < teams.length; i += 2) inPairs.push({ name: `Match ${i / 2 + 1}`, a: teams[i].id, b: teams[i + 1].id });
    const pairings = fromBracket.length ? fromBracket : inPairs;

    // Each player's best known run on each of the pool's maps: BeatLeader's (it has a replay), else ScoreSaber's
    // (an accuracy; ScoreSaber scores are kept without the id a replay is asked for by).
    const playerIds = teams.flatMap((team) => team.players.map((p) => p.id));
    const [bl, ss] = await Promise.all([
      prisma.score.findMany({
        where: { playerId: { in: playerIds }, leaderboardId: { in: maps.map((m) => m.leaderboardId) } },
        select: { playerId: true, leaderboardId: true, accuracy: true, beatLeaderScoreId: true },
      }),
      prisma.scoreSaberScore.findMany({
        where: { playerId: { in: playerIds }, songHash: { in: maps.flatMap((m) => [m.hash.toUpperCase(), m.hash.toLowerCase()]) } },
        select: { playerId: true, songHash: true, difficultyValue: true, accuracy: true },
      }),
    ]);
    const runs: Record<string, Record<string, { accuracy: number; replay: string | null; source: 'beatleader' | 'scoresaber' }>> = {};
    for (const m of maps) {
      const of: (typeof runs)[string] = (runs[m.poolMapId] = {});
      for (const s of ss) {
        if (s.songHash.toLowerCase() !== m.hash.toLowerCase() || s.difficultyValue !== m.difficultyValue || !(s.accuracy > 0)) continue;
        of[s.playerId] = { accuracy: s.accuracy > 1 ? s.accuracy / 100 : s.accuracy, replay: null, source: 'scoresaber' };
      }
      for (const s of bl) {
        if (s.leaderboardId !== m.leaderboardId || !(s.accuracy > 0)) continue;
        // BeatLeader's wins where both have one: it is the one with a replay to show
        if (s.beatLeaderScoreId || !of[s.playerId]) of[s.playerId] = { accuracy: s.accuracy, replay: s.beatLeaderScoreId ? String(s.beatLeaderScoreId) : null, source: 'beatleader' };
      }
    }

    return json({
      tournament: { id: t.id, slug: t.slug, name: t.name },
      brackets: brackets.map((b) => ({ id: b.id, name: b.name })),
      pools,
      bracket: bracket ? { id: bracket.id, name: bracket.name } : null,
      pool: { id: pool.id, name: pool.name, maps },
      format: parseFormat(t.defaultFormat),
      scoring: {
        mode: parseScoringMode(t.matchScoring), curve: parsePointsCurve(t.pointsCurve),
        replays: parseReplayCounting(t.replayCounting), doubleFails: t.doubleFailedRuns,
      },
      teams,
      pairings,
      runs,
    });
  });
}
