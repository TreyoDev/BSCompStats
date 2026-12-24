import { displayDifficulty } from '@bscs/core/beatleader';
import { buildPickBanContext, currentStep, mapResult, parseFormat, parsePointsCurve, parseReplayCounting, parseScoringMode, perfectAccOf, resolveMapPlan, tallyMaps, type Scoring } from '@bscs/core/match';
import { prisma, type Prisma } from '@bscs/db';
import { pictureId } from './pictures.js';
import { OPEN_PHASES, type PlayerState, type RunPhase, type State, type ToViewer } from './protocol.js';

/** What the server knows and the database does not: who is connected, and how far a download is. */
export interface Presence {
  isOnline(playerId: string): boolean;
  percent(runId: string, playerId: string): number | null;
  /** Whether this game is there to hear something now. */
  hears(deviceId: string | null): boolean;
}

const HOUR = 3_600_000;

const matchInclude = {
  tournament: { select: { id: true, name: true, defaultFormat: true, isPublic: true, unlisted: true, modAllowed: true, captainsPullScores: true, captainsEnterScores: true, perfectFromBeatLeader: true } },
  teamA: { include: { members: { orderBy: { order: 'asc' }, include: { player: true } } } },
  teamB: { include: { members: { orderBy: { order: 'asc' }, include: { player: true } } } },
  bracketNode: { select: { scheduledAt: true } },
  pool: { include: { maps: { orderBy: { order: 'asc' }, include: { leaderboard: { include: { map: true } } } } } },
  actions: { where: { undoneAt: null }, orderBy: { seq: 'asc' } },
  maps: {
    orderBy: { order: 'asc' },
    include: {
      lineups: { include: { slots: { orderBy: { slot: 'asc' } } } },
      attempts: true,
      modRuns: { orderBy: { createdAt: 'desc' }, include: { players: { include: { player: { select: { id: true, name: true } } } } } },
    },
  },
} satisfies Prisma.MatchInclude;

export type LoadedMatch = Prisma.MatchGetPayload<{ include: typeof matchInclude }> & { aliases: Map<string, { nickname: string | null; avatar: string | null }> };

/** Matches read once per round of updates, however many of their players are connected. */
export type MatchCache = Map<string, Promise<LoadedMatch | null>>;

export function loadMatch(id: string, cache: MatchCache): Promise<LoadedMatch | null> {
  let match = cache.get(id);
  if (!match) {
    match = (async () => {
      const m = await prisma.match.findUnique({ where: { id }, include: matchInclude });
      if (!m) return null;
      const rows = await prisma.tournamentPlayer.findMany({ where: { tournamentId: m.tournamentId }, select: { playerId: true, nickname: true, avatar: true } });
      return { ...m, aliases: new Map(rows.map((r) => [r.playerId, r])) };
    })();
    cache.set(id, match);
  }
  return match;
}

/** What a match's place among others is worked out from. */
export const rankSelect = { state: true, createdAt: true, startedAt: true, completedAt: true, scheduledAt: true, bracketNode: { select: { scheduledAt: true } }, actions: { orderBy: { createdAt: 'desc' }, take: 1, select: { createdAt: true } } } as const satisfies Prisma.MatchSelect;
/** Under way 0, to come 1, over 2, and 3 for one nobody closed or came back to. Within each, the lower second number first. */
export function rankOf(m: Prisma.MatchGetPayload<{ select: typeof rankSelect }>, now: number): [number, number] {
  const touched = Math.max(m.createdAt.getTime(), m.startedAt?.getTime() ?? 0, m.actions[0]?.createdAt.getTime() ?? 0);
  const due = (m.scheduledAt ?? m.bracketNode?.scheduledAt)?.getTime();
  if (m.state === 'COMPLETE') return [2, -(m.completedAt?.getTime() ?? 0)];
  if (m.state !== 'SETUP' && now - touched < 12 * HOUR) return [0, -touched];
  if (m.state === 'SETUP' && (due ? now - due < 12 * HOUR : now - touched < 12 * HOUR)) return [1, due ?? touched];
  return [3, -touched];
}

