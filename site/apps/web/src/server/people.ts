import { prisma } from '@bscs/db';
import type { Person } from '@/components/people-list';

const PLAYER = {
  id: true, name: true, avatar: true, beatLeaderId: true, scoreSaberId: true, discordId: true, pp: true, rank: true,
  teamMembers: { orderBy: { team: { createdAt: 'desc' } }, select: { role: true, team: { select: { name: true, division: { select: { tournament: { select: { name: true } } } } } } } },
} as const;

/** Everyone who has signed in, and every player who never has. For site admins only: the page asks. */
export async function everyone() {
  const [users, unclaimed] = await Promise.all([
    prisma.user.findMany({ select: { id: true, name: true, image: true, role: true, accounts: { select: { provider: true, providerAccountId: true } }, players: { select: PLAYER } } }),
    prisma.player.findMany({ where: { userId: null }, select: PLAYER }),
  ]);
  const person = (who: Pick<Person, 'id' | 'name' | 'avatar' | 'signedIn' | 'admin'>, players: typeof unclaimed, accounts: (typeof users)[number]['accounts']) => {
    const spots = players.flatMap((p) => p.teamMembers);
    const [first] = spots;
    const shown: Person = {
      ...who,
      hasPlayer: players.length > 0,
      scoreSaber: players.some((p) => p.scoreSaberId),
      teams: first ? `${first.team.name}${first.role === 'CAPTAIN' ? ' (captain)' : ''}, ${first.team.division.tournament.name}${spots.length > 1 ? ` and ${spots.length - 1} more` : ''}` : '',
      find: [who.name, ...players.flatMap((p) => [p.name, p.beatLeaderId, p.scoreSaberId]), ...spots.map((s) => s.team.name)].filter(Boolean).join(' ').toLowerCase(),
    };
    return { shown, players, accounts };
  };
  return [
    ...users.map((u) => person({ id: u.id, name: u.name ?? u.players[0]?.name ?? 'Unnamed user', avatar: u.image, signedIn: true, admin: u.role === 'ADMIN' }, u.players, u.accounts)),
    ...unclaimed.map((p) => person({ id: p.id, name: p.name, avatar: p.avatar, signedIn: false, admin: false }, [p], [])),
  ].sort((a, b) => a.shown.name.localeCompare(b.shown.name, 'en', { sensitivity: 'base' }));
}
export type Someone = Awaited<ReturnType<typeof everyone>>[number];

const plain = (name: string) => name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Why two entries look like one person, or null. Only ever a suggestion: a site admin decides. */
export function sameReason(a: Someone, b: Someone): string | null {
  if (a.accounts.some((x) => b.accounts.some((y) => y.provider === x.provider))) return null;
  // BeatLeader gives one profile one place, and answers to each of its ids with the same profile
  if (a.players.some((x) => x.rank > 0 && b.players.some((y) => y.rank === x.rank && y.pp === x.pp))) return 'Same BeatLeader profile';
  const discord = (s: Someone) => s.accounts.find((x) => x.provider === 'discord')?.providerAccountId;
  for (const [x, y] of [[a, b], [b, a]] as const) if (discord(x) && y.players.some((p) => p.discordId === discord(x))) return `The Discord ID saved for ${y.shown.name} is this account`;
  // a name alone says little: only for an account that is nobody yet
  if ((!a.players.length || !b.players.length) && plain(a.shown.name).length > 2 && [a.shown.name, ...a.players.map((p) => p.name)].some((x) => [b.shown.name, ...b.players.map((p) => p.name)].some((y) => plain(x) === plain(y)))) return 'Same name';
  return null;
}

export function lookAlikes(people: Someone[]) {
  return people.flatMap((a, i) => people.slice(i + 1).flatMap((b) => {
    const why = sameReason(a, b);
    // the one with more to it first: that name and picture stay
    const weight = (s: Someone) => Number(s.shown.signedIn) * 2 + Number(s.shown.hasPlayer) * 3;
    return why ? [weight(b) > weight(a) ? { keep: b, gone: a, why } : { keep: a, gone: b, why }] : [];
  }));
}
