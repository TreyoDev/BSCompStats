import type { MatchView } from '@/server/matches';
import { watchable } from '@/server/watch';
import { OwnLogo } from './team-logo';
import { RunReplay } from './run-replay';
import { Badge, DifficultyChip, MapCover, noteStyle, num, pct, teamInk } from './ui';

type Team = MatchView['teamA'];
type Planned = MatchView['plannedMaps'][number];

/**
 * The whole match on one screen: every map in play order with who picked it,
 * who played it for each side, what each of them scored, how the map went,
 * and any replays - with the bans above. Read-only; the detailed view is where
 * lineups are set and scores pulled.
 *
 * `visible` is the teams whose lineups this viewer may see (hidden lineups).
 */
export function MatchSummaryTable({
  match,
  visible,
  detailHref,
  watchHref,
}: {
  match: MatchView;
  visible: ReadonlySet<string>;
  /** The detailed view, to which each map links. */
  detailHref: string;
  /** The page that plays a map's replays together. */
  watchHref: string;
}) {
  const points = match.scoring.mode === 'MATCH_POINTS';
  const teams = [match.teamA, match.teamB] as const;
  const bans = match.actions.filter((a) => a.type === 'BAN');

  const figure = (planned: Planned, teamId: string) => {
    const team = planned.result.teams[teamId];
    if (!team) return null;
    return points && team.points != null ? team.points.toFixed(2) : pct(team.accEquivalent);
  };

  const players = (planned: Planned, team: Team) => {
    if (!visible.has(team.id)) {
      return <span className="text-xs text-faint">Hidden until both teams have set every map</span>;
    }
    const lineup = planned.lineups[team.id] ?? [];
    if (lineup.length === 0) return <span className="text-xs text-faint">Lineup not set</span>;
    const scores = planned.scores[team.id] ?? [];
    return (
      <ul className="space-y-2">
        {lineup.map((playerId) => {
          const name = team.players.find((p) => p.id === playerId)?.name ?? 'Player';
          const s = scores.find((x) => x.playerId === playerId);
          return (
            // Name, raw score, accuracy: in line on a wide screen, the name above its score on a phone.
            <li key={playerId} className="grid grid-cols-[1fr_auto] items-baseline gap-x-3 text-sm lg:grid-cols-[minmax(0,1fr)_5.5rem_4.5rem]">
              <span className="col-span-2 min-w-0 truncate font-medium lg:col-span-1" title={name}>
                {name}
              </span>
              <span className="text-left text-base font-bold lg:text-right">{s ? num(s.score) : '—'}</span>
              <span className="text-right text-muted">{s ? pct(s.accuracy) : ''}</span>
              {s && (
                <span className="col-span-full flex flex-wrap items-baseline gap-x-2.5 text-xs text-muted">
                  {s.points != null && <span title="Match points: what this accuracy is worth on this map">{s.points.toFixed(2)} pts</span>}
                  {s.failed && (
                    <span
                      className="font-bold text-warn"
                      title={
                        match.scoring.doubleFails
                          ? 'Failed: No Fail halved it, so it counts doubled'
                          : 'Failed: No Fail kicked in; it counts as scored'
                      }
                    >
                      {match.scoring.doubleFails ? 'NF ×2' : 'NF'}
                    </span>
                  )}
                  {s.attempt > 1 && <span title="Counted from a replay">Replay {s.attempt - 1}</span>}
                  {s.endType && s.endType !== 'CLEAR' && <span className="text-lose">run {s.endType.toLowerCase()}</span>}
                  <RunReplay run={s} />
                </span>
              )}
            </li>
          );
        })}
      </ul>
    );
  };

  /** How a map went: both sides' figures, the winner's on their colour, and what was between them. */
  const outcome = (planned: Planned) => {
    const winner = teams.find((t) => t.id === planned.result.winnerId) ?? null;
    const loser = winner ? teams.find((t) => t.id !== winner.id)! : null;
    return (
      <div className="flex flex-col items-center gap-1.5 text-center text-xs">
        {planned.result.decided ? (
          <>
            <span className="flex gap-1">
              {teams.map((team) => (
                <span
                  key={team.id}
                  className={`min-w-[4.6rem] whitespace-nowrap rounded-md px-2 py-1.5 text-lg font-bold leading-none ${
                    winner?.id === team.id ? '' : 'bg-raised text-muted'
                  }`}
                  style={winner?.id === team.id ? noteStyle(team.color) : undefined}
                >
                  {figure(planned, team.id) ?? '—'}
                </span>
              ))}
            </span>
            {winner && loser ? (
              <span
                title={
                  planned.result.catchUp != null
                    ? `Each player on ${loser.name} would have needed about ${pct(planned.result.catchUp)} more accuracy to take this map.`
                    : undefined
                }
              >
                <b>{winner.name}</b>
                {planned.result.catchUp != null && <span className="text-muted"> by {pct(planned.result.catchUp)}</span>}
              </span>
            ) : (
              <span className="text-muted">Level</span>
            )}
          </>
        ) : (
          <span className="text-sm text-muted">Not played yet</span>
        )}
        {planned.replayCalledByTeamIds.map((id, i) => (
          <Badge key={i} tone="warn">
            Replay: {id === match.teamA.id ? match.teamA.name : match.teamB.name}
          </Badge>
        ))}
      </div>
    );
  };

  const watch = (planned: Planned) =>
    watchable(planned) && (
      <a href={`${watchHref}?map=${planned.order}`} className="mt-1.5 inline-block text-xs font-bold text-muted underline underline-offset-2 hover:text-ink">
        Watch replays
      </a>
    );

  const mapName = (planned: Planned, size: number) => {
    const picker = teams.find((t) => t.id === planned.pickedByTeamId) ?? null;
    return (
      <a href={`${detailHref}#map-${planned.poolMapId}`} className="flex min-w-0 items-center gap-3 hover:underline" title="Open this map in the detailed view">
        <MapCover src={planned.map.coverImage} size={size} />
        <span className="min-w-0">
          <span className="block text-xs text-muted">
            {planned.isTiebreaker ? <b className="text-warn">Tiebreaker</b> : `Map ${planned.order}`}
            {picker && (
              <>
                {', '}
                <span style={{ color: teamInk(picker.color, picker.colorSecondary) }}>{picker.name}</span>
                {"'s pick"}
              </>
            )}
          </span>
          <span className="block font-bold leading-tight">{planned.map.name}</span>
          <DifficultyChip value={planned.map.difficultyValue} label={planned.map.difficultyLabel} />
        </span>
      </a>
    );
  };

  const teamHead = (team: Team) => (
    <span className="flex items-center gap-2">
      <OwnLogo logo={team.logo} size={20} />
      {team.name}
    </span>
  );

  return (
    <section className="overflow-hidden rounded-xl bg-panel">
      {bans.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-edge px-3 py-2.5 text-sm sm:px-4">
          <span className="font-head">Banned</span>
          {bans.map((ban) => {
            const team = ban.teamId === match.teamA.id ? match.teamA : match.teamB;
            return (
              <span key={ban.seq} className="inline-flex items-center gap-1.5">
                <span className="font-bold">{ban.mapName}</span>
                <span className="text-muted">
                  by <span style={{ color: teamInk(team.color, team.colorSecondary) }}>{ban.teamName}</span>
                </span>
              </span>
            );
          })}
        </div>
      )}

      {match.plannedMaps.length === 0 ? (
        <p className="px-4 py-6 text-sm text-muted">No maps yet: they appear here as they are picked.</p>
      ) : (
        <>
        {/* Phones: a block per map rather than a table to scroll sideways. */}
        <ul className="divide-y divide-edge md:hidden">
          {match.plannedMaps.map((planned) => (
            <li key={planned.poolMapId} className="space-y-3 px-3 py-4">
              {mapName(planned, 44)}
              {watch(planned)}
              {outcome(planned)}
              <div className="grid grid-cols-2 gap-3">
                {teams.map((team) => (
                  <div key={team.id} className="min-w-0 border-t-4 pt-2" style={{ borderColor: team.color }}>
                    {players(planned, team)}
                  </div>
                ))}
              </div>
            </li>
          ))}
        </ul>

        <table className="hidden w-full table-fixed md:table">
          <thead>
            <tr className="text-left text-sm">
              <th className="w-[25%] px-4 py-2.5 font-head font-normal">Map</th>
              <th className="px-4 py-2.5 font-head font-normal" style={noteStyle(match.teamA.color)}>{teamHead(match.teamA)}</th>
              <th className="w-[13.5rem] px-2 py-2.5 text-center font-head font-normal">{points ? 'Points' : 'Accuracy'}</th>
              <th className="px-4 py-2.5 font-head font-normal" style={noteStyle(match.teamB.color)}>{teamHead(match.teamB)}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-edge">
            {match.plannedMaps.map((planned) => (
              <tr key={planned.poolMapId} className="align-top">
                <td className="px-4 py-3.5">
                  {mapName(planned, 52)}
                  {watch(planned)}
                </td>
                <td className="px-4 py-3.5">{players(planned, match.teamA)}</td>
                <td className="px-2 py-3.5">{outcome(planned)}</td>
                <td className="px-4 py-3.5">{players(planned, match.teamB)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </>
      )}
    </section>
  );
}
