import { tallyMaps } from '@bscs/core/match';
import { prisma } from '@bscs/db';
import { OPEN_PHASES } from './protocol.js';
import { loadMap, whyNotLoad } from './runs.js';
import { matchOf, scoringOf } from './state.js';

/** From a pick, or whatever was missing for the next map, to its loading by itself: time to take a wrong one back. */
export const LOAD_AFTER_MS = 5000;
/** A match nothing has happened in for longer is left to its organisers. */
const FORGOTTEN_MS = 30 * 60_000;

/**
 * Load the next map of a match for its players, a few seconds after there is nothing left to wait for: it has been picked, both lineups are set
 * and the scores of every map before it are final. Never one an organiser has stopped, or that has scores: those are loaded by hand.
 * Returns the matches changed.
 */
export async function loadNext(isOnline: (playerId: string) => boolean, afterMs = LOAD_AFTER_MS, now = Date.now()): Promise<string[]> {
  const recent = { gte: new Date(now - FORGOTTEN_MS) };
  const matches = await prisma.match.findMany({
    where: {
      state: { in: ['PICKBAN', 'PLAYING'] }, taMode: false, tournament: { modAllowed: true },
      maps: { some: { OR: [{ runOpenedAt: recent }, { scoresClosedAt: recent }, { lineups: { some: { updatedAt: recent } } }] }, none: { modRuns: { some: { phase: { in: OPEN_PHASES } } } } },
    },
    include: { tournament: { select: { modAllowed: true } }, maps: { orderBy: { order: 'asc' }, include: { attempts: true, lineups: { include: { slots: true } }, modRuns: { include: { players: { select: { playerId: true } } } } } } },
  });
  const changed: string[] = [];
  for (const match of matches) {
    const map = match.maps.find((m) => !m.scoresClosedAt);
    if (!map || whyNotLoad(map, match, false)) continue;
    const attempt = 1 + map.replayCalledByTeamIds.length;
    if (map.attempts.some((a) => a.attempt === attempt)) continue;
    if (map.isTiebreaker) {
      const wins = tallyMaps(match.maps.map((m) => ({ isTiebreaker: m.isTiebreaker, perfectAcc: null, attempts: m.attempts })), match.teamAId, match.teamBId, scoringOf(match));
      if (wins.a !== wins.b) continue;
    }
    const since = Math.max(map.runOpenedAt.getTime(), ...map.lineups.map((l) => l.updatedAt.getTime()), ...match.maps.map((m) => m.scoresClosedAt?.getTime() ?? 0));
    if (now < since + afterMs || now > since + FORGOTTEN_MS) continue;
    const players = [...new Set(map.lineups.flatMap((l) => l.slots.map((s) => s.playerId)))];
    // stopped by an organiser. (One stopped because the lineups changed was for others)
    if (map.modRuns.some((r) => r.attempt === attempt && r.createdAt >= map.runOpenedAt && r.players.length === players.length && r.players.every((p) => players.includes(p.playerId)))) continue;
    // somebody is there to play it, and it is this match they are at
    const there = await Promise.all(players.filter(isOnline).map((id) => matchOf(id, now)));
    if (there.includes(match.id) && (await loadMap(map.id, null)).ok) changed.push(match.id);
  }
  return changed;
}
