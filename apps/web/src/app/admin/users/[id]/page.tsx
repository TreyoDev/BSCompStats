import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { prisma } from '@bscs/db';
import { AccountRow as Row, outLink as out, place } from '@/components/account-row';
import { ConfirmButton } from '@/components/confirm-button';
import { LinkedGames } from '@/components/linked-games';
import { MergeButton } from '@/components/merge-button';
import { PlayerPicker } from '@/components/roster-controls';
import { Avatar, Badge, Button, Field, FormError, PageHeader, Panel, inputClass } from '@/components/ui';
import { adminGivePlayer, adminLinkScoreSaber, adminRemoveScoreSaber, adminSaveIds, adminSearchPlayers, adminSearchScoreSaber, adminTakePlayer } from '@/server/actions';
import { startViewAs } from '@/server/admin-actions';
import { gamesOf } from '@/server/mod';
import { adminLinkGame, adminUnlinkGame } from '@/server/mod-actions';
import { everyone } from '@/server/people';
import { realUser } from '@/server/session';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'User' };

const PLAYER = {
  id: true, name: true, avatar: true, beatLeaderId: true, scoreSaberId: true, rank: true, ssRank: true, discordId: true, taPlatformId: true,
  teamMembers: { orderBy: { team: { createdAt: 'desc' } }, select: { id: true, role: true, team: { select: { id: true, name: true, division: { select: { tournament: { select: { slug: true, name: true } } } } } } } },
} as const;
const DONE: Record<string, string> = { saved: 'Saved.', merged: 'Merged. They are one person now.', game: 'Game linked. It shows their name in a moment.' };
const small = 'inline-flex h-9 items-center rounded-lg border border-edge bg-raised/60 px-3 text-sm font-medium hover:border-faint hover:bg-raised disabled:opacity-60';

