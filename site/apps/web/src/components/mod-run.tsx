import { runMap, setAutoStart } from '@/server/mod-actions';
import type { MatchRuns } from '@/server/mod';
import { Badge } from './ui';
import { ConfirmButton } from './confirm-button';

const WORDS: Record<string, string> = {
  waiting: 'waiting', downloading: 'downloading', loading: 'loading', loaded: 'has the map', entering: 'going in', ready: 'ready',
  playing: 'playing', finished: 'finished', failed: 'could not load it', left: 'left the song', lost: 'gone',
};
const PHASES: Record<string, string> = { loading: 'Loading', entering: 'Getting ready', playing: 'Playing', done: 'Played', stopped: 'Stopped' };
const SOURCES = { TA: 'TournamentAssistant', AUTO: 'BeatLeader', MOD: 'The mod' };
const points = (n: number) => n.toLocaleString('en-US');
const button = 'inline-flex h-8 items-center rounded-lg border border-edge bg-raised/60 px-3 text-xs font-medium text-ink transition hover:border-faint';
const main = 'inline-flex h-8 items-center rounded-lg bg-note-blue px-3 text-xs font-semibold text-white transition hover:brightness-110';

/** One map of a match, in the players' games: load it for everyone, start it, stop it. For organisers. */
export function ModRun({
  matchId, autoStart, matchMapId, mapName, attempt, lineup, playerName, runs, scoresClosed, matchOver, isNext,
}: {
  matchId: string;
  /** The match's maps start by themselves once everyone has pressed Ready. */
  autoStart: boolean;
  matchMapId: string;
  mapName: string;
  /** The go being played: 1, or the latest replay's. */
  attempt: number;
  lineup: string[];
  playerName: (id: string) => string;
  runs: MatchRuns;
  scoresClosed: boolean;
  matchOver: boolean;
  isNext: boolean;
}) {
  const run = runs.newest.get(matchMapId);
  // nobody here plays with the mod: nothing to show
  if (!run && (scoresClosed || !lineup.some((id) => runs.linked.has(id)))) return null;
  const open = run != null && ['loading', 'entering', 'playing'].includes(run.phase);
  if (matchOver && !open) return null;
  const waited = run?.players.filter((p) => !p.waived) ?? [];
  // the same rule as startRun's: ready, and connected to hear the start
  const waitedFor = waited.filter((p) => p.state !== (run?.phase === 'loading' ? 'loaded' : 'ready') || !p.deviceId || !runs.onlineGames.has(p.deviceId));
  const press = (what: string, label: string, className = button, question?: string) => (
    <form action={runMap}>
      <input type="hidden" name="matchMapId" value={matchMapId} />
      <input type="hidden" name="runId" value={run?.id ?? ''} />
      <input type="hidden" name="do" value={what} />
      {question ? <ConfirmButton question={question} className={className}>{label}</ConfirmButton> : <button type="submit" className={className}>{label}</button>}
    </form>
  );

  return (
    <section aria-label={`${mapName} in the players' games`} className="space-y-2 rounded-lg border border-edge bg-raised/30 p-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">In the game</span>
        {run && <Badge tone={run.phase === 'playing' ? 'accent' : run.phase === 'done' ? 'win' : undefined}>{PHASES[run.phase] ?? run.phase}</Badge>}
        <span className="ml-auto flex flex-wrap gap-2">
          {!open && !scoresClosed && (!run || run.phase === 'stopped') && press('load', 'Load map', isNext ? main : button)}
          {run?.phase === 'loading' && press('start', 'Start', waitedFor.length ? button : main)}
          {(run?.phase === 'loading' || run?.phase === 'entering') && waitedFor.length > 0 && waitedFor.length < waited.length &&
            press('anyway', 'Start without them', button, `Start ${mapName} without ${waitedFor.map((p) => playerName(p.playerId)).join(', ')}?\n\nThey do not play this time.`)}
          {open && press('stop', 'Stop', button, `Stop ${mapName} for everyone?\n\nWhoever is in the song leaves it${scoresClosed ? '. The scores are final and stay.' : ', and nothing from this start counts.'}`)}
          {run && !scoresClosed && (run.phase !== 'stopped' || (run.attempt === attempt && runs.scored(matchMapId, attempt))) &&
            press('restart', 'Restart', button, `Restart ${mapName}?\n\nEveryone loads it again and plays it from the beginning. Every score of this go is taken back, typed ones too.`)}
        </span>
      </div>
      {!run && isNext && <p className="text-muted">Loads by itself a few seconds after the pick, once both lineups are set and somebody&apos;s game is connected.</p>}
      {!scoresClosed && !matchOver && (isNext || run?.phase === 'loading') && (
        <form action={setAutoStart} className="flex flex-wrap items-center gap-2 text-muted">
          <input type="hidden" name="matchId" value={matchId} />
          <input type="hidden" name="on" value={String(!autoStart)} />
          {autoStart ? 'Starts by itself once everyone has pressed Ready in the game.' : 'You start it. Players can press Ready in the game.'}
          <button type="submit" className="underline decoration-faint underline-offset-2 hover:text-ink">{autoStart ? 'Start it by hand' : 'Start when everyone is ready'}</button>
        </form>
      )}
      <ul className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
        {(run && (open || run.phase === 'done') ? run.players.map((p) => p.playerId) : [...new Set(lineup)]).map((id) => {
          const p = open || run?.phase === 'done' ? run?.players.find((x) => x.playerId === id) : undefined;
          const online = p?.deviceId && open ? runs.onlineGames.has(p.deviceId) : runs.online.has(id);
          const gone = p?.counted && run && !runs.scored(matchMapId, run.attempt, id);
          const refused = p?.notCounted || gone ? (p.result as { shownScore?: number; failed?: boolean } | null) : null;
          const other = run && runs.other(matchMapId, id, run.attempt);
          return (
            <li key={id} className="flex min-w-0 items-baseline gap-2">
              <span aria-hidden className={online ? 'text-green-300' : 'text-faint'}>●</span>
              <span className="max-w-[10rem] shrink-0 truncate font-medium">{playerName(id)}</span>
              <span className={p?.state === 'failed' || p?.notCounted || gone ? 'text-red-300' : 'text-muted'}>
                {!online && p?.state !== 'finished' ? (runs.linked.has(id) ? 'not connected' : 'no game linked') : p ? (p.waived && open ? 'left out' : (run?.phase === 'loading' && p.readied ? 'ready' : (WORDS[p.state] ?? p.state))) : 'connected'}
                {p?.error ? `: ${p.error}` : ''}
                {p?.notCounted ? `. Not counted: ${p.notCounted}` : ''}
                {gone ? '. Their score was removed.' : ''}
                {refused?.shownScore ? ` They had ${points(refused.shownScore)}${refused.failed ? ', failed' : ''}.` : ''}
                {other ? `. ${SOURCES[other.source]} also reported ${points(other.failed ? Math.round(other.score / 2) : other.score)}${other.failed ? ', failed' : ''}. That does not count.` : ''}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
