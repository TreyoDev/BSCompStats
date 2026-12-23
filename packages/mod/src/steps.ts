import { buildPickBanContext, can, isCaptainOf, parseFormat, PickBanError, prepareAction, resolveMapPlan, type Actor } from '@bscs/core/match';
import { prisma, Prisma } from '@bscs/db';
import { OPEN_PHASES } from './protocol.js';

/**
 * The steps of a match: picks and bans, taking one back, calling a map's
 * scores final. The site's buttons and an organiser's game (manage.ts) both
 * end here. Who may is for the caller to have checked, except where it says so.
 */

/** `stale`: whoever pressed was a step behind. Nothing is wrong, and what they need is the match as it is now. */
export type Step = { ok: true } | { ok: false; error: string; stale: boolean };
const no = (error: string, stale = false): Step => ({ ok: false, error, stale });
export const CHANGED = 'The picks and bans have changed. Look again.';

/** Clears a start request and whatever was said about it. */
export const NO_START = { startRequestedAt: null, startRequestedById: null, playRequestedAt: null, taStatus: Prisma.DbNull };

/** A match as every change to it needs it. Null when there is none. */
export function loadForStep(matchId: string) {
  return prisma.match.findUnique({
    where: { id: matchId },
    include: {
      tournament: {
        select: {
          slug: true,
          defaultFormat: true,
          captainsEnterScores: true,
          captainsPullScores: true,
          perfectFromBeatLeader: true,
        },
      },
      pool: { select: { maps: { orderBy: { order: 'asc' }, select: { id: true, isTiebreaker: true } } } },
      actions: {
        where: { undoneAt: null },
        orderBy: { seq: 'asc' },
        select: { seq: true, type: true, teamId: true, poolMapId: true },
      },
      // Which picked maps are finished: play-each-pick holds the next step until they are.
      maps: { select: { poolMapId: true, scoresClosedAt: true, isTiebreaker: true } },
    },
  });
}
export type MatchForStep = NonNullable<Awaited<ReturnType<typeof loadForStep>>>;

// ---------------------------------------------------------------- pick and ban

/**
 * Take the next step of pick and ban for a team. `saw` is what was on the screen when it was pressed: how many steps had
 * been taken, and which kind came next; when that is no longer so, nothing happens.
 */
export async function pickOrBan(match: MatchForStep, step: { teamId: string; poolMapId: string; saw?: { after: number; type: 'PICK' | 'BAN' } }, by: { actor: Actor; operatorId: string }): Promise<Step> {
  const { teamId, poolMapId, saw } = step;
  const matchId = match.id;
  const ctx = buildPickBanContext(match, parseFormat(match.format ?? match.tournament.defaultFormat));

  // Out of turn, already used, or finished. Almost always a tab that is a
  // step behind - the other captain just acted.
  let action: ReturnType<typeof prepareAction>;
  try {
    action = prepareAction(ctx, { teamId, poolMapId });
  } catch (err) {
    if (!(err instanceof PickBanError)) throw err;
    return no(err.message, true);
  }
  if (saw && (saw.after !== action.seq || saw.type !== action.type)) return no(CHANGED, true);

  const captainSeat = isCaptainOf(by.actor, teamId)
    ? null
    : await prisma.teamMember.findFirst({
        where: { teamId, role: 'CAPTAIN', player: { userId: { not: null } } },
        orderBy: { order: 'asc' },
        select: { player: { select: { userId: true } } },
      });

  // (matchId, seq) is unique - that is what stops two captains both taking
  // the same step. An undone action still holds its seq as a tombstone, so it
  // has to make way before the step can be retaken, or the insert collides.
  try {
    await prisma.$transaction([
      // Checked again as it is written, and the match row held: a match completed between the read above and this
      // write takes no pick or ban (the update finds no row: P2025).
      prisma.match.update({
        where: { id: matchId, state: { not: 'COMPLETE' } },
        data: { updatedAt: new Date() },
        select: { id: true },
      }),
      prisma.matchAction.deleteMany({
        where: { matchId, seq: action.seq, undoneAt: { not: null } },
      }),
      prisma.matchAction.create({
        data: {
          matchId,
          seq: action.seq,
          type: action.type,
          teamId: action.teamId,
          poolMapId: action.poolMapId,
          actingUserId: by.operatorId,
          // Recorded so the timeline reads honestly when an organiser stands in.
          onBehalfOfUserId: captainSeat?.player.userId ?? by.actor.userId,
        },
      }),
    ]);
  } catch (err) {
    // The unique (matchId, seq) did its job: someone else took this step a
    // moment earlier (P2002). Or the match was completed meanwhile (P2025).
    // Same answer as a stale tab.
    const code = (err as { code?: string }).code;
    if (code !== 'P2002' && code !== 'P2025') throw err;
    return no(CHANGED, true);
  }

  await materializeMaps(matchId);
  return { ok: true };
}

