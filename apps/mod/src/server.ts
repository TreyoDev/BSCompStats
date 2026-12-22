import { createReadStream } from 'node:fs';
import type { Socket } from 'node:net';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { Redis } from 'ioredis';
import { WebSocketServer, type WebSocket } from 'ws';
import { prisma } from '@bscs/db';
import {
  advance, buildState, createLink, deviceInSong, deviceOf, deviceSeen, fromGame, linkStatus, looksLikeDeviceKey, matchOf,
  MOD_CHANNEL, MOD_LIVE_CHANNEL, MOD_ONLINE_KEY, OLDEST_PROTOCOL, PROTOCOL, reconcile, recordProgress, recordResult, unlinkDevice, useDevice,
  type FromGame, type FromServer, type Game, type Hello, type Live, type MatchCache,
} from '@bscs/mod';
import { serveFile } from './files.js';
import { log } from './log.js';

/**
 * One WebSocket per game.
 *
 * Nothing about a match is remembered here: it is all read back from the
 * database, so this can be restarted in the middle of a song and nobody
 * notices. What it holds is who is connected, and numbers nobody needs later.
 */

const SITE_MATCH_CHANNEL = 'bscs:match';
/** A game says something every two seconds. After this long without, it is gone. */
const SILENT_MS = 10_000;

interface Conn {
  ws: WebSocket;
  ip: string;
  /** The key was looked at: null for a game that has none, or whose key is not (or no longer) good. */
  device: { id: string; playerId: string } | null;
  hadKey: boolean;
  game: Game | null;
  link: { id: string; secret: string; told: string; asking?: boolean } | null;
  activeAt: number;
  active: boolean;
  heard: number;
  rev: number;
  lastState: string;
  lastCode: number;
  /** Messages are handled one at a time, in the order they came. */
  queue: Promise<void>;
  waiting: number;
}

export interface Options {
  port: number;
  host?: string;
  redisUrl: string;
  filesDir: string;
}

