import { prisma } from '@bscs/db';
import { logText, looksLikeLogId } from '@bscs/mod';
import { currentUser } from '@/server/session';

export const dynamic = 'force-dynamic';

/** One log a player's mod has sent, as plain text. Site admins only. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const log = (await currentUser())?.role === 'ADMIN' && looksLikeLogId(id) ? await prisma.modLog.findUnique({ where: { id }, select: { startedAt: true, text: true, player: { select: { name: true } } } }) : null;
  if (!log) return new Response('Not found', { status: 404 });
  return new Response(await logText(log.text), {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': `inline; filename="${(log.player?.name ?? 'not linked').replace(/[^\w.\- ]+/g, '_')} ${log.startedAt.toISOString().slice(0, 16).replace(':', '')}.txt"`,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    },
  });
}
