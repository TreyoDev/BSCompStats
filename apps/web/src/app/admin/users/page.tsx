import { notFound } from 'next/navigation';
import { prisma } from '@bscs/db';
import { PeopleList, type Person } from '@/components/people-list';
import { PageHeader } from '@/components/ui';
import { realUser } from '@/server/session';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Users' };

const PLAYER = {
  id: true, name: true, avatar: true, beatLeaderId: true, scoreSaberId: true,
  teamMembers: { orderBy: { team: { createdAt: 'desc' } }, select: { role: true, team: { select: { name: true, division: { select: { tournament: { select: { name: true } } } } } } } },
} as const;

/** Everyone who has signed in, and every player who never has. */
export default async function AdminUsersPage() {
  // The real user, not the viewed-as one: this page is how view-as is started.
  if ((await realUser())?.role !== 'ADMIN') notFound();

  const [users, unclaimed] = await Promise.all([
    prisma.user.findMany({ select: { id: true, name: true, image: true, role: true, players: { select: PLAYER } } }),
    prisma.player.findMany({ where: { userId: null }, select: PLAYER }),
  ]);
  const person = (who: Pick<Person, 'id' | 'name' | 'avatar' | 'signedIn' | 'admin'>, players: typeof unclaimed): Person => {
    const spots = players.flatMap((p) => p.teamMembers);
    const [first] = spots;
    return {
      ...who,
      hasPlayer: players.length > 0,
      scoreSaber: players.some((p) => p.scoreSaberId),
      teams: first ? `${first.team.name}${first.role === 'CAPTAIN' ? ' (captain)' : ''}, ${first.team.division.tournament.name}${spots.length > 1 ? ` and ${spots.length - 1} more` : ''}` : '',
      find: [who.name, ...players.flatMap((p) => [p.name, p.beatLeaderId, p.scoreSaberId]), ...spots.map((s) => s.team.name)].filter(Boolean).join(' ').toLowerCase(),
    };
  };
  const people = [
    ...users.map((u) => person({ id: u.id, name: u.name ?? u.players[0]?.name ?? 'Unnamed user', avatar: u.image, signedIn: true, admin: u.role === 'ADMIN' }, u.players)),
    ...unclaimed.map((p) => person({ id: p.id, name: p.name, avatar: p.avatar, signedIn: false, admin: false }, [p])),
  ].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));

  return (
    <div className="space-y-6">
      <PageHeader crumbs={[{ label: 'Tournaments', href: '/' }]} title="Users" meta="Open someone to see their account and fill things in for them" />
      <PeopleList people={people} />
    </div>
  );
}