/** Someone's account as a site admin sees it, with everything that can be filled in for them. `id` is a user's, or a player's who never signed in. */
export default async function AdminUserPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; done?: string; same?: string }> }) {
  const admin = await realUser();
  if (admin?.role !== 'ADMIN') notFound();
  const [{ id }, { error, done, same }] = await Promise.all([params, searchParams]);

  const user = await prisma.user.findUnique({ where: { id }, select: { id: true, name: true, image: true, role: true, accounts: { select: { provider: true, providerAccountId: true } }, players: { orderBy: { createdAt: 'asc' }, select: PLAYER } } });
  const alone = user ? null : await prisma.player.findUnique({ where: { id }, select: { ...PLAYER, userId: true } });
  if (!user && !alone) notFound();
  if (alone?.userId) redirect(`/admin/users/${alone.userId}`);
  const players = user?.players ?? [alone!];
  const games = await Promise.all(players.map((p) => gamesOf([p.id])));
  const word = same?.trim().toLowerCase();
  const others = word ? (await everyone()).map((p) => p.shown).filter((p) => p.id !== id && p.find.includes(word)).slice(0, 8) : [];
  const name = user?.name ?? players[0]?.name ?? 'Unnamed user';
  const signIn = new Map(user?.accounts.map((a) => [a.provider, a.providerAccountId]));

  return (
    <div className="max-w-2xl space-y-6">
      <PageHeader
        crumbs={[{ label: 'Users', href: '/admin/users' }]}
        title={name}
        meta={user ? (user.role === 'ADMIN' ? 'Site admin' : 'Has an account') : 'Has never signed in'}
        media={<Avatar src={user?.image ?? players[0]?.avatar} name={name} size={56} />}
        actions={user && user.id !== admin.id && (
          <form action={startViewAs}>
            <input type="hidden" name="userId" value={user.id} />
            <Button type="submit" variant="ghost">View the site as them</Button>
          </form>
        )}
      />
      <FormError message={error} />
      {done && DONE[done] && <p role="status" className="rounded-lg border border-edge bg-raised/50 px-4 py-2 text-sm">{DONE[done]}</p>}

      {user && (
        <Panel title="Sign-ins" subtitle="Only they can add one, from their own account page">
          <ul className="-my-2 divide-y divide-edge text-sm">
            {[['beatleader', 'BeatLeader'], ['discord', 'Discord'], ['scoresaber', 'ScoreSaber']].filter(([k]) => k !== 'scoresaber' || signIn.has(k)).map(([k, label]) => (
              <Row key={k} name={label!}>{signIn.has(k!) ? <>Linked <span className="tabular text-faint">{signIn.get(k!)}</span></> : 'Not linked'}</Row>
            ))}
          </ul>
        </Panel>
      )}

      {user && players.length === 0 && (
        <Panel title="Player" subtitle="They signed in without BeatLeader, so the site does not know which player they are">
          <PlayerPicker title={`Who is ${name}?`} label="Choose their player" compact className={small} initialQuery={user.name ?? ''} search={adminSearchPlayers} add={adminGivePlayer.bind(null, user.id)} />
        </Panel>
      )}

      {players.map((p, i) => (
        <Panel
          key={p.id}
          title={<span className="flex items-center gap-2"><Avatar src={p.avatar} name={p.name} size={24} /> {p.name}</span>}
          subtitle="Their player: scores, teams and game"
          actions={user && (
            <form action={adminTakePlayer}>
              <input type="hidden" name="playerId" value={p.id} />
              <ConfirmButton question={`Take ${p.name} off this account?\n\nThe player keeps their teams and scores, but this account no longer acts as them. Signing in with their BeatLeader puts it back.`} className="text-xs text-muted underline decoration-faint underline-offset-2 hover:text-ink">
                Wrong player
              </ConfirmButton>
            </form>
          )}
        >
          <ul className="-my-2 divide-y divide-edge text-sm">
            <Row name="BeatLeader"><a href={`https://beatleader.com/u/${p.beatLeaderId}`} target="_blank" rel="noreferrer" className={out}>Profile</a>{place(p.rank)}</Row>
            <Row
              name="ScoreSaber"
              action={
                <span className="flex items-center gap-3">
                  {p.scoreSaberId && (
                    <form action={adminRemoveScoreSaber}>
                      <input type="hidden" name="playerId" value={p.id} />
                      <ConfirmButton question={`Remove ${p.name}'s ScoreSaber?\n\nTheir ScoreSaber scores no longer count here until it is linked again.`} className="text-xs text-muted underline decoration-faint underline-offset-2 hover:text-ink">Remove</ConfirmButton>
                    </form>
                  )}
                  <PlayerPicker title={`${p.name} on ScoreSaber`} label={p.scoreSaberId ? 'Change' : 'Link ScoreSaber'} platforms={['scoresaber']} compact className={small} initialQuery={p.name} search={adminSearchScoreSaber} add={adminLinkScoreSaber.bind(null, p.id)} />
                </span>
              }
            >
              {p.scoreSaberId ? <><a href={`https://scoresaber.com/u/${p.scoreSaberId}`} target="_blank" rel="noreferrer" className={out}>Profile</a>{place(p.ssRank)}</> : 'Not linked'}
            </Row>
            <li className="flex flex-wrap items-baseline gap-x-4 gap-y-2 py-4">
              <span className="w-24 font-medium">Teams</span>
              <ul className="min-w-0 flex-1 space-y-1.5 text-muted">
                {p.teamMembers.length === 0 && <li>None</li>}
                {p.teamMembers.map((m) => (
                  <li key={m.id}>
                    <Link href={`/t/${m.team.division.tournament.slug}/teams?team=${m.team.id}`} className={out}>{m.team.name}</Link> in {m.team.division.tournament.name} {m.role === 'CAPTAIN' && <Badge tone="accent">Captain</Badge>}
                  </li>
                ))}
              </ul>
            </li>
            <li className="flex flex-wrap items-baseline gap-x-4 gap-y-2 py-4">
              <span className="w-24 font-medium">Game</span>
              <div className="min-w-0 flex-1 space-y-3">
                {games[i]!.length > 0 && <LinkedGames games={games[i]!} action={adminUnlinkGame} hidden={{ playerId: p.id, back: id }} manages="show" />}
                <form action={adminLinkGame} className="flex flex-wrap items-center gap-2">
                  <input type="hidden" name="playerId" value={p.id} />
                  <input type="hidden" name="back" value={id} />
                  <span className="w-36"><input name="code" required maxLength={12} placeholder="Game code" autoComplete="off" spellCheck={false} aria-label="Code in their game" className={inputClass} /></span>
                  <Button type="submit" variant="ghost">Link game</Button>
                </form>
              </div>
            </li>
            <li className="py-4">
              <form action={adminSaveIds} className="space-y-3">
                <input type="hidden" name="playerId" value={p.id} />
                <input type="hidden" name="back" value={id} />
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Discord user ID" hint={signIn.has('discord') ? 'Blank: the one they sign in with' : 'For the stream bot'}>
                    <input name="discordId" defaultValue={p.discordId ?? ''} inputMode="numeric" autoComplete="off" placeholder={signIn.get('discord') ?? ''} className={`${inputClass} tabular`} />
                  </Field>
                  <Field label="TournamentAssistant ID" hint="Blank: their BeatLeader ID">
                    <input name="taPlatformId" defaultValue={p.taPlatformId ?? ''} autoComplete="off" placeholder={p.beatLeaderId} className={`${inputClass} tabular`} />
                  </Field>
                </div>
                <Button type="submit">Save IDs</Button>
              </form>
            </li>
          </ul>
        </Panel>
      ))}

      <Panel title="Listed twice?" subtitle={`Find ${name}'s other entry to make them one person`}>
        <form className="flex items-center gap-2">
          <span className="w-56"><input type="search" name="same" required defaultValue={same} placeholder="Name, team or ID" aria-label="Their other entry" className={inputClass} /></span>
          <Button type="submit" variant="ghost">Search</Button>
        </form>
        {word && (
          <ul className="mt-3 divide-y divide-edge text-sm">
            {others.length === 0 && <li className="py-3 text-muted">Nobody else found.</li>}
            {others.map((p) => (
              <li key={p.id} className="flex min-h-14 items-center gap-3 py-2">
                <Avatar src={p.avatar} name={p.name} size={28} />
                <span className="min-w-0 flex-1">
                  <Link href={`/admin/users/${p.id}`} className="block truncate font-medium hover:underline">{p.name}</Link>
                  <span className="block truncate text-xs text-muted">{p.signedIn ? 'Has an account' : 'Never signed in'}{p.teams && ` · ${p.teams}`}</span>
                </span>
                <MergeButton keep={{ id, name }} gone={p} />
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
