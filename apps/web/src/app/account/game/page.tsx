import { redirect } from 'next/navigation';
import { prisma } from '@bscs/db';
import { Button, Empty, FormError, PageHeader, Panel, inputClass } from '@/components/ui';
import { LinkedGames } from '@/components/linked-games';
import { gamesOf } from '@/server/mod';
import { linkMyGame, setGameManages, unlinkMyGame } from '@/server/mod-actions';
import { currentUser, viewingAs } from '@/server/session';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Your game' };

export default async function GamePage({ searchParams }: { searchParams: Promise<{ error?: string; done?: string }> }) {
  const { error, done } = await searchParams;
  const user = await currentUser();
  if (!user) redirect('/signin');
  const players = await prisma.player.findMany({ where: { userId: user.id }, select: { id: true, name: true } });
  const [games, asOther] = await Promise.all([gamesOf(players.map((p) => p.id)), viewingAs()]);

  return (
    <div className="max-w-2xl space-y-6">
      <PageHeader title="Your game" meta="Tie Beat Saber to you, so your matches show up in it" />
      <FormError message={error} />
      {done === 'linked' && <p role="status" className="rounded-lg border border-edge bg-raised/50 px-4 py-2 text-sm">Linked. The game shows your name in a moment.</p>}
      {done === 'asked' && (
        <p role="status" className="rounded-lg border border-edge bg-raised/50 px-4 py-2 text-sm">
          Sent. Your account has no player of its own here, so an organiser says which player you are. The game links by itself then.
        </p>
      )}
      <Panel title="Link a game" subtitle="Open One Fifteen in Beat Saber's menu: it shows a code">
        <form action={linkMyGame} className="flex flex-wrap items-center gap-3">
          <span className="w-44"><input name="code" required maxLength={12} placeholder="ABC DEF" autoComplete="off" autoCapitalize="characters" spellCheck={false} aria-label="Code" className={`${inputClass} text-lg uppercase tracking-widest`} /></span>
          <Button type="submit">Link</Button>
        </form>
      </Panel>
      <Panel title="Linked games" subtitle="One that runs matches has your organiser's buttons in the game: picks, starting maps, scores">
        {games.length ? <div className="text-sm"><LinkedGames games={games} action={unlinkMyGame} manages={asOther ? 'show' : setGameManages} /></div> : <Empty>No game linked yet.</Empty>}
      </Panel>
    </div>
  );
}
