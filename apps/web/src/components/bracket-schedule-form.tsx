'use client';

import { useEffect, useState } from 'react';
import { Button, inputClass } from '@/components/ui';

interface Row {
  key: string;
  name: string;
  teams: string;
  /** ISO, or null while it has no time. */
  at: string | null;
  done: boolean;
}

/** An instant as a datetime-local field wants it, in this browser's time zone. */
const toField = (at: string | null) => {
  if (!at) return '';
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
};
const fromField = (v: string) => (v ? new Date(v).toISOString() : null);

const SHIFTS = [
  [-60, '1 h earlier'],
  [-30, '30 min earlier'],
  [30, '30 min later'],
  [60, '1 h later'],
] as const;

/**
 * When each match of a bracket is played. Typed and shown in the organiser's own time zone, and sent as an
 * instant, so everyone else sees it in theirs. Only the times that changed are sent.
 */
export function BracketScheduleForm({
  bracketId,
  rows,
  action,
}: {
  bracketId: string;
  rows: Row[];
  action: (formData: FormData) => Promise<void>;
}) {
  const [times, setTimes] = useState<Record<string, string | null>>(() => Object.fromEntries(rows.map((r) => [r.key, r.at])));
  // Drawn only in the browser: the server does not know the organiser's time zone.
  const [zone, setZone] = useState<string | null>(null);
  useEffect(() => setZone(Intl.DateTimeFormat().resolvedOptions().timeZone), []);
  if (!zone) return null;

  const changed = rows.filter((r) => (times[r.key] ?? null) !== r.at);
  const shift = (minutes: number) =>
    setTimes((now) =>
      Object.fromEntries(
        rows.map((r) => {
          const at = now[r.key] ?? null;
          return [r.key, at && !r.done ? new Date(Date.parse(at) + minutes * 60_000).toISOString() : at];
        }),
      ),
    );

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="bracketId" value={bracketId} />
      {changed.map((r) => (
        <input key={r.key} type="hidden" name={`time:${r.key}`} value={times[r.key] ?? ''} />
      ))}
      <p className="text-xs text-faint">
        Type times in your own time zone ({zone.replace(/_/g, ' ')}). Everyone else sees them in theirs. Leave a match empty until its time is
        claimed.
      </p>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
        Move every match not played yet:
        {SHIFTS.map(([minutes, label]) => (
          <Button key={minutes} type="button" variant="ghost" className="h-8" onClick={() => shift(minutes)}>
            {label}
          </Button>
        ))}
      </div>
      <div className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        {rows.map((r) => (
          <label key={r.key} className="flex items-center justify-between gap-3 text-xs text-muted">
            <span className="min-w-0">
              <span className="block text-ink">{r.name}</span>
              <span className="block truncate text-faint">{r.teams}</span>
            </span>
            <input
              type="datetime-local"
              value={toField(times[r.key] ?? null)}
              onChange={(e) => setTimes((now) => ({ ...now, [r.key]: fromField(e.target.value) }))}
              // its own width: the shared input style fills the row and would cover the name
              style={{ width: '13.5rem' }}
              className={`${inputClass} h-8 shrink-0 px-2 text-xs`}
            />
          </label>
        ))}
      </div>
      <Button type="submit" disabled={changed.length === 0}>
        {changed.length ? `Save ${changed.length} ${changed.length === 1 ? 'time' : 'times'}` : 'Nothing changed'}
      </Button>
    </form>
  );
}
