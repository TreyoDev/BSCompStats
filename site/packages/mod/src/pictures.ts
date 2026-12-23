import { prisma } from '@bscs/db';
import { sha256 } from './secrets.js';
import { matchOf } from './state.js';

/** A team's logo, a player's picture or the cover a tournament is shown with, and where the site has it: "/api/img/<Upload id>", "msu", or an address elsewhere. */
export interface PictureSource { kind: 'team' | 'player' | 'cover'; source: string }

/** What a picture is called in `state` and at GET /mod/pictures/<id>. It says nothing about where it comes from, and a new picture has a new one. */
export const pictureId = (kind: PictureSource['kind'], source: string | null | undefined): string | null => (source ? sha256(`${kind} ${source}`).slice(0, 32) : null);

/** The picture with this id, if it is one of the match this player's game shows. Nobody gets another's. */
export async function pictureFor(playerId: string, id: string): Promise<PictureSource | null> {
  const matchId = await matchOf(playerId);
  if (!matchId) return null;
  const team = { select: { logo: true, members: { select: { player: { select: { id: true, avatar: true } } } } } } as const;
  const match = await prisma.match.findUnique({ where: { id: matchId }, select: { tournamentId: true, teamA: team, teamB: team } });
  if (!match) return null;
  const players = [match.teamA, match.teamB].flatMap((t) => t.members.map((m) => m.player));
  const own = await prisma.tournamentPlayer.findMany({ where: { tournamentId: match.tournamentId, playerId: { in: players.map((p) => p.id) } }, select: { playerId: true, avatar: true } });
  const avatars = new Map(own.map((o) => [o.playerId, o.avatar]));
  const all = [
    ...[match.teamA, match.teamB].map((t) => ({ kind: 'team' as const, source: t.logo })),
    ...players.map((p) => ({ kind: 'player' as const, source: avatars.get(p.id) || p.avatar })),
  ];
  const found = all.find((p) => pictureId(p.kind, p.source) === id);
  return found?.source ? { kind: found.kind, source: found.source } : null;
}
