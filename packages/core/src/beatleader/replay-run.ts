/**
 * How a run went, note by note, read from its whole replay (.bsor, BeatLeader's open format, which our mod writes too).
 *
 * The file has every note as it was hit or missed, and how well it was cut; not what it was worth. That is worked out
 * here by the game's own rules, so the score is known at every moment of the song, not only at the end.
 *
 * After the info section: 1 frames, 2 notes, 3 walls, 4 heights, 5 pauses. Sections of a kind not known here end it.
 */
import { openReplay } from './bsor.js';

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

const clamp = (v: number) => Math.min(1, Math.max(0, v));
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

export function readReplayRun(bytes: Uint8Array): ReplayRun | null {
  const file = openReplay(bytes);
  if (!file) return null;
  const { info, read } = file;
  const { int, float, byte, skip, left: remaining } = read;
  type Raw = { t: number; kind: RunEventKind; hand: 0 | 1 | null; cut: number; of: number };
  const raw: Raw[] = [];
  let pauses = 0;
  const sums = [{ n: 0, total: 0 }, { n: 0, total: 0 }];
  try {
    while (remaining() > 0) {
      const section = byte();
      if (section === 1) {
        // a frame: time, fps, then head and two hands (position and rotation)
        skip(int() * (4 + 4 + 3 * 7 * 4));
      } else if (section === 2) {
        for (let n = int(); n > 0; n--) {
          const id = int();
          const t = float();
          float(); // when it appeared
          const type = int(); // 0 good, 1 bad, 2 missed, 3 a bomb
          const colour = Math.floor((id % 100) / 10);
          const worth = WORTH[Math.floor(id / 10_000)] ?? FULL;
          let cut = 0;
          if (type === 0 || type === 1) {
            skip(4 + 4); // speed ok, direction ok, saber type ok, too soon: a byte each; saber speed
            skip(3 * 4 + 4 + 4 + 4 + 3 * 4 + 3 * 4); // saber direction, saber type, time and direction deviation, cut point, cut normal
            const centre = float();
            skip(4); // angle
            const before = float();
            const after = float();
            if (type === 0) {
              cut = worth.fixed
                + round(worth.before * (worth.fullBefore ? 1 : clamp(before)))
                + round(worth.after * (worth.fullAfter ? 1 : clamp(after)))
                + round(worth.centre * (1 - clamp(centre / 0.3)));
            }
          }
          if (type === 3) raw.push({ t, kind: 'bomb', hand: null, cut: 0, of: 0 });
          else {
            const hand = colour === 0 ? 0 : 1;
            const of = worth.fixed + worth.before + worth.after + worth.centre;
            raw.push({ t, kind: type === 0 ? 'hit' : type === 1 ? 'bad' : 'miss', hand, cut, of });
            if (type === 0 && of === 115) {
              sums[hand]!.n++;
              sums[hand]!.total += cut;
            }
          }
        }
      } else if (section === 3) {
        for (let n = int(); n > 0; n--) {
          int(); // which wall
          float(); // energy
          const t = float();
          float(); // when it appeared
          raw.push({ t, kind: 'wall', hand: null, cut: 0, of: 0 });
        }
      } else if (section === 4) {
        skip(int() * 8);
      } else if (section === 5) {
        const n = int();
        pauses = n;
        skip(n * 12); // how long (int64), when
      } else break;
    }
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
    if (raw.length === 0) return null;
  }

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
    return { ...e, score, max, combo, mistakes };
  });
  const average = (s: { n: number; total: number }) => (s.n ? s.total / s.n : null);
  return {
    score: info.score, // No Fail halves the result of someone who died
    exact: score === info.score || (info.failTime > 0 && Math.abs(score / 2 - info.score) <= 1), modifiers: info.modifiers, failTime: info.failTime, events,
    misses: count.miss, badCuts: count.bad, bombs: count.bomb, walls: count.wall, pauses, maxCombo,
    left: average(sums[0]!), right: average(sums[1]!),
  };
}
