import Link from 'next/link';
import { currentUser, realUser } from '@/server/session';
import { OriginalSiteLink } from './original-site-link';

/** What is not about one tournament, on every page. On a phone this is where the header's extra links live. */
export async function SiteFooter() {
  const user = await currentUser();
  const isAdmin = (await realUser())?.role === 'ADMIN';
  const original = process.env.LEGACY_URL?.trim().replace(/\/+$/, '');
  const link = 'inline-flex min-h-11 items-center text-muted underline decoration-edge-strong underline-offset-4 hover:text-ink sm:min-h-0';
  return (
    <footer className="mx-auto flex w-full max-w-7xl flex-wrap items-center gap-x-6 gap-y-1 px-3 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-6 text-sm sm:px-4 [body:has([data-wide])_&]:max-w-[100rem]">
      <Link href="/" className={link}>Tournaments</Link>
      {user && <Link href="/account/api-keys" className={link}>API keys</Link>}
      {isAdmin && <Link href="/admin/users" className={link}>Users</Link>}
      {user?.role === 'ADMIN' && <Link href="/admin/replays" className={link}>Replays</Link>}
      {user?.role === 'ADMIN' && <Link href="/admin/logs" className={link}>Logs</Link>}
      {original && <OriginalSiteLink base={original} />}
    </footer>
  );
}
