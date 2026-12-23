import type { LinkedGame } from '@/server/mod';
import { LocalWhen } from './local-time';
import { ConfirmButton } from './confirm-button';

const link = 'text-xs text-muted underline decoration-faint underline-offset-2 hover:text-ink';

/**
 * Games linked to a player, each with a way to unlink it. `hidden` is what the action needs besides the game. `manages`: show
 * which may run matches; with an action, let their owner say so.
 */
export function LinkedGames({ games, action, hidden, manages }: { games: LinkedGame[]; action: (data: FormData) => Promise<void>; hidden?: Record<string, string>; manages?: 'show' | ((data: FormData) => Promise<void>) }) {
  return (
    <ul className="space-y-1.5">
      {games.map((g, i) => (
        <li key={g.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span aria-hidden className={g.online ? 'text-green-300' : 'text-faint'}>●</span>
          <span className="font-medium">{g.platform === 'quest' ? 'Quest' : 'PC'}</span>
          <span className="text-muted">
            {g.online ? (i === 0 ? 'connected' : 'connected, not in use') : g.lastSeenAt ? <>last seen <LocalWhen at={g.lastSeenAt.toISOString()} /></> : 'has not connected yet'}
          </span>
          <form action={action} className="ml-auto">
            <input type="hidden" name="deviceId" value={g.id} />
            {Object.entries(hidden ?? {}).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
            <ConfirmButton question={'Unlink this game?\n\nIt shows a new code, and has to be linked again to play.'} className={link}>
              Unlink
            </ConfirmButton>
          </form>
          {typeof manages === 'function' ? (
            <form action={manages} className="flex w-full flex-wrap items-center gap-x-3 pl-5 text-xs text-muted">
              <input type="hidden" name="deviceId" value={g.id} />
              <input type="hidden" name="on" value={String(!g.manages)} />
              {(g.manages || g.linkedByOther) && <span>{g.manages ? 'This game runs matches' : `Linked by ${g.linkedByOther}`}</span>}
              {g.manages ? <button type="submit" className={link}>Turn off</button> : (
                <ConfirmButton question={`Let this game run matches?\n\nWhoever plays on it can then do what you may do in your tournaments.${g.linkedByOther ? ` ${g.linkedByOther} linked it: make sure it is yours.` : ''}`} className={link}>
                  Let this game run matches
                </ConfirmButton>
              )}
            </form>
          ) : manages && g.manages && <span className="w-full pl-5 text-xs text-muted">Runs matches</span>}
        </li>
      ))}
    </ul>
  );
}
