'use client';

import { useSyncExternalStore } from 'react';

/**
 * Times in the viewer's own clock and time zone. The server cannot write them: it has its own zone, and React keeps
 * the server's text when the page comes alive, even where the browser would have written something else. So they are
 * empty until the page runs in the browser.
 */
const never = () => () => {};
const useInBrowser = () => useSyncExternalStore(never, () => true, () => false);

function Local({ at, text, title }: { at: string; text: (d: Date) => string; title?: (d: Date) => string }) {
  const here = useInBrowser();
  const d = new Date(at);
  return (
    <time dateTime={at} title={here && title ? title(d) : undefined}>
      {here ? text(d) : ''}
    </time>
  );
}

/** A time of day, e.g. "05:30 PM". */
export function LocalTime({ at }: { at: string }) {
  return <Local at={at} text={(d) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} />;
}

/** A day and time, e.g. "Sat 5:30 PM"; with its date and time zone when pointed at. */
export function LocalWhen({ at }: { at: string }) {
  return (
    <Local
      at={at}
      text={(d) => d.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}
      title={(d) => d.toLocaleString([], { dateStyle: 'full', timeStyle: 'long' })}
    />
  );
}

/** A day, e.g. "Oct 1, 2026". */
export function LocalDate({ at }: { at: string }) {
  return <Local at={at} text={(d) => d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' })} />;
}
