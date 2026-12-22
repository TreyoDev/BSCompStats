'use client';

import type { MatchScore } from '@/server/matches';
import { deleteReplay } from '@/server/replay-actions';
import { ConfirmButton } from './confirm-button';

/** Watch and download what a player played in this run. Nothing where there is no replay of exactly this run. */
export function RunReplay({ run, label = 'Watch', canDelete = false }: { run: MatchScore; label?: string; canDelete?: boolean }) {
  if (!run.replayUrl && !run.replay) return null;
  const link = 'text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent';
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-2 text-[11px]">
      {run.replayUrl && (
        <a href={run.replayUrl} target="_blank" rel="noreferrer noopener" className={link}>
          ▶ {label}
        </a>
      )}
      {run.replay && (
        <a href={run.replay.download} download className={link} title={`Download ${run.playerName}'s replay (.${run.replay.source === 'TA' ? 'tarf' : 'bsor'})`}>
          {run.replayUrl ? 'Download' : `Download ${label === 'Watch' ? 'replay' : label}`}
        </a>
      )}
      {run.replay && canDelete && (
        <form action={deleteReplay} className="inline">
          <input type="hidden" name="replayId" value={run.replay.id} />
          <ConfirmButton question={`Delete ${run.playerName}'s replay for good? It cannot be brought back.`} className="text-lose underline underline-offset-2" title="Site admins only">
            Delete
          </ConfirmButton>
        </form>
      )}
    </span>
  );
}
