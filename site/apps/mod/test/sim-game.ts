import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Act, FromServer, LookAt, Page, State } from '@bscs/mod';
import type { FakeGame, Song } from './fake-game.js';

/**
 * A real mod's own code, without the game around it, in place of FakeGame: a program that takes commands on stdin and tells
 * news on stdout (pc/sim/Sim.cs says which). SIM is the command that runs it, without its two arguments.
 */
const SETTINGS = ['songMs', 'loadMs', 'enterMs', 'stuck', 'score', 'maxScore', 'failNoFail'] as const;

export class SimGame {
  state: State | null = null;
  seen: FromServer[] = [];
  disk: { key: string | null; unsent: Array<Record<string, unknown>> };
  song: Song | null = null;
  songs: Song[] = [];
  errors = '';
  site: { name: string; can: string[] } | null = null;
  page: Page | null = null;
  pages: Array<{ at: number; page: Page }> = [];
  private waiting: Array<(d: { ok: boolean; error: string | null }) => void> = [];
  private child: ChildProcess | null = null;
  private readonly dir = mkdtempSync(join(tmpdir(), 'sim-'));
  private readonly values: Record<string, unknown> = {};

  constructor(readonly url: string, key: string | null, readonly name: string, readonly account = { id: '1', name: 'x' }) {
    this.disk = { key, unsent: [] };
    if (key) writeFileSync(join(this.dir, 'device.key'), key);
    for (const name of SETTINGS) {
      Object.defineProperty(this, name, {
        get: () => this.values[name],
        set: (v) => { this.values[name] = v; this.tell(`set ${name} ${v}`); },
      });
    }
  }

  set autoReconnect(_: boolean) {}
  get ws() {
    return { send: (raw: string) => this.tell(`raw ${raw}`) };
  }

  private tell(line: string) {
    this.child?.stdin?.write(line + '\n');
  }

  connect(): this {
    if (this.child) {
      this.tell('back');
      return this;
    }
    const [command, ...args] = process.env.SIM!.split(' ');
    const child = spawn(command!, [...args, this.url, this.dir], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, SIM_ID: this.account.id, SIM_NAME: this.account.name } });
    this.child = child;
    child.stdin.on('error', () => {});
    child.stderr.on('data', (d) => { this.errors += d; });
    createInterface({ input: child.stdout }).on('line', (line) => {
      const at = line.indexOf('@@');
      if (at < 0 || this.child !== child) return;
      let news;
      // a game that was killed may have been in the middle of a line
      try { news = JSON.parse(line.slice(at + 2)); } catch (e) { if (child.killed) return; throw e; }
      this.news(news);
    });
    for (const [k, v] of Object.entries(this.values)) this.tell(`set ${k} ${v}`);
    return this;
  }

  private news(n: any) {
    if (n.ev === 'seen') {
      // what the program understood, put back together: a state it read wrongly shows here
      const message = n.message.type === 'state' ? n.state && { type: 'state', ...n.state } : n.message;
      this.seen.push(message);
      if (message.type === 'state') this.state = message;
      if (message.type === 'unlinked') this.state = null;
      if (message.type === 'welcome') this.site = message.site ?? null;
      if (message.type === 'done') this.waiting.shift()?.(message);
    } else if (n.ev === 'page') {
      this.page = n.page;
      this.pages.push({ at: Date.now(), page: n.page });
    } else if (n.ev === 'began') {
      this.song = { runId: n.runId, began: n.at, ended: null };
      this.songs.push(this.song);
    } else if (n.ev === 'ended') {
      if (this.song) this.song.ended = n.at;
      this.song = null;
    } else if (n.ev === 'unsent') {
      this.disk.unsent = n.results;
    } else if (n.ev === 'key') {
      this.disk.key = n.key || null;
    }
  }

  look(at: LookAt | null) {
    this.page = null;
    this.tell(`look ${at ? `${at.page}${'id' in at ? ` ${at.id}` : ''}` : 'nothing'}`);
  }
  /** The mod's own code presses the button of the page it has. */
  act(action: Act['action'], on?: string): Promise<{ ok: boolean; error: string | null }> {
    return new Promise((resolve) => {
      this.waiting.push(resolve);
      this.tell(`act ${action}${on ? ` ${on}` : ''}`);
    });
  }
  press(act: Act): Promise<{ ok: boolean; error: string | null }> {
    return new Promise((resolve) => {
      this.waiting.push(resolve);
      this.say(act);
    });
  }

  say(message: unknown) {
    this.tell(`raw ${JSON.stringify(message)}`);
  }
  drop(stayAway = false) {
    this.tell(stayAway ? 'away' : 'drop');
  }
  crash() {
    this.child?.kill('SIGKILL');
    this.child = null;
    this.song = null;
    this.state = null;
  }
  close() {
    this.crash();
  }
}

/** The game the tests use: the pretend one here, or a real mod's code. */
export function makeGame(Fake: typeof FakeGame, ...args: ConstructorParameters<typeof FakeGame>): FakeGame {
  return process.env.SIM ? (new SimGame(args[0], args[1] ?? null, args[2] ?? 'game', args[3]) as unknown as FakeGame) : new Fake(...args);
}
