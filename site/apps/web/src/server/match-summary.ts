import {
  parsePointsCurve,
  parseReplayCounting,
  parseScoringMode,
  tallyMaps as tallyUnder,
  type RecordedRun,
  type Scoring,
} from '@bscs/core/match';

export { perfectAccOf } from '@bscs/core/match';

/** How a match is scored, from its row. */
export function scoringOf(match: { scoring: string; pointsCurve: unknown; replayCounting: string; doubleFailedRuns: boolean }): Scoring {
  return {
    mode: parseScoringMode(match.scoring),
    curve: parsePointsCurve(match.pointsCurve),
    replays: parseReplayCounting(match.replayCounting),
    doubleFails: match.doubleFailedRuns,
  };
}

/**
 * Maps won by each side, under the match's own scoring. The one count the
 * match page, the tournament page, link previews and completing a match all
 * use. Who wins a map never depends on its perfect accuracy, so none is needed.
 */
export function tallyMaps(
  maps: ReadonlyArray<{ isTiebreaker: boolean; attempts: readonly RecordedRun[] }>,
  teamAId: string,
  teamBId: string,
  match: { scoring: string; pointsCurve: unknown; replayCounting: string; doubleFailedRuns: boolean },
): { a: number; b: number } {
  return tallyUnder(
    maps.map((m) => ({ isTiebreaker: m.isTiebreaker, perfectAcc: null, attempts: m.attempts })),
    teamAId,
    teamBId,
    scoringOf(match),
  );
}

/** A select for what `tallyMaps` needs of a match's maps. */
export const TALLY_ATTEMPTS = { select: { teamId: true, playerId: true, score: true, accuracy: true, attempt: true, failed: true } } as const;
