import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import { HEAD, OG_COLORS, OG_SIZE, OgFrame, ogOptions } from '@/lib/og';
import { getTournamentSummary } from '@/server/summaries';

export const dynamic = 'force-dynamic';
export const size = OG_SIZE;
export const contentType = 'image/png';
export const alt = 'Download the One Fifteen mod for Beat Saber, for PC and Quest';

/** For the link players are sent: what to download, beside the mod's own room. The tournament is named only where anyone may see it. */
export default async function Image({ params }: { params: Promise<{ slug: string }> | { slug: string } }) {
  const tournament = await getTournamentSummary((await params).slug);
  const room = await readFile(join(process.cwd(), 'public/mod-room.png'));
  const pill = (text: string) => (
    <div style={{ display: 'flex', marginRight: 16, padding: '12px 30px', borderRadius: 16, backgroundColor: '#0f5bdc', color: '#ffffff', fontSize: 36, fontWeight: 700 }}>{text}</div>
  );
  return new ImageResponse(
    await OgFrame({
      eyebrow: tournament?.name,
      children: (
        <div style={{ display: 'flex', flex: 1, alignItems: 'center' }}>
          <div style={{ display: 'flex', flexDirection: 'column', width: 440 }}>
            <div style={{ display: 'flex', fontSize: 68, lineHeight: 1.15, ...HEAD }}>Download the mod</div>
            <div style={{ display: 'flex', marginTop: 20, fontSize: 32, color: OG_COLORS.muted }}>For Beat Saber 1.40.8</div>
            <div style={{ display: 'flex', marginTop: 32 }}>
              {pill('PC')}
              {pill('Quest')}
            </div>
          </div>
          {/* wider than what is left: it runs off the card, and what matters in it stays large enough to read */}
          <img src={`data:image/png;base64,${room.toString('base64')}`} width={832} height={416} style={{ marginLeft: 24, borderRadius: 24, border: `2px solid ${OG_COLORS.edge}` }} />
        </div>
      ),
    }),
    await ogOptions(),
  );
}
