import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, rename, rm, statfs } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Prisma, prisma } from './index.js';

/**
 * Keeping replays. The only code on the site that writes one to disk, so the
 * one place the tournament's permission has to hold. The worker uses it for
 * TournamentAssistant's and BeatLeader's, the game server for our own mod's.
 */

export interface ReplayDisk {
  dir: string;
  /** Nothing is kept that would leave less than this free. */
  minFreeGb: number;
  /** Where the file with this id goes: replayPath of @bscs/core, for this source. */
  path: (id: string) => string;
}

export interface NewReplay {
  tournamentId: string;
  source: 'TA' | 'BL' | 'MOD';
  bytes: Uint8Array;
  endType: string;
  score: number | null;
  recordedAt: Date;
  mapName: string;
  playerName: string;
  /** The match run it is a replay of; null for one played outside a match. */
  run: { matchMapId: string; attempt: number; playerId: string; matchName: string } | null;
  taMatchId?: string | null;
  taGuid?: string | null;
  modRunId?: string | null;
}

export type Kept =
  | { status: 'kept'; id: string; sha256: string }
  /** The tournament does not keep replays. */
  | { status: 'not-allowed' }
  /** Already here, or deleted by a site admin before. */
  | { status: 'known'; sha256: string };

/** Whether this tournament's replays are kept: a site admin's decision, asked of the database every time. */
export async function replaysAllowed(tournamentId: string): Promise<boolean> {
  const t = await prisma.tournament.findUnique({ where: { id: tournamentId }, select: { storeReplays: true } });
  return t?.storeReplays === true;
}

/** Keep one replay, or say why not. Throws when the disk is too full or cannot be written: another try may work. */
export async function storeReplay(disk: ReplayDisk, input: NewReplay): Promise<Kept> {
  const { tournamentId, bytes, run } = input;
  if (!(await replaysAllowed(tournamentId))) return { status: 'not-allowed' };

  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (await prisma.replayFile.findUnique({ where: { tournamentId_sha256: { tournamentId, sha256 } }, select: { id: true } })) return { status: 'known', sha256 };
  const tournament = await prisma.tournament.findUniqueOrThrow({ where: { id: tournamentId }, select: { name: true } });

  await mkdir(disk.dir, { recursive: true });
  const { bavail, bsize } = await statfs(disk.dir);
  const free = bavail * bsize - bytes.length;
  if (free < disk.minFreeGb * 1024 ** 3) {
    throw new Error(`only ${(free / 1024 ** 3).toFixed(1)} GB would be left on the replay disk (the site keeps ${disk.minFreeGb} GB free)`);
  }

  const id = randomUUID();
  const path = disk.path(id);
  // Whole or not at all: a crash half way leaves a .part file and no row.
  await mkdir(dirname(path), { recursive: true });
  try {
    const file = await open(`${path}.part`, 'w', 0o644);
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(`${path}.part`, path);
    await prisma.replayFile.create({
      data: {
        id,
        tournamentId,
        matchMapId: run?.matchMapId ?? null,
        playerId: run?.playerId ?? null,
        attempt: run?.attempt ?? null,
        source: input.source,
        taMatchId: input.taMatchId || null,
        taGuid: input.taGuid || null,
        modRunId: input.modRunId || null,
        endType: input.endType,
        score: input.score,
        sha256,
        bytes: bytes.length,
        recordedAt: input.recordedAt,
        tournamentName: tournament.name,
        matchName: run?.matchName ?? null,
        mapName: input.mapName,
        playerName: input.playerName,
      },
    });
  } catch (err) {
    await rm(`${path}.part`, { force: true }).catch(() => {});
    await rm(path, { force: true }).catch(() => {});
    // The same replay was kept a moment ago by another way in.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return { status: 'known', sha256 };
    throw err;
  }
  return { status: 'kept', id, sha256 };
}