/**
 * The match a player's game shows: the one they are playing a map of; else the
 * one under way; else their next; else the one that has just ended. An old
 * match nobody closed comes last, so it cannot hide tonight's. Only of
 * tournaments the mod is allowed in: anyone can put any player in one of theirs.
 */
export async function matchOf(playerId: string, now = Date.now()): Promise<string | null> {
  const run = await prisma.modRunPlayer.findFirst({
    where: { playerId, run: { phase: { in: OPEN_PHASES }, matchMap: { match: { state: { not: 'COMPLETE' }, tournament: { modAllowed: true } } } } },
    orderBy: { run: { createdAt: 'desc' } },
    select: { run: { select: { matchMap: { select: { matchId: true } } } } },
  });
  if (run) return run.run.matchMap.matchId;

  const on = { members: { some: { playerId, available: true } } };
  const matches = await prisma.match.findMany({
    where: { tournament: { modAllowed: true }, OR: [{ teamA: on }, { teamB: on }], AND: { OR: [{ state: { not: 'COMPLETE' } }, { completedAt: { gt: new Date(now - HOUR) } }] } },
    select: { id: true, ...rankSelect },
  });
  const [best] = matches.map((m) => ({ id: m.id, rank: rankOf(m, now) })).sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1]);
  return best?.id ?? null;
}

function waitingFor(run: { phase: RunPhase; autoStart: boolean; players: Array<{ name: string; state: PlayerState; online: boolean; waived: boolean; readied: boolean }> }): string | null {
  if (run.phase !== 'loading' && run.phase !== 'entering') return null;
  const waited = run.players.filter((p) => !p.waived);
  const list = (who: typeof waited) => {
    const n = who.map((p) => p.name);
    return n.length > 2 ? `${n.length} players` : n.join(' and ');
  };
  const failed = waited.filter((p) => p.state === 'failed');
  if (failed.length) return `The map did not load for ${list(failed)}`;
  const gone = waited.filter((p) => !p.online);
  if (gone.length) return `Waiting for ${list(gone)} to connect`;
  const late = waited.filter((p) => p.state !== 'ready' && (run.phase === 'entering' || p.state !== 'loaded'));
  if (late.length) return `Waiting for ${list(late)} to ${run.phase === 'loading' ? 'load the map' : 'be ready'}`;
  if (run.phase !== 'loading') return null;
  if (!run.autoStart) return 'Everyone has the map. An organiser starts it';
  const sitting = waited.filter((p) => !p.readied);
  return sitting.length ? `Waiting for ${list(sitting)} to press Ready` : null;
}

/** The run a viewer of a match shows: the newest that was not stopped, also once it is over. Null when there is none, or no such match. */
export async function watchedRun(matchId: string, presence: Presence, cache: MatchCache = new Map()): Promise<Extract<ToViewer, { type: 'watching' }>['run']> {
  const match = await loadMatch(matchId, cache);
  const [newest] = (match?.maps ?? []).flatMap((m) => m.modRuns.filter((r) => r.phase !== 'stopped').map((r) => ({ ...r, poolMapId: m.poolMapId }))).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const leaderboard = match?.pool.maps.find((pm) => pm.id === newest?.poolMapId)?.leaderboard;
  if (!match || !newest || !leaderboard) return null;
  return {
    id: newest.id, mapId: newest.poolMapId, hash: leaderboard.map.hash.toLowerCase(), difficulty: leaderboard.difficultyName, mode: leaderboard.modeName,
    attempt: newest.attempt, phase: newest.phase as RunPhase, startAt: newest.startAt?.getTime() ?? null,
    players: newest.players.map((p) => ({ id: p.playerId, name: match.aliases.get(p.playerId)?.nickname || p.player.name, teamId: p.teamIds[0]!, state: p.state as PlayerState, online: presence.isOnline(p.playerId) })),
  };
}

/** How the scores of a match are counted, as it was made. */
export const scoringOf = (m: Pick<LoadedMatch, 'scoring' | 'pointsCurve' | 'replayCounting' | 'doubleFailedRuns'>): Scoring => ({ mode: parseScoringMode(m.scoring), curve: parsePointsCurve(m.pointsCurve), replays: parseReplayCounting(m.replayCounting), doubleFails: m.doubleFailedRuns });

