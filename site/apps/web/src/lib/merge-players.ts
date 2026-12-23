import { prisma, type Prisma } from '@bscs/db';

/** What of BeatLeader's profile says which ids are one person: they can have one each for Steam, Meta PC and a headset. */
export interface ProfileIds {
  id: string;
  linkedIds?: { steamId?: string | null; oculusPCId?: string | null; questId?: string | number | null } | null;
}
export const idsOf = (p: ProfileIds): string[] =>
  [...new Set([p.id, p.linkedIds?.steamId, p.linkedIds?.oculusPCId, p.linkedIds?.questId].filter(Boolean).map(String))].filter((id) => id !== '0');

/** The player already here for a BeatLeader profile, whichever of its ids they were added with. */
export async function playerOfProfile(profile: ProfileIds) {
  const found = await prisma.player.findMany({ where: { beatLeaderId: { in: idsOf(profile) } } });
  return found.find((p) => p.beatLeaderId === String(profile.id)) ?? found.find((p) => p.userId) ?? found[0] ?? null;
}

/** The tables with a row for a player, and what may be there only once for each: theirs moves unless there is one already. */
const TABLES: Array<[table: string, once: string[] | null]> = [
  ['Score', ['leaderboardId']], ['Attempt', null], ['ScoreEvent', ['leaderboardId', 'beatLeaderScoreId']],
  ['TeamMember', ['teamId']], ['TournamentPlayer', ['tournamentId']], ['DraftPlayer', ['draftId']],
  ['LineupSlot', ['lineupId']], ['MatchMapAttempt', ['matchMapId', 'teamId', 'attempt']],
  ['ReplayFile', null], ['ModDevice', null], ['ModLog', null], ['ModLink', null], ['ModRunPlayer', ['runId']], ['PlayerProfile', []],
];

/**
 * Two players that are one person become one: everything `goneId` has goes to `keepId`, and `goneId` is removed.
 * `beatLeaderId` is the id BeatLeader has them under now, where it says both are one profile.
 * Refused, with the reason, where they cannot be one person or it is a bad moment.
 */
export async function mergePlayers(goneId: string, keepId: string, beatLeaderId: string | null): Promise<string | null> {
  if (goneId === keepId) return 'That is the same player.';
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Player" WHERE "id" IN (${goneId}, ${keepId}) ORDER BY "id" FOR UPDATE`;
    const [keep, gone] = await Promise.all([keepId, goneId].map((id) => tx.player.findUnique({ where: { id }, include: { _count: { select: { scoreSaberScores: true } } } })));
    if (!keep || !gone) return 'That player is gone.';
    if (gone.userId && gone.userId !== keep.userId) return 'Both have an account. Merge the accounts first.';
    const [together] = await tx.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) n FROM "MatchMapAttempt" a JOIN "MatchMapAttempt" b USING ("matchMapId") WHERE a."playerId" = ${goneId} AND b."playerId" = ${keepId}`;
    const [lineups] = await tx.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) n FROM "LineupSlot" a JOIN "LineupSlot" b USING ("lineupId") WHERE a."playerId" = ${goneId} AND b."playerId" = ${keepId}`;
    if (together!.n || lineups!.n) return 'They played in the same match, so they are two people.';
    if (await tx.modRunPlayer.count({ where: { playerId: { in: [goneId, keepId] }, run: { phase: { notIn: ['done', 'stopped'] } } } })) return 'One of them is playing a map right now. Try again after it.';

    // a map both have a best on: the better one stays
    await tx.$executeRaw`DELETE FROM "Score" k USING "Score" g WHERE k."playerId" = ${keepId} AND g."playerId" = ${goneId} AND k."leaderboardId" = g."leaderboardId" AND g."modifiedScore" > k."modifiedScore"`;
    // a team or tournament both are in: what only the other one had is kept
    await tx.$executeRaw`UPDATE "TeamMember" k SET "role" = 'CAPTAIN' FROM "TeamMember" g WHERE k."playerId" = ${keepId} AND g."playerId" = ${goneId} AND k."teamId" = g."teamId" AND g."role" = 'CAPTAIN'`;
    await tx.$executeRaw`UPDATE "TournamentPlayer" k SET "nickname" = coalesce(k."nickname", g."nickname"), "avatar" = coalesce(k."avatar", g."avatar") FROM "TournamentPlayer" g WHERE k."playerId" = ${keepId} AND g."playerId" = ${goneId} AND k."tournamentId" = g."tournamentId"`;

    // one ScoreSaber each: the one with more scores here
    const theirs = gone.scoreSaberId !== null && (keep.scoreSaberId === null || gone._count.scoreSaberScores > keep._count.scoreSaberScores);
    if (theirs) await tx.scoreSaberScore.deleteMany({ where: { playerId: keepId } });
    for (const [table, once] of theirs ? [...TABLES, ['ScoreSaberScore', null] as const] : TABLES) {
      const free = once && `AND NOT EXISTS (SELECT 1 FROM "${table}" k WHERE k."playerId" = $1 ${once.map((c) => `AND k."${c}" IS NOT DISTINCT FROM t."${c}"`).join(' ')})`;
      await tx.$executeRawUnsafe(`UPDATE "${table}" t SET "playerId" = $1 WHERE t."playerId" = $2 ${free ?? ''}`, keepId, goneId);
    }
    // what is left is what the one kept had already
    await tx.player.delete({ where: { id: goneId } });

    const both = keep.historyBackfilledTo !== null && gone.historyBackfilledTo !== null;
    const data: Prisma.PlayerUpdateInput = {
      country: keep.country ?? gone.country,
      discordId: keep.discordId ?? gone.discordId,
      taPlatformId: keep.taPlatformId ?? gone.taPlatformId,
      ...(keep.saberLeft ? {} : { saberLeft: gone.saberLeft, saberRight: gone.saberRight }),
      ...(Array.isArray(keep.replays) && keep.replays.length === 0 ? { replays: gone.replays as Prisma.InputJsonValue } : {}),
      ...(beatLeaderId ? { beatLeaderId, historyBackfilledTo: both ? Math.min(keep.historyBackfilledTo!, gone.historyBackfilledTo!) : (keep.historyBackfilledTo ?? gone.historyBackfilledTo) } : {}),
      ...(theirs
        ? {
            scoreSaberId: gone.scoreSaberId, ssPp: gone.ssPp, ssRank: gone.ssRank, ssCountryRank: gone.ssCountryRank, ssRankedPlayCount: gone.ssRankedPlayCount,
            ssAvgRankedAcc: gone.ssAvgRankedAcc, ssSyncedAt: gone.ssSyncedAt, ssCheckedAt: gone.ssCheckedAt, ssBackfilledAt: gone.ssBackfilledAt, ssOptOut: false,
          }
        : {}),
    };
    await tx.player.update({ where: { id: keepId }, data });
    return null;
  }, { timeout: 30_000 });
}
