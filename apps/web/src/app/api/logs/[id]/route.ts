import { prisma } from '@bscs/db';
import { logText } from '@bscs/mod';
import { currentUser } from '@/server/session';

export const dynamic = 'force-dynamic';

/** One log a player sent from the mod, as plain text. Site admins only. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const log = (await currentUser())?.role === 'ADMIN' && /^[a-z0-9]{10,40}$/.test(id) ? await prisma.modLog.findUnique({ where: { id }, select: { code: true, text: true } }) : null;
  if (!log) return new Response('Not found', { status: 404 });
  return new Response(await logText(log.text), {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': `inline; filename="onefifteen-${log.code}.txt"`,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    },
  });
}
