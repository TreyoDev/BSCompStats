import { can, tallyMaps, type Actor } from '@bscs/core/match';
import { prisma, type Prisma } from '@bscs/db';
import { managed, manageOf } from './manage.js';
import { pictureId, type PictureSource } from './pictures.js';
import { playsFor } from './plays.js';
import type { Card, FromGame, Page } from './protocol.js';
import { loadMatch, rankOf, rankSelect, scoringOf, viewOf, type MatchCache, type Presence } from './state.js';

/**
 * Looking around: the pages a game can open besides its player's own match.
 * PROTOCOL.md, "Looking around", says what is listed. Many games look at the
 * same few things, so what is read for one is kept for all of a round.
 */
export type LookAt = NonNullable<Extract<FromGame, { type: 'look' }>['at']>;
const MOST_TOURNAMENTS = 100, MOST_LIVE = 20, MOST_MATCHES = 200;

/** Whose eyes a page is for: a game's player, and the account it may run matches with, if any. */
export interface Looker {
  playerId: string;
  teams: Set<string>;
  /** Tournaments with a team of theirs. */
  tournaments: Set<string>;
  account: { id: string; role: string; roles: Map<string, string> } | null;
  /** The player's account, when it linked this game itself or lets it run matches. Any other game does not speak for it. */
  user: { id: string; role: string } | null;
  /** Whose account linked this game, whoever that is. */
  linkedById: string | null;
}

/**
 * These games' players, by device. One that was unlinked is left out.
 *
 * Any organiser can put any player on a team of theirs and link a game of their own to them. So a game its player's account
 * neither linked itself nor allowed to run matches is theirs only where a site admin has allowed the mod, as in `state`: it does
 * not open their other private tournaments to whoever linked it.
 */
export async function lookersOf(deviceIds: string[]): Promise<Map<string, Looker>> {
  const rows = await prisma.modDevice.findMany({
    where: { id: { in: deviceIds }, unlinkedAt: null },
    select: {
      id: true, playerId: true, managedByUserId: true, linkedById: true,
      player: {
        select: {
          userId: true, user: { select: { id: true, role: true, tournamentMembers: { select: { tournamentId: true, role: true } } } },
          teamMembers: { where: { team: { playerPool: false } }, select: { teamId: true, team: { select: { division: { select: { tournamentId: true, tournament: { select: { modAllowed: true } } } } } } } },
        },
      },
    },
  });
  return new Map(rows.map(({ id, playerId, player, linkedById, ...device }) => {
    const own = managed(device, player) || (player.userId !== null && linkedById === player.userId);
    const on = player.teamMembers.filter((m) => own || m.team.division.tournament.modAllowed);
    return [id, {
      playerId,
      teams: new Set(on.map((m) => m.teamId)),
      tournaments: new Set(on.map((m) => m.team.division.tournamentId)),
      account: managed(device, player) ? { id: player.user!.id, role: player.user!.role, roles: new Map(player.user!.tournamentMembers.map((m) => [m.tournamentId, m.role])) } : null,
      user: own && player.user ? { id: player.user.id, role: player.user.role } : null,
      linkedById,
    }];
  }));
}

// ---------------------------------------------------------------- who may see what

/** This game may run maps of this tournament. */
const runs = (who: Looker, tournamentId: string): boolean =>
  who.account !== null && can({ userId: who.account.id, globalRole: who.account.role, tournamentRole: who.account.roles.get(tournamentId) ?? null } as Actor, 'START_MAP');
/** Listed on the site for everyone, or theirs. One that opens by its link alone is not listed there, and a game has no link. */
export const seesTournament = (who: Looker, t: { id: string; isPublic: boolean; unlisted: boolean }): boolean =>
  (t.isPublic && !t.unlisted) || who.tournaments.has(t.id) || runs(who, t.id);
const plays = (who: Looker, m: { teamAId: string; teamBId: string }): boolean => who.teams.has(m.teamAId) || who.teams.has(m.teamBId);
/** One in a tournament they see. */
export const seesMatch = (who: Looker, m: { tournamentId: string; unlisted: boolean; teamAId: string; teamBId: string }): boolean => !m.unlisted || plays(who, m) || runs(who, m.tournamentId);

