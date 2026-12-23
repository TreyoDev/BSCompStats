/**
 * The start of a BeatLeader replay (.bsor): its info section, which says what
 * the run was played with.
 *
 * BeatLeader's record of a run (`/map/scorestats`) leaves the modifiers out
 * entirely - No Fail kicking in included - and only a run that beat the
 * player's best became a score that has them. The replay always has them: it
 * is what BeatLeader reads a score's modifiers from in the first place, so
 * "NF" is there only where No Fail actually kicked in.
 *
 * Layout: int32 magic, a version byte, a section byte (0 = info), then the info
 * fields in order. Strings are an int32 byte length and UTF-8. All of it sits in
 * the first few hundred bytes.
 */

const MAGIC = 0x442d3d69;

export interface ReplayInfo {
  playerId: string;
  /** The map's, lower case. */
  hash: string;
  /** BeatLeader's difficulty name: "Expert", "ExpertPlus", ... */
  difficulty: string;
  mode: string;
  score: number;
  /** Comma-separated, as on a score: "NF" where No Fail kicked in. Empty for none. */
  modifiers: string;
  /** Seconds into the song where it was started (practice), else 0. */
  startTime: number;
  /** Seconds into the song where it was failed, else 0. */
  failTime: number;
  /** Practice speed, else 0. */
  speed: number;
}

/** What else the info section says, for showing the run: `readReplayInfo` is what a run is told by. */
export interface ReplaySetup {
  modVersion: string;
  gameVersion: string;
  /** "steam", "oculuspc" or "oculus" (a Quest). */
  platform: string;
  environment: string;
  jumpDistance: number;
  leftHanded: boolean;
  /** The player's, in metres. */
  height: number;
}

/** Reads on through a replay from where its info section ended. Each throws a RangeError where the file is cut short. */
export interface ReplayReader {
  int: () => number;
  float: () => number;
  byte: () => number;
  skip: (bytes: number) => void;
  /** Bytes not read yet. */
  left: () => number;
}

/**
 * Reads the info section from the start of a replay. Null when the bytes are
 * not a replay, or end before the section does - pass more of the file.
 */
export function readReplayInfo(bytes: Uint8Array): ReplayInfo | null {
  return openReplay(bytes)?.info ?? null;
}

/** The info section, and a reader standing right after it. */
export function openReplay(bytes: Uint8Array): { info: ReplayInfo; setup: ReplaySetup; read: ReplayReader } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = new TextDecoder();
  let at = 0;
  const need = (n: number) => {
    if (at + n > bytes.byteLength) throw new RangeError('short');
  };
  const int = () => {
    need(4);
    const v = view.getInt32(at, true);
    at += 4;
    return v;
  };
  const float = () => {
    need(4);
    const v = view.getFloat32(at, true);
    at += 4;
    return v;
  };
  const byte = () => {
    need(1);
    return bytes[at++]!;
  };
  const str = () => {
    const length = int();
    if (length < 0 || length > 1 << 16) throw new RangeError('not a string');
    need(length);
    const v = text.decode(bytes.subarray(at, at + length));
    at += length;
    return v;
  };

  try {
    if (int() !== MAGIC) return null;
    byte(); // format version
    if (byte() !== 0) return null; // the info section comes first
    const modVersion = str();
    const gameVersion = str();
    str(); // timestamp
    const playerId = str();
    str(); // player name
    const platform = str();
    str(); // tracking system
    str(); // headset
    str(); // controller
    const hash = str().toLowerCase();
    str(); // song name
    str(); // mapper
    const difficulty = str();
    const score = int();
    const mode = str();
    const environment = str();
    const modifiers = str();
    const jumpDistance = float();
    const leftHanded = byte() !== 0;
    const height = float();
    const startTime = float();
    const failTime = float();
    const speed = float();
    const skip = (n: number) => {
      if (n < 0) throw new RangeError('not a length');
      need(n);
      at += n;
    };
    return {
      info: { playerId, hash, difficulty, mode, score, modifiers, startTime, failTime, speed },
      setup: { modVersion, gameVersion, platform, environment, jumpDistance, leftHanded, height },
      read: { int, float, byte, skip, left: () => bytes.byteLength - at },
    };
  } catch (err) {
    if (err instanceof RangeError) return null;
    throw err;
  }
}
