import { crc32, deflateRawSync } from 'node:zlib';

/** Small, valid replay files, for the tests. */

const varint = (n: number): Buffer => {
  const out: number[] = [];
  let v = BigInt(n);
  do {
    out.push(Number(v & 127n) | (v > 127n ? 128 : 0));
    v >>= 7n;
  } while (v > 0n);
  return Buffer.from(out);
};
const num = (field: number, value: number) => Buffer.concat([varint(field << 3), varint(value)]);
const bytes = (field: number, value: Buffer | string) => Buffer.concat([varint((field << 3) | 2), varint(Buffer.byteLength(value)), Buffer.from(value)]);

function record(type: number, payload: Buffer, deflate = false): Buffer {
  const stored = deflate ? deflateRawSync(payload) : payload;
  const head = Buffer.alloc(16);
  head[0] = type;
  head[1] = deflate ? 1 : 0;
  head.writeUInt32LE(stored.length, 4);
  head.writeUInt32LE(payload.length, 8);
  head.writeUInt32LE(crc32(payload), 12);
  return Buffer.concat([head, stored]);
}

export interface Sample {
  playerId: string;
  playerName?: string;
  hash: string;
  difficulty?: number;
  mode?: string;
  score: number;
  recordedAt: number;
  completion?: number;
  practice?: boolean;
  footer?: boolean;
  /** [microseconds into the song, score] */
  scoreEvents?: Array<[number, number]>;
}

export function sampleTarf(s: Sample): Buffer {
  const player = Buffer.concat([bytes(1, s.playerId), bytes(2, s.playerName ?? 'Player')]);
  const map = Buffer.concat([bytes(1, s.hash), bytes(3, s.mode ?? 'Standard'), num(4, s.difficulty ?? 5), bytes(5, 'Song'), bytes(10, bytes(1, 'song.egg'))]);
  const header = Buffer.concat([num(2, s.recordedAt), bytes(3, player), bytes(4, map), bytes(5, s.practice ? bytes(7, '') : '')]);
  const parts = [Buffer.from([0x54, 0x41, 0x52, 0x46, 1, 0, 0, 0]), record(1, header), record(2, Buffer.alloc(500), true)];
  const scored = (time: number, score: number) => bytes(1, Buffer.concat([num(1, time), bytes(6, num(1, score))]));
  if (s.scoreEvents) parts.push(record(3, Buffer.concat(s.scoreEvents.map((e) => scored(...e))), true));
  // as TA 1.5.0's PC plugin ends every recording: no result, no score
  if (s.footer === false) parts.push(record(4, num(1, 4)));
  else parts.push(record(4, Buffer.concat([num(1, s.completion ?? 1), num(3, s.score)])));
  return Buffer.concat(parts);
}

export function sampleBsor(s: Sample): Buffer {
  const str = (v: string) => {
    const n = Buffer.alloc(4);
    n.writeInt32LE(Buffer.byteLength(v));
    return Buffer.concat([n, Buffer.from(v)]);
  };
  const score = Buffer.alloc(4);
  score.writeInt32LE(s.score);
  const settings = Buffer.alloc(4 + 1 + 4 + 12);
  if (s.practice) settings.writeFloatLE(30, 9);
  const info = [
    '0.9', '1.40.8', String(Math.floor(s.recordedAt / 1000)), s.playerId, s.playerName ?? 'Player', 'steam', '', '', '', s.hash, 'Song', 'Mapper', 'ExpertPlus',
  ].map(str);
  return Buffer.concat([Buffer.from([0x69, 0x3d, 0x2d, 0x44, 1, 0]), ...info, score, str(s.mode ?? 'Standard'), str('Env'), str(''), settings, Buffer.alloc(40)]);
}
