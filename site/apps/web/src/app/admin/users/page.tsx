import Link from 'next/link';
import { notFound } from 'next/navigation';
import { MergeButton } from '@/components/merge-button';
import { PeopleList } from '@/components/people-list';
import { Avatar, FormError, PageHeader, Panel } from '@/components/ui';
import { everyone, lookAlikes, type Someone } from '@/server/people';
import { realUser } from '@/server/session';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Users' };

const Who = ({ of: { shown } }: { of: Someone }) => (
  <Link href={`/admin/users/${shown.id}`} className="inline-flex min-w-0 items-center gap-2 font-medium hover:underline">
    <Avatar src={shown.avatar} name={shown.name} size={24} /> <span className="truncate">{shown.name}</span>
  </Link>
);

/** Everyone who has signed in, and every player who never has. */
export default async function AdminUsersPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  // The real user, not the viewed-as one: this page is how view-as is started.
  if ((await realUser())?.role !== 'ADMIN') notFound();
  const people = await everyone();
  const twice = lookAlikes(people);

  return (
    <div className="space-y-6">
      <PageHeader crumbs={[{ label: 'Tournaments', href: '/' }]} title="Users" meta="Open someone to see their account and fill things in for them" />
      <FormError message={(await searchParams).error} />
      {twice.length > 0 && (
        <Panel title="Probably the same person" subtitle="Listed twice. Merging puts their teams, matches, scores and sign-ins together">
          <ul className="-my-2 divide-y divide-edge text-sm">
            {twice.map(({ keep, gone, why }) => (
              <li key={keep.shown.id + gone.shown.id} className="flex min-h-14 items-center gap-4 py-2">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
                  <Who of={keep} /> <span className="text-faint">and</span> <Who of={gone} />
                  <span className="basis-full text-xs text-muted sm:ml-auto sm:basis-auto">{why}</span>
                </div>
                <MergeButton keep={keep.shown} gone={gone.shown} />
              </li>
            ))}
          </ul>
        </Panel>
      )}
      <PeopleList people={people.map((p) => p.shown)} />
    </div>
  );
}
