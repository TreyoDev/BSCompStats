'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { preconnect } from 'react-dom';
import { biggestSwings, leadChanges, leadOverTime, standingAt, teamsAt, type Scoring, type WatchEvent } from '@bscs/core/match';
import type { ViewerFrame } from '@/server/watch';
import { Avatar, Panel, noteStyle, num } from './ui';

export interface WatchPlayer {
  key: string;
  name: string;
  avatar: string | null;
  /** What plays it; null where this run has no replay a page can show. */
  viewer: ViewerFrame | null;
  final: { score: number; accuracy: number; failed: boolean; misses: number | null };
  /** The run note by note; null where it could not be read. */
  run: { events: WatchEvent[]; /** Seconds; null when they did not fail. */ failedAt: number | null; misses: number; badCuts: number; bombs: number; walls: number; maxCombo: number; left: number | null; right: number | null } | null;
}
export interface WatchTeam {
  id: string;
  name: string;
  color: string;
  /** The colour as text. */
  ink: string;
  players: WatchPlayer[];
}

/** What a viewer last said of itself (chroviewer's broadcast-bridge.ts), and when. */
interface Said { time: number; playing: boolean; loaded: boolean; duration: number; at: number }

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const percent = (v: number) => `${(v * 100).toFixed(2)}%`;
const small = 'inline-flex h-9 items-center justify-center rounded-lg border border-edge bg-raised/60 px-3 text-sm font-medium hover:border-faint hover:bg-raised aria-pressed:border-faint aria-pressed:bg-raised';
const WAIT_MS = 25_000;
/** Slots of the second set of viewers start here. */
const SET = 100;
const mapFile = (hash: string) => `https://r2cdn.beatsaver.com/${hash.toLowerCase()}.zip`;

/**
 * Every player's replay of one map at once, on one clock, with the score as it stood. All of it runs in the visitor's
 * own browser: whoever else is watching is somewhere else in the song.
 */
