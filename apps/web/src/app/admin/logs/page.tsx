import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { prisma } from '@bscs/db';
import { LOG_DAYS } from '@bscs/mod';
import { LocalDate, LocalTime } from '@/components/local-time';
import { Empty, PageHeader, Panel } from '@/components/ui';
import { currentUser } from '@/server/session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Logs' };

/** What players sent with "Send log" in the mod, newest first. */
export default async function AdminLogsPage() {
  if ((await currentUser())?.role !== 'ADMIN') notFound();
  const logs = await prisma.modLog.findMany({
    orderBy: { createdAt: 'desc' },
    take: 200,
    select: { id: true, code: true, createdAt: true, game: true, size: true, player: { select: { name: true } } },
  });
  return (
    <div className="space-y-6">
      <PageHeader crumbs={[{ label: 'Tournaments', href: '/' }]} title="Logs" meta={`Sent by players from the One Fifteen mod: Site, then Send log. Deleted after ${LOG_DAYS} days.`} />
      <Panel title="Newest first" flush>
        {logs.length === 0 ? (
          <div className="p-4"><Empty>None yet.</Empty></div>
        ) : (
          <ul className="divide-y divide-edge">
            {logs.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-sm">
                <span className="tabular w-20 font-medium">{l.code}</span>
                <div className="min-w-0 flex-1">
                  <span className="font-medium">{l.player?.name ?? 'Not linked'}</span>
                  <p className="text-xs text-muted">
                    <LocalDate at={l.createdAt.toISOString()} /> <LocalTime at={l.createdAt.toISOString()} /> · {l.game} · {Math.max(1, Math.round(l.size / 1024))} KB
                  </p>
                </div>
                <Link href={`/api/logs/${l.id}`} prefetch={false} target="_blank" className="text-xs text-accent hover:underline">Open</Link>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
