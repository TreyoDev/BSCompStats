'use client';

import { useState } from 'react';
import { Avatar, MapCover, heat, pct, num, teamInk, teamWash } from './ui';
import type { PoolBoard, BoardCell, BoardMap } from '@/server/board';
import { OwnLogo } from './team-logo';
import { ReplayLink, ReplayModal } from './replay-modal';
import { PlayerLink } from './player-card';
import { rankTiers } from '@bscs/core/stats';

/**
 * The pool board.
 *
 * Laid out the way the spreadsheet was, because that layout is genuinely good
 * for the job: team blocks down the side, maps across the top, a score and the
 * accuracy underneath it in each cell. What is new is everything a sheet could
 * not do - shading computed from the live field rather than typed in, the
 * runs behind a map nobody has cleared. Every score counts as it was set,
 * however low. A map a player
 * has not played is left empty: nothing here is estimated.
 */

export function PoolBoardTable({
  maps,
  teams,
}: {
  maps: PoolBoard['maps'];
  teams: PoolBoard['teams'];
}) {
  const board = { maps, teams };
  const keyOf = (teamId: string | null) => teamId ?? 'unassigned';
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  // "rank": every player in one list. "teams": in their teams. Both best first, by average or by the map tapped.
  const [view, setView] = useState<'teams' | 'rank'>('rank');
  // A map to sort by instead of the average, in either view. Tapping it again goes back.
  const [sortMap, setSortMap] = useState<string | null>(null);
  const sorted = sortMap == null ? null : (board.maps.find((m) => m.leaderboardId === sortMap) ?? null);
  const sortBy = (id: string) => setSortMap((current) => (current === id ? null : id));
  const toggle = (key: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  // Shade each column by how many of the field's scores a run beats: comparing a 98% on
  // an easy map with a 91% on a hard one is exactly the mistake the shading should prevent.
  const fields = new Map(
    board.maps.map((map) => [
      map.leaderboardId,
      board.teams
        .flatMap((t) => t.rows)
        .map((r) => r.cells.find((c) => c.leaderboardId === map.leaderboardId)?.acc)
        .filter((a): a is number => a != null),
    ]),
  );
  const strength = (id: string, acc: number) => {
    const field = fields.get(id) ?? [];
    return field.length > 1 ? field.filter((a) => a < acc).length / (field.length - 1) : 0.5;
  };

  const allRows = board.teams.flatMap((t) => t.rows);
  const playerRow = (row: PoolBoard['teams'][number]['rows'][number], color: string, showTeam = false) => (
                <tr key={row.playerId} className="group">
                  <th
                    scope="row"
                    // Narrow on a phone, with a hairline so scores sliding under it read as "more that way".
                    className="sticky left-0 z-10 max-w-28 border-r border-edge/70 bg-panel px-2 py-0 text-left font-medium group-hover:bg-raised sm:max-w-none sm:border-r-0 sm:px-4"
                  >
                    <PlayerLink
                      playerId={row.playerId}
                      name={row.playerName}
                      className="flex w-full items-center gap-1.5 hover:underline sm:gap-2.5"
                    >
                      <span className="hidden sm:inline-flex">
                        <Avatar src={row.avatar} name={row.playerName} size={24} ring={color} />
                      </span>
                      <span className="min-w-0">
                        <span
                          className={`block truncate leading-tight ${row.available ? '' : 'text-muted line-through decoration-faint'}`}
                          title={row.available ? undefined : 'Not available - left out of lineups'}
                        >
                          {row.playerName}
                        </span>
                        {showTeam && row.teamName && (
                          <span className="block truncate text-[11px] font-normal leading-tight text-faint [&>img]:mr-1 [&>img]:inline [&>svg]:mr-1 [&>svg]:inline">
                            <OwnLogo logo={row.teamLogo} size={13} />
                            {row.teamName}
                          </span>
                        )}
                      </span>
                    </PlayerLink>
                  </th>

                  {row.cells.map((cell) => (
                    <Cell
                      key={cell.leaderboardId}
                      cell={cell}
                      strength={cell.acc != null ? strength(cell.leaderboardId, cell.acc) : 0}
                      replayTitle={`${row.playerName} · ${board.maps.find((m) => m.leaderboardId === cell.leaderboardId)?.name ?? ''}`}
                    />
                  ))}

                  <td className="px-3 text-right font-head text-[15px]" title={`${row.played} of ${board.maps.length} maps played`}>
                    {row.meanAcc != null ? pct(row.meanAcc) : <span className="text-faint">—</span>}
                  </td>
                </tr>
  );

  const onMap = (row: (typeof allRows)[number]) => row.cells.find((c) => c.leaderboardId === sortMap)?.acc ?? -1;
  const tiers = sorted
    ? [{ played: -1, label: '', rows: [...allRows].sort((a, b) => onMap(b) - onMap(a)).map((row) => ({ row })) }]
    : rankTiers(allRows, board.maps.length);
  // Teams best first, and the players in each: by average, or on the map tapped. No score goes last.
  const best = (a: number | null, b: number | null) => (b ?? -1) - (a ?? -1);
  const teamRank = (rows: typeof allRows) => (sortMap ? teamMean(rows, sortMap) : teamMean(rows));
  const ranked = board.teams
    .map((team) => ({
      ...team,
      rows: [...team.rows].sort((a, b) => (sortMap ? onMap(b) - onMap(a) : 0) || best(a.meanAcc, b.meanAcc)),
    }))
    .sort((a, b) => Number(a.teamId == null) - Number(b.teamId == null) || best(teamRank(a.rows), teamRank(b.rows)));
  // One list with nobody missing a map needs no heading over it.
  const tierHeads = !sorted && tiers.length > 1;
  const teamColor = new Map(board.teams.flatMap((t) => t.rows.map((r) => [r.playerId, t.color] as const)));

  return (
    <div>
      <ReplayModal />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 pt-3 text-sm sm:px-4">
        <div className="inline-flex overflow-hidden rounded-lg border border-edge-strong" role="group" aria-label="Rank players or teams">
          {(
            [
              ['rank', 'Players'],
              ['teams', 'Teams'],
            ] as const
          ).map(([value, label]) => {
            const active = view === value;
            return (
              <button
                key={value}
                type="button"
                aria-pressed={active}
                onClick={() => setView(value)}
                className={`h-9 px-3 font-bold ${active ? 'bg-ink text-surface' : 'text-muted hover:bg-raised hover:text-ink'}`}
              >
                {label}
              </button>
            );
          })}
        </div>
        {sorted ? (
          <button
            type="button"
            onClick={() => setSortMap(null)}
            className="inline-flex h-9 min-w-0 max-w-full items-center gap-2 rounded-lg bg-note-blue px-3 font-bold text-white"
          >
            <span className="truncate">Sorted by {sorted.name}</span>
            <span aria-hidden>✕</span>
            <span className="sr-only">Go back to the average</span>
          </button>
        ) : (
          <span className="text-xs text-muted">Best average first. Tap a map to rank by it.</span>
        )}
      </div>

      <PhoneBoard
        maps={board.maps}
        groups={
          view === 'teams'
            ? ranked.map((t) => ({ key: keyOf(t.teamId), label: t.teamName, color: t.color, rows: t.rows }))
            : tiers.map((t) => ({ key: String(t.played), label: tierHeads ? t.label : '', color: null, rows: t.rows.map((r) => r.row) }))
        }
        strength={strength}
        sortMap={sortMap}
        sortBy={sortBy}
      />

    <div className="hidden overflow-x-auto md:block">
      <table className="w-full table-fixed border-separate border-spacing-0 text-sm" style={{ minWidth: 300 + board.maps.length * 92 }}>
        <thead>
          <tr>
            <th className="sticky left-0 z-20 w-52 bg-panel px-4 pb-2 pt-3 text-left align-bottom text-xs font-medium text-muted">
              Player
            </th>
            {board.maps.map((map) => (
              <MapHeader key={map.leaderboardId} map={map} active={sortMap === map.leaderboardId} onSort={() => sortBy(map.leaderboardId)} />
            ))}
            <th className="w-24 px-3 pb-2 pt-3 text-right align-bottom text-xs font-medium text-muted">Average</th>
          </tr>
        </thead>

        {view === 'teams' && ranked.map((team) => {
          const ink = teamInk(team.color, team.rows[0]?.teamColorSecondary);
          const key = keyOf(team.teamId);
          const isCollapsed = collapsed.has(key);
          const average = teamMean(team.rows);
          return (
            <tbody key={team.teamId ?? 'unassigned'}>
              <tr>
                <th
                  scope="rowgroup"
                  className="sticky left-0 z-10 border-y border-edge p-0 text-left"
                  style={{ background: `linear-gradient(${teamWash(team.color, 0.6)}, ${teamWash(team.color, 0.6)}), var(--color-panel)` }}
                >
                  <button
                    type="button"
                    onClick={() => toggle(key)}
                    aria-expanded={!isCollapsed}
                    title={isCollapsed ? `Show ${team.teamName}'s players` : `Hide ${team.teamName}'s players`}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] font-bold leading-tight"
                    style={{ color: ink, borderLeft: `3px solid ${team.color}` }}
                  >
                    <span
                      aria-hidden
                      className={`inline-block text-[9px] transition-transform ${isCollapsed ? '' : 'rotate-90'}`}
                    >
                      ▶
                    </span>
                    <OwnLogo logo={team.rows[0]?.teamLogo} size={18} />
                    <span className="min-w-0">{team.teamName}</span>
                  </button>
                </th>
                {board.maps.map((map) => {
                  const mean = teamMean(team.rows, map.leaderboardId);
                  const active = sortMap === map.leaderboardId;
                  return (
                    <td
                      key={map.leaderboardId}
                      className={`border-y border-edge px-1 text-center text-[13px] font-bold ${active || !sorted ? '' : 'text-muted'}`}
                      style={{ background: teamWash(team.color, active ? 0.7 : 0.25) }}
                      title={`${team.teamName} on ${map.name}: the mean of its players' scores`}
                    >
                      {mean != null ? pct(mean) : <span className="text-faint">—</span>}
                    </td>
                  );
                })}
                <td
                  className="border-y border-edge px-3 text-right font-head text-[15px]"
                  style={{ color: ink, background: teamWash(team.color, 0.25) }}
                  title={`${team.teamName}'s average: the mean of its players' averages`}
                >
                  {average != null ? pct(average) : <span className="text-faint">—</span>}
                </td>
              </tr>

              {!isCollapsed && team.rows.map((row) => playerRow(row, team.color))}
            </tbody>
          );
        })}

        {view === 'rank' &&
          tiers.map((tier) => (
            <tbody key={tier.played}>
              {tierHeads && <tr>
                <td colSpan={board.maps.length + 2} className="border-y border-edge bg-raised/40 p-0">
                  <span className="sticky left-0 inline-flex items-center gap-2 px-4 py-1.5 text-xs font-bold text-muted">
                    {tier.label}
                    <span className="font-normal normal-case tracking-normal text-faint">
                      {tier.rows.length} {tier.rows.length === 1 ? 'player' : 'players'}
                    </span>
                  </span>
                </td>
              </tr>}
              {tier.rows.map(({ row }) => playerRow(row, teamColor.get(row.playerId) ?? '#888', true))}
            </tbody>
          ))}

        <tfoot>
          <tr>
            <th className="sticky left-0 z-10 border-t border-edge bg-panel px-2 py-2.5 text-left text-xs font-medium text-muted sm:px-4">
              Field average
            </th>
            {board.maps.map((map) => (
              <td
                key={map.leaderboardId}
                className="border-t border-edge px-1 py-2.5 text-center text-xs tabular text-muted"
              >
                {map.fieldMeanAcc != null ? pct(map.fieldMeanAcc, 1) : '—'}
              </td>
            ))}
            <td className="border-t border-edge" />
          </tr>
        </tfoot>
      </table>
    </div>
    </div>
  );
}

