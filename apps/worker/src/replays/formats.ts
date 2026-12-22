import { crc32, inflateRawSync } from 'node:zlib';

/**
 * What a replay file says it is a replay of. Read from the file itself, not
 * from whoever handed it over: a file that cannot be read is not kept.
 */
export interface ReplayFacts {
  ext: 'tarf' | 'bsor';
  playerId: string;
  playerName: string;
  /** Upper case. */
  hash: string;
  mapName: string;
  /** "Easy" .. "ExpertPlus", as BeatLeader names them. */
  difficulty: string;
  /** "Standard", "Lawless"... */
  mode: string;
  /**
   * CLEAR, FAIL, QUIT, or INCOMPLETE where the recording does not say. TA 1.5.0's PC plugin never says: it closes the
   * recording as the song's scene goes away, just before it learns the result. So this is no sign of a cut-off song.
   */
  endType: 'CLEAR' | 'FAIL' | 'QUIT' | 'INCOMPLETE';
  /** The score in the file: its result, or else the last one it recorded. */
  score: number | null;
  /** When the song began (BeatLeader) or the recording was made (TA), Unix milliseconds. */
  recordedAt: number;
  /** Began part way into the song, or at another speed: practice. */
  practice: boolean;
}

const DIFFICULTIES = ['', 'Easy', 'Normal', 'Hard', 'Expert', 'ExpertPlus'];
const TARF_ENDS = ['INCOMPLETE', 'CLEAR', 'FAIL', 'QUIT', 'INCOMPLETE'] as const;
/** A header holds the map with its song; far above any real one. */
const MAX_RECORD = 256 * 1024 * 1024;

// ---------------------------------------------------------------------------
//  .tarf (TournamentAssistant). Format: TARF/README.md and tarf.proto in TA's source.
// ---------------------------------------------------------------------------

type Field = number | Buffer;

/** The fields of one protobuf message; for a repeated one, the last. Enough for the few read here. */
const fields = (message: Buffer): Map<number, Field> => new Map(entries(message));

function* entries(message: Buffer): Generator<[number, Field]> {
  let at = 0;
  const varint = () => {
    let value = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const byte = message[at++];
      if (byte === undefined) throw new Error('the file is cut off');
      value |= BigInt(byte & 127) << shift;
      if (byte < 128) return Number(BigInt.asIntN(64, value));
    }
    throw new Error('not a protobuf number');
  };
  while (at < message.length) {
    const tag = varint();
    const wire = tag & 7;
    let value: Field;
    if (wire === 0) value = varint();
    else if (wire === 1) value = message.subarray(at, (at += 8));
    else if (wire === 2) {
      const length = varint();
      value = message.subarray(at, (at += length));
      if (length < 0 || at > message.length) throw new Error('the file is cut off');
    } else if (wire === 5) value = message.subarray(at, (at += 4));
    else throw new Error('not a protobuf message');
    yield [tag >>> 3, value];
  }
}

const text = (value: Field | undefined) => (Buffer.isBuffer(value) ? value.toString('utf8') : '');
const int = (value: Field | undefined) => (typeof value === 'number' ? value : 0);
const inner = (value: Field | undefined) => fields(Buffer.isBuffer(value) ? value : Buffer.alloc(0));

function readTarf(file: Buffer): ReplayFacts {
  if (file.readUInt16LE(4) !== 1) throw new Error('a newer .tarf version than this site knows');
  let header: Map<number, Field> | null = null;
  let footer: Map<number, Field> | null = null;
  let lastScore: { time: number; score: number } | null = null;
  for (let at = 8; at < file.length; ) {
    if (at + 16 > file.length) throw new Error('the file is cut off');
    const type = file[at]!;
    const codec = file[at + 1]!;
    const stored = file.readUInt32LE(at + 4);
    const decoded = file.readUInt32LE(at + 8);
    const sum = file.readUInt32LE(at + 12);
    const body = file.subarray(at + 16, (at += 16 + stored));
    if (body.length !== stored) throw new Error('the file is cut off');
    if (codec > 1 || decoded > MAX_RECORD) throw new Error('a .tarf record this site cannot read');
    // Every record is checked, so a file damaged on the way is fetched again and not kept.
    const payload = codec === 1 ? inflateRawSync(body, { maxOutputLength: Math.max(1, decoded) }) : body;
    if (payload.length !== decoded || crc32(payload) !== sum) throw new Error('the file is damaged');
    if (type === 1 && !header) header = fields(payload);
    if (type === 3) {
      for (const [, event] of entries(payload)) {
        const e = inner(event);
        const time = int(e.get(1)); // zigzag, so twice the microseconds: only compared here
        // (batches can overlap in time)
        if (e.has(6) && time >= (lastScore?.time ?? -1)) lastScore = { time, score: int(inner(e.get(6)).get(1)) };
      }
    }
    if (type === 4) footer = fields(payload);
  }
  if (!header) throw new Error('the file has no header');
  const player = inner(header.get(3));
  const map = inner(header.get(4));
  return {
    ext: 'tarf',
    playerId: text(player.get(1)),
    playerName: text(player.get(2)),
    hash: text(map.get(1)).toUpperCase(),
    mapName: text(map.get(5)),
    difficulty: DIFFICULTIES[int(map.get(4))] ?? '',
    mode: text(map.get(3)),
    endType: TARF_ENDS[int(footer?.get(1))] ?? 'INCOMPLETE',
    score: footer?.has(3) ? int(footer.get(3)) : (lastScore?.score ?? null),
    recordedAt: int(header.get(2)),
    practice: inner(header.get(5)).has(7),
  };
}

// ---------------------------------------------------------------------------
//  .bsor (BeatLeader): the info block at the start.
// ---------------------------------------------------------------------------

function readBsor(file: Buffer): ReplayFacts {
  let at = 6; // magic, version, and the info block's own marker
  if (file[5] !== 0) throw new Error('the file has no info block');
  const string = () => {
    const length = file.readInt32LE(at);
    at += 4;
    if (length < 0 || at + length > file.length) throw new Error('the file is cut off');
    return file.toString('utf8', at, (at += length));
  };
  const [, , timestamp, playerId, playerName, , , , , hash, song, , difficulty] = Array.from({ length: 13 }, string) as string[];
  const score = file.readInt32LE(at);
  at += 4;
  const mode = string();
  string(); // environment
  const modifiers = string();
  at += 4 + 1 + 4; // jump distance, left handed, height
  const startTime = file.readFloatLE(at);
  const failTime = file.readFloatLE(at + 4);
  const speed = file.readFloatLE(at + 8);
  return {
    ext: 'bsor',
    playerId: playerId!,
    playerName: playerName!,
    hash: hash!.toUpperCase(),
    mapName: song!,
    difficulty: difficulty!,
    mode,
    endType: failTime > 0 || modifiers.split(',').includes('NF') ? 'FAIL' : 'CLEAR',
    score,
    recordedAt: Number(timestamp) * 1000,
    practice: startTime > 0 || speed > 0,
  };
}

/** Throws, saying why, for anything that is not a whole replay. */
export function readReplay(bytes: Uint8Array): ReplayFacts {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let facts: ReplayFacts;
  if (file.length > 24 && file.toString('latin1', 0, 4) === 'TARF') facts = readTarf(file);
  else if (file.length > 64 && file.readUInt32LE(0) === 0x442d3d69) facts = readBsor(file);
  else throw new Error('not a replay file');
  if (!Number.isFinite(facts.recordedAt) || facts.recordedAt <= 0) throw new Error('the file does not say when it was played');
  return facts;
}
