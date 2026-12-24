import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { WebSocket } from 'ws';
import { BATCH_WINDOW, fromServer, replayAnswer, writePlayBatch, type Act, type FromServer, type LookAt, type Page, type PlayBatch, type PlayNumbers, type ReplayAnswer, type State } from '@bscs/mod';
import type { Replay } from './replay.js';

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

const place = (x: number, y: number, z: number) => ({ position: [x, y, z] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] });
const sample = readFileSync(new URL('../../../packages/mod/protocol/examples/replay.bsor', import.meta.url));

/** The example replay, as if of this map by this player. */
export function makeReplay(hash: string, score: number, playerId = String(Math.random()).slice(2).padEnd(17, '0').slice(0, 17)): Buffer {
  const b = Buffer.from(sample);
  const at = b.indexOf('76561190000000001');
  b.write(playerId, at, 'latin1');
  const mapHash = /[0-9A-F]{40}/.exec(b.toString('latin1'))!;
  b.write(hash.toUpperCase(), mapHash.index, 'latin1');
  b.writeInt32LE(score, b.indexOf('ExpertPlus') + 'ExpertPlus'.length);
  return b;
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
  /** Its scores at every tenth of a second of the song, as mods since 0.1.3 do. Else with each batch. */
  tenths = false;
  loadMs = 10;
  /** From being told to go in, to standing before the first note. */
  enterMs = 10;
  /** Until this is called off, the game does not get to the first note. */
  stuck = false;
  score = 800_000;
  failNoFail = false;
  /** A real player's replay: its song has their picture, numbers and result, and their replay is what it sends. */
  real: Replay | null = null;
  autoReconnect = true;
  /** 1: a mod from before the live picture and replays; 2: before looking around. */
  protocol = 3;
  /** What the site says it is and has; null on one from before 3. */
  site: { name: string; can: string[] } | null = null;
  /** What is open besides its own match, and the newest page of that. */
  at: LookAt | null = null;
  page: Page | null = null;
  /** When each page came. */
  pages: Array<{ at: number; page: Page }> = [];
  private waiting = new Map<string, (d: { ok: boolean; error: string | null }) => void>();
  /** The live picture of the song it is in or was in last: every batch of it, in memory. */
  picture: { runId: string; batches: Uint8Array[] } | null = null;
  /** Real ones close a batch every 250 ms; songs here are short. */
  batchMs = 40;
  /** Frames in a batch. 300 make it nearly as large as one may be. */
  frames = 2;
  /** What this connection was asked for, and how far it has been told its batches came. */
  private sending: { next: number; confirmed: number } | null = null;
  /** Whether it sends its replays. */
  uploads = false;
  replays = new Map<string, Buffer>();
  answers: ReplayAnswer[] = [];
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
        type: 'hello', protocol: this.protocol, mod: { version: '0.1.0', platform: 'pc', gameVersion: '1.40.8' }, account: this.account,
        fresh: this.fresh, runId: this.song && !this.song.ended ? this.song.runId : this.loaded, unsent: this.disk.unsent.map((r) => r.runId),
      });
      this.fresh = false;
      this.saidState = '';
      this.sending = null;
      for (const r of this.disk.unsent) this.say(r);
      if (this.uploads) void this.sendReplays();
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
    this.at = this.page = null;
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
    if (m.type === 'welcome') {
      this.site = m.site ?? null;
      if (this.at && m.linked && this.site?.can.includes('look')) this.say({ type: 'look', at: this.at });
    }
    // one for something it has left again is nothing to it
    if (m.type === 'page' && JSON.stringify(m.at) === JSON.stringify(this.at)) {
      this.page = m.page;
      this.pages.push({ at: Date.now(), page: m.page });
    }
    if (m.type === 'done') {
      this.waiting.get(m.id)?.(m);
      this.waiting.delete(m.id);
    }
    if (m.type === 'ack') {
      this.disk.unsent = this.disk.unsent.filter((r) => r.id !== m.id);
      if (this.uploads) void this.sendReplays();
    }
    if (m.type === 'live.send' && m.runId === this.picture?.runId) {
      this.sending = m.next === null ? null : { next: m.next, confirmed: m.next };
      this.sendPicture();
    }
    if (m.type === 'live.have' && m.runId === this.picture?.runId && this.sending) {
      this.sending.confirmed = Math.max(this.sending.confirmed, m.next);
      this.sendPicture();
    }
    if (m.type === 'state') {
      this.state = m;
      // its own match comes first: whatever is open closes
      if (m.run?.mine && this.at) this.look(null);
      this.follow();
    }
  }

  /** Open something, or nothing. */
  look(at: LookAt | null) {
    this.at = at;
    this.page = null;
    if (this.site?.can.includes('look')) this.say({ type: 'look', at });
  }

  /** Press a button of the open match page, as an organiser would: the first of this kind, or the one for this map or run. */
  act(action: Act['action'], on?: string): Promise<{ ok: boolean; error: string | null }> {
    const page = this.page ?? (this.at || !this.state?.match ? null : { page: 'match' as const, match: this.state.match, manage: this.state.manage ?? null });
    const manage = page?.page === 'match' ? page.manage : null;
    const button = manage?.can.find((b) => b.action === action && (!on || b.mapId === on || b.runId === on));
    if (page?.page !== 'match' || !button) throw new Error(`no button "${action}": ${manage ? manage.can.map((b) => b.action).join(', ') : 'none at all'}`);
    return this.press({
      type: 'act', id: randomUUID(), matchId: page.match.id, action, ...(button.mapId ? { mapId: button.mapId } : {}), ...(button.runId ? { runId: button.runId } : {}),
      ...(action === 'pick' || action === 'ban' || action === 'undo' ? { after: manage!.after } : {}),
    } as Act);
  }
  /** The message itself, whatever the page says. */
  press(act: Act): Promise<{ ok: boolean; error: string | null }> {
    return new Promise((resolve) => {
      this.waiting.set(act.id, resolve);
      this.say(act);
    });
  }

  private sendPicture() {
    const s = this.sending;
    while (s && this.ws?.readyState === WebSocket.OPEN && s.next < this.picture!.batches.length && s.next < s.confirmed + BATCH_WINDOW) this.ws.send(this.picture!.batches[s.next++]!);
  }

  private record(song: Song) {
    const picture = (this.picture = { runId: song.runId, batches: [] as Uint8Array[] });
    this.sending = null;
    let from = 0;
    const real = this.real, at = { poses: 0, notes: 0, walls: 0, heights: 0, numbers: 0 };
    /** Of a real song, all that happened by then and is in no batch yet. */
    const upTo = <T extends { time: number }>(k: keyof typeof at, to: number) => { const l = real![k] as unknown as T[], a = at[k]; while (at[k] < l.length && l[at[k]]!.time <= to) at[k]++; return l.slice(a, at[k]); };
    let numbers = { score: 0, maxSoFar: 0, combo: 0, misses: 0 };
    const close = (end: PlayBatch['end']) => {
      const now = Math.max(from, (Date.now() - song.began!) / 1000);
      // a real picture of a long time (this program was held up) is more than one batch may hold, so it goes in several
      while (real && now - from > 1) one(null, from + 1);
      one(end, now);
    };
    const one = (end: PlayBatch['end'], to: number) => {
      const seq = picture.batches.length;
      const played = { mod: { version: '0', platform: 'pc' as const, gameVersion: '1.40.8' }, hash: this.hashNow(), difficulty: 'ExpertPlus', mode: 'Standard', modifiers: ['NF'], startedAt: song.began!, colors: null };
      const head = { runId: song.runId, seq, last: end !== null, at: Date.now(), from, to, fps: 90, end, pauses: [] };
      if (real) {
        const said = upTo<PlayNumbers>('numbers', to);
        numbers = said.at(-1) ?? numbers;
        picture.batches.push(writePlayBatch({
          ...head, begin: seq ? null : { ...played, leftHanded: real.leftHanded, height: real.height, jumpDistance: real.jumpDistance, environment: real.environment },
          poses: upTo('poses', to), notes: upTo('notes', to), walls: upTo('walls', to), heights: upTo('heights', to), numbers: said,
        }));
      } else {
        numbers = { score: seq * 115, maxSoFar: seq * 115 + 1, combo: seq, misses: 0 };
        picture.batches.push(writePlayBatch({
          ...head, begin: seq ? null : { ...played, leftHanded: false, height: 1.7, jumpDistance: 18, environment: 'DefaultEnvironment' },
          poses: Array.from({ length: this.frames }, (_, i) => ({ time: from + ((to - from) * i) / this.frames, head: place(0, 1.7, 0), left: place(-0.3, 1, 0.4), right: place(0.3, 1, 0.4) })),
          notes: [], walls: [], heights: [],
          numbers: [{ time: to, ...numbers, energy: 1, multiplier: 8, progress: 0, failed: false }],
        }));
      }
      from = to;
      this.sendPicture();
      if (!this.tenths) this.say({ type: 'live', runId: song.runId, songTime: to, score: numbers.score, maxSoFar: numbers.maxSoFar, combo: numbers.combo, misses: numbers.misses });
    };
    let slot = -1, at10 = 0, seen = { score: 0, maxSoFar: 0, combo: 0, misses: 0 };
    const tenth = () => this.after(4, () => {
      if (this.song !== song) return;
      const t = (Date.now() - song.began!) / 1000, now = Math.floor(t * 10);
      if (now !== slot) {
        slot = now;
        if (real) while (at10 < real.numbers.length && real.numbers[at10]!.time <= t) { const { score, maxSoFar, combo, misses } = real.numbers[at10++]!; seen = { score, maxSoFar, combo, misses }; }
        else seen = { score: slot * 115, maxSoFar: slot * 115 + 1, combo: slot, misses: 0 };
        this.say({ type: 'live', runId: song.runId, songTime: t, ...seen });
      }
      tenth();
    });
    if (this.tenths) tenth();
    const next = () => this.after(this.batchMs, () => { if (this.song === song) { close(null); next(); } });
    next();
    this.closePicture = (how) => close({ end: how });
  }
  private closePicture: (how: 'clear' | 'quit' | 'stopped') => void = () => {};
  private hashNow = () => this.state?.match?.maps.find((m) => m.id === this.state!.run?.mapId)?.hash ?? this.hash;

  /** One try at everything on disk, as PROTOCOL.md has it: asked first, only "kept" and "not-kept" end it. */
  async sendReplays() {
    for (const [runId, bytes] of this.replays) {
      if (this.song || this.disk.unsent.some((r) => r.runId === runId)) continue;
      const said = async (method: 'GET' | 'PUT', body?: Buffer) => {
        const res = await fetch(`${this.url.replace(/^ws/, 'http').replace(/\/ws$/, '')}/replays/${runId}`, {
          method, body: body && new Uint8Array(body), headers: { authorization: `Bearer ${this.disk.key}`, ...(body ? { 'x-sha256': createHash('sha256').update(body).digest('hex') } : {}) },
        });
        const answer = replayAnswer.parse(await res.json());
        this.answers.push(answer);
        if (answer.status === 'kept' || answer.status === 'not-kept') this.replays.delete(runId);
        return answer.status;
      };
      try {
        if ((await said('GET')) === 'wanted') await said('PUT', bytes);
      } catch { /* later */ }
    }
  }

  /** Everything the game does follows from the newest state alone. */
  private follow() {
    const s = this.state!;
    if (this.song && s.stopped.includes(this.song.runId)) this.end('stopped');
    const run = s.run;
    if (this.song) {
      // in a song, or holding one: only its start time matters
      if (run?.id === this.song.runId) {
        if (this.song.began === null) this.maybeBegin(run.startAt);
        else this.progress(run.id, 'playing');
      } else if (this.ready && this.begun !== this.song.runId) this.end('stopped'); // held for a run that is gone
      return;
    }
    if (!run?.mine || !s.active || this.songs.some((x) => x.runId === run.id)) return;
    if (this.loaded !== run.id) {
      this.progress(run.id, 'loading');
      this.after(this.loadMs, () => {
        this.loaded = run.id;
        this.progress(run.id, 'loaded');
        this.follow();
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
      this.record(song);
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
    this.closePicture(how);
    const hash = this.hashNow();
    const real = this.real;
    if (how !== 'stopped') this.replays.set(song.runId, real?.file ?? makeReplay(hash, this.failNoFail ? Math.round(this.score / 2) : this.score));
    const result = {
      type: 'result', id: randomUUID(), runId: song.runId, end: how, hash, score: this.score, maxScore: this.maxScore,
      shownScore: this.failNoFail ? Math.round(this.score / 2) : this.score, failed: this.failNoFail, goodCuts: real?.good ?? 700, badCuts: real?.bad ?? 1, misses: real?.missed ?? 2, maxCombo: real?.maxCombo ?? 300,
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