/** What decides whether the last pick or ban can be taken back. */
export interface Undoable {
  state: string;
  last: { type: string; poolMapId: string } | undefined;
  maps: Array<{ poolMapId: string; isTiebreaker: boolean; startRequestedAt: Date | null; scores: number; inGame: boolean }>;
}
/** Why the last pick or ban cannot be taken back. Null: it can. */
export function whyNotUndo({ state, last, maps }: Undoable): Exclude<Step, { ok: true }> | null {
  // Undoing under a final result would delete the maps that justify it while
  // leaving the winner in place. Reopen the match first.
  if (state === 'COMPLETE') return { ok: false, error: 'This match is complete.', stale: true };
  if (!last) return { ok: false, error: 'Nothing has been picked or banned yet.', stale: true };

  // Taking back a pick takes its map off the card, with its lineups and scores. One press must not wipe a map that
  // has been played (or is being played): it happened to the map just finished, whose pick is the "last" one while
  // the next team is choosing.
  // Nor one that is up in the players' games: a run goes with its map, and they would be left in a song nobody can start
  // or stop. (The tiebreaker too: any step taken back can take it off the card.)
  if (maps.some((m) => m.inGame && (m.poolMapId === last.poolMapId || m.isTiebreaker))) return { ok: false, error: 'That map is loaded in the players\' games. Stop it there first, then undo.', stale: false };
  const picked = last.type === 'PICK' && maps.find((m) => m.poolMapId === last.poolMapId);
  if (picked && picked.scores > 0) return { ok: false, error: 'The last pick has been played: undoing it would delete that map and its scores. To play it over, restart the map or call a replay instead.', stale: false };
  if (picked && picked.startRequestedAt) return { ok: false, error: 'The last pick is being started in TournamentAssistant: cancel that first.', stale: false };
  return null;
}

/** Take back the last pick or ban; with `after`, only if there are still that many. */
export async function undoLast(match: MatchForStep, after?: number): Promise<Step> {
  const matchId = match.id;
  const last = await prisma.matchAction.findFirst({
    where: { matchId, undoneAt: null },
    orderBy: { seq: 'desc' },
  });
  if (after !== undefined && after !== (last ? last.seq + 1 : 0)) return no(CHANGED, true);
  const maps = await prisma.matchMap.findMany({
    where: { matchId },
    select: { poolMapId: true, isTiebreaker: true, startRequestedAt: true, _count: { select: { attempts: true } }, modRuns: { where: { phase: { in: OPEN_PHASES } }, select: { id: true } } },
  });
  const refused = whyNotUndo({ state: match.state, last: last ?? undefined, maps: maps.map((m) => ({ ...m, scores: m._count.attempts, inGame: m.modRuns.length > 0 })) });
  if (refused) return refused;

  // Tombstoned rather than deleted, so a step that was taken back stays on
  // record until someone retakes it (see pickOrBan).
  await prisma.matchAction.update({
    where: { id: last!.id },
    data: { undoneAt: new Date() },
  });

  await materializeMaps(matchId);
  return { ok: true };
}

