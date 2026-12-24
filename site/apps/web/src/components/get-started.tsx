import Link from 'next/link';
import { prisma } from '@bscs/db';
import { Button, FormError, inputClass, Panel } from '@/components/ui';
import { gamesOf } from '@/server/mod';
import { linkMyGame } from '@/server/mod-actions';
import { currentUser } from '@/server/session';

const RELEASES = 'https://github.com/TreyoDev/one-fifteen/releases/latest';
const big = 'inline-flex h-10 items-center rounded-lg bg-note-blue px-4 text-sm font-bold text-white transition hover:brightness-115';
const link = 'underline decoration-faint underline-offset-2 hover:decoration-ink';

/** Where the code is typed that the game shows. `back`: the page it is on. */
export function CodeForm({ back }: { back: string }) {
  return (
    <form action={linkMyGame} className="flex flex-wrap items-center gap-3">
      <input type="hidden" name="back" value={back} />
      <span className="w-44"><input name="code" required maxLength={12} placeholder="ABC DEF" autoComplete="off" autoCapitalize="characters" spellCheck={false} aria-label="Code" className={`${inputClass} text-lg uppercase tracking-widest`} /></span>
      <Button type="submit">Link</Button>
    </form>
  );
}

export function LinkDone({ done }: { done?: string }) {
  const says = done === 'linked' ? 'Linked. The game shows your name in a moment.'
    : done === 'asked' ? 'Sent. Your account has no player of its own here, so an organiser says which player you are. The game links by itself then.'
    : null;
  return says && <p role="status" className="rounded-lg border border-edge bg-raised/50 px-4 py-2 text-sm">{says}</p>;
}

/** Everything between a link somebody was sent and a game that is ready: the mod, an account, the code. */
export async function GetStarted({ back, error, done }: { back: string; error?: string; done?: string }) {
  const user = await currentUser();
  const players = user ? await prisma.player.findMany({ where: { userId: user.id }, select: { id: true } }) : [];
  const games = await gamesOf(players.map((p) => p.id));
  const step = 'space-y-2.5 px-4 py-4';
  const head = 'font-head text-base';

  return (
    <div className="space-y-4">
      <FormError message={error} />
      <LinkDone done={done} />
      <Panel title="Get your game ready" subtitle="Beat Saber 1.40.8, PCVR or Quest" flush>
        <ol className="divide-y divide-edge text-sm">
          <li className={step}>
            <h3 className={head}>1. Download the mod</h3>
            <p className="flex flex-wrap gap-3">
              <a href={`${RELEASES}/download/OneFifteen-PC.zip`} className={big}>Download for PC</a>
              <a href={`${RELEASES}/download/OneFifteen-Quest.qmod`} className={big}>Download for Quest</a>
            </p>
            <ul className="space-y-1 text-muted">
              <li>PC: unpack it into your Beat Saber folder. You also need BSIPA, BeatSaberMarkupLanguage and SongCore.</li>
              <li>Quest: install it with your mod manager.</li>
              <li><a href={RELEASES} className={link}>What is new in this version</a></li>
            </ul>
          </li>
          <li className={step}>
            <h3 className={head}>2. Open One Fifteen in Beat Saber&apos;s menu</h3>
            <p className="text-muted">It shows a code. Leave it open.</p>
          </li>
          <li className={step} id="code">
            <h3 className={head}>3. Type the code here</h3>
            {user ? (
              <>
                {games.length > 0 && (
                  <p>
                    <span className="text-win">You are linked:</span>{' '}
                    {games.map((g) => `${g.platform === 'quest' ? 'Quest' : 'PC'}${g.online ? ', online' : ''}`).join('; ')}.{' '}
                    <Link href="/account/game" className={link}>Your games</Link>. Another one is linked the same way.
                  </p>
                )}
                <CodeForm back={back} />
                {players.length === 0 && (
                  <p className="text-muted">
                    Your account is not tied to a player yet, so an organiser has to say who you are. To skip that,{' '}
                    <Link href={`/signin?next=${encodeURIComponent(back)}`} className={link}>add your BeatLeader account</Link> first.
                  </p>
                )}
              </>
            ) : (
              <>
                <p className="text-muted">You need an account for that. Sign in with BeatLeader if you can: the site then knows which player you are.</p>
                <p><Link href={`/signin?next=${encodeURIComponent(back)}`} className={big}>Sign in or make an account</Link></p>
              </>
            )}
          </li>
        </ol>
      </Panel>
    </div>
  );
}
