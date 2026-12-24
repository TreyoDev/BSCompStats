import { prisma } from '@bscs/db';
import { managed, MOD_CHANNEL, MOD_ONLINE_KEY } from '@bscs/mod';
import { compareVersions } from '@/lib/mod-version';
import { getPublisher } from '@/lib/redis';
import { tournamentAliases } from './aliases';

/** Tell the game server something changed, so games hear of it now rather than at its next look. */
export const pokeGames = () => getPublisher().publish(MOD_CHANNEL, '{}').catch(() => {});

/** The games connected right now, by device id. Empty when the game server is not running. */
export async function onlineGames(): Promise<Set<string>> {
  try {
    return new Set(Object.keys(await getPublisher().hgetall(MOD_ONLINE_KEY)));
  } catch {
    return new Set();
  }
}

const GAME = {
  id: true, playerId: true, platform: true, modVersion: true, gameVersion: true, reportedName: true, lastSeenAt: true, activeAt: true, managedByUserId: true,
  linkedBy: { select: { id: true, name: true } }, player: { select: { userId: true } },
} as const;

/** Games linked to these players, the one in use first. */
export async function gamesOf(playerIds: string[]) {
  const [devices, online] = await Promise.all([
    prisma.modDevice.findMany({ where: { playerId: { in: playerIds }, unlinkedAt: null }, orderBy: [{ activeAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }], select: GAME }),
    onlineGames(),
  ]);
  return devices.map(({ player, managedByUserId, linkedBy, ...d }) => ({
    ...d,
    online: online.has(d.id),
    /** It may run matches, by its owner's word. */
    manages: managed({ managedByUserId }, player),
    /** Who linked it, when that was not the player. */
    linkedByOther: linkedBy && linkedBy.id !== player.userId ? (linkedBy.name ?? 'someone else') : null,
  }));
}
export type LinkedGame = Awaited<ReturnType<typeof gamesOf>>[number];

/**
 * Every team entered in a tournament, with each player's game: the connected one in use, else the one last used. Who is
 * not connected comes first. `newest` is the newest version among all these players' games.
 */
export async function rosterGames(tournamentId: string) {
  const [teams, aliases] = await Promise.all([
    prisma.team.findMany({
      where: { division: { tournamentId }, adHoc: false, playerPool: false },
      orderBy: [{ division: { order: 'asc' } }, { name: 'asc' }],
      select: { id: true, name: true, members: { orderBy: { order: 'asc' }, select: { player: { select: { id: true, name: true } } } } },
    }),
    tournamentAliases(tournamentId),
  ]);
  const games = await gamesOf([...new Set(teams.flatMap((t) => t.members.map((m) => m.player.id)))]);
  const newest = games.map((g) => g.modVersion).sort(compareVersions).at(-1) ?? null;
  const rank = (g: LinkedGame | null) => (!g ? 0 : g.online ? 2 : 1);
  return {
    newest,
    teams: teams.map((t) => ({
      id: t.id,
      name: t.name,
      players: t.members
        .map(({ player }) => {
          const theirs = games.filter((g) => g.playerId === player.id);
          const game = theirs.find((g) => g.online) ?? theirs[0] ?? null;
          return { id: player.id, name: aliases.get(player.id)?.nickname || player.name, game, older: !!game && compareVersions(game.modVersion, newest!) < 0 };
        })
        .sort((a, b) => rank(a.game) - rank(b.game)),
    })),
  };
}

/** For a match's page: each map's newest run, and which of these players have a game linked and connected. */
export async function matchRuns(matchId: string, playerIds: string[]) {
  const [runs, games, scores] = await Promise.all([
    prisma.modRun.findMany({
      where: { matchMap: { matchId } },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, matchMapId: true, attempt: true, phase: true, startAt: true,
        players: { select: { playerId: true, state: true, error: true, waived: true, readied: true, counted: true, notCounted: true, deviceId: true, result: true }, orderBy: { playerId: 'asc' } },
      },
    }),
    gamesOf(playerIds),
    prisma.matchMapAttempt.findMany({ where: { matchMap: { matchId } }, select: { matchMapId: true, playerId: true, attempt: true, otherResult: true } }),
  ]);
  const newest = new Map<string, (typeof runs)[number]>();
  for (const r of runs) if (!newest.has(r.matchMapId)) newest.set(r.matchMapId, r);
  /** What else was reported for this go and does not count. */
  const other = (matchMapId: string, playerId: string, attempt: number) =>
    (scores.find((s) => s.matchMapId === matchMapId && s.playerId === playerId && s.attempt === attempt && s.otherResult)?.otherResult ?? null) as { source: 'TA' | 'AUTO' | 'MOD'; score: number; failed: boolean } | null;
  /** Whether there is a score for this go, of this player or of anyone. */
  const scored = (matchMapId: string, attempt: number, playerId?: string) => scores.some((s) => s.matchMapId === matchMapId && s.attempt === attempt && (!playerId || s.playerId === playerId));
  return { newest, other, scored, linked: new Set(games.map((g) => g.playerId)), online: new Set(games.filter((g) => g.online).map((g) => g.playerId)), onlineGames: new Set(games.filter((g) => g.online).map((g) => g.id)) };
}
export type MatchRuns = Awaited<ReturnType<typeof matchRuns>>;
