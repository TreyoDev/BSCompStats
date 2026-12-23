import Link from 'next/link';
import { notFound } from 'next/navigation';
import { prisma } from '@bscs/db';
import { ConfirmButton } from '@/components/confirm-button';
import { LocalDate, LocalTime } from '@/components/local-time';
import { Badge, Button, Empty, PageHeader, Panel } from '@/components/ui';
import { deleteReplay, setModAllowed, setStoreReplays } from '@/server/replay-actions';
import { keptReplayLinks } from '@/server/replays';
import { currentUser } from '@/server/session';

export const dynamic = 'force-dynamic';

const PAGE = 50;
const size = (bytes: number) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`);

/** Which tournaments' replays the site keeps, what they take up, and every kept replay. */
export default async function AdminReplaysPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  // while a site admin views the site as someone else, this is as closed as it is to them
  if ((await currentUser())?.role !== 'ADMIN') notFound();
  const page = Math.max(1, Math.floor(Number((await searchParams).page)) || 1);

  const [tournaments, sums, total, replays] = await Promise.all([
    prisma.tournament.findMany({ orderBy: { createdAt: 'desc' }, select: { id: true, slug: true, name: true, storeReplays: true, modAllowed: true, owner: { select: { name: true } } } }),
    prisma.replayFile.groupBy({ by: ['tournamentId'], where: { deletedAt: null }, _count: true, _sum: { bytes: true } }),
    prisma.replayFile.count({ where: { deletedAt: null } }),
    prisma.replayFile.findMany({
      where: { deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: (page - 1) * PAGE,
      take: PAGE,
      include: { tournament: { select: { slug: true, isPublic: true } }, matchMap: { select: { matchId: true } } },
    }),
  ]);
  const used = new Map(sums.map((s) => [s.tournamentId, { count: s._count, bytes: s._sum.bytes ?? 0 }]));
  const all = sums.reduce((n, s) => n + (s._sum.bytes ?? 0), 0);

  return (
    <div className="space-y-6">
      <PageHeader
        crumbs={[{ label: 'Tournaments', href: '/' }]}
        title="Kept replays"
        meta={`${total} replays, ${size(all)}. They are kept until a site admin deletes them.`}
      />
      {!process.env.REPLAY_DIR?.trim() && (
        <p className="rounded-md bg-amber-500/12 px-3 py-2 text-sm text-amber-200">This site has no folder for replays (REPLAY_DIR), so none are kept yet.</p>
      )}

      <Panel title="Tournaments" subtitle="Only site admins can change this. Replays are kept in every new tournament, about 1 MB each; the mod is off. The mod: One Fifteen shows its matches in the players' games, and its organisers link games to players and run maps. TournamentAssistant's replays also need “Record replays in TA” on the tournament's TA page." flush>
        <ul className="divide-y divide-edge">
          {tournaments.map((t) => {
            const u = used.get(t.id);
            return (
              <li key={t.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm">
                <div className="min-w-0 flex-1">
                  <Link href={`/t/${t.slug}`} className="font-medium hover:underline">{t.name}</Link>{' '}
                  {t.storeReplays && <Badge tone="accent">Keeping replays</Badge>}{' '}
                  {t.modAllowed && <Badge tone="accent">Mod</Badge>}
                  <p className="text-xs text-muted">
                    {t.owner.name ?? 'Unnamed user'} · {u ? `${u.count} replays, ${size(u.bytes)}` : 'none kept'}
                  </p>
                </div>
                <form action={setStoreReplays}>
                  <input type="hidden" name="tournamentId" value={t.id} />
                  <input type="hidden" name="on" value={String(!t.storeReplays)} />
                  <Button type="submit" variant="ghost">{t.storeReplays ? 'Stop keeping' : 'Keep replays'}</Button>
                </form>
                <form action={setModAllowed}>
                  <input type="hidden" name="tournamentId" value={t.id} />
                  <input type="hidden" name="on" value={String(!t.modAllowed)} />
                  <Button type="submit" variant="ghost">{t.modAllowed ? 'Stop the mod' : 'Allow the mod'}</Button>
                </form>
              </li>
            );
          })}
        </ul>
      </Panel>

      <Panel title="Replays" flush>
        {replays.length === 0 ? (
          <div className="p-4"><Empty>None yet.</Empty></div>
        ) : (
          <ul className="divide-y divide-edge">
            {replays.map((r) => {
              const links = keptReplayLinks(r, { isPublic: r.tournament?.isPublic === true });
              return (
                <li key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-2 text-sm">
                  <div className="min-w-0 flex-1">
                    <span className="font-medium">{r.playerName}</span> · {r.mapName}
                    <p className="text-xs text-muted">
                      {r.matchMap && r.tournament ? (
                        <Link href={`/t/${r.tournament.slug}/match/${r.matchMap.matchId}`} className="hover:underline">{r.matchName}</Link>
                      ) : (
                        (r.matchName ?? 'Not of a match')
                      )}
                      {(r.attempt ?? 1) > 1 && ` (run ${r.attempt})`} · {r.tournamentName} · <LocalDate at={r.recordedAt.toISOString()} /> <LocalTime at={r.recordedAt.toISOString()} /> · {size(r.bytes)} ·{' '}
                      {r.source === 'BL' ? 'BeatLeader' : r.source === 'MOD' ? 'One Fifteen' : 'TA'}
                      {(r.endType === 'FAIL' || r.endType === 'QUIT') && ` · ${r.endType.toLowerCase()}`}
                    </p>
                  </div>
                  <span className="flex items-center gap-3 text-xs">
                    {links.watch && <a href={links.watch} target="_blank" rel="noreferrer noopener" className="text-accent hover:underline">Watch</a>}
                    <a href={links.download} download className="text-accent hover:underline">Download</a>
                    <form action={deleteReplay}>
                      <input type="hidden" name="replayId" value={r.id} />
                      <ConfirmButton question={`Delete ${r.playerName}'s replay of ${r.mapName} for good? It cannot be brought back.`} className="text-lose hover:underline">Delete</ConfirmButton>
                    </form>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
      {total > PAGE && (
        <p className="flex gap-3 text-xs text-muted">
          Page {page} of {Math.ceil(total / PAGE)}
          {page > 1 && <Link className="text-accent hover:underline" href={`/admin/replays?page=${page - 1}`}>Newer</Link>}
          {page * PAGE < total && <Link className="text-accent hover:underline" href={`/admin/replays?page=${page + 1}`}>Older</Link>}
        </p>
      )}
    </div>
  );
}
