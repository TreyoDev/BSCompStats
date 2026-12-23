import { ImageResponse } from 'next/og';
import { onColor } from '@/components/ui';
import { HEAD, OG_COLORS, OG_SIZE, OgFrame, OgLogo, OgStat, ogLogo, ogOptions } from '@/lib/og';
import { getTournamentSummary } from '@/server/summaries';
import SiteImage from '../../opengraph-image';

export const dynamic = 'force-dynamic';
export const size = OG_SIZE;
export const contentType = 'image/png';
export const alt = 'Tournament overview';

export default async function Image({ params }: { params: Promise<{ slug: string }> | { slug: string } }) {
  const { slug } = await params;
  const t = await getTournamentSummary(slug);
  if (!t) return SiteImage();

  const teams = await Promise.all(t.teams.slice(0, 8).map(async (team) => ({ ...team, logo: await ogLogo(team.logo) })));
  return new ImageResponse(
    await OgFrame({
      status: t.liveCount ? `${t.liveCount} in play` : undefined,
      children: [
        <div key="title" style={{ display: 'flex', flexDirection: 'column', flex: 1, justifyContent: 'center' }}>
          <div style={{ display: 'flex', fontSize: t.name.length > 28 ? 54 : 68, lineHeight: 1.15, ...HEAD }}>{t.name}</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', marginTop: 28 }}>
            {teams.map((team) => (
              <div
                key={team.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  height: 56,
                  marginRight: 12,
                  marginBottom: 12,
                  padding: '0 20px',
                  borderRadius: 12,
                  border: '2px solid rgba(255,255,255,0.18)',
                  backgroundColor: team.color,
                  color: onColor(team.color),
                  fontSize: 26,
                  fontWeight: 700,
                }}
              >
                <OgLogo logo={team.logo} size={34} color={onColor(team.color)} />
                {team.name}
              </div>
            ))}
            {t.teams.length > 8 ? (
              <div style={{ display: 'flex', alignItems: 'center', height: 56, fontSize: 26, color: OG_COLORS.muted }}>+{t.teams.length - 8} more</div>
            ) : null}
          </div>
          {t.results[0] ? (
            <div style={{ display: 'flex', marginTop: 10, fontSize: 28, color: OG_COLORS.muted }}>Latest: {t.results[0]}</div>
          ) : null}
        </div>,
        <div key="facts" style={{ display: 'flex' }}>
          <OgStat label="teams" value={String(t.teams.length)} />
          <OgStat label="players" value={String(t.players)} />
          <OgStat label="map pools" value={String(t.pools.length)} />
          <OgStat label="matches" value={String(t.liveCount + t.finishedCount)} />
        </div>,
      ],
    }),
    await ogOptions(),
  );
}
