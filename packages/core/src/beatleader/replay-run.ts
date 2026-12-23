/**
 * How a run went, note by note, read from its whole replay (.bsor, BeatLeader's open format, which our mod writes too).
 *
 * The file has every note as it was hit or missed, and how well it was cut; not what it was worth. That is worked out
 * here by the game's own rules, so the score is known at every moment of the song, not only at the end.
 *
 * After the info section: 1 frames, 2 notes, 3 walls, 4 heights, 5 pauses. Sections of a kind not known here end it.
 */
import { openReplay, type ReplayInfo, type ReplaySetup } from './bsor.js';

type Vec = [x: number, y: number, z: number];
/** A note as the file has it, by the numbers the format gives everything. */
export interface ReplayNote {
  /** Kind of note, lane, row, colour and direction: (scoring type + 2) x 10000 + lane x 1000 + row x 100 + colour x 10 + direction. */
  id: number;
  /** Song seconds it was cut or missed at. */
  t: number;
  /** The note's own time. */
  noteTime: number;
  /** 0 good, 1 bad, 2 missed, 3 a bomb. */
  type: number;
  /** Null for a miss or a bomb. */
  cut: {
    speedOk: boolean; directionOk: boolean; saberTypeOk: boolean; tooSoon: boolean;
    saberSpeed: number; saberDirection: Vec; saberType: number; timeDeviation: number; directionDeviation: number;
    point: Vec; normal: Vec; distanceToCenter: number; angle: number; before: number; after: number;
  } | null;
}
export interface ReplayFileContent {
  info: ReplayInfo;
  setup: ReplaySetup;
  /** Each FRAME_BYTES long: song time, frames a second, then head, left and right hand (position x y z, rotation x y z w). Empty when there are none. */
  frames: Uint8Array;
  /** Notes, walls and the rest are in the order they are in the file. */
  notes: ReplayNote[];
  walls: Array<{ id: number; energy: number; t: number; wallTime: number }>;
  heights: Array<{ height: number; t: number }>;
  pauses: Array<{ seconds: number; t: number }>;
}
export const FRAME_BYTES = 4 + 4 + 3 * 7 * 4;

/** What happened, in the order it did. */
export type RunEventKind = 'hit' | 'miss' | 'bad' | 'bomb' | 'wall';
export interface RunEvent {
  /** Song seconds. */
  t: number;
  kind: RunEventKind;
  /** 0 left, 1 right; null for bombs and walls. */
  hand: 0 | 1 | null;
  /** What the cut was worth of `of`, before the multiplier. */
  cut: number;
  of: number;
  /** After this: the score, the most there could have been, the combo, and mistakes so far. */
  score: number;
  max: number;
  combo: number;
  mistakes: number;
  /** 1, 2, 4 or 8, and how far it is to the next (0 to 1). */
  multiplier: number;
  progress: number;
}
export interface ReplayRun {
  /** What the file says the result was. `events` adds up to it, or `exact` is false. */
  score: number;
  exact: boolean;
  modifiers: string;
  /** Seconds into the song where it was failed, else 0. */
  failTime: number;
  events: RunEvent[];
  misses: number;
  badCuts: number;
  bombs: number;
  walls: number;
  pauses: number;
  maxCombo: number;
  /** Average of the full cuts (out of 115), per hand; null without any. */
  left: number | null;
  right: number | null;
}

/** The multiplier: 1, 2, 4, 8, going up after 2, 4 and 8 good ones, and down a step on a mistake. */
class Multiplier {
  value = 1;
  private progress = 0;
  /** Towards the next one. */
  get way() { return this.progress / (this.value * 2); }
  up() {
    if (this.value < 8 && ++this.progress >= this.value * 2) {
      this.value *= 2;
      this.progress = 0;
    }
  }
  down() {
    if (this.value > 1) this.value /= 2;
    this.progress = 0;
  }
}

/** (also what is not a number: one broken cut must not take the score with it) */
const clamp = (v: number) => (v > 0 ? Math.min(1, v) : 0);
/** Rounds half to even, as the game does. */
const round = (v: number) => {
  const low = Math.floor(v), rest = v - low;
  return rest > 0.5 || (rest === 0.5 && low % 2 === 1) ? low + 1 : low;
};

/** The kinds of note there are, as replays number them, and what a cut of each can give: before, after, centre, fixed. */
const FULL = { before: 70, after: 30, centre: 15, fixed: 0, fullBefore: false, fullAfter: false };
type Worth = typeof FULL;
const WORTH: Record<number, Worth> = {
  4: { ...FULL, fullAfter: true }, // an arc starts here
  5: { ...FULL, fullBefore: true }, // an arc ends here
  6: { ...FULL, after: 0 }, // the head of a chain
  7: { ...FULL, before: 0, after: 0, centre: 0, fixed: 20 }, // a link of one
  8: { ...FULL, fullBefore: true, fullAfter: true }, // an arc ends and another starts
  9: { ...FULL, after: 0, fullBefore: true },
  10: { ...FULL, before: 0, after: 0, centre: 0, fixed: 20 },
};

