import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { fromServer, type FromServer, type State } from '@bscs/mod';

/**
 * A game without the game. It does what PROTOCOL.md asks of the mod, so it is
 * also the shortest description of how the real ones have to behave.
 */
export interface Song {
  runId: string;
  /** When its first note played, on this game's own clock. */
  began: number | null;
  ended: number | null;
}

export class FakeGame {
  ws: WebSocket | null = null;
  state: State | null = null;
  seen: FromServer[] = [];
  /** What is on disk: survives a crash. */
  disk: { key: string | null; unsent: Array<Record<string, unknown>> };
  /** What is in memory: does not. */
  loaded: string | null = null;
  song: Song | null = null;
  songs: Song[] = [];
  fresh = true;
  songMs = 400;
  loadMs = 10;
  /** From being told to go in, to standing before the first note. */
  enterMs = 10;
  /** Until this is called off, the game does not get to the first note. */
  stuck = false;
  score = 800_000;
  failNoFail = false;
  autoReconnect = true;
  private closed = false;
  private timers = new Set<NodeJS.Timeout>();
  private saidState = '';

  constructor(readonly url: string, key: string | null = null, readonly name = 'game', readonly account = { id: '1', name: 'x' }) {
    this.disk = { key, unsent: [] };
  }

  connect(): this {
    this.closed = false;
    const headers = this.disk.key ? { authorization: `Bearer ${this.disk.key}` } : undefined;
    const ws = new WebSocket(this.url, { headers });
    this.ws = ws;
    ws.on('open', () => {
      this.say({
        type: 'hello', protocol: 1, mod: { version: '0.1.0', platform: 'pc', gameVersion: '1.40.8' }, account: this.account,
        fresh: this.fresh, runId: this.song && !this.song.ended ? this.song.runId : this.loaded, unsent: this.disk.unsent.map((r) => r.runId),
      });
      this.fresh = false;
      this.saidState = '';
      for (const r of this.disk.unsent) this.say(r);
    });
    ws.on('message', (raw) => this.hear(fromServer.parse(JSON.parse(String(raw)))));
    ws.on('error', () => {});
    ws.on('close', () => {
      if (this.ws === ws) this.ws = null;
      if (!this.closed && this.autoReconnect && !this.seen.some((m) => m.type === 'update')) this.after(50, () => this.ws || this.connect());
    });
    return this;
  }

  /** The connection goes; the game does not notice more than that. */
  drop(stayAway = false) {
    this.autoReconnect = !stayAway;
    this.ws?.terminate();
    this.ws = null;
  }

  /** The game itself is gone. Only what was on disk is left. */
  crash() {
    this.closed = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.ws?.terminate();
    this.ws = null;
    this.loaded = null;
    this.song = null;
    this.state = null;
    this.fresh = true;
  }

  close() {
    this.crash();
  }

  say(message: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  private after(ms: number, fn: () => void) {
    const t = setTimeout(() => { this.timers.delete(t); fn(); }, ms);
    this.timers.add(t);
  }

  private progress(runId: string, state: string, more: object = {}) {
    if (this.saidState === runId + state) return;
    this.saidState = runId + state;
    this.say({ type: 'progress', runId, state, ...more });
  }

  private hear(m: FromServer) {
    this.seen.push(m);
    if (m.type === 'linked') {
      this.disk.key = m.key;
      this.ws?.close();
    }
    if (m.type === 'unlinked') this.disk.key = null;
    if (m.type === 'ack') this.disk.unsent = this.disk.unsent.filter((r) => r.id !== m.id);
    if (m.type === 'state') {
      this.state = m;
      this.act();
    }
  }

  /** Everything the game does follows from the newest state alone. */
  private act() {
    const s = this.state!;
    if (this.song && s.stopped.includes(this.song.runId)) this.end('stopped');
    const run = s.run;
    if (this.song) {
      // in a song, or holding one: only its start time matters
      if (run?.id === this.song.runId) {
        if (this.song.began === null) this.maybeBegin(run.startAt);
        else this.progress(run.id, 'playing');
      }
      return;
    }
    if (!run?.mine || !s.active || this.songs.some((x) => x.runId === run.id)) return;
    if (this.loaded !== run.id) {
      this.progress(run.id, 'loading');
      this.after(this.loadMs, () => {
        this.loaded = run.id;
        this.progress(run.id, 'loaded');
        this.act();
      });
      return;
    }
    if (!run.enter) return this.progress(run.id, 'loaded');
    this.song = { runId: run.id, began: null, ended: null };
    this.progress(run.id, 'entering');
    const arrive = () => {
      if (this.stuck) return this.after(20, arrive);
      this.progress(run.id, 'ready');
      this.ready = true;
      if (this.state?.run?.id === run.id) this.maybeBegin(this.state.run.startAt);
    };
    this.after(this.enterMs, arrive);
  }

  private ready = false;
  private begun = '';
  private maybeBegin(startAt: number | null) {
    const song = this.song!;
    if (startAt === null) {
      // back after a lost connection, still holding
      if (this.ready) this.progress(song.runId, 'ready');
      return;
    }
    if (!this.ready || this.begun === song.runId) return;
    this.begun = song.runId;
    this.after(Math.max(0, startAt - Date.now()), () => {
      if (this.song !== song) return;
      song.began = Date.now();
      this.songs.push(song);
      this.progress(song.runId, 'playing');
      this.after(this.songMs, () => this.song === song && this.end('clear'));
    });
  }

  end(how: 'clear' | 'quit' | 'stopped') {
    const song = this.song!;
    song.ended = Date.now();
    this.song = null;
    this.ready = false;
    this.loaded = null;
    if (song.began === null) {
      this.songs.push(song);
      return this.progress(song.runId, 'left');
    }
    const map = this.state!.match!.maps.find((m) => m.id === this.state!.run?.mapId);
    const result = {
      type: 'result', id: randomUUID(), runId: song.runId, end: how, hash: map?.hash ?? this.hash, score: this.score, maxScore: this.maxScore,
      shownScore: this.failNoFail ? Math.round(this.score / 2) : this.score, failed: this.failNoFail, goodCuts: 700, badCuts: 1, misses: 2, maxCombo: 300,
      songTime: this.songMs / 1000, startedAt: song.began, endedAt: song.ended,
    };
    this.disk.unsent.push(result);
    this.say(result);
  }
  hash = '0'.repeat(40);
  maxScore = 900_000;
}

export async function until<T>(what: string, check: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`waited ${ms} ms for: ${what}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}
export const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