/** What a game sends as an id may be anything, also what the database does not take at all. */
export const isId = (id: string): boolean => /^[\w-]+$/.test(id);

/** Whether this game may watch this match: when it could open its page. */
export async function maySee(who: Looker, matchId: string): Promise<boolean> {
  if (!isId(matchId)) return false;
  const m = await prisma.match.findUnique({ where: { id: matchId }, select: { tournamentId: true, unlisted: true, teamAId: true, teamBId: true, tournament: { select: { id: true, isPublic: true, unlisted: true } } } });
  return m !== null && seesTournament(who, m.tournament) && seesMatch(who, m);
}

// ---------------------------------------------------------------- what is read, once a round

/** What one round of pages has read already. */
export class PageCache {
  readonly matches: MatchCache = new Map();
  /** `shows`: whether a stored replay can be shown. Without it none are said to be there. */
  constructor(readonly shows: (replayId: string) => boolean = () => false) {}
  private readonly kept = new Map<string, Promise<unknown>>();
  readonly once = <T>(key: string, read: () => Promise<T>): Promise<T> => {
    let found = this.kept.get(key) as Promise<T> | undefined;
    if (!found) this.kept.set(key, (found = read()));
    return found;
  };
}

const allTournaments = () => prisma.tournament.findMany({
  orderBy: { createdAt: 'desc' },
  select: {
    id: true, name: true, isPublic: true, unlisted: true, modAllowed: true,
    // the site shows a tournament with the covers of its first pool
    pools: { take: 1, orderBy: { createdAt: 'asc' }, select: { maps: { take: 1, orderBy: { order: 'asc' }, select: { leaderboard: { select: { map: { select: { coverImage: true } } } } } } } },
  },
});
type TournamentRow = Awaited<ReturnType<typeof allTournaments>>[number];
const allMatches = async (now: number) =>
  (await prisma.match.findMany({ select: { id: true, tournamentId: true, unlisted: true, teamAId: true, teamBId: true, ...rankSelect } })).map((m) => ({ ...m, rank: rankOf(m, now) }));
type MatchRow = Awaited<ReturnType<typeof allMatches>>[number];

const cardTeam = { select: { id: true, name: true, color: true, colorSecondary: true, logo: true } } as const;
const loadCards = (where: Prisma.MatchWhereInput) => prisma.match.findMany({
  where,
  select: {
    id: true, tournamentId: true, name: true, winnerId: true, teamAId: true, teamBId: true, teamA: cardTeam, teamB: cardTeam, scoring: true, pointsCurve: true, replayCounting: true, doubleFailedRuns: true,
    maps: { select: { isTiebreaker: true, attempts: true, modRuns: { where: { phase: 'playing' }, select: { id: true } } } },
    state: true, scheduledAt: true, bracketNode: { select: { scheduledAt: true } },
  },
});
type CardRow = Awaited<ReturnType<typeof loadCards>>[number];

// ---------------------------------------------------------------- the pages

/** A page, and where the pictures on it come from: the game asks for them by their ids. */
export interface BuiltPage { page: Page; pictures: Map<string, PictureSource> }

