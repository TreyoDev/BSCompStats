import { Worker } from 'node:worker_threads';
import { replayPath } from '@bscs/core/match';
import type { PlayFile } from '@bscs/mod';
import { CONVERT_WORKER, type ReplayOf } from '@bscs/mod/convert';
import { log } from './log.js';

/**
 * Stored replays as a game watches them. Reading and converting one happens on a thread of its own, as games in matches
 * are on this one; what comes out stays in memory for whoever asks next. A replay never changes, so its id is enough to know it by.
 */
/** Threads at once. The rest wait their turn. */
const AT_ONCE = 2;
/** What is kept, all together: about a hundred plays. The one longest not asked for goes first. */
const KEPT = 64 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
/** One that did not work is not said to be there for this long. */
const AGAIN_MS = 10 * 60_000;

export class Plays {
  private readonly kept = new Map<string, Buffer>();
  private readonly making = new Map<string, Promise<Buffer | null>>();
  private readonly failed = new Map<string, number>();
  private readonly threads = new Set<Worker>();
  private readonly waiting: Array<() => void> = [];
  private bytes = 0;
  private running = 0;
  private stopped = false;

  /** `dir`: where replays are kept, if this server keeps any. */
  constructor(private readonly dir: string | undefined, private readonly limit = KEPT) {}

  /** Whether this replay can be shown, as far as is known. */
  readonly shows = (id: string): boolean => this.dir !== undefined && !((this.failed.get(id) ?? 0) > Date.now());

  /** The body for this play. Null when it cannot be shown. */
  async get(file: PlayFile, runId: string): Promise<Buffer | null> {
    const have = this.kept.get(file.id);
    if (have) {
      this.kept.delete(file.id);
      this.kept.set(file.id, have);
      return have;
    }
    if (!this.shows(file.id)) return null;
    let job = this.making.get(file.id);
    if (!job) {
      job = this.make(file, runId).finally(() => this.making.delete(file.id));
      this.making.set(file.id, job);
    }
    return job;
  }

  private async make(file: PlayFile, runId: string): Promise<Buffer | null> {
    if (this.running >= AT_ONCE) await new Promise<void>((go) => this.waiting.push(go));
    else this.running++;
    try {
      const body = this.stopped ? null : await this.convert(replayPath(this.dir!, file.id, file.source), { runId, startedAt: file.recordedAt.getTime(), quit: file.endType === 'QUIT' || file.endType === 'INCOMPLETE' });
      if (!body) throw new Error('it is not one that can be shown');
      this.keep(file.id, body);
      return body;
    } catch (err) {
      if (this.stopped) return null;
      log.error(`could not show replay ${file.id}`, err);
      const now = Date.now();
      for (const [id, until] of this.failed) if (until < now) this.failed.delete(id);
      this.failed.set(file.id, now + AGAIN_MS);
      return null;
    } finally {
      // the place goes straight to the next in line
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }

  private async convert(path: string, of: ReplayOf): Promise<Buffer | null> {
    const thread = new Worker(CONVERT_WORKER, { workerData: { path, of }, resourceLimits: { maxOldGenerationSizeMb: 512 } });
    this.threads.add(thread);
    let late: NodeJS.Timeout | undefined;
    try {
      return await new Promise<Buffer | null>((resolve, reject) => {
        late = setTimeout(() => reject(new Error('it took too long')), TIMEOUT_MS);
        thread.once('message', (body: Uint8Array | null) => resolve(body && Buffer.from(body.buffer, body.byteOffset, body.byteLength)));
        thread.once('error', reject);
        thread.once('exit', () => reject(new Error('the thread ended')));
      });
    } finally {
      clearTimeout(late);
      this.threads.delete(thread);
      void thread.terminate();
    }
  }

  private keep(id: string, body: Buffer): void {
    this.kept.set(id, body);
    this.bytes += body.length;
    for (const [old, b] of this.kept) {
      if (this.bytes <= this.limit) break;
      this.kept.delete(old);
      this.bytes -= b.length;
    }
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.threads) void t.terminate();
  }
}
