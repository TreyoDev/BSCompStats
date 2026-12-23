import type { IncomingMessage } from 'node:http';
import type { WebSocket } from 'ws';
import { apiKeyFromHeaders, hashApiKey } from '@bscs/core';
import { can, type Actor } from '@bscs/core/match';
import { prisma } from '@bscs/db';
import { deviceOf, fromViewer, lookersOf, maySee, playersInSong, watchedRun, type Live, type MatchCache, type Presence, type ToViewer } from '@bscs/mod';
import type { Picture, Pictures } from './live.js';

/**
 * Who watches: an overlay's server, with a site API key, or a game, with its own. PROTOCOL.md, "Viewers".
 *
 * A viewer never holds up a game or another viewer: everything for it is
 * already in memory, and it gets more only when it has taken what it was sent.
 */
const FULL = 256 * 1024;
/** Batches and numbers stop long before this much is waiting: one that has it reads nothing, and is let go. */
const UNREAD = 2 * 1024 * 1024;

/** The longest the scores of one player beside another wait for those of the rest, in ms. */
const SOON = 40;

interface Viewer {
  ws: WebSocket;
  key: string;
  /** Whose API key it is. A game has none. */
  userId: string | null;
  /** The game it is. */
  device: { id: string; playerId: string } | null;
  /** It shows the others beside its player while they play: only the run they are in themselves, and that in their song too. */
  beside: boolean;
  heard: number;
  /** Batches too, not only the numbers. */
  picture: boolean;
  /** A beside viewer's scores go out by themselves: whose are new since the last, and when they go at the latest. */
  fresh: Set<string>;
  soon: NodeJS.Timeout | null;
  matchId: string | null;
  run: Extract<ToViewer, { type: 'watching' }>['run'];
  told: string;
  /** run and player -> the first batch it lacks. */
  next: Map<string, number>;
  /** Waiting for the connection to take what it was given. */
  full: boolean;
  checked: number;
  queue: Promise<void>;
  waiting: number;
}
const idOf = (runId: string, playerId: string) => `${runId} ${playerId}`;

