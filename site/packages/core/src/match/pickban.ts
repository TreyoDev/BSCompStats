import type { ActionType, MatchFormat, PickBanActor } from './format.js';

/**
 * Pick/ban as a pure state machine over an append-only action log.
 *
 * The server replays the log to decide whose turn it is, so a captain cannot
 * pick out of turn, pick a banned map, or pick twice by double-clicking -
 * whatever their browser thinks the state is. Recomputing from the log also
 * makes organiser undo trivial: drop the last action and re-derive.
 */

export interface AppliedAction {
  seq: number;
  type: ActionType;
  teamId: string;
  poolMapId: string;
}

export interface PickBanContext {
  format: MatchFormat;
  /** The pool's maps. The set-aside tiebreaker may be among them; it is never offered. */
  poolMapIds: readonly string[];
  coinWinnerTeamId: string;
  coinLoserTeamId: string;
  /** The map set aside as the tiebreaker (see `setAsideTiebreaker`): it can be neither picked nor banned. */
  designatedTiebreakerId?: string | null;
  actions: readonly AppliedAction[];
  /**
   * Picked maps that have been played (their scores closed). Only consulted
   * when the format plays each pick before the next step.
   */
  playedPoolMapIds?: readonly string[];
  /**
   * The match is over (completed by an organiser, possibly before every map
   * was played). No further step opens, whatever is left of the sequence:
   * completing closes every map's scores, which would otherwise open the next
   * step of a play-each-pick match.
   */
  matchClosed?: boolean;
}

export interface PendingStep {
  seq: number;
  type: ActionType;
  teamId: string;
  /** Maps this team may legally choose right now. */
  availableMapIds: string[];
  /**
   * With PLAY_EACH_PICK: the picked map that has to be played before this step
   * can be taken. Null when the step is open.
   */
  waitingForPoolMapId: string | null;
}

export type PickBanErrorCode =
  | 'PICKBAN_COMPLETE'
  | 'MATCH_COMPLETE'
  | 'NOT_YOUR_TURN'
  | 'MAP_NOT_IN_POOL'
  | 'MAP_ALREADY_USED'
  | 'PLAY_PICKED_MAP_FIRST'
  | 'POOL_TOO_SMALL';

export class PickBanError extends Error {
  constructor(
    readonly code: PickBanErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PickBanError';
  }
}

/** Action log with undone entries dropped and order guaranteed. */
function liveActions(ctx: PickBanContext): AppliedAction[] {
  return [...ctx.actions].sort((a, b) => a.seq - b.seq);
}

function teamForActor(ctx: PickBanContext, actor: PickBanActor): string {
  return actor === 'COIN_WINNER' ? ctx.coinWinnerTeamId : ctx.coinLoserTeamId;
}

/**
 * The pool map set aside as the tiebreaker before pick/ban, or null when the tiebreaker is whatever is left over.
 *
 * Marking a map in the pool is enough: a LAST_REMAINING format then plays that map instead of the leftover one. A
 * match that had already picked or banned the map when it was marked goes on as it began.
 */
export function setAsideTiebreaker(
  format: MatchFormat,
  poolMaps: ReadonlyArray<{ id: string; isTiebreaker: boolean }>,
  actions: ReadonlyArray<{ poolMapId: string }> = [],
): string | null {
  if (format.tiebreaker === 'NONE') return null;
  const marked = poolMaps.find((m) => m.isTiebreaker)?.id ?? null;
  return marked && !actions.some((a) => a.poolMapId === marked) ? marked : null;
}

/** Maps still untouched by any pick or ban. */
export function remainingMapIds(ctx: PickBanContext): string[] {
  const used = new Set(liveActions(ctx).map((a) => a.poolMapId));
  if (ctx.designatedTiebreakerId) used.add(ctx.designatedTiebreakerId);
  return ctx.poolMapIds.filter((id) => !used.has(id));
}

/**
 * With PLAY_EACH_PICK, the earliest picked map not yet played - nothing else
 * happens until it is. Null when nothing is holding pick/ban up.
 */
export function mapAwaitingPlay(ctx: PickBanContext): string | null {
  if (ctx.format.playOrder !== 'PLAY_EACH_PICK') return null;
  const played = new Set(ctx.playedPoolMapIds ?? []);
  const unplayed = liveActions(ctx).find((a) => a.type === 'PICK' && !played.has(a.poolMapId));
  return unplayed?.poolMapId ?? null;
}

/**
 * The step waiting to be taken, or null when pick/ban is finished. A step can
 * exist but be on hold (`waitingForPoolMapId`) until a picked map is played.
 */
export function currentStep(ctx: PickBanContext): PendingStep | null {
  if (ctx.matchClosed) return null;
  const taken = liveActions(ctx).length;
  const step = ctx.format.pickBanSequence[taken];
  if (!step) return null;

  return {
    seq: taken,
    type: step.action,
    teamId: teamForActor(ctx, step.actor),
    availableMapIds: remainingMapIds(ctx),
    waitingForPoolMapId: mapAwaitingPlay(ctx),
  };
}

/**
 * Every step of the sequence has been taken. Not the same as "no step is
 * open": a match closed part way through has no open step, but its pick/ban
 * did not finish (so, for one, it gets no tiebreaker).
 */
export function isComplete(ctx: PickBanContext): boolean {
  return ctx.format.pickBanSequence[liveActions(ctx).length] === undefined;
}

/**
 * Validate one team's choice. Returns the action to append; throws a
 * PickBanError the API layer turns into a 4xx with a usable message.
 */
