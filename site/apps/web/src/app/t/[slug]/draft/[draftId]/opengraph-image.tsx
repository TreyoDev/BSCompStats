import { ImageResponse } from 'next/og';
import { matchColors, onColor } from '@/components/ui';
import { HEAD, OG_COLORS, OG_SIZE, OgFrame, OgLogo, OgNote, ogLogo, ogOptions } from '@/lib/og';
import { getDraftSummary } from '@/server/summaries';
import SiteImage from '../../../../opengraph-image';

export const dynamic = 'force-dynamic';
export const size = OG_SIZE;
export const contentType = 'image/png';
export const alt = "Captains' draft";

type Params = { slug: string; draftId: string };

export default async function Image({ params }: { params: Promise<Params> | Params }) {
  const { slug, draftId } = await params;
  const draft = await getDraftSummary(slug, draftId);
  if (!draft) return SiteImage();

  const [logoA, logoB] = await Promise.all([ogLogo(draft.teamA.logo), ogLogo(draft.teamB.logo)]);
  const [teamA, teamB] = matchColors(draft.teamA, draft.teamB);
  const side = (team: typeof teamA, logo: string | null, arrow: 'down' | 'up') => (
    <OgNote color={team.color} arrow={arrow}>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '100%' }}>
        <div style={{ display: 'flex', alignItems: 'center' }}>
          <OgLogo logo={logo} size={56} color={onColor(team.color)} />
          <div style={{ display: 'flex', maxWidth: logo ? 390 : 470, textAlign: 'center', fontSize: team.name.length > 16 ? 34 : 44, lineHeight: 1.15, ...HEAD }}>{team.name}</div>
        </div>
        {team.players.slice(0, 5).map((name, i) => (
          <div key={name} style={{ display: 'flex', marginTop: 6, fontSize: 28, fontWeight: i === 0 ? 700 : 500 }}>
            {i === 0 ? `${name} (captain)` : name}
          </div>
        ))}
        {team.players.length > 5 ? <div style={{ display: 'flex', marginTop: 6, fontSize: 24 }}>+{team.players.length - 5} more</div> : null}
      </div>
    </OgNote>
  );

  return new ImageResponse(
    await OgFrame({
      eyebrow: draft.tournamentName,
      status: "Captains' draft",
      children: [
        <div key="sides" style={{ display: 'flex', flex: 1 }}>
          {side(teamA, logoA, 'down')}
          <div style={{ display: 'flex', width: 20 }} />
          {side(teamB, logoB, 'up')}
        </div>,
        <div key="status" style={{ display: 'flex', flexDirection: 'column', marginTop: 20 }}>
          <div style={{ display: 'flex', fontSize: 28, fontWeight: 700 }}>{draft.status}</div>
          {draft.available.length > 0 ? (
            <div style={{ display: 'flex', marginTop: 4, fontSize: 22, color: OG_COLORS.muted }}>
              Still available: {draft.available.slice(0, 8).join(', ')}
              {draft.available.length > 8 ? ` +${draft.available.length - 8}` : ''}
            </div>
          ) : null}
        </div>,
      ],
    }),
    await ogOptions(),
  );
}