/** The key's user, when it is good and may see this match (or, without one, when it is good at all). */
async function mayWatch(key: string, matchId?: string): Promise<string | null> {
  const k = await prisma.apiKey.findUnique({
    where: { hash: hashApiKey(key) },
    select: { id: true, revokedAt: true, expiresAt: true, lastUsedAt: true, tournaments: { select: { tournamentId: true } }, user: { select: { id: true, role: true } } },
  });
  if (!k || k.revokedAt || (k.expiresAt && k.expiresAt < new Date())) return null;
  if (!k.lastUsedAt || Date.now() - k.lastUsedAt.getTime() > 60_000) await prisma.apiKey.update({ where: { id: k.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
  if (!matchId) return k.user.id;
  const match = await prisma.match.findUnique({ where: { id: matchId }, select: { tournamentId: true, tournament: { select: { isPublic: true } } } });
  if (!match || (k.tournaments.length && !k.tournaments.some((t) => t.tournamentId === match.tournamentId))) return null;
  const member = await prisma.tournamentMember.findUnique({ where: { tournamentId_userId: { tournamentId: match.tournamentId, userId: k.user.id } }, select: { role: true } });
  const actor: Actor = { userId: k.user.id, globalRole: k.user.role as Actor['globalRole'], tournamentRole: (member?.role ?? null) as Actor['tournamentRole'] };
  return can(actor, 'VIEW', { isPublic: match.tournament.isPublic }) ? k.user.id : null;
}

/** The same for a game: it may watch what it could open the page of. */
async function gameMayWatch(key: string, matchId?: string): Promise<boolean> {
  const device = await deviceOf(key);
  if (!device) return false;
  if (!matchId) return true;
  const who = (await lookersOf([device.id])).get(device.id);
  return who !== undefined && maySee(who, matchId);
}
const mayStill = async (v: Pick<Viewer, 'key' | 'device'>, matchId?: string): Promise<boolean> => (v.device ? gameMayWatch(v.key, matchId) : (await mayWatch(v.key, matchId)) !== null);

/** The API key of a request to watch and whose it is, when it is a good one. */
export async function viewerKey(req: IncomingMessage): Promise<{ key: string; userId: string } | null> {
  const key = apiKeyFromHeaders({ get: (name) => (req.headers[name] as string | undefined) ?? null });
  const userId = key && (await mayWatch(key));
  return key && userId ? { key, userId } : null;
}

export class Viewers {
  readonly all = new Set<Viewer>();
  /** Every player's newest numbers, by run. */
  private readonly numbers = new Map<string, { at: number; players: Map<string, Live>; news: boolean }>();

  constructor(private readonly pictures: Pictures, private readonly presence: Presence, private readonly onError: (what: string, err: unknown) => void) {}

  /** How many places this user's keys take. */
  of(userId: string): number {
    return [...this.all].filter((v) => v.userId === userId).length;
  }

  overlays(): number {
    return [...this.all].filter((v) => !v.device).length;
  }
  /** Games that watch, this one aside: it has one place, and takes it again when it comes back. */
  games(except?: string): number {
    return [...this.all].filter((v) => v.device && v.device.id !== except).length;
  }

  /** The game with this key, when it may watch at all. Not while its player is in a song, unless they want the others of it beside them. */
  async gameKey(key: string, beside = false): Promise<{ key: string; userId: null; beside: boolean; device: { id: string; playerId: string } } | 'in a song' | null> {
    const device = await deviceOf(key);
    if (!device) return null;
    if (!beside && (await playersInSong([device.playerId])).size) return 'in a song';
    return { key, userId: null, beside, device: { id: device.id, playerId: device.playerId } };
  }

  add(ws: WebSocket, by: { key: string; userId: string | null; beside?: boolean; device?: Viewer['device'] }): void {
    for (const old of this.all) {
      if (!by.device || old.device?.id !== by.device.id) continue;
      this.all.delete(old);
      old.ws.close(4001, 'connected again');
    }
    const v: Viewer = { ws, device: null, beside: false, ...by, picture: true, fresh: new Set(), soon: null, heard: Date.now(), matchId: null, run: null, told: '', next: new Map(), full: false, checked: Date.now(), queue: Promise.resolve(), waiting: 0 };
    this.all.add(v);
    ws.on('error', () => {});
    ws.on('close', () => { this.all.delete(v); if (v.soon) clearTimeout(v.soon); });
    ws.on('message', (raw, binary) => this.hear(v, binary ? '' : String(raw)));
  }

  private say(v: Viewer, message: ToViewer): void {
    if (v.ws.readyState !== v.ws.OPEN) return;
    if (v.ws.bufferedAmount > UNREAD) return v.ws.terminate();
    v.ws.send(JSON.stringify(message));
  }

  private hear(v: Viewer, raw: string): void {
    v.heard = Date.now();
    let msg;
    try {
      msg = fromViewer.parse(JSON.parse(raw));
    } catch {
      return this.say(v, { type: 'error', message: 'That message could not be read.' });
    }
    if (msg.type === 'ping') return this.say(v, { type: 'pong', t: msg.t, time: Date.now() });
    if (v.waiting > 20) return void v.ws.close(1008, 'too many messages');
    const { matchId, have, picture = true } = msg;
    v.waiting++;
    v.queue = v.queue
      .then(async () => {
        if (!(await mayStill(v, matchId))) return this.say(v, { type: 'error', message: 'There is no such match, or this key may not see it.' });
        v.matchId = matchId;
        v.picture = picture;
        v.checked = Date.now();
        v.told = '';
        v.run = null;
        v.next = new Map(have.map((h) => [idOf(h.runId, h.playerId), h.next]));
        await this.update(v, new Map());
      })
      .catch((err) => {
        this.onError('could not start a viewer', err);
        v.ws.close(1011, 'try again');
      })
      .finally(() => { v.waiting--; });
  }

  /** Which run to show may have changed for any of them. */
  async refresh(cache: MatchCache): Promise<void> {
    const games = [...this.all].filter((v) => v.device && !v.beside);
    const busy = await playersInSong(games.map((v) => v.device!.playerId));
    for (const v of games) {
      if (!busy.has(v.device!.playerId)) continue;
      this.all.delete(v);
      v.ws.close(4002, 'in a song');
    }
    await Promise.all([...this.all].map((v) => this.update(v, cache)));
  }

  private async update(v: Viewer, cache: MatchCache): Promise<void> {
    const { matchId } = v;
    if (!matchId) return;
    let run = await watchedRun(matchId, this.presence, cache);
    // nobody else's, and not their own back to them
    if (v.beside && run) run = run.players.some((p) => p.id === v.device!.playerId) ? { ...run, players: run.players.filter((p) => p.id !== v.device!.playerId) } : null;
    // it asked for another match while this was looked up
    if (v.matchId !== matchId) return;
    const text = JSON.stringify(run);
    if (text === v.told) return;
    const other = run?.id !== v.run?.id;
    v.told = text;
    v.run = run;
    this.say(v, { type: 'watching', matchId, run });
    if (other) this.sayNumbers(v);
    this.pump(v);
  }

  /** A batch has come in. */
  batch(p: Picture): void {
    for (const v of this.all) if (v.run?.id === p.runId) this.pump(v);
  }

  /** Send a viewer what it lacks, a batch of each player in turn, for as long as its connection takes it. */
  private pump(v: Viewer): void {
    if (!v.run || v.full || !v.picture) return;
    const pictures = v.run.players.flatMap((p) => this.pictures.get(v.run!.id, p.id) ?? []);
    for (let sent = true; sent; ) {
      sent = false;
      for (const p of pictures) {
        const id = idOf(p.runId, p.playerId);
        const next = v.next.get(id) ?? 0;
        const batch = p.batches[next];
        if (!batch || v.ws.readyState !== v.ws.OPEN) continue;
        v.next.set(id, next + 1);
        sent = true;
        if (v.ws.bufferedAmount < FULL) {
          v.ws.send(batch);
          continue;
        }
        // this one is told us when it has gone, and then there is room again
        v.full = true;
        v.ws.send(batch, () => { v.full = false; this.pump(v); });
        return;
      }
    }
  }

  live(playerId: string, msg: Live): void {
    let run = this.numbers.get(msg.runId);
    if (!run) this.numbers.set(msg.runId, (run = { at: 0, players: new Map(), news: false }));
    run.at = Date.now();
    run.news = true;
    run.players.set(playerId, msg);
    for (const v of this.all) if (v.beside && v.run?.id === msg.runId && v.run.players.some((p) => p.id === playerId)) this.besideNews(v, playerId);
  }

  /** Scores beside a player, as soon as those of all the others are new: their songs run together, so that is nearly at once. Nobody is waited for longer than SOON. */
  private besideNews(v: Viewer, playerId: string): void {
    v.fresh.add(playerId);
    const go = () => {
      if (v.soon) clearTimeout(v.soon);
      v.soon = null;
      v.fresh.clear();
      this.sayNumbers(v);
    };
    if (v.run!.players.every((p) => p.state !== 'playing' || v.fresh.has(p.id))) go();
    else v.soon ??= setTimeout(go, SOON);
  }

  private sayNumbers(v: Viewer): void {
    const run = v.run && this.numbers.get(v.run.id);
    // a slow one can do without: the next ones say it all again
    if (!run || v.ws.bufferedAmount > 2 * FULL) return;
    const players = v.run!.players.flatMap((p) => {
      const live = run.players.get(p.id);
      if (!live) return [];
      const { type: _, runId: __, ...numbers } = live;
      return [{ playerId: p.id, ...numbers }];
    });
    if (players.length) this.say(v, { type: 'numbers', at: Date.now(), runId: v.run!.id, players });
  }

  /** Four times a second. */
  tellNumbers(): void {
    for (const v of this.all) if (!v.beside && v.run && this.numbers.get(v.run.id)?.news) this.sayNumbers(v);
    for (const run of this.numbers.values()) run.news = false;
  }

  /** Every second: the silent ones go, and those whose key was taken back. */
  tidy(silentMs: number): void {
    const now = Date.now();
    for (const [runId, run] of this.numbers) if (now - run.at > 30 * 60_000) this.numbers.delete(runId);
    for (const v of this.all) {
      if (now - v.heard > silentMs) v.ws.terminate();
      if (now - v.checked < 60_000) continue;
      v.checked = now;
      mayStill(v, v.matchId ?? undefined).then((good) => { if (!good) v.ws.close(4003, 'this key may not see that'); }, (err) => this.onError('could not look a key up again', err));
    }
  }

  close(): void {
    for (const v of this.all) v.ws.close(1012, 'restarting');
  }
}
