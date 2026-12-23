import { prisma } from '@bscs/db';

/**
 * Someone signed in with ScoreSaber, so that profile is theirs: it goes on their player. A player somebody else has
 * signed in as is never touched, and with several players of their own it is not for us to say which one it is for.
 */
export async function linkScoreSaberPlayer(userId: string, scoreSaberId: string): Promise<void> {
  const [holder, mine] = await Promise.all([
    prisma.player.findUnique({ where: { scoreSaberId }, select: { id: true, userId: true } }),
    prisma.player.findMany({ where: { userId }, select: { id: true } }),
  ]);
  if (holder) {
    // on a roster before they ever signed in: this is them
    if (!holder.userId && mine.length === 0) await prisma.player.updateMany({ where: { id: holder.id, userId: null }, data: { userId } });
    return;
  }
  if (mine.length !== 1) return;
  // what was kept of another profile is not this one's; the worker fetches the rest
  await prisma.$transaction([
    prisma.scoreSaberScore.deleteMany({ where: { playerId: mine[0]!.id } }),
    prisma.player.update({
      where: { id: mine[0]!.id },
      data: { scoreSaberId, ssPp: 0, ssRank: 0, ssCountryRank: 0, ssRankedPlayCount: 0, ssOptOut: false, ssSyncedAt: null, ssBackfilledAt: null },
    }),
  ]);
}
