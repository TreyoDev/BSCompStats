import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { prisma, type Prisma } from '@bscs/db';
import { LOG_DAYS } from '@bscs/mod';
import { LocalDate, LocalTime } from '@/components/local-time';
import { Badge, Button, Empty, inputClass, PageHeader, Panel } from '@/components/ui';
import { currentUser } from '@/server/session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Logs' };

const PAGE = 50;
const SORTS = {
  newest: ['Newest', [{ startedAt: 'desc' }]],
  player: ['Player', [{ player: { name: 'asc' } }, { startedAt: 'desc' }]],
  errors: ['Most errors', [{ errors: 'desc' }, { warnings: 'desc' }, { startedAt: 'desc' }]],
  songs: ['Most songs', [{ songs: 'desc' }, { startedAt: 'desc' }]],
} satisfies Record<string, [string, Prisma.ModLogOrderByWithRelationInput[]]>;
type Asked = { sort?: string; q?: string; on?: string; match?: string; crash?: string; page?: string };

const minutes = (from: Date, to: Date) => {
  const m = Math.max(0, Math.round((to.getTime() - from.getTime()) / 60_000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The logs of players who let the One Fifteen mod send them: one for each start of their game. */
export default async function AdminLogsPage({ searchParams }: { searchParams: Promise<Asked> }) {
  if ((await currentUser())?.role !== 'ADMIN') notFound();
  const raw = await searchParams;
  // (a name given twice comes as a list)
  const text = (v: unknown, most = 64) => (typeof v === 'string' ? v.replace(/[\0-\x1f]/g, '').trim().slice(0, most) : '');
  const sort = (Object.hasOwn(SORTS, text(raw.sort)) ? text(raw.sort) : 'newest') as keyof typeof SORTS;
  const [q, on, match, crash] = [text(raw.q), text(raw.on), text(raw.match), text(raw.crash)];
  const page = Math.min(1000, Math.max(1, Math.floor(Number(text(raw.page))) || 1));

  const where: Prisma.ModLogWhereInput = {
    ...(q ? { player: { name: { contains: q, mode: 'insensitive' } } } : {}),
    ...(on === 'pc' || on === 'quest' ? { game: { startsWith: `${on} ` } } : {}),
    ...(match ? { matchIds: { has: match } } : {}),
    ...(crash ? { afterCrash: true } : {}),
  };
  const [total, logs] = await Promise.all([
    prisma.modLog.count({ where }),
    prisma.modLog.findMany({
      where,
      orderBy: [...SORTS[sort][1], { id: 'asc' }],
      skip: (page - 1) * PAGE,
      take: PAGE,
      omit: { text: true, sender: true },
      include: { player: { select: { name: true } } },
    }),
  ]);
  const matches = new Map(
    (await prisma.match.findMany({ where: { id: { in: [...new Set([...logs.flatMap((l) => l.matchIds), ...(match ? [match] : [])])] } }, select: { id: true, name: true, teamA: { select: { name: true } }, teamB: { select: { name: true } } } }))
      .map((m) => [m.id, m.name || [m.teamA?.name, m.teamB?.name].filter(Boolean).join(' vs ') || 'A match']),
  );
  const to = (change: Partial<Asked>) => {
    const p = Object.entries({ sort: sort === 'newest' ? '' : sort, q, on, match, crash, ...change }).filter(([, v]) => v) as [string, string][];
    return `/admin/logs${p.length ? `?${new URLSearchParams(p)}` : ''}`;
  };
  const tab = (now: boolean) => `rounded-md px-2.5 py-1 ${now ? 'bg-raised font-medium text-ink' : 'text-muted hover:text-ink'}`;
  const filtered = q || on || match || crash;

  return (
    <div className="space-y-6">
      <PageHeader
        crumbs={[{ label: 'Tournaments', href: '/' }]}
        title="Logs"
        meta={`From players who let the One Fifteen mod send them, one for each time their game was started. Deleted after ${LOG_DAYS} days.`}
      />
      <Panel title={filtered ? `${many(total, 'log')} found` : many(total, 'log')} flush>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3 border-b border-edge px-4 py-3 text-sm">
          <form className="flex items-center gap-2">
            {Object.entries({ sort: sort === 'newest' ? '' : sort, on, match, crash }).map(([k, v]) => v && <input key={k} type="hidden" name={k} value={v} />)}
            <input name="q" defaultValue={q} placeholder="Player" aria-label="Player" className={`${inputClass} w-40`} />
            <Button type="submit" variant="ghost">Find</Button>
          </form>
          <nav aria-label="Sort" className="flex flex-wrap gap-1">
            {(Object.keys(SORTS) as (keyof typeof SORTS)[]).map((s) => <Link key={s} href={to({ sort: s === 'newest' ? '' : s })} aria-current={s === sort || undefined} className={tab(s === sort)}>{SORTS[s][0]}</Link>)}
          </nav>
          <nav aria-label="Show" className="flex flex-wrap gap-1">
            {[['', 'All'], ['pc', 'PC'], ['quest', 'Quest']].map(([v, name]) => <Link key={name} href={to({ on: v })} aria-current={v === on || undefined} className={tab(v === on)}>{name}</Link>)}
            <Link href={to({ crash: crash ? '' : '1' })} aria-current={Boolean(crash) || undefined} className={tab(Boolean(crash))}>After a crash</Link>
          </nav>
          {match && <Link href={to({ match: '' })} className="text-accent hover:underline">{matches.get(match) ?? 'One match'} only: show all</Link>}
        </div>
        {logs.length === 0 ? (
          <div className="p-4"><Empty>{filtered ? 'None like that.' : 'None yet.'}</Empty></div>
        ) : (
          <ul className="divide-y divide-edge">
            {logs.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-sm">
                <div className="min-w-0 flex-1 basis-64">
                  {l.player ? <Link href={to({ q: l.player.name })} className="font-medium hover:underline">{l.player.name}</Link> : <span className="font-medium text-muted">Not linked</span>}{' '}
                  {l.afterCrash && <Badge tone="lose">After a crash</Badge>}
                  <p className="text-xs text-muted">
                    <LocalDate at={l.startedAt.toISOString()} /> <LocalTime at={l.startedAt.toISOString()} />, {minutes(l.startedAt, l.lastLineAt)} · {l.game}
                    {l.matchIds.filter((id) => matches.has(id)).map((id) => <span key={id}> · <Link href={to({ match: id })} className="hover:underline">{matches.get(id)}</Link></span>)}
                  </p>
                </div>
                <span className="tabular text-xs text-muted">
                  {many(l.songs, 'song')} · {many(l.warnings, 'warning')} · <span className={l.errors ? 'text-ink' : ''}>{many(l.errors, 'error')}</span>
                </span>
                <Link href={`/api/logs/${l.id}`} prefetch={false} target="_blank" className="text-xs text-accent hover:underline">Open</Link>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {total > PAGE && (
        <p className="flex gap-3 text-xs text-muted">
          Page {page} of {Math.ceil(total / PAGE)}
          {page > 1 && <Link className="text-accent hover:underline" href={to({ page: String(page - 1) })}>Back</Link>}
          {page * PAGE < total && <Link className="text-accent hover:underline" href={to({ page: String(page + 1) })}>Next</Link>}
        </p>
      )}
    </div>
  );
}
