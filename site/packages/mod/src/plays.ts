import { can, mapResult, replayOfRun } from '@bscs/core/match';
import { prisma } from '@bscs/db';
import { isId, lookersOf, seesMatch, seesTournament, type Looker } from './browse.js';
import { actorOf } from './manage.js';
import { MAX_REPLAY_BYTES, OPEN_PHASES } from './protocol.js';
import { loadMatch, scoringOf, type LoadedMatch } from './state.js';

/** Finished maps to watch in the game, from the replays the site keeps: PROTOCOL.md, "Finished maps". */

/** A stored replay that shows a player's play of a map. */
export interface PlayFile { id: string; source: string; endType: string; recordedAt: Date; bytes: number }
type Once = <T>(key: string, read: () => Promise<T>) => Promise<T>;

/**
 * In a private tournament: whoever the site shows its replays, an account on its staff or viewers list, and besides them the players of
 * the match's two teams. A player's game counts as theirs when they linked it themselves, or when somebody did who may see all of it
 * anyway: an organiser elsewhere can link a game of their own to any player, and gets nothing by it.
 */
async function seesReplays(who: Looker, match: LoadedMatch, once: Once): Promise<boolean> {
  const t = match.tournament;
  if (t.isPublic) return true;
  const views = async (user: { id: string; role: string }) => can(await once(`actor ${user.id} ${t.id}`, () => actorOf(user, t.id)), 'VIEW', { isPublic: false });
  const plays = who.teams.has(match.teamAId) || who.teams.has(match.teamBId);
  if (who.user && (plays || (await views(who.user)))) return true;
  const { linkedById } = who;
  if (!plays || !linkedById) return false;
  const linker = await once(`user ${linkedById}`, () => prisma.user.findUnique({ where: { id: linkedById }, select: { id: true, role: true } }));
  return linker !== null && views(linker);
}

/**
 * For each map of a match (by its MatchMap), whose play can be watched, and from which file: the replay of the run that counts,
 * chosen as the site does. TournamentAssistant's recordings are in a format that is not read here, so where the site also has
 * BeatLeader's of the same play, it is that one.
 */
async function filesOf(match: LoadedMatch): Promise<Map<string, Map<string, PlayFile>>> {
  const files = await prisma.replayFile.findMany({
    where: { matchMap: { matchId: match.id }, source: { in: ['MOD', 'BL'] }, deletedAt: null, removedAt: null, bytes: { lte: MAX_REPLAY_BYTES } },
    select: { id: true, matchMapId: true, source: true, playerId: true, attempt: true, taMatchId: true, modRunId: true, endType: true, score: true, recordedAt: true, bytes: true },
  });
  const sides = [match.teamAId, match.teamBId] as [string, string];
  return new Map(match.maps.map((m) => {
    const own = files.filter((f) => f.matchMapId === m.id);
    const { teams } = mapResult(own.length ? m.attempts : [], sides, scoringOf(match), null);
    return [m.id, new Map(sides.flatMap((teamId) => (teams[teamId]?.runs ?? []).flatMap((counted): Array<[string, PlayFile]> => {
      const run = m.attempts.find((a) => a.teamId === teamId && a.playerId === counted.playerId && a.attempt === counted.attempt);
      const file = run && replayOfRun(own, run, null, m.modRuns.find((r) => r.phase !== 'stopped' && r.attempt === run.attempt)?.id);
      return file ? [[run.playerId, file]] : [];
    })))];
  }));
}

/** The same, for a page this game may see. Empty when its player may not see the replays. */
export async function playsFor(who: Looker, match: LoadedMatch, once: Once): Promise<Map<string, Map<string, PlayFile>>> {
  return (await seesReplays(who, match, once)) ? once(`plays ${match.id}`, () => filesOf(match)) : new Map();
}

/** The file of one play, for this game. Null when there is none or it may not see it: which of the two is not told. */
export async function playFor(deviceId: string, matchMapId: string, playerId: string): Promise<PlayFile | null> {
  if (!isId(matchMapId) || !isId(playerId)) return null;
  const [who, map] = await Promise.all([lookersOf([deviceId]), prisma.matchMap.findUnique({ where: { id: matchMapId }, select: { matchId: true } })]);
  const looker = who.get(deviceId);
  const match = looker && map && (await loadMatch(map.matchId, new Map()));
  if (!match || !seesTournament(looker, match.tournament) || !seesMatch(looker, match)) return null;
  return (await playsFor(looker, match, (_, read) => read())).get(matchMapId)?.get(playerId) ?? null;
}

/** This player's own map is on, from being loaded to being over for everyone, or they are in a song: nothing else goes to a game of theirs. */
export async function hasRunOn(playerId: string): Promise<boolean> {
  return (await prisma.modRunPlayer.count({
    where: {
      playerId,
      OR: [
        { state: { in: ['entering', 'ready', 'playing'] }, run: { phase: { in: ['entering', 'playing'] } } },
        { run: { phase: { in: OPEN_PHASES }, matchMap: { match: { state: { not: 'COMPLETE' }, tournament: { modAllowed: true } } } } },
      ],
    },
  })) > 0;
}
