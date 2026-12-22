import type { LinkedGame } from '@/server/mod';
import { LocalWhen } from './local-time';
import { ConfirmButton } from './confirm-button';

/** Games linked to a player, each with a way to unlink it. `hidden` is what the action needs besides the game. */
export function LinkedGames({ games, action, hidden }: { games: LinkedGame[]; action: (data: FormData) => Promise<void>; hidden?: Record<string, string> }) {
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
            <ConfirmButton question={'Unlink this game?\n\nIt shows a new code, and has to be linked again to play.'} className="text-xs text-muted underline decoration-faint underline-offset-2 hover:text-ink">
              Unlink
            </ConfirmButton>
          </form>
        </li>
      ))}
    </ul>
  );
}
