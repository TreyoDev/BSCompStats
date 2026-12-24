import { redirect } from 'next/navigation';
import { prisma } from '@bscs/db';
import { CodeForm, LinkDone } from '@/components/get-started';
import { Empty, FormError, PageHeader, Panel } from '@/components/ui';
import { LinkedGames } from '@/components/linked-games';
import { gamesOf } from '@/server/mod';
import { setGameManages, unlinkMyGame } from '@/server/mod-actions';
import { currentUser, viewingAs } from '@/server/session';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Your game' };

export default async function GamePage({ searchParams }: { searchParams: Promise<{ error?: string; done?: string }> }) {
  const { error, done } = await searchParams;
  const user = await currentUser();
  if (!user) redirect('/signin?next=/account/game');
  const players = await prisma.player.findMany({ where: { userId: user.id }, select: { id: true, name: true } });
  const [games, asOther] = await Promise.all([gamesOf(players.map((p) => p.id)), viewingAs()]);

  return (
    <div className="max-w-2xl space-y-6">
      <PageHeader title="Your game" meta="Tie Beat Saber to you, so your matches show up in it" />
      <FormError message={error} />
      <LinkDone done={done} />
      <Panel title="Link a game" subtitle="Open One Fifteen in Beat Saber's menu: it shows a code">
        <CodeForm back="/account/game" />
      </Panel>
      <Panel title="Linked games" subtitle="One that runs matches has your organiser's buttons in the game: picks, starting maps, scores">
        {games.length ? <div className="text-sm"><LinkedGames games={games} action={unlinkMyGame} manages={asOther ? 'show' : setGameManages} /></div> : <Empty>No game linked yet.</Empty>}
      </Panel>
    </div>
  );
}
