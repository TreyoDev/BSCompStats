import Link from 'next/link';
import { redirect } from 'next/navigation';
import { prisma } from '@bscs/db';
import { AccountRow as Row, outLink as out, place } from '@/components/account-row';
import { Avatar, Button, FormError, PageHeader, Panel } from '@/components/ui';
import { hasBeatLeaderAuth, hasDiscordAuth, hasScoreSaberAuth } from '@/lib/env';
import { findMyScoreSaber, linkSignIn, signOutHere } from '@/server/account-actions';
import { currentUser, viewingAs } from '@/server/session';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Account' };

/** A phone has room for the button or the reason, not both. */
const NotLinked = ({ why }: { why: string }) => <>Not linked<span className="hidden sm:inline">. {why}</span></>;

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ error?: string; done?: string }> }) {
  const { error, done } = await searchParams;
  const user = await currentUser();
  if (!user) redirect('/signin?next=/account');
  const [accounts, players, asOther] = await Promise.all([
    prisma.account.findMany({ where: { userId: user.id }, select: { provider: true } }),
    prisma.player.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true, avatar: true, beatLeaderId: true, scoreSaberId: true, rank: true, ssRank: true } }),
    viewingAs(),
  ]);
  const has = new Set(accounts.map((a) => a.provider));
  const signIns = [
    { id: 'beatleader', name: 'BeatLeader', on: hasBeatLeaderAuth, why: 'It ties your scores and your teams to you.' },
    { id: 'discord', name: 'Discord', on: hasDiscordAuth, why: 'It is another way to sign in.' },
    ...(hasScoreSaberAuth || has.has('scoresaber') ? [{ id: 'scoresaber', name: 'ScoreSaber', on: hasScoreSaberAuth, why: 'It ties your ScoreSaber profile to you.' }] : []),
  ];

  return (
    <div className="max-w-2xl space-y-6">
      <PageHeader title={user.name ?? 'Your account'} meta="Your account" media={<Avatar src={user.image} name={user.name ?? '?'} size={56} />} actions={<form action={signOutHere} className="sm:hidden"><Button type="submit" variant="ghost">Sign out</Button></form>} />
      <FormError message={error} />
      {done === 'scoresaber' && <p role="status" className="rounded-lg border border-edge bg-raised/50 px-4 py-2 text-sm">ScoreSaber linked. If you are on a team, your scores follow in a few minutes.</p>}

      <Panel title="Sign-ins" subtitle="Any of these gets you into this account">
        <ul className="-my-2 divide-y divide-edge text-sm">
          {signIns.map((s) => (
            <Row
              key={s.id}
              name={s.name}
              action={
                !has.has(s.id) && s.on && !asOther && (
                  <form action={linkSignIn}>
                    <input type="hidden" name="provider" value={s.id} />
                    <Button type="submit">Link {s.name}</Button>
                  </form>
                )
              }
            >
              {has.has(s.id) ? 'Linked' : <NotLinked why={s.why} />}
            </Row>
          ))}
        </ul>
      </Panel>

      {players.length === 0 ? (
        <Panel title="Player">
          <p className="text-sm text-muted">You have no player yet. Link BeatLeader above and yours is found or made.</p>
        </Panel>
      ) : (
        players.map((p) => (
          <Panel key={p.id} title={<span className="flex items-center gap-2"><Avatar src={p.avatar} name={p.name} size={24} /> {p.name}</span>} subtitle="Where your scores come from">
            <ul className="-my-2 divide-y divide-edge text-sm">
              <Row name="BeatLeader">
                <a href={`https://beatleader.com/u/${p.beatLeaderId}`} target="_blank" rel="noreferrer" className={out}>Profile</a>{place(p.rank)}
              </Row>
              <Row
                name="ScoreSaber"
                action={
                  !p.scoreSaberId && (
                    <form action={findMyScoreSaber}>
                      <input type="hidden" name="playerId" value={p.id} />
                      <Button type="submit">Find my ScoreSaber</Button>
                    </form>
                  )
                }
              >
                {p.scoreSaberId ? (
                  <><a href={`https://scoresaber.com/u/${p.scoreSaberId}`} target="_blank" rel="noreferrer" className={out}>Profile</a>{place(p.ssRank)}</>
                ) : (
                  <NotLinked why="We look it up through your BeatLeader." />
                )}
              </Row>
            </ul>
          </Panel>
        ))
      )}

      <Panel title="More">
        <ul className="-my-2 divide-y divide-edge text-sm">
          <Row name="Your game"><Link href="/account/game" className={out}>Link Beat Saber to you</Link></Row>
          <Row name="API keys"><Link href="/account/api-keys" className={out}>For overlays and control apps</Link></Row>
        </ul>
      </Panel>
    </div>
  );
}
