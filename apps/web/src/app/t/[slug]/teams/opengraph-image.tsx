import { ImageResponse } from 'next/og';
import { onColor } from '@/components/ui';
import { HEAD, OG_COLORS, OG_SIZE, OgFrame, OgLogo, ogLogo, ogOptions } from '@/lib/og';
import { getTournamentSummary } from '@/server/summaries';
import SiteImage from '../../../opengraph-image';

export const dynamic = 'force-dynamic';
export const size = OG_SIZE;
export const contentType = 'image/png';
export const alt = 'Teams and rosters';

export default async function Image({ params }: { params: Promise<{ slug: string }> | { slug: string } }) {
  const { slug } = await params;
  const t = await getTournamentSummary(slug);
  if (!t) return SiteImage();

  const teams = await Promise.all(t.teams.slice(0, 8).map(async (team) => ({ ...team, logo: await ogLogo(team.logo) })));
  return new ImageResponse(
    await OgFrame({
      eyebrow: t.name,
      status: t.teams.length > 8 ? `8 of ${t.teams.length} teams` : undefined,
      children: (
        <div style={{ display: 'flex', flexWrap: 'wrap', alignContent: 'flex-start', justifyContent: 'space-between' }}>
          {teams.map((team) => (
            <div key={team.id} style={{ display: 'flex', flexDirection: 'column', width: 544, height: 112, marginBottom: 14, borderRadius: 14, overflow: 'hidden', backgroundColor: OG_COLORS.panel }}>
              <div style={{ display: 'flex', alignItems: 'center', height: 60, padding: '0 18px', fontSize: team.name.length > 24 ? 22 : 27, backgroundColor: team.color, color: onColor(team.color), ...HEAD }}>
                <OgLogo logo={team.logo} size={40} color={onColor(team.color)} />
                {team.name}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', height: 52, padding: '0 18px', fontSize: 24 }}>
                {team.members.slice(0, 3).map((m) => m.player.name).join(', ') || 'No players yet'}
                {team.members.length > 3 ? ` +${team.members.length - 3}` : ''}
              </div>
            </div>
          ))}
        </div>
      ),
    }),
    await ogOptions(),
  );
}