/** A map at the top of its column: tap it to sort by it, tap again to stop. */
function MapHeader({ map, active, onSort }: { map: BoardMap; active: boolean; onSort: () => void }) {
  return (
    <th className="px-[3px] pb-2 pt-3 align-bottom font-normal" aria-sort={active ? 'descending' : undefined}>
      <button
        type="button"
        onClick={onSort}
        aria-pressed={active}
        title={`${active ? 'Stop sorting by' : 'Sort by'} ${map.name} (${map.difficultyLabel}${map.mapper ? `, mapped by ${map.mapper}` : ''}, max ${num(map.maxScore)})`}
        className={`mx-auto flex w-full min-w-[4.5rem] flex-col items-center gap-1 rounded-lg px-1 py-1.5 text-center ${
          active ? 'bg-note-blue text-white' : 'text-ink hover:bg-raised'
        }`}
      >
        <span className="relative">
          <MapCover src={map.coverImage} size={40} rounded="rounded-md" />
          {map.isTiebreaker && (
            <span className="absolute -right-3 -top-1 rounded bg-warn px-1 text-[10px] font-bold leading-4 text-black" title="Always the tiebreaker">
              TB
            </span>
          )}
        </span>
        <span className="line-clamp-2 h-[1.9rem] overflow-hidden text-xs font-bold leading-tight">{map.name}</span>
      </button>
    </th>
  );
}

