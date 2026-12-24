import { prisma } from '@bscs/db';
import { NOT_ALLOWED, openRequests } from '@bscs/mod';
import { gamesOf } from '@/server/mod';
import { approveGame, linkPlayerGame, unlinkPlayerGame } from '@/server/mod-actions';
import { Button, inputClass } from './ui';
import { LinkedGames } from './linked-games';

/** On a team's page, for organisers: which game belongs to which player. */
export async function TeamGames({ teamId, players }: { teamId: string; players: Array<{ id: string; name: string }> }) {
  const allowed = await prisma.team.count({ where: { id: teamId, division: { tournament: { modAllowed: true } } } });
  if (!allowed) {
    return (
      <section className="mt-5 space-y-3 border-t border-edge pt-4 text-sm">
        <h3 className="font-head text-base">Games</h3>
        <p className="text-xs text-muted">{NOT_ALLOWED}</p>
      </section>
    );
  }
  const [games, requests] = await Promise.all([gamesOf(players.map((p) => p.id)), openRequests()]);
  const choose = (
    <span className="w-44">
    <select name="playerId" required defaultValue="" aria-label="Player" className={inputClass}>
      <option value="" disabled>Player…</option>
      {players.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
    </span>
  );
  return (
    <section id="games" className="scroll-mt-20 mt-5 space-y-3 border-t border-edge pt-4 text-sm">
      <h3 className="font-head text-base">Games</h3>
      <p className="text-xs text-muted">The One Fifteen mod shows a code in the game. Type it here to say whose game that is.</p>
      <form action={linkPlayerGame} className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="teamId" value={teamId} />
        <span className="w-32"><input name="code" required maxLength={12} placeholder="Code" autoComplete="off" autoCapitalize="characters" spellCheck={false} aria-label="Code" className={`${inputClass} uppercase tracking-widest`} /></span>
        {choose}
        <Button type="submit">Link</Button>
      </form>
      {requests.map((r) => (
        <form key={r.id} action={approveGame} className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-400/40 bg-amber-500/10 p-2">
          <input type="hidden" name="teamId" value={teamId} />
          <input type="hidden" name="linkId" value={r.id} />
          <span className="min-w-0 flex-1">
            <b>{r.requestedBy?.name ?? 'Someone'}</b> typed in the code of a {r.platform === 'quest' ? 'Quest' : 'PC'} game{r.reportedName ? `, which says it is ${r.reportedName}'s` : ''}. Which player is it?
          </span>
          {choose}
          <Button type="submit">Approve</Button>
        </form>
      ))}
      {players.map((p) => {
        const theirs = games.filter((g) => g.playerId === p.id);
        return (
          <div key={p.id}>
            <p className="font-medium">{p.name}</p>
            {theirs.length ? <LinkedGames games={theirs} action={unlinkPlayerGame} hidden={{ teamId, playerId: p.id }} /> : <p className="text-muted">No game linked</p>}
          </div>
        );
      })}
    </section>
  );
}
