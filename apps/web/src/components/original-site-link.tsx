'use client';

import { usePathname } from 'next/navigation';

/** The same page on the original site (LEGACY_URL), for anyone who prefers it. */
export function OriginalSiteLink({ base }: { base: string }) {
  const pathname = usePathname();
  return (
    <a
      href={`${base}${pathname}`}
      className="ml-auto inline-flex h-11 items-center rounded-lg border border-edge-strong px-4 font-medium text-ink hover:bg-raised sm:h-9"
    >
      Use the original site
    </a>
  );
}
