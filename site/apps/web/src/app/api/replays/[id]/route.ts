import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { prisma } from '@bscs/db';
import { can, replayExt, replayPath } from '@bscs/core/match';
import { replayKeyOpens } from '@/server/replays';
import { getActorOrAnonymous } from '@/server/session';

export const dynamic = 'force-dynamic';

const missing = () => new Response('Not found', { status: 404, headers: { 'access-control-allow-origin': '*' } });

/**
 * One kept replay's file, for anyone who may see the match it is of: everyone,
 * without signing in, unless the tournament is private. (An unlisted match
 * opens for whoever has its link, and so does its replay.)
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const dir = process.env.REPLAY_DIR?.trim();
  if (!dir || !/^[0-9a-f-]{36}$/.test(id)) return missing();
  const replay = await prisma.replayFile.findUnique({
    where: { id },
    select: { source: true, deletedAt: true, playerName: true, mapName: true, matchName: true, tournament: { select: { id: true, isPublic: true } } },
  });
  if (!replay || replay.deletedAt) return missing();

  const { tournament } = replay;
  if (!tournament?.isPublic && !replayKeyOpens(new URL(request.url).searchParams.get('k'), id)) {
    // (a replay whose tournament has been deleted belongs to nobody else: site admins only)
    const actor = await getActorOrAnonymous(tournament?.id);
    if (!can(actor, 'VIEW', { isPublic: false })) return missing();
  }

  // A browser may keep it (a replay never changes) but asks each time: one that was deleted, or may no longer be seen, is gone.
  const kept = { 'access-control-allow-origin': '*', 'cache-control': 'private, no-cache', etag: `"${id}"` };
  if (request.headers.get('if-none-match')?.includes(kept.etag)) return new Response(null, { status: 304, headers: kept });

  const path = replayPath(dir, id, replay.source);
  const size = await stat(path).then((s) => s.size, () => null);
  if (size === null) {
    console.error(`[replays] the file of replay ${id} is missing: ${path}`);
    return missing();
  }
  const name = [replay.playerName, replay.mapName, replay.matchName].filter(Boolean).join(' - ').replace(/[^\w.\- ]+/g, '_').slice(0, 150);
  return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-length': String(size),
      'content-disposition': `attachment; filename="${name}.${replayExt(replay.source)}"`,
      'x-content-type-options': 'nosniff',
      // (the replay viewer is another site and fetches this from the visitor's browser)
      ...kept,
    },
  });
}
