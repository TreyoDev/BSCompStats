import { prisma, Prisma } from '@bscs/db';
import { newCode, newDeviceKey, newSecret, readCode, sha256 } from './secrets.js';

/**
 * Which game belongs to which player.
 *
 * A game shows a code; someone who may say so types it next to a player. No
 * id and no name the game reports is ever used for this.
 */
export const CODE_MINUTES = 10;
/** A request waits for an organiser, so it gets longer than a code does. */
const REQUEST_MINUTES = 120;

export interface Game {
  platform: string;
  modVersion: string;
  gameVersion: string;
  reportedId: string | null;
  reportedName: string | null;
}

const inMinutes = (n: number) => new Date(Date.now() + n * 60_000);

export async function createLink(game: Game): Promise<{ linkId: string; secret: string; code: string; expiresAt: Date }> {
  await prisma.modLink.deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 86_400_000) } } });
  const secret = newSecret();
  for (let tries = 0; ; tries++) {
    const code = newCode();
    try {
      const link = await prisma.modLink.create({
        data: { ...game, codeHash: sha256(code), secretHash: sha256(secret), expiresAt: inMinutes(CODE_MINUTES) },
      });
      return { linkId: link.id, secret, code, expiresAt: link.expiresAt };
    } catch (err) {
      // the same code twice within a day: draw another
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') || tries > 5) throw err;
    }
  }
}

export type LinkOutcome = { ok: true; linkId: string } | { ok: false; error: string };

const NO_CODE: LinkOutcome = { ok: false, error: 'That code is not right, or it has run out. The game shows a new one.' };

async function openLink(typed: string) {
  const code = readCode(typed);
  if (!code) return null;
  return prisma.modLink.findFirst({ where: { codeHash: sha256(code), claimedAt: null, expiresAt: { gt: new Date() } } });
}

/** Tie the game showing this code to a player. Whether `byUserId` may is for the caller to have checked. */
export async function claimLink(typed: string, playerId: string, byUserId: string | null): Promise<LinkOutcome> {
  const link = await openLink(typed);
  return link ? claim(link.id, playerId, byUserId) : NO_CODE;
}

async function claim(linkId: string, playerId: string, byUserId: string | null): Promise<LinkOutcome> {
  // one use: of two people typing it at once, one gets it
  const { count } = await prisma.modLink.updateMany({
    where: { id: linkId, claimedAt: null, expiresAt: { gt: new Date() } },
    // the game may be offline just now: it has a while to come and fetch its key
    data: { claimedAt: new Date(), claimedById: byUserId, playerId, expiresAt: inMinutes(REQUEST_MINUTES) },
  });
  return count ? { ok: true, linkId } : NO_CODE;
}

/** Someone with no player of their own typed the code: it waits for an organiser. */
export async function requestLink(typed: string, userId: string): Promise<LinkOutcome> {
  const link = await openLink(typed);
  if (!link || (link.requestedById && link.requestedById !== userId)) return NO_CODE;
  await prisma.modLink.update({ where: { id: link.id }, data: { requestedById: userId, requestedAt: new Date(), expiresAt: inMinutes(REQUEST_MINUTES) } });
  return { ok: true, linkId: link.id };
}

export const openRequests = () =>
  prisma.modLink.findMany({
    where: { requestedAt: { not: null }, claimedAt: null, expiresAt: { gt: new Date() } },
    include: { requestedBy: { select: { id: true, name: true, image: true } } },
    orderBy: { requestedAt: 'asc' },
  });

export async function approveRequest(linkId: string, playerId: string, byUserId: string): Promise<LinkOutcome> {
  const link = await prisma.modLink.findUnique({ where: { id: linkId }, select: { requestedAt: true } });
  return link?.requestedAt ? claim(linkId, playerId, byUserId) : { ok: false, error: 'That request is gone.' };
}

export type LinkStatus =
  | { status: 'open'; expiresAt: Date }
  | { status: 'asked'; by: string }
  | { status: 'linked'; key: string; player: string }
  | { status: 'gone' };

/**
 * How a game's code is doing; when it has been claimed, the game's key.
 *
 * Asking again before the key was ever used makes a new one, for a game that
 * lost its connection just as it was being told. Once used, never again.
 */
export async function linkStatus(linkId: string, secret: string): Promise<LinkStatus> {
  const link = await prisma.modLink.findUnique({ where: { id: linkId }, include: { player: true, requestedBy: { select: { name: true } } } });
  if (!link || link.secretHash !== sha256(secret) || link.expiresAt < new Date()) return { status: 'gone' };
  if (!link.claimedAt || !link.player) {
    return link.requestedAt ? { status: 'asked', by: link.requestedBy?.name ?? 'Someone' } : { status: 'open', expiresAt: link.expiresAt };
  }

  const key = newDeviceKey();
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "ModLink" WHERE id = ${linkId} FOR UPDATE`;
    const now = await tx.modLink.findUniqueOrThrow({ where: { id: linkId } });
    if (now.deviceId) {
      const { count } = await tx.modDevice.updateMany({ where: { id: now.deviceId, firstUsedAt: null, unlinkedAt: null }, data: { keyHash: sha256(key) } });
      if (!count) return { status: 'gone' } as const;
    } else {
      const device = await tx.modDevice.create({
        data: {
          playerId: link.player!.id, keyHash: sha256(key), linkedById: link.claimedById,
          platform: link.platform, modVersion: link.modVersion, gameVersion: link.gameVersion,
          reportedId: link.reportedId, reportedName: link.reportedName,
        },
      });
      await tx.modLink.update({ where: { id: linkId }, data: { deviceId: device.id } });
    }
    return { status: 'linked', key, player: link.player!.name } as const;
  });
}

/** The game behind a key, or null when the key is unknown or was unlinked. */
export async function deviceOf(key: string) {
  const device = await prisma.modDevice.findUnique({ where: { keyHash: sha256(key) } });
  return device && !device.unlinkedAt ? device : null;
}

export async function deviceSeen(deviceId: string, game: Partial<Game> = {}): Promise<void> {
  const now = new Date();
  await prisma.modDevice.updateMany({ where: { id: deviceId, firstUsedAt: null }, data: { firstUsedAt: now } });
  await prisma.modDevice.updateMany({ where: { id: deviceId }, data: { ...game, lastSeenAt: now } });
}

export async function unlinkDevice(deviceId: string): Promise<boolean> {
  const { count } = await prisma.modDevice.updateMany({ where: { id: deviceId, unlinkedAt: null }, data: { unlinkedAt: new Date(), managedByUserId: null, managedAt: null } });
  return count > 0;
}

/** Let one game run matches with this account's rights, or not any more. Only a game of the account's own player. */
export async function setManaging(deviceId: string, userId: string, on: boolean): Promise<boolean> {
  const { count } = await prisma.modDevice.updateMany({
    where: { id: deviceId, unlinkedAt: null, player: { userId } },
    data: on ? { managedByUserId: userId, managedAt: new Date() } : { managedByUserId: null, managedAt: null },
  });
  return count > 0;
}

/** This game is the one its player uses from now on. */
export const useDevice = (deviceId: string) => prisma.modDevice.update({ where: { id: deviceId }, data: { activeAt: new Date() } });
