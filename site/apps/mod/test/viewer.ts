import { WebSocket } from 'ws';
import { readPlayBatch, toViewer, unwrapForViewer, type PlayBatch, type ToViewer } from '@bscs/mod';

/** What an overlay's server does: watch a match, keep every batch, and after a lost connection ask only for what is missing. */
export class Viewer {
  ws: WebSocket | null = null;
  run: Extract<ToViewer, { type: 'watching' }>['run'] = null;
  watching = 0;
  numbers: Array<Extract<ToViewer, { type: 'numbers' }>> = [];
  errors: string[] = [];
  /** "run player" -> its batches from the first on. */
  pictures = new Map<string, Uint8Array[]>();
  /** Batches that were not the next one: there may never be any. */
  wrong = 0;
  received = 0;
  /** The close codes of its connections. */
  closes: number[] = [];
  /** The HTTP answer, when it was not let in. */
  refused = 0;
  private pings: NodeJS.Timeout | undefined;
  private readonly read = new Map<Uint8Array, PlayBatch>();

  constructor(readonly url: string, readonly key: string, readonly matchId: string, readonly picture?: boolean, readonly beside = false) {}

  connect(): this {
    const ws = (this.ws = new WebSocket(this.url.replace(/ws$/, 'watch'), { headers: { authorization: `Bearer ${this.key}`, ...(this.beside ? { 'x-beside': '1' } : {}) } }));
    ws.on('error', () => {});
    ws.on('unexpected-response', (_, res) => { this.refused = res.statusCode ?? 0; ws.terminate(); });
    ws.on('close', (code) => this.closes.push(code));
    clearInterval(this.pings);
    this.pings = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping', t: Date.now() })); }, 2000);
    ws.on('open', () => {
      const have = [...this.pictures].map(([id, list]) => ({ runId: id.split(' ')[0]!, playerId: id.split(' ')[1]!, next: list.length }));
      ws.send(JSON.stringify({ type: 'watch', matchId: this.matchId, have, ...(this.picture === undefined ? {} : { picture: this.picture }) }));
    });
    ws.on('message', (raw, binary) => (binary ? this.batch(raw as Buffer) : this.hear(toViewer.parse(JSON.parse(String(raw))))));
    return this;
  }
  close() {
    clearInterval(this.pings);
    this.ws?.terminate();
    this.ws = null;
  }

  private hear(m: ToViewer) {
    if (m.type === 'watching') { this.run = m.run; this.watching++; }
    if (m.type === 'numbers') this.numbers.push(m);
    if (m.type === 'error') this.errors.push(m.message);
  }
  private batch(message: Buffer) {
    this.received++;
    const { playerId, batch } = unwrapForViewer(message)!;
    const b = readPlayBatch(batch)!;
    const id = `${b.runId} ${playerId}`;
    const list = this.pictures.get(id) ?? [];
    this.pictures.set(id, list);
    if (b.seq === list.length) list.push(batch.slice());
    else this.wrong++;
  }

  of(runId: string, playerId: string): PlayBatch[] {
    return (this.pictures.get(`${runId} ${playerId}`) ?? []).map((b) => {
      if (!this.read.has(b)) this.read.set(b, readPlayBatch(b)!);
      return this.read.get(b)!;
    });
  }
  /** The whole song is here, without a hole. */
  whole(runId: string, playerId: string): boolean {
    const list = this.of(runId, playerId);
    return list.length > 0 && list[0]!.begin !== null && list.at(-1)!.last && list.every((b, i) => b.seq === i && (i === 0 || b.from === list[i - 1]!.to));
  }
}
