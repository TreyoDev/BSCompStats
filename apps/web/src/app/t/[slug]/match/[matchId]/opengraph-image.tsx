import { ImageResponse } from 'next/og';
import { matchColors, onColor } from '@/components/ui';
import { HEAD, OG_COLORS, OG_SIZE, OgFrame, OgLogo, OgNote, loadImage, ogLogo, ogOptions } from '@/lib/og';
import { getMatchSummary } from '@/server/summaries';
import SiteImage from '../../../../opengraph-image';

export const dynamic = 'force-dynamic';
export const size = OG_SIZE;
export const contentType = 'image/png';
export const alt = 'Match scoreboard';

type Params = { slug: string; matchId: string };

export default async function Image({ params }: { params: Promise<Params> | Params }) {
  const { slug, matchId } = await params;
  const match = await getMatchSummary(slug, matchId);
  if (!match) return SiteImage();

  const maps = match.maps.slice(0, 7);
  const [covers, logoA, logoB] = await Promise.all([
    Promise.all(maps.map((m) => loadImage(m.cover))),
    ogLogo(match.teamA.logo),
    ogLogo(match.teamB.logo),
  ]);
  const [teamA, teamB] = matchColors(match.teamA, match.teamB);
  const started = match.tally.a + match.tally.b > 0 || match.state === 'COMPLETE';

  const side = (team: typeof teamA, logo: string | null, score: number, arrow: 'down' | 'up') => {
    return (
      <OgNote color={team.color} arrow={arrow}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '100%' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 96 }}>
            <OgLogo logo={logo} size={64} color={onColor(team.color)} />
            <div style={{ display: 'flex', maxWidth: logo ? 400 : 470, textAlign: 'center', fontSize: team.name.length > 22 ? 34 : team.name.length > 9 ? 40 : 52, lineHeight: 1.15, ...HEAD }}>
              {team.name}
            </div>
          </div>
          {started ? (
            <div style={{ display: 'flex', fontSize: 128, lineHeight: 1.1, ...HEAD }}>{score}</div>
          ) : (
            <div style={{ display: 'flex', marginTop: 16, fontSize: 26, fontWeight: 700, textAlign: 'center' }}>{team.players.slice(0, 5).join(', ')}</div>
          )}
        </div>
      </OgNote>
    );
  };

  const status = match.state === 'COMPLETE' ? (match.winnerName ? 'Final' : 'Drawn') : match.state === 'PLAYING' ? 'In play' : 'Pick and ban';
  return new ImageResponse(
    await OgFrame({
      eyebrow: match.tournamentName,
      status,
      children: [
        <div key="sides" style={{ display: 'flex', flex: 1 }}>
          {side(teamA, logoA, match.tally.a, 'down')}
          <div style={{ display: 'flex', width: 20 }} />
          {side(teamB, logoB, match.tally.b, 'up')}
        </div>,
        <div key="maps" style={{ display: 'flex', alignItems: 'center', marginTop: 24, height: 104 }}>
          {maps.map((map, i) => (
            <div key={i} style={{ display: 'flex', marginRight: 12 }}>
            <div
                            style={{
                display: 'flex',
                width: 104,
                height: 104,
                borderRadius: 14,
                overflow: 'hidden',
                border: `2px solid ${map.isTiebreaker ? '#ffa06b' : OG_COLORS.edge}`,
                backgroundColor: OG_COLORS.raised,
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 15,
                color: OG_COLORS.muted,
                textAlign: 'center',
                padding: covers[i] ? 0 : 6,
              }}
            >
              {covers[i] ? <img src={covers[i]!} width={104} height={104} style={{ objectFit: 'cover' }} /> : map.name.slice(0, 20)}
            </div>
            </div>
          ))}
          <div style={{ display: 'flex', flex: 1, justifyContent: 'flex-end', textAlign: 'right', fontSize: 28, fontWeight: 700 }}>
            {match.winnerName ? `${match.winnerName} won` : started ? '' : match.poolName}
          </div>
        </div>,
      ],
    }),
    await ogOptions(),
  );
}
