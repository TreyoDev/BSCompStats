import { createReadStream } from 'node:fs';
import type { Socket } from 'node:net';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { Redis } from 'ioredis';
import { WebSocketServer, type WebSocket } from 'ws';
import { prisma } from '@bscs/db';
import {
  advance, buildPage, buildState, createLink, deviceInSong, deviceOf, deviceSeen, fromGame, hasRunOn, keepModReplay, linkStatus, lookersOf, loadMatch, looksLikeDeviceKey, matchOf, MAX_REPLAY_BYTES,
  MOD_CHANNEL, MOD_LIVE_CHANNEL, MOD_ONLINE_KEY, OLDEST_PROTOCOL, PageCache, pictureFor, pictureRun, playFor, press, PROTOCOL, readyUp, reconcile, recordProgress, recordResult, replayWanted, tryAgain,
  unlinkDevice, useDevice, type Act, type Answer, type FromGame, type FromServer, type Game, type Hello, type Live, type LookAt, type MatchCache, type PictureSource, type State,
  dropOldLogs, keepLog, LOAD_AFTER_MS, loadNext, turnOf, looksLikeLogId, MAX_LOG_BYTES,
} from '@bscs/mod';
import { serveFile } from './files.js';
import { servePicture } from './images.js';
import { Pictures, type Picture } from './live.js';
import { log } from './log.js';
import { Plays } from './plays.js';
import { viewerKey, Viewers } from './viewers.js';

/**
 * One WebSocket per game.
 *
 * Nothing about a match is remembered here: it is all read back from the
 * database, so this can be restarted in the middle of a song and nobody
 * notices. What it holds is who is connected, and the live pictures and
 * numbers, which the games have too and send again.
 */

const SITE_MATCH_CHANNEL = 'bscs:match';
/** A game says something every two seconds. After this long without, it is gone. */
const SILENT_MS = 10_000;
/** Replays being received are held in memory: this much of them at once. */
const UPLOADING = 128 * 1024 * 1024;
const VIEWERS = 50;
/** Of those, for the keys of one user: nobody can take every place. */
const VIEWERS_EACH = 5;
/** Games that watch, beside those: they never take an overlay's place. */
const WATCHING_GAMES = 100;
/** Finished maps being asked for or sent: to one player, and in all. A game shows four at a time. */
const PLAYS_EACH = 6, PLAYS = 32;
/** Logs on their way in, of everybody. */
const LOGS_AT_ONCE = 8;
/** Of one player, or of one address without a link. */
const LOGS_AN_HOUR = 200;
/** A page that changes is sent again this often at most; opening one after another is answered this fast. */
const PAGE_MS = 1000, PAGE_BEAT = 250, OPEN_MS = 200;
/** An organiser's press is answered the same for this long, should it come again. */
const PRESS_MS = 10 * 60_000;
/** Presses of one game in ten seconds. */
const PRESSES = 15;
/** Pictures of the pages a game has had open, for when it asks for them. */
const PAGE_PICTURES = 2000;
/** A game with this much waiting to be sent does not read. It is let go, and gets everything when it comes back. */
const UNREAD = 1024 * 1024;

interface Conn {
  ws: WebSocket;
  ip: string;
  /** The key was looked at: null for a game that has none, or whose key is not (or no longer) good. */
  device: { id: string; playerId: string } | null;
  /** What its hello said is taken in. Before that the database may still have it in a song it has left. */
  known: boolean;
  hadKey: boolean;
  game: Game | null;
  link: { id: string; secret: string; told: string; asking?: boolean } | null;
  activeAt: number;
  active: boolean;
  heard: number;
  rev: number;
  lastState: string;
  lastCode: number;
  protocol: number;
  /** The run whose song it holds before the first note, by its own word. */
  held: string | null;
  /** The run it is playing. */
  playing: string | null;
  /** The run it was told the start of: that song begins, whatever comes. */
  begins: string | null;
  /** The live picture it was asked for. */
  picture: Picture | null;
  /** Messages are handled one at a time, in the order they came. */
  /** The page it has open: what it was last told of it, whether there may be news, and when it may be told again. */
  look: { at: LookAt; told: string; stale: boolean; next: number } | null;
  /** When a page was last read for it. */
  pagedAt: number;
  /** Its player is in the run that is on: their own match comes first, and no page is sent. */
  ownRun: boolean;
  pictures: Map<string, PictureSource>;
  queue: Promise<void>;
  waiting: number;
}

export interface Options {
  port: number;
  host?: string;
  redisUrl: string;
  filesDir: string;
  /** Where kept replays go. Without it none are taken in, and games keep theirs. */
  replays?: { dir: string; minFreeGb: number };
  /** What this site calls itself, and its address as players know it. */
  site?: { name: string; host: string };
  /** Whose pictures a game may have. Another one only in tests that show made-up matches. */
  pictureFor?: typeof pictureFor;
  /** How long after a pick the map loads by itself. Another time, or never (Infinity), only in tests. */
  loadAfterMs?: number;
}