/** A player as this match's tournament calls and shows them. */
const showIn = (match: LoadedMatch | null, p: { id: string; name: string; avatar: string | null }) => {
  const alias = match?.aliases.get(p.id);
  return { id: p.id, name: alias?.nickname || p.name, avatar: alias?.avatar || p.avatar };
};
const teamIn = (match: LoadedMatch, playerId: string) => [match.teamA, match.teamB].find((t) => t.members.some((m) => m.playerId === playerId));

/**
 * A match as a game shows it: its player's own (`state`), or one they look at (`page`), where the run is nothing to act on.
 * What is hidden from them on the site is left out of both.
 */
export function viewOf(match: LoadedMatch, playerId: string, presence: Presence, looking = false): { match: NonNullable<State['match']>; run: State['run'] } {
  const mine = teamIn(match, playerId);
  const show = (p: { id: string; name: string; avatar: string | null }) => showIn(match, p);
  const format = parseFormat(match.format ?? match.tournament.defaultFormat);
  const ctx = buildPickBanContext(match, format);
  const plan = new Map(resolveMapPlan(ctx).map((p) => [p.poolMapId, p]));
  const step = currentStep(ctx);
  const actions = new Map(match.actions.map((a) => [a.poolMapId, a]));
  const played = new Map(match.maps.map((m) => [m.poolMapId, m]));
  const scoring = scoringOf(match);
  const sides = [match.teamAId, match.teamBId] as [string, string];
  const wins = tallyMaps(match.maps.map((m) => ({ isTiebreaker: m.isTiebreaker, perfectAcc: null, attempts: m.attempts })), ...sides, scoring);

  const maps = match.pool.maps.map((pm) => {
    const { map: song, ...board } = pm.leaderboard;
    const planned = plan.get(pm.id);
    const action = actions.get(pm.id);
    const mm = played.get(pm.id);
    const perfect = scoring.mode === 'MATCH_POINTS' ? perfectAccOf(pm, match.tournament.perfectFromBeatLeader).value : null;
    const result = mm && mapResult(mm.attempts, sides, scoring, null);
    // under blind lineups the other side's players show once the map has been started, not before
    const shown = (mm?.lineups ?? []).filter((l) => l.slots.length && (!match.blindLineups || l.teamId === mine?.id || mm!.modRuns.length > 0 || match.state === 'COMPLETE'));
    return {
      id: pm.id, hash: song.hash.toLowerCase(), difficulty: board.difficultyName, mode: board.modeName,
      name: song.name, artist: song.author, mapper: song.mapper,
      label: pm.label ?? displayDifficulty(board.difficultyValue, board.customName), category: pm.category,
      bpm: song.bpm, duration: board.duration || song.duration,
      status: planned?.isTiebreaker || pm.id === ctx.designatedTiebreakerId ? ('tiebreaker' as const) : action ? (action.type === 'PICK' ? ('picked' as const) : ('banned' as const)) : ('open' as const),
      teamId: action?.teamId ?? null,
      order: planned?.order ?? null,
      // scores are closed by hand, often much later: a tie has no winner to show for it, so it counts from when it is known
      played: mm != null && (mm.scoresClosedAt != null || (result?.decided === true && !mm.modRuns.some((r) => OPEN_PHASES.includes(r.phase as RunPhase)))),
      winnerId: result?.winnerId ?? null,
      lineups: Object.fromEntries(shown.map((l) => [l.teamId, l.slots.map((s) => s.playerId)])),
      scores: Object.entries(result?.teams ?? {}).flatMap(([teamId, t]) => t.runs.map((r) => ({ playerId: r.playerId, teamId, accuracy: r.accuracy }))),
      ...(perfect ? { perfectAcc: perfect } : {}),
    };
  });

  // the player's own room: the open run. To look at: the newest that was not stopped, so a finished map does not blink away
  const runs = match.maps.flatMap((m) => m.modRuns.map((r) => ({ ...r, poolMapId: m.poolMapId })));
  const current = runs.filter((r) => (looking ? r.phase !== 'stopped' : OPEN_PHASES.includes(r.phase as RunPhase))).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  let run: State['run'] = null;
  if (current) {
    const map = maps.find((m) => m.id === current.poolMapId)!;
    const own = looking ? undefined : current.players.find((p) => p.playerId === playerId);
    const phase = current.phase as RunPhase;
    const players = current.players.map((p) => ({
      id: p.playerId, name: show({ ...p.player, avatar: null }).name, teamId: p.teamIds[0]!, state: p.state as PlayerState,
      online: presence.isOnline(p.playerId), percent: p.state === 'downloading' ? presence.percent(current.id, p.playerId) : null, error: p.error, waived: p.waived, readied: p.readied,
    }));
    run = {
      id: current.id, mapId: map.id, hash: map.hash, difficulty: map.difficulty, mode: map.mode, attempt: current.attempt, phase,
      mine: own != null,
      enter: own != null && ((phase === 'entering' && !['failed', 'left', 'lost', 'finished'].includes(own.state)) || (phase === 'playing' && ['entering', 'ready', 'playing'].includes(own.state))),
      startAt: current.startAt?.getTime() ?? null,
      noFail: true,
      players,
      autoStart: match.autoStart,
      waitingFor: waitingFor({ phase, autoStart: match.autoStart, players }),
    };
  }

  const teamOf = (t: typeof match.teamA, won: number) => ({
    id: t.id, name: t.name, color: t.color, color2: t.colorSecondary, logo: t.logo, picture: pictureId('team', t.logo), wins: won,
    players: t.members.filter((m) => m.available || match.state === 'COMPLETE').map((m) => show(m.player)).map((p) => ({ ...p, picture: pictureId('player', p.avatar) })),
  });
  return {
    match: {
      id: match.id, name: match.name, state: match.state,
      scheduledAt: (match.scheduledAt ?? match.bracketNode?.scheduledAt)?.getTime() ?? null,
      teams: [teamOf(match.teamA, wins.a), teamOf(match.teamB, wins.b)],
      winnerId: match.winnerId,
      turn: step && match.state !== 'SETUP' ? { teamId: step.teamId, action: step.type, waitingForMapId: step.waitingForPoolMapId } : null,
      maps,
      scoring: { mode: scoring.mode, doubleFails: scoring.doubleFails === true, padding: scoring.curve.padding, slope: scoring.curve.slope, perfectPoints: scoring.curve.perfectPoints },
    },
    run,
  };
}