/** A team's average: the mean of its players' averages, or of their scores on one map. Players without one are left out. */
function teamMean(rows: PoolBoard['teams'][number]['rows'], map?: string): number | null {
  const played = rows
    .map((r) => (map ? r.cells.find((c) => c.leaderboardId === map)?.acc : r.meanAcc)).filter((a): a is number => a != null);
  return played.length ? played.reduce((a, b) => a + b, 0) / played.length : null;
}

/**
 * The same board on a phone: every player with all their maps in one row, no scrolling
 * sideways. Accuracy only, until the list is sorted by a map: then that map's raw score
 * is shown beside the name.
 */
function PhoneBoard({
  maps,
  groups,
  strength,
  sortMap,
  sortBy,
}: {
  maps: PoolBoard['maps'];
  groups: Array<{ key: string; label: string; color: string | null; rows: PoolBoard['teams'][number]['rows'] }>;
  strength: (id: string, acc: number) => number;
  sortMap: string | null;
  sortBy: (id: string) => void;
}) {
  const columns = { gridTemplateColumns: `repeat(${maps.length}, minmax(0, 1fr))` };
  return (
    <div className="md:hidden">
      {/* Stays under the site header while the list scrolls, so a column always has its map. */}
      <div className="sticky top-[3.7rem] z-10 mt-2 grid gap-0.5 border-b border-edge bg-panel px-3 py-2" style={columns}>
        {maps.map((map) => (
          <button
            key={map.leaderboardId}
            type="button"
            onClick={() => sortBy(map.leaderboardId)}
            aria-pressed={sortMap === map.leaderboardId}
            aria-label={`Sort by ${map.name}`}
            className={`flex justify-center rounded-md p-1 ${sortMap === map.leaderboardId ? 'bg-note-blue' : ''}`}
          >
            <MapCover src={map.coverImage} size={maps.length > 8 ? 24 : 34} rounded="rounded" />
          </button>
        ))}
      </div>
      {groups.map((group) => {
        const average = teamMean(group.rows, sortMap ?? undefined);
        return (
        <section key={group.key}>
          {group.label && (
            <h3 className="border-b border-edge bg-raised/50 px-3 py-1.5 text-sm font-bold" style={group.color ? { borderLeft: `4px solid ${group.color}` } : undefined}>
              <span className="flex items-center gap-2">
                <OwnLogo logo={group.color ? group.rows[0]?.teamLogo : null} size={20} />
                <span className="min-w-0 flex-1">{group.label}</span>
                {group.color && average != null && (
                  <span className="shrink-0 font-normal text-muted">
                    {sortMap ? 'Map average' : 'Team average'} <span className="ml-1 font-head text-ink">{pct(average)}</span>
                  </span>
                )}
              </span>
            </h3>
          )}
          <ul className="divide-y divide-edge">
            {group.rows.map((row) => {
              const picked = sortMap ? row.cells.find((c) => c.leaderboardId === sortMap) : null;
              return (
                <li key={row.playerId} className="px-3 py-2">
                  <div className="mb-1 flex items-center justify-between gap-3">
                    <PlayerLink playerId={row.playerId} name={row.playerName} className="flex min-w-0 flex-1 items-center gap-2 py-0.5 text-left">
                      <Avatar src={row.avatar} name={row.playerName} size={24} ring={row.teamColor ?? undefined} />
                      {!group.color && <OwnLogo logo={row.teamLogo} size={16} />}
                      <span className={`truncate font-bold ${row.available ? '' : 'text-muted line-through'}`}>{row.playerName}</span>
                      {!group.color && <span className="min-w-0 truncate text-xs text-faint">{row.teamName}</span>}
                    </PlayerLink>
                    <span className="shrink-0 text-right font-head text-sm">
                      {picked ? (picked.score != null ? num(picked.score) : '—') : row.meanAcc != null ? pct(row.meanAcc) : '—'}
                    </span>
                  </div>
                  <div className="grid gap-0.5" style={columns}>
                    {maps.map((map) => {
                      const cell = row.cells.find((c) => c.leaderboardId === map.leaderboardId);
                      if (cell?.acc == null) return <span key={map.leaderboardId} className="flex h-9 items-center justify-center rounded border border-dashed border-edge text-faint">—</span>;
                      const inner = (
                        <span className="flex h-9 flex-col items-center justify-center rounded text-[13px] font-bold leading-none" style={heat(strength(map.leaderboardId, cell.acc))}>
                          {(cell.acc * 100).toFixed(1)}
                          {(cell.isRun || cell.noFail || cell.fullCombo) && (
                            <span className="mt-0.5 text-[10px] font-medium">{cell.isRun ? '✗' : cell.noFail ? 'NF' : 'FC'}</span>
                          )}
                        </span>
                      );
                      return cell.replayUrl ? (
                        <ReplayLink key={map.leaderboardId} href={cell.replayUrl} title={`${row.playerName} · ${map.name}`} className="block">
                          {inner}
                        </ReplayLink>
                      ) : (
                        <span key={map.leaderboardId}>{inner}</span>
                      );
                    })}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
        );
      })}
    </div>
  );
}

function Cell({
  cell,
  strength,
  replayTitle,
}: {
  cell: BoardCell;
  /** 0..1: how much of the field this run beats on the map. */
  strength: number;
  /** Whose replay of what, for the window it plays in. */
  replayTitle?: string;
}) {
  // Tried, never cleared, and no run hit ten notes: no number of theirs to
  // show, so the cell stays empty and the tries are a mark in the corner.
  const triesOnly = cell.acc == null && cell.runs != null && cell.runs.fails + cell.runs.falseStarts > 0;
  const tries = triesOnly ? cell.runs!.fails + cell.runs!.falseStarts : 0;
  // On a pool that counts finished runs only, a run long enough to have been their number is left out as well.
  const unfinished = cell.acc == null && cell.runs?.bestTry ? cell.runs.bestTry : null;

  // Not played: empty. What someone might score is not something we know.
  if (cell.acc == null) {
    const triesNote = unfinished
      ? `Tried ${tries} ${tries === 1 ? 'time' : 'times'}, never finished: their longest run was at ${pct(unfinished.acc)} when it ended ${clock(unfinished.seconds)} in. This pool counts finished runs only, so it is not their number here.`
      : triesOnly
      ? ` They have tried it ${tries} ${tries === 1 ? 'time' : 'times'} without hitting ten notes: ${cell.runs!.fails} ${cell.runs!.fails === 1 ? 'fail' : 'fails'}, ${cell.runs!.falseStarts} ${cell.runs!.falseStarts === 1 ? 'false start' : 'false starts'}.`
      : '';
    return (
      <td className="p-[2px] text-center align-middle" title={triesOnly ? triesNote.trim() : 'Not played'}>
        <div className="relative flex h-8 items-center justify-center rounded border border-dashed border-edge">
          {triesOnly && (
            <span className="absolute left-1 top-0.5 text-[9px] font-bold text-red-300/90" aria-label={unfinished ? `${tries} tries, none finished` : `${tries} tries, none hit ten notes`}>
              ✗{tries}
            </span>
          )}
          <span className="text-faint">—</span>
        </div>
      </td>
    );
  }

  // Marks beside the number: two fit beside the number, and FC or NF takes one of the places
  const modifierRoom = cell.fullCombo || cell.noFail || cell.modifiers.length > 2 ? 1 : 2;

  const marks = [
    cell.isRun ? '✗' : null,
    cell.rank === 1 ? '★' : null,
    cell.fullCombo ? 'FC' : null,
    cell.noFail ? 'NF' : null,
    ...cell.modifiers.slice(0, modifierRoom).map((m) => m.mark),
    cell.modifiers.length > modifierRoom ? `+${cell.modifiers.length - modifierRoom}` : null,
    cell.platform === 'SS' ? 'SS' : null,
  ].filter(Boolean);

  // Accuracy and marks over the raw score. Everything else about the score is in the title.
  const inner = (
    <span className="flex h-8 flex-col items-center justify-center leading-none">
      <span className="flex items-baseline gap-1 whitespace-nowrap">
        <span className="text-[13px] font-bold">{pct(cell.acc)}</span>
        {marks.length > 0 && <span className="text-[10px] font-bold">{marks.join(' ')}</span>}
      </span>
      <span className="mt-[3px] text-[11px] font-medium">
        {cell.isRun && cell.runs?.bestTry ? `ended ${clock(cell.runs.bestTry.seconds)}` : num(cell.score ?? 0)}
      </span>
    </span>
  );

  return (
    <td
      className="p-[2px] text-center align-middle"
      title={
        [
          cell.isRun && cell.runs?.bestTry
            ? `Never cleared. Their longest run was at ${pct(cell.runs.bestTry.acc)} over ${cell.runs.bestTry.notesHit} notes when it ended ${clock(cell.runs.bestTry.seconds)} in (${Math.round(cell.runs.bestTry.progress * 100)}% of the song). Shown as their number here until they clear it.`
            : null,
          cell.rank ? `#${cell.rank} in this pool` : null,
          cell.platform === 'SS' ? 'Set on ScoreSaber - their best here across both platforms' : null,
          cell.replayOfAcc != null ? `The replay is their BeatLeader run (${pct(cell.replayOfAcc)}): ScoreSaber keeps none` : null,
          cell.noFail ? 'No Fail kicked in: they died partway and played the rest of the map on. The accuracy is without No Fail’s penalty.' : null,
          cell.modifiers.length ? `Played with ${cell.modifiers.map((m) => `${m.name} (${m.mark})`).join(', ')}` : null,
          cell.fullCombo ? 'Full combo' : cell.misses ? `${cell.misses} misses` : null,
          cell.runs && cell.runs.total > 0
            ? `${cell.runs.total} ${cell.runs.total === 1 ? 'run' : 'runs'} recorded: ${cell.runs.finished} cleared, ${cell.runs.fails} failed` +
              (cell.runs.falseStarts ? `, ${cell.runs.falseStarts} false starts` : '')
            : null,
        ]
          .filter(Boolean)
          .join(' · ') || undefined
      }
    >
      <div
        className={`rounded hover:outline hover:outline-2 hover:outline-accent ${cell.isRun ? 'outline outline-1 outline-dashed outline-faint' : ''}`}
        style={heat(strength)}
      >
        {cell.replayUrl ? (
          <ReplayLink href={cell.replayUrl} title={replayTitle} className="block">
            {inner}
          </ReplayLink>
        ) : (
          inner
        )}
      </div>
    </td>
  );
}

/** Seconds as m:ss. */
function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