export function prepareAction(
  ctx: PickBanContext,
  input: { teamId: string; poolMapId: string },
): AppliedAction {
  if (ctx.matchClosed) {
    throw new PickBanError('MATCH_COMPLETE', 'This match is complete. Reopen it to pick or ban.');
  }
  const step = currentStep(ctx);
  if (!step) {
    throw new PickBanError('PICKBAN_COMPLETE', 'Every pick and ban has already been made.');
  }
  if (step.teamId !== input.teamId) {
    throw new PickBanError(
      'NOT_YOUR_TURN',
      `It is not this team's turn - the next ${step.type.toLowerCase()} belongs to the other team.`,
    );
  }
  if (step.waitingForPoolMapId) {
    throw new PickBanError(
      'PLAY_PICKED_MAP_FIRST',
      'The map just picked has to be played before the next pick or ban.',
    );
  }
  if (!ctx.poolMapIds.includes(input.poolMapId)) {
    throw new PickBanError('MAP_NOT_IN_POOL', 'That map is not in this match\'s pool.');
  }
  if (input.poolMapId === ctx.designatedTiebreakerId) {
    throw new PickBanError('MAP_ALREADY_USED', 'That map is set aside as the tiebreaker: it cannot be picked or banned.');
  }
  if (!step.availableMapIds.includes(input.poolMapId)) {
    throw new PickBanError(
      'MAP_ALREADY_USED',
      'That map has already been picked or banned.',
    );
  }

  return {
    seq: step.seq,
    type: step.type,
    teamId: input.teamId,
    poolMapId: input.poolMapId,
  };
}

export interface MatchMapPlan {
  order: number;
  poolMapId: string;
  isTiebreaker: boolean;
  /** Null for the tiebreaker, which nobody picks. */
  pickedByTeamId: string | null;
}

/**
 * The maps that will actually be played, in order.
 *
 * With LAST_REMAINING the decider is whatever survived pick/ban - which is how
 * the MSU pool of 7 ends up as 4 played maps, 2 bans and Girls' Night as the
 * tiebreaker without anyone nominating it.
 */
export function resolveMapPlan(ctx: PickBanContext): MatchMapPlan[] {
  const picks = liveActions(ctx).filter((a) => a.type === 'PICK');

  const plan: MatchMapPlan[] = picks.map((action, index) => ({
    order: index + 1,
    poolMapId: action.poolMapId,
    isTiebreaker: false,
    pickedByTeamId: action.teamId,
  }));

  if (!isComplete(ctx) || ctx.format.tiebreaker === 'NONE') return plan;

  const tiebreakerId =
    ctx.designatedTiebreakerId ??
    (ctx.format.tiebreaker === 'LAST_REMAINING' ? (remainingMapIds(ctx)[0] ?? null) : null);

  if (tiebreakerId) {
    plan.push({
      order: plan.length + 1,
      poolMapId: tiebreakerId,
      isTiebreaker: true,
      pickedByTeamId: null,
    });
  }

  return plan;
}

/**
 * Check a pool is big enough before a match starts, so a captain never hits a
 * dead end halfway through pick/ban.
 */
export function assertPoolIsBigEnough(ctx: PickBanContext): void {
  const needed =
    ctx.format.pickBanSequence.length +
    (ctx.format.tiebreaker === 'LAST_REMAINING' && !ctx.designatedTiebreakerId ? 1 : 0);
  const pickable = ctx.poolMapIds.filter((id) => id !== ctx.designatedTiebreakerId).length;

  if (pickable < needed) {
    throw new PickBanError(
      'POOL_TOO_SMALL',
      `This format needs at least ${needed} pickable maps but the pool has ${pickable}.`,
    );
  }
}

/** Human-readable log for the match timeline. */
export function describeActions(
  ctx: PickBanContext,
  teamName: (id: string) => string,
  mapName: (poolMapId: string) => string,
): string[] {
  return liveActions(ctx).map(
    (a) =>
      `${teamName(a.teamId)} ${a.type === 'PICK' ? 'picked' : 'banned'} ${mapName(a.poolMapId)}`,
  );
}

/** The state machine's view of a match as it is stored: the live actions, and the maps made from them. */
export function buildPickBanContext(
  match: {
    teamAId: string;
    teamBId: string;
    coinFlipWinnerId: string | null;
    pool: { maps: Array<{ id: string; isTiebreaker: boolean }> };
    actions: Array<{ seq: number; type: 'PICK' | 'BAN'; teamId: string; poolMapId: string }>;
    /** Materialised maps; a closed one counts as played for PLAY_EACH_PICK. */
    maps?: Array<{ poolMapId: string; scoresClosedAt: Date | null; isTiebreaker: boolean }>;
    /** A COMPLETE match opens no more pick/ban steps, however far it got. */
    state: string;
  },
  format: MatchFormat,
): PickBanContext {
  const coinWinnerTeamId = match.coinFlipWinnerId ?? match.teamAId;
  const coinLoserTeamId =
    coinWinnerTeamId === match.teamAId ? match.teamBId : match.teamAId;

  // Once a match has its tiebreaker it keeps it, whatever is marked in the pool later.
  const designated =
    match.maps?.find((m) => m.isTiebreaker)?.poolMapId ?? setAsideTiebreaker(format, match.pool.maps, match.actions);

  return {
    format,
    poolMapIds: match.pool.maps.map((m) => m.id),
    coinWinnerTeamId,
    coinLoserTeamId,
    designatedTiebreakerId: designated,
    actions: match.actions.map((a) => ({
      seq: a.seq,
      type: a.type,
      teamId: a.teamId,
      poolMapId: a.poolMapId,
    })),
    playedPoolMapIds: (match.maps ?? []).filter((m) => m.scoresClosedAt != null).map((m) => m.poolMapId),
    matchClosed: match.state === 'COMPLETE',
  };
}