/** What this game sees of what it has open. */
export async function buildPage(who: Looker, at: LookAt, presence: Presence, cache = new PageCache(), now = Date.now()): Promise<BuiltPage> {
  const pictures = new Map<string, PictureSource>();
  const pictured = (kind: PictureSource['kind'], source: string | null | undefined) => {
    const id = pictureId(kind, source);
    if (id) pictures.set(id, { kind, source: source! });
    return id;
  };
  const gone: BuiltPage = { page: { page: 'gone' }, pictures };
  if (at.page !== 'home' && !isId(at.id)) return gone;

  if (at.page === 'match') {
    const match = await loadMatch(at.id, cache.matches);
    if (!match || !seesTournament(who, match.tournament) || !seesMatch(who, match)) return gone;
    const { match: shown, run } = viewOf(match, plays(who, match) ? who.playerId : '', presence, true);
    for (const t of shown.teams) {
      pictured('team', t.logo);
      for (const p of t.players) pictured('player', p.avatar);
    }
    const manage = who.account && (await manageOf(match, who.account, presence, cache.once));
    const stored = await playsFor(who, match, cache.once);
    const maps = shown.maps.map((m) => {
      const matchMapId = match.maps.find((x) => x.poolMapId === m.id)?.id;
      const there = [...(stored.get(matchMapId ?? '') ?? [])].filter(([, file]) => cache.shows(file.id)).map(([playerId]) => playerId);
      return there.length ? { ...m, matchMapId, plays: there } : m;
    });
    return { page: { page: 'match', tournament: { id: match.tournament.id, name: match.tournament.name }, match: { ...shown, maps }, run, manage }, pictures };
  }

  const [tournaments, matches] = await Promise.all([cache.once('tournaments', allTournaments), cache.once('matches', () => allMatches(now))]);
  const mineFirst = (a: { mine: boolean }, b: { mine: boolean }) => Number(b.mine) - Number(a.mine);
  const theirs = (t: TournamentRow, rows: MatchRow[]) => {
    const seen = rows.filter((m) => seesMatch(who, m));
    return {
      id: t.id, name: t.name, picture: pictured('cover', t.pools[0]?.maps[0]?.leaderboard.map.coverImage),
      live: seen.filter((m) => m.rank[0] === 0).length, matches: seen.length,
      mine: who.tournaments.has(t.id), manage: runs(who, t.id), playable: t.modAllowed,
    };
  };
  const card = (m: CardRow): Card => {
    const wins = tallyMaps(m.maps.map((x) => ({ ...x, perfectAcc: null })), m.teamAId, m.teamBId, scoringOf(m));
    return {
      id: m.id, name: m.name, state: m.state, scheduledAt: (m.scheduledAt ?? m.bracketNode?.scheduledAt)?.getTime() ?? null,
      teams: [[m.teamA, wins.a] as const, [m.teamB, wins.b] as const].map(([t, won]) => ({ id: t.id, name: t.name, color: t.color, color2: t.colorSecondary, picture: pictured('team', t.logo), wins: won })),
      winnerId: m.winnerId, live: m.maps.some((x) => x.modRuns.length > 0), mine: plays(who, m),
    };
  };
  /** The rows' cards, in the rows' order. */
  const cardsOf = async (rows: MatchRow[], key: string, where: Prisma.MatchWhereInput) => {
    const cards = new Map((rows.length ? await cache.once(key, () => loadCards(where)) : []).map((c) => [c.id, c]));
    return rows.flatMap((m) => { const c = cards.get(m.id); return c ? [card(c)] : []; });
  };
  const byRank = (a: MatchRow, b: MatchRow) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1];

  if (at.page === 'tournament') {
    const t = tournaments.find((t) => t.id === at.id);
    if (!t || !seesTournament(who, t)) return gone;
    const rows = matches.filter((m) => m.tournamentId === t.id);
    const shown = rows.filter((m) => seesMatch(who, m)).sort(byRank).slice(0, MOST_MATCHES);
    return { page: { page: 'tournament', tournament: theirs(t, rows), matches: await cardsOf(shown, `cards ${t.id}`, { tournamentId: t.id }) }, pictures };
  }

  const seen = tournaments.filter((t) => seesTournament(who, t));
  const ids = new Set(seen.map((t) => t.id));
  const going = matches.filter((m) => m.rank[0] === 0);
  const live = await cardsOf(going.filter((m) => ids.has(m.tournamentId) && seesMatch(who, m)).sort(byRank), 'cards live', { id: { in: going.map((m) => m.id) } });
  return {
    page: {
      page: 'home',
      // (each sort keeps the order of what is alike)
      tournaments: seen.map((t) => theirs(t, matches.filter((m) => m.tournamentId === t.id))).sort((a, b) => mineFirst(a, b) || Number(b.live > 0) - Number(a.live > 0)).slice(0, MOST_TOURNAMENTS),
      live: live.sort((a, b) => mineFirst(a, b) || Number(b.live) - Number(a.live)).slice(0, MOST_LIVE),
    },
    pictures,
  };
}