/** Everything one player's game shows. */
export async function buildState(playerId: string, presence: Presence, cache: MatchCache = new Map()): Promise<Omit<State, 'rev' | 'active'> | null> {
  const [me, matchId, stopped] = await Promise.all([
    prisma.player.findUnique({ where: { id: playerId }, include: { teamMembers: { where: { team: { playerPool: false, adHoc: false, division: { tournament: { modAllowed: true } } } }, orderBy: { createdAt: 'desc' }, include: { team: { include: { division: { include: { tournament: { select: { id: true, name: true } } } } } } } } } }),
    matchOf(playerId),
    prisma.modRunPlayer.findMany({ where: { playerId, run: { phase: 'stopped', endedAt: { gt: new Date(Date.now() - HOUR) } } }, select: { runId: true }, orderBy: { run: { createdAt: 'asc' } } }),
  ]);
  if (!me) return null;
  const match = matchId ? await loadMatch(matchId, cache) : null;

  const mine = match && teamIn(match, playerId);
  const team = mine ?? me.teamMembers[0]?.team ?? null;
  const base = {
    type: 'state' as const,
    you: { ...showIn(match, me), teamId: team?.id ?? null, teamName: team?.name ?? null, teamColor: team?.color ?? null },
    event: match ? { id: match.tournament.id, name: match.tournament.name } : (me.teamMembers[0]?.team.division.tournament ?? null),
    stopped: stopped.map((s) => s.runId),
  };
  if (!match) return { ...base, match: null, run: null };

  return { ...base, ...viewOf(match, playerId, presence) };
}
