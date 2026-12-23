import { ImageResponse } from 'next/og';
import { HEAD, OG_COLORS, OG_SIZE, OgFrame, loadImage, ogOptions } from '@/lib/og';
import { getPoolSummary } from '@/server/summaries';
import SiteImage from '../../../../opengraph-image';

export const dynamic = 'force-dynamic';
export const size = OG_SIZE;
export const contentType = 'image/png';
export const alt = 'Map pool leaderboard';

type Params = { slug: string; poolId: string };

export default async function Image({ params }: { params: Promise<Params> | Params }) {
  const { slug, poolId } = await params;
  const pool = await getPoolSummary(slug, poolId);
  if (!pool) return SiteImage();

  const maps = pool.maps.slice(0, 8);
  const covers = await Promise.all(maps.map((m) => loadImage(m.cover)));

  return new ImageResponse(
    await OgFrame({
      eyebrow: pool.tournamentName,
      children: [
        <div key="title" style={{ display: 'flex', fontSize: pool.name.length > 24 ? 46 : 58, lineHeight: 1.15, ...HEAD }}>{pool.name}</div>,
        <div key="facts" style={{ display: 'flex', marginTop: 4, fontSize: 26, color: OG_COLORS.muted }}>{pool.facts}</div>,
        <div key="maps" style={{ display: 'flex', marginTop: 18 }}>
          {maps.map((map, i) => (
            <div key={i} style={{ display: 'flex', marginRight: 14 }}>
            <div
                            style={{
                display: 'flex',
                width: 110,
                height: 110,
                borderRadius: 14,
                overflow: 'hidden',
                border: `2px solid ${OG_COLORS.edge}`,
                backgroundColor: OG_COLORS.raised,
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 15,
                color: OG_COLORS.muted,
                textAlign: 'center',
                padding: covers[i] ? 0 : 6,
              }}
            >
              {covers[i] ? <img src={covers[i]!} width={110} height={110} style={{ objectFit: 'cover' }} /> : map.name.slice(0, 20)}
            </div>
            </div>
          ))}
        </div>,
        <div key="leaders" style={{ display: 'flex', flexDirection: 'column', flex: 1, justifyContent: 'flex-end' }}>
          {pool.leaders.length === 0 ? (
            <div style={{ display: 'flex', fontSize: 30, color: OG_COLORS.muted }}>No scores yet.</div>
          ) : (
            pool.leaders.slice(0, 4).map((leader, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', height: 54, fontSize: 32, borderTop: `2px solid ${OG_COLORS.raised}` }}>
                <div style={{ display: 'flex', width: 44, color: OG_COLORS.muted }}>{i + 1}</div>
                <div style={{ display: 'flex', width: 24, height: 24, borderRadius: 6, marginRight: 16, border: '1px solid rgba(255,255,255,0.3)', backgroundColor: leader.color }} />
                <div style={{ display: 'flex', fontWeight: 700 }}>{leader.name}</div>
                <div style={{ display: 'flex', flex: 1, marginLeft: 16, fontSize: 24, color: OG_COLORS.muted }}>{leader.team && leader.team !== leader.name ? leader.team : ''}</div>
                <div style={{ display: 'flex', color: OG_COLORS.muted, marginRight: 24, fontSize: 24 }}>
                  {leader.played}/{pool.maps.length} maps
                </div>
                <div style={{ display: 'flex', ...HEAD }}>{(leader.average * 100).toFixed(2)}%</div>
              </div>
            ))
          )}
        </div>,
      ],
    }),
    await ogOptions(),
  );
}
