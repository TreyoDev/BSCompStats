'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

export interface TournamentNavItem {
  href: string;
  label: string;
  /** Matches any path beneath it, not only the path itself. */
  deep?: boolean;
}

/**
 * The sections of one tournament, under the site header. On a phone they wrap into
 * rows of four, so every section is on screen: nothing hides off the side.
 *
 * "Scores" opens the first map pool's board, and every pool is one tap away above
 * whichever board is open.
 */
export function TournamentNav({
  before,
  pools,
  after,
}: {
  before: TournamentNavItem[];
  pools: TournamentNavItem[];
  after: TournamentNavItem[];
}) {
  const pathname = usePathname();
  const onPool = pools.some((pool) => pathname === pool.href);

  const section = (item: TournamentNavItem, active: boolean) => (
    <Link
      key={item.label}
      href={item.href}
      aria-current={active ? 'page' : undefined}
      className={`inline-flex h-11 min-w-0 items-center justify-center rounded-lg px-1 text-center text-[13px] font-bold leading-tight sm:h-10 sm:px-4 sm:text-sm ${
        active ? 'bg-ink text-surface' : 'text-muted hover:bg-raised hover:text-ink'
      }`}
    >
      {item.label}
    </Link>
  );
  const isActive = (item: TournamentNavItem) => (item.deep ? pathname.startsWith(item.href) : pathname === item.href);

  return (
    <div className="mb-5 space-y-3 sm:mb-7">
      <nav aria-label="Tournament sections" className="grid grid-cols-4 gap-1 sm:flex sm:flex-wrap">
        {before.map((item) => section(item, isActive(item)))}
        {pools.length > 0 && section({ href: pools[0]!.href, label: 'Scores' }, onPool)}
        {after.map((item) => section(item, isActive(item)))}
      </nav>

      {onPool && pools.length > 1 && (
        <nav aria-label="Map pools" className="flex flex-wrap items-center gap-2 text-sm">
          <span className="w-full text-xs text-muted sm:mr-1 sm:w-auto">Map pool</span>
          {pools.map((pool) => {
            const active = pathname === pool.href;
            return (
              <Link
                key={pool.href}
                href={pool.href}
                aria-current={active ? 'page' : undefined}
                className={`inline-flex min-h-11 items-center rounded-lg border px-3 py-1 font-medium sm:min-h-9 ${
                  active ? 'border-note-blue bg-note-blue text-white' : 'border-edge-strong text-ink hover:bg-raised'
                }`}
              >
                {pool.label}
              </Link>
            );
          })}
        </nav>
      )}
    </div>
  );
}