/** Write the MatchMap rows implied by the current pick/ban state. */
async function materializeMaps(matchId: string): Promise<void> {
  const match = await loadForStep(matchId);
  if (!match) throw new Error('Match not found.');
  const format = parseFormat(match.format ?? match.tournament.defaultFormat);
  const plan = resolveMapPlan(buildPickBanContext(match, format));

  // An undo can shorten the plan, so anything no longer in it goes - along with
  // its lineups, which were chosen for a map that is not being played.
  await prisma.matchMap.deleteMany({
    where: { matchId, poolMapId: { notIn: plan.map((p) => p.poolMapId) } },
  });

  const current = new Map(
    (await prisma.matchMap.findMany({ where: { matchId }, select: { order: true, poolMapId: true } })).map((m) => [
      m.order,
      m.poolMapId,
    ]),
  );
  for (const entry of plan) {
    // An undo and a different pick put another map in a slot: its run opens now.
    const replaced = current.has(entry.order) && current.get(entry.order) !== entry.poolMapId;
    await prisma.matchMap.upsert({
      where: { matchId_order: { matchId, order: entry.order } },
      create: {
        matchId,
        order: entry.order,
        poolMapId: entry.poolMapId,
        isTiebreaker: entry.isTiebreaker,
        pickedById: entry.pickedByTeamId,
      },
      update: {
        poolMapId: entry.poolMapId,
        isTiebreaker: entry.isTiebreaker,
        pickedById: entry.pickedByTeamId,
        // ...and any TA start asked for the map that was there is not for this one.
        ...(replaced ? { runOpenedAt: new Date(), scoresClosedAt: null, ...NO_START } : {}),
      },
    });
  }

  await fillForcedLineups(matchId, [match.teamAId, match.teamBId], format.playersPerMap);

  const complete = plan.length >= format.pickBanSequence.filter((s) => s.action === 'PICK').length;
  // Both directions: an undo that reopens pick/ban has to say so.
  await prisma.match.updateMany({
    where: { id: matchId, state: complete ? 'PICKBAN' : 'PLAYING' },
    data: { state: complete ? 'PLAYING' : 'PICKBAN' },
  });
}

/**
 * A team with exactly as many players as a map needs has nothing to choose:
 * everyone plays every map. Their lineups are set as each map is picked, so
 * nobody has to click through a choice that is not one.
 */
async function fillForcedLineups(matchId: string, teamIds: string[], playersPerMap: number): Promise<void> {
  const [maps, rosters] = await Promise.all([
    prisma.matchMap.findMany({ where: { matchId }, select: { id: true, lineups: { select: { teamId: true } } } }),
    prisma.teamMember.findMany({
      where: { teamId: { in: teamIds }, available: true },
      orderBy: { order: 'asc' },
      select: { teamId: true, playerId: true },
    }),
  ]);
  for (const teamId of teamIds) {
    const players = rosters.filter((r) => r.teamId === teamId).map((r) => r.playerId);
    if (players.length !== playersPerMap) continue;
    for (const map of maps) {
      if (map.lineups.some((l) => l.teamId === teamId)) continue;
      await prisma.lineup.create({
        data: {
          matchMapId: map.id,
          teamId,
          slots: { create: players.map((playerId, slot) => ({ playerId, slot })) },
        },
      });
    }
  }
}

// ---------------------------------------------------------------- final scores

/** Whose scores this person may call final: of any map ("any"), of one that has some ("scored"), or of none. */
export function mayClose(actor: Actor, match: Pick<MatchForStep, 'teamAId' | 'teamBId'> & { tournament: { captainsPullScores: boolean; captainsEnterScores: boolean } }): 'any' | 'scored' | null {
  // A map nobody has a score on is closed by the organisers only (it then counts as played, with no winner).
  if (can(actor, 'MANAGE_TOURNAMENT')) return 'any';
  const matchTeamIds = [match.teamAId, match.teamBId];
  const context = { captainsPullScores: match.tournament.captainsPullScores, captainsEnterScores: match.tournament.captainsEnterScores, matchTeamIds };
  return can(actor, 'PULL_SCORES', context) || matchTeamIds.some((teamId) => can(actor, 'ENTER_SCORE', { ...context, teamId })) ? 'scored' : null;
}

/** Say a map's scores are final. */
export async function closeScores(matchId: string, matchMapId: string, may: 'any' | 'scored'): Promise<Step> {
  if (may !== 'any' && (await prisma.matchMapAttempt.count({ where: { matchMapId } })) === 0) return no('This map has no scores yet: only an organiser can close it.');
  const { count } = await prisma.matchMap.updateMany({
    where: { id: matchMapId, matchId, scoresClosedAt: null },
    data: { scoresClosedAt: new Date() },
  });
  return count ? { ok: true } : no("This map's scores are already final.", true);
}

/** Open a map's scores again. */
export async function reopenScores(match: { id: string; state: string }, matchMapId: string): Promise<Step> {
  if (match.state === 'COMPLETE') return no('Reopen the match first.');
  await prisma.matchMap.updateMany({ where: { id: matchMapId, matchId: match.id }, data: { scoresClosedAt: null } });
  return { ok: true };
}
