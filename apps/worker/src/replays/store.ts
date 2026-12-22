import { rm } from 'node:fs/promises';
import { prisma } from '@bscs/db';
import { replaysAllowed, storeReplay } from '@bscs/db/replays';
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
  return config.REPLAY_DIR !== undefined && replaysAllowed(tournamentId);
}

/**
 * Keep one replay (packages/db/src/replays.ts does the work). Returns the new
 * row's id, or null when it is not kept: not allowed, or already here, or
 * deleted by a site admin before.
 */
export async function keepReplay(input: KeepInput): Promise<string | null> {
  const { tournamentId, source, bytes, facts, run } = input;
  const dir = config.REPLAY_DIR;
  if (!dir || !(await mayKeep(tournamentId))) return null;
  if (bytes.length > MAX_REPLAY_BYTES) throw new Error(`the replay is ${Math.round(bytes.length / 1048576)} MB, more than the site keeps`);

  const done = await storeReplay(
    { dir, minFreeGb: config.REPLAY_MIN_FREE_GB, path: (id) => replayPath(dir, id, source) },
    {
      tournamentId, source, bytes, run,
      endType: facts.endType, score: facts.score, recordedAt: new Date(facts.recordedAt),
      mapName: run?.mapName ?? (facts.mapName || 'Unknown map'),
      playerName: run?.playerName ?? (facts.playerName || 'Unknown player'),
      taMatchId: input.taMatchId, taGuid: input.taGuid,
    },
  );
  if (done.status === 'known' && input.taGuid) {
    // Came with TA's message first and is now in its list: note its id there, so it is not downloaded again.
    await prisma.replayFile.updateMany({ where: { tournamentId, sha256: done.sha256, taGuid: null }, data: { taGuid: input.taGuid } });
  }
  if (done.status !== 'kept') return null;
  if (run) {
    // Open match pages show it without a reload (the channel is apps/web/src/lib/redis.ts's).
    await getPublisher().publish('bscs:match', JSON.stringify({ matchId: run.matchId, at: Date.now() })).catch(() => {});
  }
  return done.id;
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
