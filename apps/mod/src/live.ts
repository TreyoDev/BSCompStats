import { readPlayHeader, wrapForViewer, type FromServer } from '@bscs/mod';

/**
 * The live pictures: every batch of what a player did in a song, as it came,
 * in memory only. PROTOCOL.md, "The live picture", says what the server does.
 *
 * A picture never has a hole: a batch is taken only when it is the next one,
 * and the game is told where to go on.
 */
const MINUTE = 60_000;
export interface Limits {
  /** All pictures together. The oldest go first. */
  total: number;
  /** One picture: twice what a mod keeps, so only a broken one gets there. */
  one: number;
}
const LIMITS: Limits = { total: 256 * 1024 * 1024, one: 16 * 1024 * 1024 };
const KEEP_MS = 30 * MINUTE;
/** What a small buffer costs besides its bytes, roughly. */
const OVERHEAD = 150;
/** Confirmed after this many; the server's clock confirms what is left every second. */
const CONFIRM_EVERY = 8;

export interface Picture {
  runId: string;
  playerId: string;
  /** Ready for viewers: whose it is, then the batch. */
  batches: Uint8Array[];
  bytes: number;
  /** The last batch is here: it is whole. */
  whole: boolean;
  /** Thrown away: not wanted any more. */
  gone: boolean;
  confirmed: number;
  /** When a batch last came. */
  at: number;
  asked: number;
}

const keyOf = (runId: string, playerId: string) => `${runId} ${playerId}`;

export class Pictures {
  private readonly all = new Map<string, Picture>();
  private bytes = 0;

  constructor(private readonly onBatch: (p: Picture) => void, private readonly limits: Limits = LIMITS) {}

  get(runId: string, playerId: string): Picture | undefined {
    return this.all.get(keyOf(runId, playerId));
  }

  /** The picture this player's game is to send, and from where on. Null when it is all here. */
  want(runId: string, playerId: string): { picture: Picture; ask: FromServer } | null {
    let p = this.get(runId, playerId);
    if (p?.whole) return null;
    if (!p) this.all.set(keyOf(runId, playerId), (p = { runId, playerId, batches: [], bytes: 0, whole: false, gone: false, confirmed: 0, at: Date.now(), asked: 0 }));
    return { picture: p, ask: this.ask(p) };
  }

  private ask(p: Picture): FromServer {
    p.asked = Date.now();
    p.confirmed = p.batches.length;
    return { type: 'live.send', runId: p.runId, next: p.batches.length };
  }

  /** A binary message from a game that was asked for this picture. What to say back, if anything; "stop": nothing more of it is wanted. */
  take(p: Picture, message: Uint8Array): FromServer | 'stop' | null {
    if (p.gone) return 'stop';
    const h = readPlayHeader(message);
    if (!h) return 'stop';
    if (h.runId !== p.runId || p.whole || h.seq < p.batches.length) return null;
    if (h.seq > p.batches.length) return Date.now() - p.asked >= 1000 ? this.ask(p) : null;

    // (a copy: what arrived may be a corner of a much larger buffer)
    const batch = wrapForViewer(p.playerId, message);
    p.batches.push(batch);
    p.bytes += batch.length + OVERHEAD;
    this.bytes += batch.length + OVERHEAD;
    p.at = Date.now();
    p.whole = h.last;
    this.onBatch(p);
    if (p.bytes > this.limits.one) {
      this.drop(p);
      return 'stop';
    }
    while (this.bytes > this.limits.total) this.drop(this.all.values().next().value!);
    if (p.gone) return 'stop';
    return p.whole || p.batches.length - p.confirmed >= CONFIRM_EVERY ? this.confirm(p) : null;
  }

  /** "Every batch before this has arrived." */
  confirm(p: Picture): FromServer {
    p.confirmed = p.batches.length;
    return { type: 'live.have', runId: p.runId, next: p.confirmed };
  }

  drop(p: Picture): void {
    if (p.gone) return;
    p.gone = true;
    this.all.delete(keyOf(p.runId, p.playerId));
    this.bytes -= p.bytes;
    p.batches = [];
  }

  /** What nobody will look at any more. */
  tidy(now = Date.now()): void {
    for (const p of this.all.values()) if (now - p.at > KEEP_MS) this.drop(p);
  }
}