export async function startServer(options: Options): Promise<{ port: number; stop: () => Promise<void> }> {
  const conns = new Set<Conn>();
  const percents = new Map<string, number>();
  const lives = new Map<string, Live & { playerId: string; at: number }>();
  let stopping = false;

  const pub = new Redis(options.redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
  const sub = new Redis(options.redisUrl, { maxRetriesPerRequest: null });
  // without Redis the site's news arrives with the next look at the database instead, within seconds
  pub.on('error', () => {});
  sub.on('error', () => {});
  const tell = (channel: string, payload: unknown) => void pub.publish(channel, JSON.stringify(payload)).catch(() => {});

  const send = (c: Conn, message: FromServer) => {
    if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify(message));
  };

  const linked = () => [...conns].filter((c) => c.device && c.game);
  const activeOf = (playerId: string) => linked().find((c) => c.active && c.device!.playerId === playerId);
  const presence = {
    isOnline: (playerId: string) => activeOf(playerId) !== undefined,
    percent: (runId: string, playerId: string) => percents.get(`${runId}:${playerId}`) ?? null,
  };

  /** Of a player's connected games, the one in use: the one a song is being played on, else the one last started. */
  async function settle(playerId: string): Promise<void> {
    const inSong = await deviceInSong(playerId);
    const own = linked().filter((c) => c.device!.playerId === playerId).sort((a, b) => b.activeAt - a.activeAt);
    // the game in the song may only have lost its connection: nobody takes its place meanwhile
    const chosen = inSong ? own.find((c) => c.device!.id === inSong) : own[0];
    for (const c of own) c.active = c === chosen;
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
      } while (again && !stopping);
    })()
      .catch((err) => log.error('could not send the current state', err))
      .finally(() => { refreshing = null; });
    return refreshing;
  }

  async function sendState(c: Conn, cache: MatchCache): Promise<void> {
    const state = await buildState(c.device!.playerId, presence, cache);
    if (!state) return;
    const full = { ...state, active: c.active };
    // a game that is not in use has nothing to do
    if (!c.active && full.run) full.run = { ...full.run, mine: false, enter: false };
    const text = JSON.stringify(full);
    if (text === c.lastState) return;
    c.lastState = text;
    send(c, { ...full, rev: ++c.rev });
  }

  // ------------------------------------------------------------ hearing from games

  async function onHello(c: Conn, msg: Hello): Promise<void> {
    if (msg.protocol < OLDEST_PROTOCOL) {
      send(c, { type: 'update', message: 'This version of One Fifteen is too old for the tournament. Get the new one at bs.treyo.dev.' });
      c.ws.close(4000, 'too old');
      return;
    }
    c.game = {
      platform: msg.mod.platform, modVersion: msg.mod.version, gameVersion: msg.mod.gameVersion,
      reportedId: msg.account?.id ?? null, reportedName: msg.account?.name ?? null,
    };
    send(c, { type: 'welcome', protocol: PROTOCOL, linked: c.device !== null, time: Date.now() });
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
    await settle(playerId);
    log.info(`connected: player ${playerId}, device ${id}, ${msg.mod.platform} ${msg.mod.version}${msg.fresh ? '' : ' (again)'}`);
    await refresh();
    // someone ready may just have come back within hearing
    await step();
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

    switch (msg.type) {
      case 'take':
        c.activeAt = (await useDevice(id)).activeAt!.getTime();
        await settle(playerId);
        return refresh();
      case 'unlink':
        await unlinkDevice(id);
        log.info(`unlinked by its player: device ${id}`);
        return dropUnlinked();
      case 'progress': {
        if (!c.active) return;
        const key = `${msg.runId}:${playerId}`;
        if (msg.percent != null) percents.set(key, Math.round(msg.percent));
        const news = await recordProgress(id, playerId, msg);
        if (news) {
          await step();
          await changedFor(playerId);
        }
        if (news || msg.state === 'downloading') await refresh();
        return;
      }
      case 'live':
        if (c.active) lives.set(playerId, { ...msg, playerId, at: Date.now() });
        return;
      case 'result': {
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
    for (const matchId of new Set(changed)) tell(SITE_MATCH_CHANNEL, { matchId, at: Date.now() });
    if (changed.length) await refresh();
  }

  async function dropUnlinked(): Promise<void> {
    const all = linked();
    if (!all.length) return;
    const still = new Set((await prisma.modDevice.findMany({ where: { id: { in: all.map((c) => c.device!.id) }, unlinkedAt: null }, select: { id: true } })).map((d) => d.id));
    for (const c of all.filter((c) => !still.has(c.device!.id))) {
      const { playerId } = c.device!;
      send(c, { type: 'unlinked' });
      c.device = null;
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
    const file = /^\/mod\/(maps|covers)\/([0-9a-f]{40})(?:\.zip)?$/.exec(path);
    if (!file || req.method !== 'GET') return reply(404, { error: 'Not found.' });
    const key = keyFrom(req);
    if (!key || !looksLikeDeviceKey(key) || !(await deviceOf(key))) return reply(401, { error: 'Link this game first.' });
    const served = await serveFile(options.filesDir, file[1] as 'maps' | 'covers', file[2]!);
    if (!served) return reply(404, { error: 'That map could not be found.' });
    res.writeHead(200, { 'content-type': served.type, 'content-length': served.bytes, 'cache-control': 'private, max-age=86400' });
    createReadStream(served.path).on('error', () => res.destroy()).pipe(res);
  }

  const http: Server = createServer((req, res) => {
    onRequest(req, res).catch((err) => {
      log.error('request failed', err);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  const sockets = new Set<Socket>();
  http.on('connection', (s) => {
    if (stopping) return void s.destroy();
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  http.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    if ((req.url ?? '').split('?')[0] !== '/mod/ws' || stopping) return void socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
    const ip = ipOf(req);
    if ([...conns].filter((c) => !c.device && c.ip === ip).length >= 100) return void socket.end('HTTP/1.1 429 Too Many Requests\r\n\r\n');
    const key = keyFrom(req);
    void (async () => {
      const found = key && looksLikeDeviceKey(key) ? await deviceOf(key) : null;
      // a game that came back just as we were leaving: it finds us again in a moment
      if (stopping) return void socket.destroy();
      wss.handleUpgrade(req, socket, head, (ws) => {
        const c: Conn = {
          ws, ip, device: found && { id: found.id, playerId: found.playerId }, hadKey: key !== null, game: null, link: null,
          activeAt: found?.activeAt?.getTime() ?? 0, active: false, heard: Date.now(), rev: 0, lastState: '', lastCode: 0, queue: Promise.resolve(), waiting: 0,
        };
        conns.add(c);
        ws.on('message', (raw) => onMessage(c, String(raw)));
        ws.on('error', () => {});
        ws.on('close', () => void onClose(c));
      });
    })().catch((err) => {
      // the database is away: the game tries again, and keeps its key
      log.error('could not look a key up', err);
      socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n');
    });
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
        // not answered, so the game keeps its result and sends it again
        send(c, { type: 'error', message: 'The server could not handle that. Trying again.' });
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
      await refresh();
    })().catch((err) => log.error('after news from the site', err));
  });
  void sub.subscribe(MOD_CHANNEL, SITE_MATCH_CHANNEL).catch(() => {});

  let busy = false;
  let ticks = 0;
  const everySecond = setInterval(() => {
    for (const c of conns) if (Date.now() - c.heard > SILENT_MS) c.ws.terminate();
    if (busy) return;
    busy = true;
    ticks++;
    void (async () => {
      await step();
      if (ticks % 5) return;
      // everything the site might have changed without a word reaching us
      await dropUnlinked();
      await Promise.all([...conns].map(checkLink));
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

  const everyQuarter = setInterval(() => {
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
      for (const c of conns) c.ws.close(1012, 'restarting');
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
