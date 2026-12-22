import { ImageResponse } from 'next/og';
import { prisma } from '@bscs/db';
import { HEAD, OG_COLORS, OG_SIZE, OgFrame, OgStat, ogOptions } from '@/lib/og';

export const dynamic = 'force-dynamic';
export const size = OG_SIZE;
export const contentType = 'image/png';
export const alt = 'One Fifteen - Beat Saber tournaments, map pools and live matches';

/** The site's own card. Also what any private or missing page falls back to. */
export default async function Image() {
  const [tournaments, matches] = await Promise.all([
    prisma.tournament.count({ where: { isPublic: true } }),
    prisma.match.count({ where: { tournament: { isPublic: true } } }),
  ]);

  return new ImageResponse(
    await OgFrame({
      children: [
        <div key="title" style={{ display: 'flex', flexDirection: 'column', flex: 1, justifyContent: 'center' }}>
          <div style={{ display: 'flex', fontSize: 72, lineHeight: 1.1, ...HEAD }}>Beat Saber tournaments</div>
          <div style={{ display: 'flex', marginTop: 20, fontSize: 34, color: OG_COLORS.muted }}>
            Map pools, live scores, pick and ban, and match results.
          </div>
        </div>,
        <div key="facts" style={{ display: 'flex' }}>
          <OgStat label={tournaments === 1 ? 'tournament' : 'tournaments'} value={String(tournaments)} />
          <OgStat label={matches === 1 ? 'match' : 'matches'} value={String(matches)} />
        </div>,
      ],
    }),
    await ogOptions(),
  );
}