export async function startServer(options: Options): Promise<{ port: number; stop: () => Promise<void> }> {
  const conns = new Set<Conn>();
  const percents = new Map<string, number>();
  const lives = new Map<string, Live & { playerId: string; at: number }>();
  let stopping = false;
  const site = options.site ?? { name: 'One Fifteen', host: 'bs.treyo.dev' };

  const pub = new Redis(options.redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
  const sub = new Redis(options.redisUrl, { maxRetriesPerRequest: null });
  // without Redis the site's news arrives with the next look at the database instead, within seconds
  pub.on('error', () => {});
  sub.on('error', () => {});
  const tell = (channel: string, payload: unknown) => void pub.publish(channel, JSON.stringify(payload)).catch(() => {});

  const send = (c: Conn, message: FromServer) => {
    if (c.ws.readyState !== c.ws.OPEN) return;
    if (c.ws.bufferedAmount > UNREAD) return c.ws.terminate();
    c.ws.send(JSON.stringify(message));
  };

  const linked = () => [...conns].filter((c) => c.device && c.known);
  const activeOf = (playerId: string) => linked().find((c) => c.active && c.device!.playerId === playerId);
  const presence = {
    isOnline: (playerId: string) => activeOf(playerId) !== undefined,
    percent: (runId: string, playerId: string) => percents.get(`${runId}:${playerId}`) ?? null,
    hears: (deviceId: string | null) => linked().some((c) => c.active && c.device!.id === deviceId),
  };

  const pictures = new Pictures((p) => viewers.batch(p));
  const plays = new Plays(options.replays?.dir);
  const viewers = new Viewers(pictures, presence, (what, err) => log.error(what, err));

  /** Of a player's connected games, the one in use: the one a song is being played on, else the one last started. */
  async function settle(playerId: string): Promise<void> {
    const inSong = await deviceInSong(playerId);
    const own = linked().filter((c) => c.device!.playerId === playerId).sort((a, b) => b.activeAt - a.activeAt);
    // the game in the song may only have lost its connection: nobody takes its place meanwhile
    const chosen = inSong ? own.find((c) => c.device!.id === inSong) : own[0];
    for (const c of own) c.active = c === chosen;
  }

  /** Players with a game here and none in use: what held it back (a song on another device) may be over. */
  async function settleIdle(): Promise<void> {
    const idle = new Set(linked().map((c) => c.device!.playerId));
    for (const c of linked()) if (c.active) idle.delete(c.device!.playerId);
    await Promise.all([...idle].map(settle));
  }

  // ------------------------------------------------------------ sending state

  let refreshing: Promise<void> | null = null;
  let again = false;
  /** Everyone's state, read afresh; only what differs is sent. Calls while one is running become one more. */
  function refresh(): Promise<void> {
    if (refreshing) {
      again = true;
      return refreshing;
    }
    refreshing = (async () => {
      do {
        again = false;
        const cache: MatchCache = new Map();
        await Promise.all(linked().map((c) => sendState(c, cache)));
        await viewers.refresh(cache);
        for (const c of conns) if (c.look) c.look.stale = true;
        showPages();
      } while (again && !stopping);
    })()
      .catch((err) => log.error('could not send the current state', err))
      .finally(() => { refreshing = null; });
    return refreshing;
  }

  async function sendState(c: Conn, cache: MatchCache): Promise<void> {
    const state = await buildState(c.device!.playerId, presence, cache);
    if (!state || !c.device) return;
    const full: Omit<State, 'rev'> = { ...state, active: c.active };
    // a captain's turn, in the game that is in use
    const own = c.active && c.protocol >= 3 && !c.held && !c.playing && full.match && !full.run?.mine ? await loadMatch(full.match.id, cache) : null;
    const turn = own && (await turnOf(own, c.device.id));
    if (!c.device) return;
    if (turn) full.manage = turn;
    c.ownRun = full.run?.mine === true;
    // a game that is not in use has nothing to do
    if (!c.active && full.run) full.run = { ...full.run, mine: false, enter: false };
    // held for a run that is not there any more (deleted, or over without them): nothing else would let them out
    if (c.held && c.held !== c.begins && full.run?.id !== c.held && !full.stopped.includes(c.held)) full.stopped = [...full.stopped, c.held];
    if (full.run?.startAt) c.begins = full.run.id;
    if (c.picture && full.stopped.includes(c.picture.runId)) {
      pictures.drop(c.picture);
      noMore(c);
    }
    const text = JSON.stringify(full);
    if (text === c.lastState) return;
    c.lastState = text;
    send(c, { ...full, rev: ++c.rev });
  }

  // ------------------------------------------------------------ pages: looking around

  /** Nothing goes to a game in a song, or whose player's own map is on. What it has open waits. */
  const mayLook = (c: Conn) => c.look !== null && c.device !== null && !c.held && !c.playing && !c.ownRun;
  let paging = false;
  let pageTimer: NodeJS.Timeout | undefined;
  /** Send every open page that may have changed, all in one round as soon as one is due. */
  function showPages(): void {
    clearTimeout(pageTimer);
    if (paging || stopping) return;
    const due = [...conns].filter((c) => c.look?.stale && mayLook(c)).map((c) => c.look!.next);
    if (due.length) pageTimer = setTimeout(() => void pageRound(), Math.max(0, Math.min(...due) - Date.now()));
  }

  async function pageRound(): Promise<void> {
    paging = true;
    const now = Date.now();
    const due = [...conns].filter((c) => c.look?.stale && mayLook(c) && c.look.next <= now);
    // on a common beat, so games that opened something at different moments share what is read from then on
    const next = Math.ceil((now + PAGE_MS) / PAGE_BEAT) * PAGE_BEAT;
    const looks = due.map((c) => ({ c, look: c.look! }));
    for (const { c, look } of looks) {
      c.pagedAt = now;
      look.stale = false;
      look.next = next;
    }
    try {
      const cache = new PageCache(plays.shows);
      const who = await lookersOf(due.map((c) => c.device!.id));
      // each by itself: what fails for one is tried again for that one
      await Promise.all(looks.map(async ({ c, look }) => {
        const looker = c.device && who.get(c.device.id);
        if (!looker) return;
        const { page, pictures } = await buildPage(looker, look.at, presence, cache);
        // it opened something else, or went into a song, while this was read
        if (c.look !== look) return;
        if (!mayLook(c)) return void (look.stale = true);
        const text = JSON.stringify(page);
        if (text === look.told) return;
        look.told = text;
        for (const [id, source] of pictures) {
          c.pictures.delete(id);
          c.pictures.set(id, source);
        }
        for (const id of c.pictures.keys()) if (c.pictures.size > PAGE_PICTURES) c.pictures.delete(id);
        send(c, { type: 'page', at: look.at, page });
      }).map((p, i) => p.catch((err) => {
        log.error(`could not send the page of player ${looks[i]!.c.device?.playerId}`, err);
        looks[i]!.look.stale = true;
      })));
    } catch (err) {
      log.error('could not send the open pages', err);
      for (const { look } of looks) look.stale = true;
    } finally {
      paging = false;
      showPages();
    }
  }

  function onLook(c: Conn, at: LookAt | null): void {
    // the same page once more waits its second; another one is there at once, unless they come very fast
    const same = c.look && JSON.stringify(c.look.at) === JSON.stringify(at);
    c.look = at && { at, told: '', stale: true, next: same ? c.look!.next : c.pagedAt + OPEN_MS };
    showPages();
  }

  // ------------------------------------------------------------ organisers' presses

  const presses = new Map<string, { at: number; deviceId: string; done: Promise<{ ok: boolean; error: string | null }> }>();
  /** Do what an organiser pressed, once. One at a time for each game: messages of a connection are, and a game has one. */
  async function onAct(c: Conn, act: Act): Promise<void> {
    const { id, playerId } = c.device!;
    const key = `${id} ${act.id}`;
    const now = Date.now();
    for (const [k, p] of presses) if (now - p.at > PRESS_MS) presses.delete(k);
    let pressed = presses.get(key);
    const first = !pressed;
    if (!pressed) {
      const refuse = (error: string) => send(c, { type: 'done', id: act.id, ok: false, error });
      if (c.held || c.playing) return refuse('Not during a song.');
      if ([...presses.values()].filter((p) => p.deviceId === id && now - p.at < 10_000).length >= PRESSES) return refuse('Too many presses at once. Wait a moment.');
      const done = press(id, act, presence.hears).then(async (d) => {
        log.info(`${act.action} from the game of player ${playerId}, match ${act.matchId}: ${d.ok ? `done as user ${d.userId}` : d.error}`);
        return { ok: d.ok, error: d.ok ? null : d.error };
      });
      pressed = { at: now, deviceId: id, done };
      presses.set(key, pressed);
      // not known whether it was done: another try is another press
      done.catch(() => presses.delete(key));
      if ((await done).ok) tell(SITE_MATCH_CHANNEL, { matchId: act.matchId, at: Date.now() });
    }
    const done = await pressed.done;
    send(c, { type: 'done', id: act.id, ...done });
    // said again it changes nothing, so there is nothing to look up for everyone either. Refused: what was on that screen is old
    if (!first || !done.ok) {
      if (first && c.look) { c.look.stale = true; showPages(); }
      return;
    }
    await step();
    await refresh();
  }

  // ------------------------------------------------------------ the live picture

  const noMore = (c: Conn) => {
    send(c, { type: 'live.send', runId: c.picture!.runId, next: null });
    c.picture = null;
  };

  /** Ask a game for the picture of `runId`, which it plays, or else of the song it is in or has just come out of. */
  async function askForPicture(c: Conn, runId?: string): Promise<void> {
    if (c.protocol < 2 || (runId && c.picture?.runId === runId)) return;
    const found = runId ?? (await pictureRun(c.device!.id, c.device!.playerId));
    const wanted = found && c.device && pictures.want(found, c.device.playerId);
    if (!wanted) return;
    c.picture = wanted.picture;
    send(c, wanted.ask);
  }

  function onBatch(c: Conn, message: Buffer): void {
    c.heard = Date.now();
    if (!c.picture) return;
    const answer = pictures.take(c.picture, message);
    if (answer === 'stop') noMore(c);
    else if (answer) send(c, answer);
  }

  // ------------------------------------------------------------ hearing from games

  async function onHello(c: Conn, msg: Hello): Promise<void> {
    if (msg.protocol < OLDEST_PROTOCOL) {
      send(c, { type: 'update', message: `This version of One Fifteen is too old for the tournament. Get the new one at ${site.host}.` });
      c.ws.close(4000, 'too old');
      return;
    }
    c.game = {
      platform: msg.mod.platform, modVersion: msg.mod.version, gameVersion: msg.mod.gameVersion,
      reportedId: msg.account?.id ?? null, reportedName: msg.account?.name ?? null,
    };
    c.protocol = msg.protocol;
    send(c, {
      // (a game from before 3 hears exactly what it always did)
      type: 'welcome', protocol: msg.protocol >= 3 ? PROTOCOL : 2, linked: c.device !== null, time: Date.now(),
      ...(msg.protocol >= 3 ? { site: { name: site.name.slice(0, 40), can: ['look', 'watch', 'manage', 'logs', 'beside', 'ready'] } } : {}),
    });
    if (!c.device) {
      if (c.hadKey) send(c, { type: 'unlinked' });
      return;
    }
    const { id, playerId } = c.device;
    await deviceSeen(id, c.game);
    // the same game on a new connection: the old one is dead, whether or not we have noticed
    for (const other of conns) {
      if (other !== c && other.device?.id === id) {
        conns.delete(other);
        other.ws.close(4001, 'connected again');
      }
    }
    if (msg.fresh) c.activeAt = (await useDevice(id)).activeAt!.getTime();
    if (await reconcile(id, playerId, msg.runId ?? null, msg.unsent)) await changedFor(playerId);
    c.known = true;
    await settle(playerId);
    log.info(`connected: player ${playerId}, device ${id}, ${msg.mod.platform} ${msg.mod.version}${msg.fresh ? '' : ' (again)'}`);
    await refresh();
    // someone ready may just have come back within hearing
    await step();
    await askForPicture(c);
  }

  async function newCode(c: Conn): Promise<void> {
    if (c.device || !c.game || Date.now() - c.lastCode < 3000) return;
    c.lastCode = Date.now();
    const link = await createLink(c.game);
    c.link = { id: link.linkId, secret: link.secret, told: 'open' };
    send(c, { type: 'link.code', linkId: link.linkId, secret: link.secret, code: link.code, expiresAt: link.expiresAt.getTime() });
  }

  async function checkLink(c: Conn): Promise<void> {
    const link = c.link;
    // one at a time: asking makes a new key each time, and the game must be told the last one made
    if (!link || c.device || link.asking) return;
    link.asking = true;
    const { id, secret, told } = link;
    const now = await linkStatus(id, secret).finally(() => { link.asking = false; });
    if (c.link !== link) return;
    if (now.status === 'linked') {
      c.link = null;
      send(c, { type: 'linked', key: now.key, player: now.player });
    } else if (now.status === 'gone') {
      c.link = null;
      send(c, { type: 'link.expired', linkId: id });
    } else if (now.status !== told) {
      link.told = now.status;
      if (now.status === 'asked') send(c, { type: 'link.asked', linkId: id, by: now.by });
    }
  }

  async function handle(c: Conn, msg: FromGame): Promise<void> {
    if (msg.type === 'hello') return onHello(c, msg);
    if (!c.game) return send(c, { type: 'error', message: 'Say hello first.' });
    if (msg.type === 'link.new') return newCode(c);
    if (msg.type === 'link.resume') {
      if (!c.device) {
        // the connection this game had before may not have noticed yet that it is dead
        for (const other of conns) if (other !== c && other.link?.id === msg.linkId) other.link = null;
        c.link = { id: msg.linkId, secret: msg.secret, told: '' };
        await checkLink(c);
      }
      return;
    }
    if (!c.device) return;
    const { id, playerId } = c.device;

    if ((msg.type === 'look' || msg.type === 'act') && c.protocol < 3) return send(c, { type: 'error', message: 'That message could not be read.' });

    switch (msg.type) {
      case 'look':
        return onLook(c, msg.at);
      case 'act':
        return onAct(c, msg);
      case 'take':
        c.activeAt = (await useDevice(id)).activeAt!.getTime();
        await settle(playerId);
        return refresh();
      case 'unlink':
        await unlinkDevice(id);
        log.info(`unlinked by its player: device ${id}`);
        return dropUnlinked();
      case 'ready':
        if (!c.active || !(await readyUp(id, playerId, msg.runId, msg.ready))) return;
        await step();
        await changedFor(playerId);
        return refresh();

      case 'progress': {
        if (!c.active) return;
        c.held = msg.state === 'entering' || msg.state === 'ready' ? msg.runId : null;
        c.playing = null;
        const key = `${msg.runId}:${playerId}`;
        if (msg.percent != null) percents.set(key, Math.round(msg.percent));
        const news = await recordProgress(id, playerId, msg);
        if (news) {
          await step();
          await changedFor(playerId);
        }
        if (news || msg.state === 'downloading') await refresh();
        // only a run the database has it playing, not whatever it says
        if (msg.state === 'playing') c.playing = await pictureRun(id, playerId, msg.runId);
        if (c.playing) await askForPicture(c, c.playing);
        return;
      }
      case 'live':
        if (c.active) lives.set(playerId, { ...msg, playerId, at: Date.now() });
        if (c.active && c.playing === msg.runId) viewers.live(playerId, msg);
        return;
      case 'result': {
        if (c.playing === msg.runId) c.playing = null;
        // from whichever of the player's games: it is about the run, not about which game is in use now
        const ack = await recordResult(id, playerId, msg);
        send(c, { type: 'ack', id: msg.id, counted: ack.counted, reason: ack.reason });
        if (!ack.fresh) return;
        log.info(`result ${msg.id}: player ${playerId}, run ${msg.runId}, ${msg.end}, ${msg.score}${ack.counted ? '' : `, not counted: ${ack.reason}`}`);
        lives.delete(playerId);
        if (ack.matchId) tell(SITE_MATCH_CHANNEL, { matchId: ack.matchId, at: Date.now() });
        await step();
        await settle(playerId);
        return refresh();
      }
    }
  }

  /** The match page shows how a start is going, so it hears about every step. */
  async function changedFor(playerId: string): Promise<void> {
    const matchId = await matchOf(playerId);
    if (matchId) tell(SITE_MATCH_CHANNEL, { matchId, at: Date.now() });
  }

  async function step(): Promise<void> {
    // looked up at the moment of deciding, not before: a connection can go while this waits its turn
    const changed = await advance((id) => linked().some((c) => c.active && c.device!.id === id));
    const after = options.loadAfterMs ?? LOAD_AFTER_MS;
    if (after < Infinity) changed.push(...(await loadNext((id) => linked().some((c) => c.active && c.device!.playerId === id), after)));
    for (const matchId of new Set(changed)) tell(SITE_MATCH_CHANNEL, { matchId, at: Date.now() });
    if (!changed.length) return;
    await settleIdle();
    await refresh();
  }

  async function dropUnlinked(): Promise<void> {
    const all = linked();
    if (!all.length) return;
    const still = new Set((await prisma.modDevice.findMany({ where: { id: { in: all.map((c) => c.device!.id) }, unlinkedAt: null }, select: { id: true } })).map((d) => d.id));
    for (const c of all.filter((c) => !still.has(c.device!.id))) {
      const { playerId } = c.device!;
      if (c.held && c.held !== c.begins && c.lastState) {
        // held in a song that will never begin for them now: out of it first, as there is no way to press anything in there
        const last = JSON.parse(c.lastState) as Omit<State, 'rev'>;
        send(c, { ...last, run: null, stopped: [...last.stopped, c.held], rev: ++c.rev });
        setTimeout(() => send(c, { type: 'unlinked' }), 1000);
      } else send(c, { type: 'unlinked' });
      c.held = c.playing = c.picture = null;
      c.device = null;
      c.look = null;
      c.hadKey = false;
      c.active = false;
      c.lastState = '';
      await settle(playerId);
    }
  }

  // ------------------------------------------------------------ http and connecting

  const keyFrom = (req: IncomingMessage): string | null => /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1] ?? null;
  const ipOf = (req: IncomingMessage): string => String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)!.trim() || (req.socket.remoteAddress ?? '');

  async function onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? '').split('?')[0]!;
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    if (path === '/mod/health') {
      await prisma.$queryRaw`SELECT 1`;
      return reply(200, { ok: true, protocol: PROTOCOL, connected: linked().length });
    }
    const replay = /^\/mod\/replays\/([\w-]{1,64})$/.exec(path);
    if (replay && (req.method === 'GET' || req.method === 'PUT')) return onReplay(req, replay[1]!, ({ http, body }) => reply(http, body));
    const play = /^\/mod\/plays\/([\w-]{1,64})\/([\w-]{1,64})$/.exec(path);
    if (play && req.method === 'GET') return onPlay(req, res, play[1]!, play[2]!, reply);
    const sent = /^\/mod\/logs\/([^/]+)$/.exec(path);
    if (sent && looksLikeLogId(sent[1]!) && req.method === 'PUT') return onLog(req, sent[1]!, reply);
    const file = /^\/mod\/(?:(maps|covers)\/([0-9a-f]{40})(?:\.zip)?|pictures\/([0-9a-f]{32}))$/.exec(path);
    if (!file || req.method !== 'GET') return reply(404, { error: 'Not found.' });
    const key = keyFrom(req);
    const device = key && looksLikeDeviceKey(key) ? await deviceOf(key) : null;
    if (!device) return reply(401, { error: 'Link this game first.' });
    const picture = file[3];
    const opened = picture && [...conns].find((c) => c.device?.id === device.id)?.pictures.get(picture);
    const from = picture ? opened || (await (options.pictureFor ?? pictureFor)(device.playerId, picture)) : null;
    const served = picture ? from && (await servePicture(options.filesDir, picture, from)) : await serveFile(options.filesDir, file[1] as 'maps' | 'covers', file[2]!);
    if (!served) return reply(404, { error: picture ? 'There is no such picture.' : 'That map could not be found.' });
    res.writeHead(200, { 'content-type': served.type, 'content-length': served.bytes, 'cache-control': 'private, max-age=86400' });
    // (closes the file too when the game goes away half way)
    pipeline(createReadStream(served.path), res, () => {});
  }

  /** Player -> how many plays are on their way to them. */
  const playing = new Map<string, number>();
  /** A finished map as somebody played it, for a game to show. PROTOCOL.md, "Finished maps". */
  async function onPlay(req: IncomingMessage, res: ServerResponse, matchMapId: string, of: string, reply: (status: number, body: unknown) => void): Promise<void> {
    const key = keyFrom(req);
    const device = key && looksLikeDeviceKey(key) ? await deviceOf(key) : null;
    if (!device) return reply(401, { error: 'Link this game first.' });
    const { playerId } = device;
    const own = playing.get(playerId) ?? 0;
    if (own >= PLAYS_EACH) return reply(429, { error: 'Too many at once. Wait for the others.' });
    if ([...playing.values()].reduce((a, b) => a + b, 0) >= PLAYS) return reply(503, { error: 'The server is busy. Try again in a moment.' });
    // gone already: nothing would say so again
    if (res.destroyed || req.socket.destroyed) return;
    playing.set(playerId, own + 1);
    // however it ends, the place is free again when this answer has gone or its game has
    res.once('close', () => {
      const left = playing.get(playerId)! - 1;
      if (left) playing.set(playerId, left);
      else playing.delete(playerId);
    });
    const busy = async () => [...conns].some((c) => c.device?.playerId === playerId && (c.held || c.playing)) || (await hasRunOn(playerId));
    if (await busy()) return reply(409, { error: 'Not while your own map is on.' });
    const file = await playFor(device.id, matchMapId, of);
    const body = file && (await plays.get(file, matchMapId));
    if (!body) return reply(404, { error: 'There is no such play.' });
    // (making it may have taken a moment)
    if (await busy()) return reply(409, { error: 'Not while your own map is on.' });
    // one that takes nothing for this long is let go
    req.socket.setTimeout(30_000, () => req.destroy());
    res.once('finish', () => req.socket.setTimeout(0));
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': body.length, 'cache-control': 'no-store' });
    res.end(body);
  }

  let logsComing = 0;
  /** Who sent logs when: of a player, or of an address without a link. */
  const logged = new Map<string, number[]>();
  /** The log of a start of a game whose player lets it send them, linked or not. PROTOCOL.md, "Logs". */
  async function onLog(req: IncomingMessage, id: string, reply: (status: number, body: unknown) => void): Promise<void> {
    const refuse = (status: number, error: string) => { req.resume(); reply(status, { error }); };
    const length = Number(req.headers['content-length'] ?? NaN);
    if (!Number.isInteger(length) || length < 1) return refuse(411, 'Say how long it is.');
    if (length > MAX_LOG_BYTES) return refuse(413, 'It is too long.');
    if (logsComing >= LOGS_AT_ONCE) return refuse(503, 'The server is busy. Try again in a moment.');
    logsComing++;
    try {
      const key = keyFrom(req);
      const device = key && looksLikeDeviceKey(key) ? await deviceOf(key) : null;
      const who = device?.playerId ?? `at ${ipOf(req)}`;
      const lately = (logged.get(who) ?? []).filter((t) => t > Date.now() - 60 * 60_000);
      if (lately.length >= LOGS_AN_HOUR) return refuse(429, 'Too often. Try again later.');
      logged.set(who, [...lately, Date.now()]);
      req.socket.setTimeout(20_000, () => req.destroy());
      const parts: Buffer[] = [];
      try {
        for await (const part of req) parts.push(part as Buffer);
      } catch {
        return; // the game went away half way
      } finally {
        req.socket.setTimeout(0);
      }
      if (!(await keepLog(id, device?.playerId ?? null, ipOf(req), String(req.headers['x-game'] ?? ''), Buffer.concat(parts)))) return reply(429, { error: 'That is enough for today.' });
      reply(200, { kept: true });
    } finally {
      logsComing--;
    }
  }

  /** By player, not by game: with several games linked, one player could take all the room. */
  const uploading = new Map<string, number>();
  /** A replay the mod recorded: asked about (GET) or sent (PUT). The cases are the table in PROTOCOL.md. */
  async function onReplay(req: IncomingMessage, runId: string, answer: (a: Answer) => void): Promise<void> {
    // what is still coming of a body nobody wants: read and forgotten, so the answer arrives
    const refuse = (a: Answer) => { req.resume(); answer(a); };
    let from: string | null = null;
    try {
      const key = keyFrom(req);
      const found = key && looksLikeDeviceKey(key) ? await deviceOf(key) : null;
      if (!found) return refuse(tryAgain('Link this game first.', 401));
      const { playerId } = found;
      const sha256 = String(req.headers['x-sha256'] ?? '');
      const put = req.method === 'PUT';
      const first = await replayWanted(runId, playerId, put ? sha256 : null);
      if (first.body.status !== 'wanted') return refuse(first);
      if (!options.replays) return refuse(tryAgain('The server has nowhere to keep replays yet.'));
      if (!put) return answer(first);

      const length = Number(req.headers['content-length'] ?? NaN);
      if (!Number.isInteger(length)) return refuse(tryAgain('Say how long the file is.', 411));
      if (length > MAX_REPLAY_BYTES) return refuse({ http: 413, body: { status: 'not-kept', reason: 'The replay is larger than the site keeps.' } });
      if (!/^[0-9a-f]{64}$/.test(sha256)) return refuse(tryAgain('X-Sha256 is missing.', 400));
      if (uploading.has(playerId) || length + [...uploading.values()].reduce((a, b) => a + b, 0) > UPLOADING) return refuse(tryAgain('The server is busy with other replays.'));
      from = playerId;
      uploading.set(from, length);

      req.socket.setTimeout(30_000, () => req.destroy());
      const parts: Buffer[] = [];
      try {
        for await (const part of req) parts.push(part as Buffer);
      } catch {
        return; // the game went away half way: it sends it again
      } finally {
        req.socket.setTimeout(0);
      }
      const bytes = Buffer.concat(parts);
      if (createHash('sha256').update(bytes).digest('hex') !== sha256) return answer(tryAgain('The file did not arrive whole.', 400));
      const done = await keepModReplay(options.replays, runId, playerId, bytes, sha256);
      log.info(`replay of player ${playerId}, run ${runId}, ${bytes.length} bytes: ${done.body.status}${'reason' in done.body ? `, ${done.body.reason}` : ''}`);
      answer(done);
      if (done.matchId) tell(SITE_MATCH_CHANNEL, { matchId: done.matchId, at: Date.now() });
    } catch (err) {
      log.error('could not take in a replay', err);
      refuse(tryAgain('The server cannot take it right now.'));
    } finally {
      if (from) uploading.delete(from);
    }
  }

  const http: Server = createServer((req, res) => {
    onRequest(req, res).catch((err) => {
      log.error('request failed', err);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  // a large replay on a slow line takes minutes
  http.requestTimeout = 15 * 60_000;
  const sockets = new Set<Socket>();
  http.on('connection', (s) => {
    if (stopping) return void s.destroy();
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  http.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    const path = (req.url ?? '').split('?')[0];
    const failed = (err: unknown) => {
      // the database is away: whoever it is tries again, and keeps their key
      log.error('could not look a key up', err);
      socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n');
    };
    if (path === '/mod/watch' && !stopping) {
      const tooMany = () => void socket.end('HTTP/1.1 429 Too Many Requests\r\n\r\n');
      const key = keyFrom(req);
      if (key && looksLikeDeviceKey(key)) {
        if (viewers.games() >= WATCHING_GAMES) return tooMany();
        return void viewers.gameKey(key, req.headers['x-beside'] === '1').then((by) => {
          if (!by) socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
          else if (stopping) socket.destroy();
          else if (by === 'in a song') socket.end('HTTP/1.1 409 Conflict\r\n\r\n');
          else if (viewers.games(by.device.id) >= WATCHING_GAMES) tooMany();
          else wss.handleUpgrade(req, socket, head, (ws) => viewers.add(ws, by));
        }).catch(failed);
      }
      if (viewers.overlays() >= VIEWERS) return tooMany();
      return void viewerKey(req).then((by) => {
        if (!by) socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
        else if (stopping) socket.destroy();
        // counted here, where nothing comes between this and taking the place
        else if (viewers.overlays() >= VIEWERS || viewers.of(by.userId) >= VIEWERS_EACH) tooMany();
        else wss.handleUpgrade(req, socket, head, (ws) => viewers.add(ws, by));
      }).catch(failed);
    }
    if (path !== '/mod/ws' || stopping) return void socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
    const ip = ipOf(req);
    if ([...conns].filter((c) => !c.device && c.ip === ip).length >= 100) return void socket.end('HTTP/1.1 429 Too Many Requests\r\n\r\n');
    const key = keyFrom(req);
    void (async () => {
      const found = key && looksLikeDeviceKey(key) ? await deviceOf(key) : null;
      // a game that came back just as we were leaving: it finds us again in a moment
      if (stopping) return void socket.destroy();
      wss.handleUpgrade(req, socket, head, (ws) => {
        const c: Conn = {
          ws, ip, device: found && { id: found.id, playerId: found.playerId }, known: false, hadKey: key !== null, game: null, link: null,
          activeAt: found?.activeAt?.getTime() ?? 0, active: false, heard: Date.now(), rev: 0, lastState: '', lastCode: 0, protocol: 0, held: null, playing: null, begins: null, picture: null,
          look: null, pagedAt: 0, ownRun: false, pictures: new Map(), queue: Promise.resolve(), waiting: 0,
        };
        conns.add(c);
        ws.on('message', (raw, binary) => (binary ? onBatch(c, raw as Buffer) : onMessage(c, String(raw))));
        ws.on('error', () => {});
        ws.on('close', () => void onClose(c));
      });
    })().catch(failed);
  });

  function onMessage(c: Conn, raw: string): void {
    c.heard = Date.now();
    let msg: FromGame;
    try {
      msg = fromGame.parse(JSON.parse(raw));
    } catch {
      return send(c, { type: 'error', message: 'That message could not be read.' });
    }
    // clocks: answered at once, never behind other work
    if (msg.type === 'ping') return send(c, { type: 'pong', t: msg.t, time: Date.now() });
    if (c.waiting > 200) return void c.ws.close(1008, 'too many messages');
    c.waiting++;
    c.queue = c.queue
      .then(() => handle(c, msg))
      .catch((err) => {
        log.error(`could not handle "${msg.type}"`, err);
        // A game says where it stands, and sends its results, once per connection: on a new one it says all of it again.
        send(c, { type: 'error', message: 'The server could not handle that. Trying again.' });
        c.ws.close(1011, 'try again');
      })
      .finally(() => { c.waiting--; });
  }

  async function onClose(c: Conn): Promise<void> {
    if (!conns.delete(c) || !c.device || stopping) return;
    log.info(`disconnected: player ${c.device.playerId}, device ${c.device.id}`);
    try {
      await settle(c.device.playerId);
      await refresh();
      await changedFor(c.device.playerId);
    } catch (err) {
      log.error('after a disconnect', err);
    }
  }

  // ------------------------------------------------------------ the clock

  sub.on('message', () => {
    void (async () => {
      await dropUnlinked();
      await Promise.all([...conns].map(checkLink));
      await step();
      await settleIdle();
      await refresh();
    })().catch((err) => log.error('after news from the site', err));
  });
  void sub.subscribe(MOD_CHANNEL, SITE_MATCH_CHANNEL).catch(() => {});

  let busy = false;
  let ticks = 0;
  const everySecond = setInterval(() => {
    for (const c of conns) {
      if (Date.now() - c.heard > SILENT_MS) c.ws.terminate();
      if (c.picture && !c.picture.gone && c.picture.batches.length > c.picture.confirmed) send(c, pictures.confirm(c.picture));
    }
    viewers.tidy(SILENT_MS);
    pictures.tidy();
    if (busy) return;
    busy = true;
    ticks++;
    void (async () => {
      await step();
      if (ticks % 5) return;
      // everything the site might have changed without a word reaching us
      await dropUnlinked();
      await Promise.all([...conns].map(checkLink));
      await settleIdle();
      await refresh();
      const online = linked().filter((c) => c.active);
      const tx = pub.multi().del(MOD_ONLINE_KEY);
      if (online.length) tx.hset(MOD_ONLINE_KEY, Object.fromEntries(online.map((c) => [c.device!.id, c.heard])));
      await tx.expire(MOD_ONLINE_KEY, 15).exec().catch(() => {});
      for (const key of percents.keys()) if (percents.size > 500) percents.delete(key);
    })()
      .catch((err) => log.error('regular check failed', err))
      .finally(() => { busy = false; });
  }, 1000);

  const everyHour = setInterval(() => {
    for (const [who, when] of logged) if (when.at(-1)! < Date.now() - 60 * 60_000) logged.delete(who);
    void dropOldLogs().catch((err) => log.error('could not drop old logs', err));
  }, 60 * 60_000);
  void dropOldLogs().catch(() => {});

  const everyQuarter = setInterval(() => {
    viewers.tellNumbers();
    if (!lives.size) return;
    tell(MOD_LIVE_CHANNEL, { at: Date.now(), players: [...lives.values()] });
    lives.clear();
  }, 250);

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(options.port, options.host ?? '0.0.0.0', resolve);
  });
  const address = http.address();
  const port = typeof address === 'object' && address ? address.port : options.port;
  log.info(`One Fifteen server on :${port}`);

  return {
    port,
    stop: async () => {
      stopping = true;
      clearInterval(everySecond);
      clearInterval(everyQuarter);
      clearInterval(everyHour);
      clearTimeout(pageTimer);
      for (const c of conns) c.ws.close(1012, 'restarting');
      viewers.close();
      plays.stop();
      await new Promise((r) => setTimeout(r, 100));
      for (const s of sockets) s.destroy();
      await Promise.allSettled([...conns].map((c) => c.queue));
      await refreshing?.catch(() => {});
      await new Promise<void>((r) => http.close(() => r()));
      pub.disconnect();
      sub.disconnect();
    },
  };
}
