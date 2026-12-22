import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, rename, rm, statfs } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Prisma, prisma } from '@bscs/db';
import { replayPath } from '@bscs/core/match';
import { getPublisher } from '../bus.js';
import { config } from '../config.js';
import type { ReplayFacts } from './formats.js';

/** Larger than any song with its recording; TA itself passes on at most 12 MB. */
export const MAX_REPLAY_BYTES = 64 * 1024 * 1024;

export interface KeepInput {
  tournamentId: string;
  source: 'TA' | 'BL';
  bytes: Uint8Array;
  facts: ReplayFacts;
  /** The match run it is a replay of; null for one played outside a match. */
  run: { matchMapId: string; attempt: number; playerId: string; playerName: string; matchId: string; matchName: string; mapName: string } | null;
  taMatchId?: string | null;
  taGuid?: string | null;
}

/** Whether this tournament's replays are kept: a site admin's decision, asked of the database every time. */
export async function mayKeep(tournamentId: string): Promise<boolean> {
  if (!config.REPLAY_DIR) return false;
  const t = await prisma.tournament.findUnique({ where: { id: tournamentId }, select: { storeReplays: true } });
  return t?.storeReplays === true;
}

/**
 * Keep one replay. The only place on the site that writes a replay to disk, so
 * the one place the tournament's permission has to hold. Returns the new row's
 * id, or null when it is not kept (not allowed, or already here, or deleted by
 * a site admin before).
 */
export async function keepReplay(input: KeepInput): Promise<string | null> {
  const { tournamentId, bytes, facts, run } = input;
  const dir = config.REPLAY_DIR;
  if (!dir || !(await mayKeep(tournamentId))) return null;
  if (bytes.length > MAX_REPLAY_BYTES) throw new Error(`the replay is ${Math.round(bytes.length / 1048576)} MB, more than the site keeps`);

  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const same = await prisma.replayFile.findUnique({ where: { tournamentId_sha256: { tournamentId, sha256 } }, select: { id: true, taGuid: true } });
  if (same) {
    // Came with TA's message first and is now in its list: note its id there, so it is not downloaded again.
    if (input.taGuid && !same.taGuid) await prisma.replayFile.updateMany({ where: { id: same.id, taGuid: null }, data: { taGuid: input.taGuid } });
    return null;
  }
  const tournament = await prisma.tournament.findUniqueOrThrow({ where: { id: tournamentId }, select: { name: true } });

  await mkdir(dir, { recursive: true });
  const disk = await statfs(dir);
  const free = disk.bavail * disk.bsize - bytes.length;
  if (free < config.REPLAY_MIN_FREE_GB * 1024 ** 3) {
    throw new Error(`only ${(free / 1024 ** 3).toFixed(1)} GB would be left on the replay disk (the site keeps ${config.REPLAY_MIN_FREE_GB} GB free)`);
  }

  const id = randomUUID();
  const path = replayPath(dir, id, input.source);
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
        endType: facts.endType,
        score: facts.score,
        sha256,
        bytes: bytes.length,
        recordedAt: new Date(facts.recordedAt),
        tournamentName: tournament.name,
        matchName: run?.matchName ?? null,
        mapName: run?.mapName ?? (facts.mapName || 'Unknown map'),
        playerName: run?.playerName ?? (facts.playerName || 'Unknown player'),
      },
    });
  } catch (err) {
    await rm(`${path}.part`, { force: true }).catch(() => {});
    await rm(path, { force: true }).catch(() => {});
    // The same replay was kept a moment ago by the other way in (TA's message and its list).
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return null;
    throw err;
  }
  if (run) {
    // Open match pages show it without a reload (the channel is apps/web/src/lib/redis.ts's).
    await getPublisher().publish('bscs:match', JSON.stringify({ matchId: run.matchId, at: Date.now() })).catch(() => {});
  }
  return id;
}

/** Remove the files of replays a site admin has deleted. */
export async function removeDeleted(): Promise<number> {
  const dir = config.REPLAY_DIR;
  if (!dir) return 0;
  const gone = await prisma.replayFile.findMany({ where: { deletedAt: { not: null }, removedAt: null }, select: { id: true, source: true }, take: 200 });
  for (const replay of gone) {
    await rm(replayPath(dir, replay.id, replay.source), { force: true });
    await prisma.replayFile.update({ where: { id: replay.id }, data: { removedAt: new Date() } });
  }
  return gone.length;
}
