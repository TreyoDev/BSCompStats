import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { can, toWatchEvents } from '@bscs/core/match';
import { MapCover, Empty, DifficultyChip, PageHeader, matchColors, noteStyle, teamInk } from '@/components/ui';
import { WatchRoom, type WatchTeam } from '@/components/watch-room';
import { loadMatch } from '@/server/matches';
import { getActorOrAnonymous } from '@/server/session';
import { runOf, viewerFrame, watchable } from '@/server/watch';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ slug: string; matchId: string }>; searchParams: Promise<{ map?: string; run?: string; t?: string }> };

/** For whoever may open the match, signed in or not; an unlisted one opens for anyone with its address. */
async function open(params: Props['params']) {
  const { slug, matchId } = await params;
  const match = await loadMatch(matchId);
  if (!match || match.tournament.slug !== slug) return null;
  const actor = await getActorOrAnonymous(match.tournament.id);
  return can(actor, 'VIEW', { isPublic: match.tournament.isPublic }) ? match : null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const match = await open(params);
  return match ? { title: `Replays: ${match.name}`, ...(match.unlisted ? { robots: { index: false } } : {}) } : {};
}

export default async function WatchPage({ params, searchParams }: Props) {
  const match = await open(params);
  if (!match) notFound();
  const query = await searchParams;
  const [teamA, teamB] = matchColors(match.teamA, match.teamB);
  const at = `/t/${match.tournament.slug}/match/${match.id}`;
  const maps = match.plannedMaps.filter(watchable);
  const shown = maps.find((m) => String(m.order) === query.map) ?? maps[0];

  const header = <PageHeader crumbs={[{ label: match.tournament.name, href: `/t/${match.tournament.slug}` }, { label: 'Match', href: at }]} title={match.name} />;
  if (!shown) return <div className="space-y-6">{header}<Empty>No replays of this match yet. They show up here once a map has been played.</Empty></div>;

  // the runs that count, or one go of a map that was played again
  const goes = [...new Set(Object.values(shown.goes).flatMap((g) => g.filter((x) => x.runs.some((r) => r.replayUrl)).map((x) => x.attempt)))].sort((a, b) => a - b);
  const go = goes.length > 1 ? goes.find((g) => String(g) === query.run) : undefined;
  let frame = 0;
  const teams = await Promise.all([teamA, teamB].map(async (team): Promise<WatchTeam> => {
    const scores = go ? (shown.goes[team.id]?.find((g) => g.attempt === go)?.runs ?? []) : (shown.scores[team.id] ?? []);
    return {
      id: team.id, name: team.name, color: team.color, ink: teamInk(team.color, team.colorSecondary),
      players: await Promise.all(scores.map(async (score) => {
        const player = team.players.find((p) => p.id === score.playerId);
        const viewer = viewerFrame(score, player?.sabers ?? null, frame++, shown.map.hash);
        const run = await runOf(score);
        return {
          key: `${team.id}:${score.playerId}`, name: player?.name ?? score.playerName, avatar: player?.avatar ?? null, viewer,
          final: { score: score.score, accuracy: score.accuracy, failed: score.failed, misses: score.misses },
          run: run && run.events.length > 0
            ? { failedAt: score.failed ? run.failTime : null, events: toWatchEvents(run.events), misses: run.misses, badCuts: run.badCuts, bombs: run.bombs, walls: run.walls, maxCombo: run.maxCombo, left: run.left, right: run.right }
            : null,
        };
      })),
    };
  }));

  const next = maps[maps.indexOf(shown) + 1] ?? null;
  /** In the order, and at the addresses, they have once that map is chosen. */
  const viewersOf = (map: typeof shown) => {
    let n = 0;
    return [teamA, teamB].flatMap((team) => (map.scores[team.id] ?? []).map((score) => viewerFrame(score, team.players.find((p) => p.id === score.playerId)?.sabers ?? null, n++, map.map.hash)));
  };
  const link = (map: number, run?: number) => `${at}/watch?map=${map}${run ? `&run=${run}` : ''}`;
  const pill = (on: boolean) => `inline-flex h-9 items-center rounded-lg px-3 text-sm ${on ? 'bg-raised text-ink' : 'text-muted hover:bg-raised hover:text-ink'}`;
  return (
    <div data-wide className="space-y-5">
      {header}
      <nav aria-label="Maps" className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
        {maps.map((m) => {
          const winner = [teamA, teamB].find((t) => t.id === m.result.winnerId);
          return (
            <Link
              key={m.order}
              href={link(m.order)}
              prefetch
              aria-current={m === shown ? 'page' : undefined}
              className={`flex w-52 shrink-0 items-center gap-2.5 rounded-lg p-1.5 text-sm ${m === shown ? 'bg-raised' : 'bg-panel text-muted hover:bg-raised hover:text-ink'}`}
            >
              <MapCover src={m.map.coverImage} size={40} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{m.map.name}</span>
                <span className="flex items-center gap-1.5 text-xs text-muted">
                  {winner ? <><span className="h-2 w-2 shrink-0 rounded-sm" style={noteStyle(winner.color)} /> <span className="truncate">{winner.name}</span></> : 'Level'}
                </span>
              </span>
            </Link>
          );
        })}
      </nav>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="font-head text-xl">{shown.map.name}</h2>
        <DifficultyChip value={shown.map.difficultyValue} label={shown.map.difficultyLabel} />
        {goes.length > 1 && (
          <nav aria-label="Runs" className="ml-auto flex gap-1">
            <Link href={link(shown.order)} className={pill(!go)}>What counted</Link>
            {goes.map((g) => <Link key={g} href={link(shown.order, g)} className={pill(g === go)}>Run {g}</Link>)}
          </nav>
        )}
      </div>
      <WatchRoom shown={`${shown.order}:${go ?? 0}`} mapHash={shown.map.hash} next={next && { mapHash: next.map.hash, viewers: viewersOf(next) }} teams={teams as [WatchTeam, WatchTeam]} scoring={match.scoring} perfectAcc={shown.map.perfectAcc} duration={shown.map.duration} from={Math.max(0, Number(query.t) || 0)} share={link(shown.order, go)} />
    </div>
  );
}
