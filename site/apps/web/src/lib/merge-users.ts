import { prisma } from '@bscs/db';

/**
 * Two accounts that turned out to be one person become one: everything `from` has goes to `into`, and `from` is
 * removed.
 *
 * It happens to most players: they first sign in with BeatLeader (an account of its own), later with Discord
 * (another), and then press "Link BeatLeader" while signed in through Discord. They have just proved they own both,
 * but Auth.js refuses ("already associated with another user") and the link silently did nothing. See auth.ts.
 *
 * False: not merged, because `into` already has a sign-in of that provider (two BeatLeader profiles on one account
 * is not something to decide for them).
 */
export async function mergeUsers(from: string, into: string, provider: string): Promise<boolean> {
  if (from === into) return true;
  return prisma.$transaction(async (tx) => {
    if (await tx.account.count({ where: { userId: into, provider } })) return false;
    const [a, b] = await Promise.all([
      tx.user.findUnique({ where: { id: into }, select: { role: true } }),
      tx.user.findUnique({ where: { id: from }, select: { role: true } }),
    ]);
    if (!a || !b) return false;

    // sign-ins: those of a provider `into` already has stay behind (and go with `from`)
    const has = (await tx.account.findMany({ where: { userId: into }, select: { provider: true } })).map((x) => x.provider);
    await tx.account.updateMany({ where: { userId: from, provider: { notIn: has } }, data: { userId: into } });

    await tx.player.updateMany({ where: { userId: from }, data: { userId: into } });
    await tx.tournament.updateMany({ where: { ownerId: from }, data: { ownerId: into } });
    await tx.apiKey.updateMany({ where: { userId: from }, data: { userId: into } });
    await tx.matchAction.updateMany({ where: { actingUserId: from }, data: { actingUserId: into } });
    await tx.matchAction.updateMany({ where: { onBehalfOfUserId: from }, data: { onBehalfOfUserId: into } });
    await tx.matchMap.updateMany({ where: { startRequestedById: from }, data: { startRequestedById: into } });

    await tx.modDevice.updateMany({ where: { linkedById: from }, data: { linkedById: into } });
    await tx.modLink.updateMany({ where: { requestedById: from }, data: { requestedById: into } });
    await tx.modLink.updateMany({ where: { claimedById: from }, data: { claimedById: into } });
    await tx.modRun.updateMany({ where: { startedById: from }, data: { startedById: into } });

    // one membership a tournament: where both have one, `into` keeps its own
    const mine = (await tx.tournamentMember.findMany({ where: { userId: into }, select: { tournamentId: true } })).map((x) => x.tournamentId);
    await tx.tournamentMember.updateMany({ where: { userId: from, tournamentId: { notIn: mine } }, data: { userId: into } });
    const keys = (await tx.apiKeyPerson.findMany({ where: { userId: into }, select: { keyId: true } })).map((x) => x.keyId);
    await tx.apiKeyPerson.updateMany({ where: { userId: from, keyId: { notIn: keys } }, data: { userId: into } });

    // a site admin stays one
    if (b.role === 'ADMIN' && a.role !== 'ADMIN') await tx.user.update({ where: { id: into }, data: { role: 'ADMIN' } });
    // what is left of `from` (its sessions, memberships both had) goes with it
    await tx.user.delete({ where: { id: from } });
    return true;
  });
}
