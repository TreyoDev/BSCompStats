import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { prisma } from '@bscs/db';
import { can } from '@bscs/core/match';
import { LocalWhen } from '@/components/local-time';
import { Button, Empty, PageHeader, Panel } from '@/components/ui';
import { GetStarted } from '@/components/get-started';
import { rosterGames } from '@/server/mod';
import { setMatchDefaults } from '@/server/mod-actions';
import { getActorOrAnonymous } from '@/server/session';

export const dynamic = 'force-dynamic';

const title = 'Download the One Fifteen mod';
const description = 'For Beat Saber 1.40.8, on PC and Quest. Install it, then link your game with the code it shows.';
export const metadata: Metadata = { title: 'Mod', description, openGraph: { title, description } };

/**
 * Made to be sent to a player: the download, and the box for the game's code, for anyone and before anything else. Under that, for
 * organisers, whose game is ready and who picks and bans.
 */
export default async function ModPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ saved?: string; error?: string; done?: string }> }) {
  const { slug } = await params;
  const { saved, error, done } = await searchParams;
  const tournament = await prisma.tournament.findUnique({ where: { slug }, select: { id: true, name: true, isPublic: true, modAllowed: true, organisersPickDefault: true, autoStartDefault: true } });
  const actor = tournament && (await getActorOrAnonymous(tournament.id));
  const start = <GetStarted back={`/t/${slug}/mod`} error={error} done={done} />;
  // One they may not see, or none at all: the same page for both, with nothing in it of a tournament. The link in it works before they have an account.
  if (!tournament || !actor || !can(actor, 'VIEW', { isPublic: tournament.isPublic })) return <div className="space-y-6"><PageHeader title="Play with One Fifteen" meta="The mod your matches run in" />{start}</div>;
  if (!tournament.modAllowed) notFound();
  if (!can(actor, 'MANAGE_TOURNAMENT')) return <div className="space-y-6"><PageHeader crumbs={[{ label: tournament.name, href: `/t/${slug}` }]} title="Mod" meta="Your matches here run in One Fifteen" />{start}</div>;

  const { teams, newest } = await rosterGames(tournament.id);
  // someone on two teams is one player
  const players = [...new Map(teams.flatMap((t) => t.players).map((p) => [p.id, p])).values()];
  const count = (which: (p: (typeof players)[number]) => boolean) => players.filter(which).length;
  const [online, offline, none, older] = [count((p) => !!p.game?.online), count((p) => !!p.game && !p.game.online), count((p) => !p.game), count((p) => p.older)];
  const cell = 'px-3 py-2 sm:px-4';

  return (
    <div className="space-y-6">
      <PageHeader crumbs={[{ label: tournament.name, href: `/t/${slug}` }]} title="Mod" meta="Send players the link to this page: they see only the first part" />
      {start}

      <Panel
        title="Players"
        subtitle={[`${online} of ${players.length} online`, offline && `${offline} offline`, none && `${none} with no game linked`, older && `${older} on an older version`].filter(Boolean).join(' · ')}
        flush
      >
        {players.length === 0 ? (
          <Empty>No players on a team yet.</Empty>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-faint">
                <th className={`${cell} font-medium`}>Player</th>
                <th className={`${cell} font-medium`}>Game</th>
                <th className={`${cell} font-medium`}>Version</th>
                <th className={`${cell} font-medium`}>Last seen</th>
              </tr>
            </thead>
            {teams.filter((t) => t.players.length > 0).map((team) => (
              <tbody key={team.id} className="border-t border-edge">
                <tr>
                  <th scope="rowgroup" colSpan={4} className={`${cell} pb-1 text-left font-head text-base font-normal`}>{team.name}</th>
                </tr>
                {team.players.map(({ id, name, game, older: old }) => (
                  <tr key={id}>
                    <td className={cell}>
                      <a href={`/t/${slug}/teams?team=${team.id}#games`} className="font-medium underline decoration-faint underline-offset-2 hover:decoration-ink">{name}</a>
                    </td>
                    {game ? (
                      <>
                        <td className={cell}>
                          <span className={game.online ? 'text-win' : 'text-warn'}>{game.online ? 'Online' : 'Offline'}</span>
                          <span className="text-muted">, {game.platform === 'quest' ? 'Quest' : 'PC'}</span>
                        </td>
                        <td className={`${cell} tabular`}>
                          {game.modVersion}
                          {old && <span className="text-warn" title={`The newest here is ${newest}`}> (older)</span>}
                        </td>
                        <td className={`${cell} text-muted`}>{game.online ? 'Now' : game.lastSeenAt ? <LocalWhen at={game.lastSeenAt.toISOString()} /> : 'Never'}</td>
                      </>
                    ) : (
                      <td className={`${cell} text-lose`} colSpan={3}>No game linked</td>
                    )}
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        )}
      </Panel>

      <Panel title="New matches" subtitle="Whoever sets one up can choose otherwise for it" actions={saved === 'matches' ? <span role="status" className="text-xs font-medium text-win">✓ Saved</span> : undefined}>
        <form action={setMatchDefaults} className="space-y-3 text-sm" key={`${tournament.organisersPickDefault} ${tournament.autoStartDefault}`}>
          <input type="hidden" name="tournamentId" value={tournament.id} />
          <label className="flex items-start gap-2">
            <input type="checkbox" name="organisersPickDefault" defaultChecked={tournament.organisersPickDefault} className="mt-1" />
            <span>
              Only organisers pick and ban
              <span className="block text-xs text-faint">
                Captains still set their own lineups.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2">
            <input type="checkbox" name="autoStartDefault" defaultChecked={tournament.autoStartDefault} className="mt-1" />
            <span>
              Start when everyone is ready
              <span className="block text-xs text-faint">
                A loaded map starts by itself once every player has pressed Ready in the game. Can also be switched on a match&apos;s page.
              </span>
            </span>
          </label>
          <Button type="submit">Save</Button>
        </form>
      </Panel>
    </div>
  );
}