export function WatchRoom({ shown, mapHash, next, teams, scoring, perfectAcc, duration, from, share }: {
  /** Which map and run this is. */
  shown: string;
  mapHash: string;
  /** The map after this one, and its replays. */
  next: { mapHash: string; viewers: Array<ViewerFrame | null> } | null;
  teams: [WatchTeam, WatchTeam];
  /** What the map is decided on. */
  scoring: Scoring;
  perfectAcc: number | null;
  duration: number;
  from: number;
  share: string;
}) {
  const players = useMemo(() => teams.flatMap((team, side) => team.players.map((p) => ({ ...p, team, side }))), [teams]);
  const last = Math.max(0, ...players.map((p) => p.run?.events.at(-1)?.[0] ?? 0));
  const length = Math.max(duration, last + 1, 1);
  const framed = players.filter((p) => p.viewer);
  const start = Math.min(from, length);
  for (const p of framed) preconnect(new URL(p.viewer!.page).origin);

  const [t, setT] = useState(start);
  const [playing, setPlaying] = useState(false);
  /** Play was pressed before everything was in. */
  const [wanted, setWanted] = useState(false);
  const [ready, setReady] = useState<ReadonlySet<number>>(new Set());
  const [waited, setWaited] = useState(false);
  const [heardKey, setHeard] = useState('');
  const [volume, setVolume] = useState(0.5);
  const [bigKey, setBig] = useState<string | null>(null);
  const [sharp, setSharp] = useState(false);
  const [narrow, setNarrow] = useState<boolean | null>(null);
  const [roomy, setRoomy] = useState(false);
  const [copied, setCopied] = useState(false);
  /** A link away was clicked: everything stops. */
  const [leaving, setLeaving] = useState(false);
  const heard = framed.some((p) => p.key === heardKey) ? heardKey : (framed[0]?.key ?? '');
  const big = players.some((p) => p.key === bigKey) ? bigKey : null;

  // Another map or run: from its start. There are two sets of viewers, used in turn, so the one before stays as it was,
  // paused under this one: going back to it takes no loading. (One set where there is little memory, and on a phone.)
  const [set, setSet] = useState(0);
  const [was, setWas] = useState(shown);
  if (was !== shown) {
    setWas(shown);
    if (roomy) setSet(set ? 0 : SET);
    setT(start);
    setPlaying(false);
    setWanted(false);
    setWaited(false);
    setReady(new Set());
  }

  // A viewer takes seconds to open and none to be handed another replay, so each place on the page keeps its own.
  const stage = useRef<HTMLDivElement>(null);
  const [pages, setPages] = useState<Record<number, { page: string; n: number }>>({});
  const frames = useRef(new Map<number, HTMLIFrameElement>());
  const said = useRef(new Map<number, Said>());
  /** What each was last given to play. */
  const given = useRef(new Map<number, { page: string; token: number }>());
  const tokens = useRef(0);
  const onFrame = useCallback((slot: number, frame: HTMLIFrameElement | null) => {
    said.current.delete(slot);
    if (frame) frames.current.set(slot, frame);
    else frames.current.delete(slot);
  }, []);
  // the song's moment `at` (performance.now()); it moves on from there while playing
  const time = useRef({ t: start, at: 0, playing: false });
  const settle = useRef(new Map<number, number>());

  // a phone draws one replay, not four
  useEffect(() => {
    const query = window.matchMedia('(max-width: 767px)');
    const look = () => {
      setNarrow(query.matches);
      setRoomy(!query.matches && ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) >= 8);
    };
    look();
    query.addEventListener('change', look);
    return () => query.removeEventListener('change', look);
  }, []);
  const chosen = narrow ? (big ?? framed[0]?.key ?? players[0]?.key ?? null) : big;
  const active = useMemo(
    () => (narrow === null ? [] : narrow ? players.filter((p) => p.key === chosen).map((p) => ({ slot: 0, p })) : players.map((p, i) => ({ slot: set + i, p }))).filter(({ p }) => p.viewer),
    [narrow, players, chosen, set],
  );
  const activeRef = useRef(active);
  activeRef.current = active;
  const listening = active.find(({ p }) => narrow || p.key === heard)?.slot ?? -1;
  const loading = active.filter(({ slot }) => !ready.has(slot)).length;
  const canPlay = narrow !== null && (loading === 0 || waited);

  const tell = useCallback((slot: number, message: Record<string, unknown>) => {
    const frame = frames.current.get(slot);
    if (frame) frame.contentWindow?.postMessage(message, new URL(frame.src).origin);
  }, []);
  const now = useCallback(() => {
    const c = time.current;
    return Math.min(length, c.playing ? c.t + (performance.now() - c.at) / 1000 : c.t);
  }, [length]);

  const go = useCallback((to: number, play = time.current.playing) => {
    const at = Math.max(0, Math.min(length, to));
    time.current = { t: at, at: performance.now(), playing: play };
    setT(at);
    setPlaying(play);
    for (const { slot } of activeRef.current) {
      tell(slot, { type: 'msu:seek', time: at });
      tell(slot, { type: play ? 'msu:play' : 'msu:pause' });
      if (play) tell(slot, { type: 'msu:unlock' });
      settle.current.set(slot, performance.now() + 1200);
    }
  }, [length, tell]);
  const toggle = useCallback(() => {
    if (time.current.playing) go(now(), false);
    else if (canPlay) go(now() >= length - 0.05 ? 0 : now(), true);
    else setWanted((w) => !w);
  }, [canPlay, go, length, now]);
  useEffect(() => {
    if (!wanted || !canPlay) return;
    setWanted(false);
    go(now(), true);
  }, [wanted, canPlay, go, now]);

  useEffect(() => {
    if (narrow === null) return;
    const id = setTimeout(() => setWaited(true), WAIT_MS);
    return () => clearTimeout(id);
  }, [narrow, shown]);

  const shownRef = useRef(shown);
  const layout = useRef(narrow);
  useEffect(() => {
    if (leaving) return;
    if (shownRef.current !== shown) {
      shownRef.current = shown;
      time.current = { t: start, at: performance.now(), playing: false };
      for (const slot of frames.current.keys()) tell(slot, { type: 'msu:pause' });
    }
    // (a window made narrow closes three of them: they start over when it is wide again)
    if (layout.current !== narrow) {
      layout.current = narrow;
      for (const slot of [...given.current.keys()]) if (!frames.current.has(slot)) given.current.delete(slot);
    }
    for (const { slot, p } of active) {
      const { page, load, settings } = p.viewer!;
      const has = given.current.get(slot), open = said.current.get(slot);
      if (has?.page === page && (open || !frames.current.has(slot))) {
        if (open?.loaded) {
          tell(slot, { type: 'msu:seek', time: now() });
          setReady((r) => new Set(r).add(slot));
        }
        if (open) continue;
      }
      if (open && load) {
        const token = ++tokens.current;
        given.current.set(slot, { page, token });
        said.current.set(slot, { ...open, loaded: false });
        setReady((r) => new Set([...r].filter((k) => k !== slot)));
        // (its sound is set below: this is only how it looks)
        const { masterVolume: _, graphicsQuality: __, ...look } = settings;
        tell(slot, { type: 'msu:settings', settings: look });
        tell(slot, { type: 'msu:load', token, ...load });
      } else if (has?.page !== page) {
        given.current.set(slot, { page, token: 0 });
        setReady((r) => new Set([...r].filter((k) => k !== slot)));
        setPages((all) => ({ ...all, [slot]: { page, n: (all[slot]?.n ?? 0) + 1 } }));
      }
    }
  }, [active, shown, start, tell, now, narrow, leaving]);

  // Everything that is needed is asked for at once, so that the viewers find it in the browser's cache; with all of it
  // in, the next map's too. What is no longer wanted is dropped: else a click would wait for megabytes of
  // replays before it.
  const settled = active.length > 0 && loading === 0 && !narrow;
  const fetched = useRef(new Map<string, AbortController>());
  useEffect(() => {
    const filesOf = (hash: string, viewers: ReadonlyArray<ViewerFrame | null>) => [mapFile(hash), ...viewers.flatMap((v) => v?.load?.replayUrl ?? [])];
    // (a phone shows one replay, not all of them)
    const wants = leaving || narrow === null ? [] : [...filesOf(mapHash, narrow ? [] : players.map((p) => p.viewer)), ...(settled && next ? filesOf(next.mapHash, next.viewers) : [])];
    for (const [url, stop] of fetched.current) {
      if (wants.includes(url)) continue;
      stop.abort();
      fetched.current.delete(url);
    }
    for (const url of wants) {
      if (fetched.current.has(url)) continue;
      const stop = new AbortController();
      fetched.current.set(url, stop);
      // (without cookies: browsers keep those requests on a connection of their own, out of the way of the site's pages;
      // it is also how the viewers ask. The address of a private match's replay carries its own key.)
      void fetch(url, { signal: stop.signal, credentials: 'omit', priority: 'low' }).then((res) => res.body?.pipeTo(new WritableStream())).catch(() => {});
    }
  }, [leaving, narrow, mapHash, players, settled, next]);
  useEffect(() => {
    const all = fetched.current;
    return () => {
      for (const stop of all.values()) stop.abort();
      all.clear();
    };
  }, []);
  useEffect(() => {
    let back: ReturnType<typeof setTimeout> | undefined;
    const leave = () => {
      setLeaving(true);
      given.current.clear();
      // still here: the other page did not open
      clearTimeout(back);
      back = setTimeout(() => setLeaving(false), 15_000);
    };
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || a.target === '_blank' || a.hasAttribute('download')) return;
      const to = new URL(a.href);
      if (/^https?:$/.test(to.protocol) && (to.origin !== window.location.origin || to.pathname !== window.location.pathname)) leave();
    };
    const here = window.location.pathname;
    const onPop = () => {
      if (window.location.pathname !== here) leave();
    };
    document.addEventListener('click', onClick, true);
    window.addEventListener('popstate', onPop);
    return () => {
      clearTimeout(back);
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('popstate', onPop);
    };
  }, []);
  // and, while nothing plays, the second set opens with it (once: after that it holds the map before this one)
  useEffect(() => {
    const other = set ? 0 : SET;
    if (leaving || !settled || playing || !roomy || !next || players.some((_, i) => given.current.has(other + i))) return;
    const id = setTimeout(() => {
      const add: Record<number, { page: string; n: number }> = {};
      next.viewers.slice(0, players.length).forEach((v, i) => {
        if (!v) return;
        given.current.set(other + i, { page: v.page, token: 0 });
        add[other + i] = { page: v.page, n: 1 };
      });
      setPages((all) => ({ ...all, ...add }));
    }, 700);
    return () => clearTimeout(id);
  }, [leaving, settled, playing, roomy, next, set, players]);

  // what the viewers say
  const listeningRef = useRef(listening);
  listeningRef.current = listening;
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const slot = [...frames.current].find(([, f]) => f.contentWindow === event.source)?.[0];
      const data = event.data as { type?: string; time?: number; playing?: boolean; loaded?: boolean; duration?: number; token?: number } | null;
      const mine = slot === undefined ? undefined : activeRef.current.find((a) => a.slot === slot);
      if (slot === undefined || !data) return;
      if (data.type === 'msu:contextLost') {
        said.current.delete(slot);
        given.current.delete(slot);
        setReady((r) => new Set([...r].filter((k) => k !== slot)));
        const page = mine?.p.viewer?.page;
        if (page) {
          given.current.set(slot, { page, token: 0 });
          setPages((all) => ({ ...all, [slot]: { page, n: (all[slot]?.n ?? 0) + 1 } }));
        }
        return;
      }
      if (data.type !== 'msu:state') return;
      // one still on the replay before this one is not ready
      const current = (data.token ?? 0) === (given.current.get(slot)?.token ?? 0);
      const s: Said = { time: data.time ?? 0, playing: !!data.playing, loaded: current && !!data.loaded && (data.duration ?? 0) > 0, duration: data.duration ?? 0, at: performance.now() };
      const was = said.current.get(slot);
      said.current.set(slot, s);
      if (!mine) return;
      if (s.loaded && !was?.loaded) {
        // one that is ready later than the rest goes to where they are
        tell(slot, { type: 'msu:seek', time: now() });
        if (time.current.playing) tell(slot, { type: 'msu:play' });
        settle.current.set(slot, performance.now() + 1200);
        setReady((r) => new Set(r).add(slot));
        return;
      }
      if (!time.current.playing || !s.loaded || performance.now() < (settle.current.get(slot) ?? 0)) return;
      const off = s.time - now();
      if (!s.playing) {
        if (now() < s.duration - 0.5) {
          tell(slot, { type: 'msu:seek', time: now() });
          tell(slot, { type: 'msu:play' });
          settle.current.set(slot, performance.now() + 1500);
        }
      } else if (slot === listeningRef.current) {
        // everything follows the one that is heard: moving that one would be heard as a skip
        if (Math.abs(off) > 0.04) time.current = { ...time.current, t: s.time, at: performance.now() };
      } else if (Math.abs(off) > 0.06) {
        tell(slot, { type: 'msu:seek', time: now() + 0.02 });
        settle.current.set(slot, performance.now() + 1500);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [now, tell]);

  // sound of one, and how well they are drawn
  useEffect(() => {
    for (const slot of frames.current.keys()) {
      // (two viewers at one address would otherwise be drawn twice as often)
      tell(slot, { type: 'msu:frameRate', fps: 60 });
      tell(slot, { type: 'msu:settings', settings: { masterVolume: slot === listening ? volume : 0, graphicsQuality: sharp ? 'high' : 'low' } });
    }
  }, [listening, volume, sharp, ready, tell]);

  // the numbers follow the song ten times a second; more cannot be read
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => {
      const at = now();
      setT(at);
      if (at >= length) go(length, false);
    }, 100);
    return () => clearInterval(id);
  }, [playing, now, length, go]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement | null)?.closest('input, select, textarea, button, a, [role=slider]')) return;
      if (e.key === ' ') toggle();
      else if (e.key === 'ArrowLeft') go(now() - 5);
      else if (e.key === 'ArrowRight') go(now() + 5);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, now, toggle]);

  // the lead means something only with everyone's notes
  const complete = teams.every((team) => team.players.length > 0 && team.players.every((p) => p.run)) && teams[0].players.length === teams[1].players.length;
  const sides = useMemo(() => {
    const [a, b] = teams.map((team) => team.players.flatMap((p) => (p.run ? [p.run] : [])));
    return [a!, b!] as const;
  }, [teams]);
  const by = useMemo(() => ({ scoring, perfectAcc }), [scoring, perfectAcc]);
  const lead = useMemo(() => (complete ? leadOverTime(sides, length, by) : null), [complete, sides, length, by]);
  const inPoints = scoring.mode === 'MATCH_POINTS';
  const most = inPoints ? scoring.curve.perfectPoints : Math.max(...sides.map((side) => side.reduce((n, r) => n + (r.events.at(-1)?.[3] ?? 0), 0)));
  const swings = useMemo(() => (lead ? biggestSwings(lead, { least: most / 400 }) : []), [lead, most]);
  const changes = useMemo(() => (lead ? leadChanges(lead) : 0), [lead]);
  const level = teamsAt(sides, t, by);
  const ahead = inPoints ? level[0].points! - level[1].points! : level[0].score - level[1].score;
  /** A lead or a gain, in what the map is decided on. One too small for two decimals is still one. */
  const much = (v: number) => (inPoints ? `${Math.max(0.01, Math.abs(v)).toFixed(2)} pts` : num(Math.abs(v)));
  // of the team that leads: in match points it can be the one with the lower average
  const closer = (level[0].accuracy - level[1].accuracy) * Math.sign(ahead);

  // Where each picture goes. Moving a frame in the page would load it again, so only its place in the grid changes.
  const others = players.filter((p) => p.key !== big);
  const rows = Math.max(1, ...teams.map((team) => team.players.length));
  const place = (p: (typeof players)[number]): React.CSSProperties => {
    if (narrow) return {};
    if (!big) return { gridColumn: p.side + 1, gridRow: teams[p.side]!.players.findIndex((x) => x.key === p.key) + 1 };
    return p.key === big ? { gridColumn: 1, gridRow: `1 / span ${Math.max(1, others.length)}` } : { gridColumn: 2, gridRow: others.indexOf(p) + 1 };
  };

  // As wide as lets all of it, timeline and buttons included, fit the height of the window.
  const width = narrow ? undefined : big ? `calc((100dvh - ${16.5 + 3 * Math.max(1, others.length)}rem) * ${64 / 9 / Math.max(3, others.length)})` : `calc((100dvh - ${18 + 4 * rows}rem) * ${32 / 9 / rows})`;

  return (
    <div className="space-y-5">
      <div ref={stage} className="scroll-mt-16 space-y-3 bg-surface [&:fullscreen]:overflow-y-auto [&:fullscreen]:p-4">
        {/* both teams, as they stand */}
        <div className="mx-auto grid w-full grid-cols-[1fr_auto_1fr] items-center gap-3" style={{ maxWidth: width && `max(${width}, 60rem)` }}>
          {teams.map((team, side) => (
            <div key={team.id} className={`flex min-w-0 flex-wrap items-center gap-x-3 sm:flex-nowrap ${side ? 'order-3 flex-row-reverse text-right' : 'order-1'}`}>
              <span className="min-w-0 truncate font-head text-lg sm:text-xl" style={{ color: team.ink }}>{team.name}</span>
              {complete && (
                <span className={`flex shrink-0 flex-col leading-tight ${side ? 'items-end sm:items-start' : 'items-start sm:items-end'}`}>
                  <span className="text-lg font-bold sm:text-2xl" title={inPoints ? 'Match points for the accuracy so far' : undefined}>{inPoints ? `${level[side]!.points!.toFixed(2)} pts` : num(level[side]!.score)}</span>
                  <span className="text-xs text-muted sm:text-sm" title="The team's average accuracy so far">{percent(level[side]!.accuracy)}</span>
                </span>
              )}
            </div>
          ))}
          <div className="order-2 text-center text-sm">
            {complete && (ahead === 0 ? <span className="text-muted">Level</span> : (
              <span className="inline-block whitespace-nowrap rounded-md px-2 py-1 font-bold" style={noteStyle(teams[ahead > 0 ? 0 : 1].color)}>
                +{much(ahead)}
                <span className="block text-xs font-medium" title={closer < 0 ? 'Behind in average accuracy, ahead in match points' : 'Ahead in average accuracy'}>{closer < 0 ? '-' : '+'}{percent(Math.abs(closer))}</span>
              </span>
            ))}
          </div>
        </div>

        {narrow && players.length > 1 && (
          <div role="group" aria-label="Whose replay" className="flex gap-1.5 overflow-x-auto">
            {players.map((p) => <button key={p.key} type="button" aria-pressed={p.key === chosen} onClick={() => setBig(p.key)} className={`${small} shrink-0`}>{p.name}</button>)}
          </div>
        )}

        <div
          className={`mx-auto grid w-full gap-3 ${narrow ? '' : big ? 'grid-cols-[3fr_1fr] items-start' : 'grid-cols-2'}`}
          style={{ maxWidth: width }}
        >
          {players.map((p, i) => {
            if (narrow && p.key !== chosen) return null;
            const slot = narrow ? 0 : set + i;
            const s = p.run && standingAt(p.run.events, t);
            const hit = !!s && s[1] !== 0 && t - s[0] < 0.6;
            return (
              <figure key={narrow ? 0 : i} className="m-0 min-w-0 overflow-hidden rounded-xl bg-panel" style={place(p)}>
                <div className="relative isolate aspect-video bg-black" style={{ borderTop: `3px solid ${p.team.color}` }}>
                  {narrow !== null && !leaving && (narrow ? [0] : [i, SET + i]).map((k) => pages[k] && (
                    <Frame key={`${k}:${pages[k].n}`} slot={k} page={pages[k].page} title={`${p.name}'s replay`} under={k !== slot} onFrame={onFrame} />
                  ))}
                  {p.viewer ? (
                    <>
                      {!ready.has(slot) && (
                        <span className="absolute inset-0 z-2 grid place-items-center bg-black text-sm text-muted">{waited ? 'This replay did not load' : 'Loading…'}</span>
                      )}
                      {!narrow && (
                        <button
                          type="button"
                          onClick={() => setBig(big === p.key ? null : p.key)}
                          aria-label={big === p.key ? 'Show everyone the same size' : `Show ${p.name} large`}
                          title={big === p.key ? 'Everyone the same size' : 'Show large'}
                          className="absolute inset-0 z-3 cursor-pointer"
                        />
                      )}
                    </>
                  ) : (
                    <span className="absolute inset-0 z-2 grid place-items-center bg-black px-2 text-center text-sm text-muted">No replay of this run</span>
                  )}
                </div>
                {/* what fits: the name and accuracy always, then mistakes, the score, the combo */}
                <figcaption className="@container">
                  <div className={`flex items-center gap-2.5 px-3 text-sm ${big && !narrow && big !== p.key ? 'min-h-9' : 'min-h-13'}`}>
                    <span className="hidden shrink-0 @min-[21rem]:block"><Avatar src={p.avatar} name={p.name} size={28} /></span>
                    <span className="min-w-0 flex-1 truncate font-medium" title={p.name}>{p.name}</span>
                    {p.run ? (
                      <>
                        <span className={`hidden whitespace-nowrap @min-[19rem]:inline ${hit ? 'text-lose' : 'text-muted'}`}>{s?.[6] ?? 0} {s?.[6] === 1 ? 'mistake' : 'mistakes'}</span>
                        <span className="hidden w-14 text-right text-muted @min-[31rem]:inline">{s?.[5] ?? 0}x</span>
                        <span className="w-14 text-right font-bold">{percent(s && s[4] ? s[3] / s[4] : 1)}</span>
                        <span className="hidden w-18 text-right text-muted @min-[25rem]:inline">{num(s?.[3] ?? 0)}</span>
                      </>
                    ) : (
                      <span className="text-muted" title="The result: there are no numbers along the way for this run">{percent(p.final.accuracy)}</span>
                    )}
                    {!narrow && p.viewer && (
                      <button type="button" aria-pressed={heard === p.key} onClick={() => setHeard(p.key)} title={heard === p.key ? 'You hear this one' : `Hear ${p.name}`} aria-label={`Hear ${p.name}`} className={`hidden h-8 w-8 shrink-0 place-items-center rounded-lg hover:bg-raised @min-[15rem]:grid ${heard === p.key ? 'text-ink' : 'text-faint'}`}>
                        <Speaker on={heard === p.key} />
                      </button>
                    )}
                  </div>
                </figcaption>
              </figure>
            );
          })}
        </div>

        <div className="rounded-xl bg-panel p-3">
          <Timeline players={players} teams={teams} lead={lead} length={length} t={t} onSeek={go} />
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" onClick={toggle} disabled={active.length === 0} className="inline-flex h-9 w-28 items-center justify-center rounded-lg bg-note-blue px-3 text-sm font-bold text-white hover:brightness-115 disabled:opacity-60">
              {playing ? 'Pause' : wanted ? 'Starting…' : 'Play'}
            </button>
            <span className="w-24 text-center text-sm text-muted"><span className="text-ink">{clock(t)}</span> / {clock(length)}</span>
            {!canPlay && active.length > 0 && <span role="status" className="text-sm text-muted">Loading {active.length - loading} of {active.length}</span>}
            <label className="flex items-center gap-2 text-sm text-muted">
              Volume <input type="range" min={0} max={1} step={0.05} value={volume} onChange={(e) => setVolume(Number(e.target.value))} className="w-24" />
            </label>
            <span className="ml-auto flex flex-wrap gap-2">
              {!narrow && big && <button type="button" onClick={() => setBig(null)} className={small}>Show everyone</button>}
              <button type="button" aria-pressed={sharp} onClick={() => setSharp(!sharp)} title="Needs a good graphics card" className={small}>Better picture</button>
              <button
                type="button"
                className={small}
                onClick={() => void navigator.clipboard.writeText(`${window.location.origin}${share}&t=${Math.floor(now())}`).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                })}
              >
                {copied ? 'Copied' : 'Copy link to this moment'}
              </button>
              {!narrow && <button type="button" className={small} onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : stage.current?.requestFullscreen())}>Full screen</button>}
            </span>
          </div>
        </div>
      </div>

      <div className="grid items-start gap-5 xl:grid-cols-[2fr_1fr]">
        <Panel title="How it went" flush>
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap text-right text-sm">
              <thead className="text-xs text-muted">
                <tr className="border-b border-edge [&>th]:px-3 [&>th]:py-2 [&>th]:font-medium">
                  <th className="text-left">Player</th><th>Score</th><th>Accuracy</th><th>Misses</th><th>Bad cuts</th><th>Bombs</th><th>Walls</th><th>Best combo</th>
                  <th title="Average cut, out of 115">Left hand</th><th title="Average cut, out of 115">Right hand</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-edge">
                {players.map((p) => (
                  <tr key={p.key} className="[&>td]:px-3 [&>td]:py-2.5">
                    <td className="text-left"><span className="flex items-center gap-2 font-medium"><span className="h-4 w-1 rounded-full" style={{ background: p.team.color }} />{p.name}{p.final.failed && <span className="text-xs text-warn">Failed</span>}</span></td>
                    <td className="font-bold">{num(p.final.score)}</td>
                    <td>{percent(p.final.accuracy)}</td>
                    <td>{p.run?.misses ?? p.final.misses ?? '—'}</td>
                    <td>{p.run?.badCuts ?? '—'}</td>
                    <td>{p.run?.bombs ?? '—'}</td>
                    <td>{p.run?.walls ?? '—'}</td>
                    <td>{p.run ? num(p.run.maxCombo) : '—'}</td>
                    <td>{p.run?.left?.toFixed(1) ?? '—'}</td>
                    <td>{p.run?.right?.toFixed(1) ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        {lead && (
          <Panel title="Turning points" subtitle={changes === 0 ? 'The lead never changed hands' : `The lead changed hands ${changes === 1 ? 'once' : `${changes} times`}`}>
            {swings.length === 0 ? <p className="text-sm text-muted">No single moment decided this one.</p> : (
              <ul className="-my-1 text-sm">
                {swings.map((s) => {
                  const gained = teams[s.gain > 0 ? 0 : 1], lost = teams[s.gain > 0 ? 1 : 0];
                  const slips = lost.players.map((p) => ({ name: p.name, n: (standingAt(p.run!.events, s.to)?.[6] ?? 0) - (standingAt(p.run!.events, s.from)?.[6] ?? 0) })).filter((x) => x.n > 0);
                  return (
                    <li key={s.from}>
                      <button type="button" onClick={() => { go(s.from - 2, time.current.playing || canPlay); stage.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }} className="flex w-full items-baseline gap-3 rounded-lg px-2 py-2 text-left hover:bg-raised">
                        <span className="w-10 text-muted">{clock(s.from)}</span>
                        <span className="min-w-0 flex-1">
                          <span className="font-medium" style={{ color: gained.ink }}>{gained.name}</span> gained {much(s.gain)}
                          {slips.length > 0 && <span className="block text-xs text-muted">{slips.map((x) => `${x.name}: ${x.n} ${x.n === 1 ? 'mistake' : 'mistakes'}`).join(', ')}</span>}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
        )}
      </div>
    </div>
  );
}

function Speaker({ on }: { on: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 9.5v5h3.5L12 19V5L7.5 9.5Z" fill="currentColor" />
      {on ? <path d="M15.5 9a4.5 4.5 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11" /> : <path d="m16 9.5 5 5m0-5-5 5" />}
    </svg>
  );
}

/** The whole song: who led when, and everyone's mistakes under it. Press or drag to go there. */
function Timeline({ players, teams, lead, length, t, onSeek }: {
  players: Array<WatchPlayer & { team: WatchTeam }>;
  teams: [WatchTeam, WatchTeam];
  lead: Array<[number, number]> | null;
  length: number;
  t: number;
  onSeek: (t: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const at = (x: number) => {
    const r = box.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (x - r.left) / r.width)) * length;
  };
  const shapes = useMemo(() => {
    if (!lead) return null;
    // the line between them sits where both teams' best lead fits; one that never led still has a strip
    const up = Math.max(1, ...lead.map(([, v]) => v)), down = Math.max(1, ...lead.map(([, v]) => -v));
    const scale = 92 / Math.max(up + down, Math.max(up, down) * 1.15);
    const zero = up >= down ? 4 + up * scale : 96 - down * scale;
    const area = (side: 1 | -1) => `M0 ${zero} ${lead.map(([s, v]) => `L${((s / length) * 1000).toFixed(1)} ${(zero - Math.max(0, v * side) * side * scale).toFixed(1)}`).join(' ')} L1000 ${zero}Z`;
    return { a: area(1), b: area(-1), zero };
  }, [lead, length]);
  const marks = useMemo(() => players.map((p) => (p.run?.events ?? []).filter((e) => e[1] !== 0).map((e) => `M${((e[0] / length) * 1000).toFixed(1)} 1V9`).join('')), [players, length]);
  const x = `${(t / length) * 100}%`;
  return (
    <div className="flex gap-3">
      <div className="hidden w-24 shrink-0 flex-col text-xs text-muted sm:flex" aria-hidden>
        {shapes && <span className="flex h-12 items-center">Lead</span>}
        {players.map((p) => <span key={p.key} className="flex h-3.5 items-center"><span className="truncate">{p.name}</span></span>)}
      </div>
      <div
        ref={box}
        role="slider"
        tabIndex={0}
        aria-label="Song position"
        aria-valuemin={0}
        aria-valuemax={Math.round(length)}
        aria-valuenow={Math.round(t)}
        aria-valuetext={clock(t)}
        className="relative min-w-0 flex-1 cursor-pointer touch-none select-none"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          onSeek(at(e.clientX));
        }}
        onPointerMove={(e) => e.buttons === 1 && onSeek(at(e.clientX))}
        onKeyDown={(e) => {
          const step = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5 }[e.key];
          if (!step) return;
          e.preventDefault();
          onSeek(t + step);
        }}
      >
        {shapes && (
          <svg viewBox="0 0 1000 100" preserveAspectRatio="none" className="block h-12 w-full" aria-hidden>
            <path d={shapes.a} fill={teams[0].color} stroke={teams[0].ink} vectorEffect="non-scaling-stroke" />
            <path d={shapes.b} fill={teams[1].color} stroke={teams[1].ink} vectorEffect="non-scaling-stroke" />
            <path d={`M0 ${shapes.zero}H1000`} stroke="var(--color-edge-strong)" vectorEffect="non-scaling-stroke" />
          </svg>
        )}
        {players.map((p, i) => (
          <svg key={p.key} viewBox="0 0 1000 10" preserveAspectRatio="none" className="block h-3.5 w-full border-t border-edge" aria-hidden>
            <path d={marks[i]} stroke="var(--color-lose)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          </svg>
        ))}
        <span className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-ink" style={{ left: x }} />
      </div>
    </div>
  );
}

function Frame({ slot, page, title, under, onFrame }: { slot: number; page: string; title: string; /** Behind the one that shows. */ under: boolean; onFrame: (slot: number, frame: HTMLIFrameElement | null) => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    onFrame(slot, frame.current);
    return () => onFrame(slot, null);
  }, [slot, onFrame]);
  return <iframe ref={frame} src={page} title={title} aria-hidden={under} tabIndex={under ? -1 : undefined} allow="autoplay" className={`absolute inset-0 h-full w-full ${under ? 'z-0' : 'z-1'}`} />;
}
