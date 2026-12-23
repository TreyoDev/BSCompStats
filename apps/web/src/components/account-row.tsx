import type { ReactNode } from 'react';

/** One line of an account: what it is, how it stands, and a button. */
export function AccountRow({ name, children, action }: { name: string; children: ReactNode; action?: ReactNode }) {
  return (
    <li className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-1 py-2">
      <span className="w-24 font-medium">{name}</span>
      <span className="min-w-0 flex-1 text-muted">{children}</span>
      {action}
    </li>
  );
}

export const outLink = 'underline decoration-edge-strong underline-offset-4 hover:text-ink';
export const place = (n: number) => (n > 0 ? ` · #${n.toLocaleString('en-US')}` : '');
