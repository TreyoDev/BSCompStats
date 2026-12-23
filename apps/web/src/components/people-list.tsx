'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Avatar, Badge, Empty, inputClass } from './ui';

export interface Person {
  id: string;
  name: string;
  avatar: string | null;
  /** The newest team, and how many more. */
  teams: string;
  signedIn: boolean;
  admin: boolean;
  hasPlayer: boolean;
  scoreSaber: boolean;
  /** Everything a search looks in, in lower case. */
  find: string;
}

const KINDS: Array<{ label: string; is: (p: Person) => boolean }> = [
  { label: 'Everyone', is: () => true },
  { label: 'Signed in', is: (p) => p.signedIn },
  { label: 'Never signed in', is: (p) => !p.signedIn },
  { label: 'No ScoreSaber', is: (p) => !p.scoreSaber },
];

/** Everyone the site knows, narrowed down while typing. Each opens their own page. */
export function PeopleList({ people }: { people: Person[] }) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState(0);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = people.filter((p) => words.every((w) => p.find.includes(w)));
  const shown = found.filter(KINDS[kind]!.is);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name, team or ID" aria-label="Search people" className={`${inputClass} w-full sm:w-72`} />
        <div role="group" aria-label="Show" className="flex flex-wrap gap-1 text-sm">
          {KINDS.map((k, i) => (
            <button
              key={k.label}
              type="button"
              aria-pressed={i === kind}
              onClick={() => setKind(i)}
              className={`h-9 rounded-lg px-3 ${i === kind ? 'bg-raised text-ink' : 'text-muted hover:bg-raised hover:text-ink'}`}
            >
              {k.label} <span className="text-faint">{found.filter(k.is).length}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="overflow-hidden rounded-xl bg-panel">
        {shown.length === 0 ? (
          <Empty>Nobody here.</Empty>
        ) : (
          <ul className="divide-y divide-edge">
            {shown.map((p) => (
              <li key={p.id}>
                <Link href={`/admin/users/${p.id}`} className="flex min-h-14 items-center gap-3 px-4 py-2 hover:bg-raised">
                  <Avatar src={p.avatar} name={p.name} size={34} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{p.name}</span>
                    <span className="block truncate text-xs text-muted">{p.teams || 'No team'}</span>
                  </span>
                  <span className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                    {p.admin && <Badge tone="accent">Site admin</Badge>}
                    {!p.signedIn && <Badge>Never signed in</Badge>}
                    {!p.hasPlayer && <Badge tone="warn">No player</Badge>}
                    {p.hasPlayer && !p.scoreSaber && <span className="hidden sm:flex"><Badge>No ScoreSaber</Badge></span>}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