/** All of a replay. Null when it is none. Of a file that is cut off, what there is. */
export function readReplayFile(bytes: Uint8Array): ReplayFileContent | null {
  const file = openReplay(bytes);
  if (!file) return null;
  const { info, setup, read } = file;
  const { int, float, byte, skip, left: remaining } = read;
  const vec = (): Vec => [float(), float(), float()];
  const yes = () => byte() !== 0;
  const out: ReplayFileContent = { info, setup, frames: new Uint8Array(0), notes: [], walls: [], heights: [], pauses: [] };
  try {
    while (remaining() > 0) {
      const section = byte();
      if (section === 1) {
        const length = int() * FRAME_BYTES;
        const from = bytes.byteLength - remaining();
        skip(length);
        out.frames = bytes.subarray(from, from + length);
      } else if (section === 2) {
        for (let n = int(); n > 0; n--) {
          const id = int(), t = float(), noteTime = float(), type = int();
          const cut = type !== 0 && type !== 1 ? null : {
            speedOk: yes(), directionOk: yes(), saberTypeOk: yes(), tooSoon: yes(),
            saberSpeed: float(), saberDirection: vec(), saberType: int(), timeDeviation: float(), directionDeviation: float(),
            point: vec(), normal: vec(), distanceToCenter: float(), angle: float(), before: float(), after: float(),
          };
          out.notes.push({ id, t, noteTime, type, cut });
        }
      } else if (section === 3) {
        for (let n = int(); n > 0; n--) out.walls.push({ id: int(), energy: float(), t: float(), wallTime: float() });
      } else if (section === 4) {
        for (let n = int(); n > 0; n--) out.heights.push({ height: float(), t: float() });
      } else if (section === 5) {
        // (an int64: the upper half only says that it is less than nothing)
        for (let n = int(); n > 0; n--) out.pauses.push({ seconds: (int() >>> 0) + int() * 2 ** 32, t: float() });
      } else break;
    }
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
    if (!out.notes.length && !out.walls.length) return null;
  }
  return out;
}

export function readReplayRun(bytes: Uint8Array): ReplayRun | null {
  const file = readReplayFile(bytes);
  return file && runOfReplay(file);
}

/** The run in a replay: what every note was worth, and how things stood after it. */
export function runOfReplay({ info, notes, walls, pauses }: ReplayFileContent): ReplayRun {
  type Raw = Pick<RunEvent, 't' | 'kind' | 'hand' | 'cut' | 'of'>;
  const sums = [{ n: 0, total: 0 }, { n: 0, total: 0 }];
  const raw = notes.map(({ id, t, type, cut: c }): Raw => {
    if (type === 3) return { t, kind: 'bomb', hand: null, cut: 0, of: 0 };
    const worth = WORTH[Math.floor(id / 10_000)] ?? FULL;
    const of = worth.fixed + worth.before + worth.after + worth.centre;
    const hand = Math.floor((id % 100) / 10) === 0 ? 0 : 1;
    if (type !== 0 || !c) return { t, kind: type === 1 ? 'bad' : 'miss', hand, cut: 0, of };
    const cut = worth.fixed
      + round(worth.before * (worth.fullBefore ? 1 : clamp(c.before)))
      + round(worth.after * (worth.fullAfter ? 1 : clamp(c.after)))
      + round(worth.centre * (1 - clamp(c.distanceToCenter / 0.3)));
    if (of === 115) {
      sums[hand]!.n++;
      sums[hand]!.total += cut;
    }
    return { t, kind: 'hit', hand, cut, of };
  });
  for (const { t } of walls) raw.push({ t, kind: 'wall', hand: null, cut: 0, of: 0 });

  raw.sort((a, b) => a.t - b.t);
  const now = new Multiplier(), best = new Multiplier();
  let score = 0, max = 0, combo = 0, maxCombo = 0, mistakes = 0;
  const count = { hit: 0, miss: 0, bad: 0, bomb: 0, wall: 0 };
  const events = raw.map((e): RunEvent => {
    count[e.kind]++;
    if (e.of) {
      best.up();
      max += e.of * best.value;
    }
    if (e.kind === 'hit') {
      now.up();
      score += e.cut * now.value;
      maxCombo = Math.max(maxCombo, ++combo);
    } else {
      now.down();
      combo = 0;
      mistakes++;
    }
    return { ...e, score, max, combo, mistakes, multiplier: now.value, progress: now.way };
  });
  const average = (s: { n: number; total: number }) => (s.n ? s.total / s.n : null);
  return {
    score: info.score, // No Fail halves the result of someone who died
    exact: score === info.score || (info.failTime > 0 && Math.abs(score / 2 - info.score) <= 1), modifiers: info.modifiers, failTime: info.failTime, events,
    misses: count.miss, badCuts: count.bad, bombs: count.bomb, walls: count.wall, pauses: pauses.length, maxCombo,
    left: average(sums[0]!), right: average(sums[1]!),
  };
}
