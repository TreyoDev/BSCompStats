import { FRAME_BYTES, readReplayFile, runOfReplay, type ReplayFileContent } from '@bscs/core/beatleader';
import { playBegin, writePlayBatch, type PlayBatch, type PlayHeight, type PlayNote, type PlayNumbers, type PlayPause, type PlayWall, type Pose, type Quat, type Vec } from './play.js';

/**
 * A stored replay (.bsor) as the live picture a game would have sent of the same song: PROTOCOL.md, "Finished maps".
 *
 * Takes some tenths of a second, so the game server does it on a thread of its own (./convert-worker.ts). Nothing here
 * needs the database.
 */

/** The program of that thread. */
export const CONVERT_WORKER = new URL('./convert-worker.js', import.meta.url);

/** Song times are in these: 0.1 ms, as in the bytes. */
const TICK = 10_000;
const BATCH = 2500;
/** A song is shorter, and nothing in one happens before this. What says otherwise is broken. */
const LONGEST = 3600, EARLIEST = -60;
/** So many of each fit into one batch together, begin and end included. */
const MOST = { poses: 60, notes: 80, numbers: 80, walls: 60, heights: 80, pauses: 40 };

export interface ReplayOf {
  /** What the batches call the run. */
  runId: string;
  /** When the song was begun, Unix milliseconds. */
  startedAt: number;
  /** They left before it was over: the file itself does not say. */
  quit: boolean;
}

const real = (n: number) => (Number.isFinite(n) ? n : 0);
const vec = (v: Vec) => v.map(real) as Vec;
const four = (n: number) => Math.round(real(n) * 10_000) / 10_000;
const ticks = (t: number) => Math.round(t * TICK) / TICK;
const digit = (id: number, unit: number) => Math.floor(id / unit) % 10;

/** The first frame drawn in each 1/60 s, as the mods send them. */
function posesOf(frames: Uint8Array): { poses: Pose[]; fps: number[] } {
  const v = new DataView(frames.buffer, frames.byteOffset, frames.byteLength);
  const poses: Pose[] = [], fps: number[] = [];
  let slot = -Infinity, last = -Infinity;
  for (let o = 0; o < frames.byteLength; o += FRAME_BYTES) {
    const t = v.getFloat32(o, true);
    if (!(t >= EARLIEST && t <= LONGEST)) continue;
    const time = (last = Math.max(last, ticks(t)));
    const now = Math.floor(time * 60);
    if (now === slot) continue;
    slot = now;
    const at = (i: number) => real(v.getFloat32(o + 8 + i * 4, true));
    const place = (i: number) => ({ position: [at(i), at(i + 1), at(i + 2)] as Vec, rotation: [at(i + 3), at(i + 4), at(i + 5), at(i + 6)] as Quat });
    poses.push({ time, head: place(0), left: place(7), right: place(14) });
    fps.push(v.getInt32(o + 4, true));
  }
  return { poses, fps };
}

const notesOf = (file: ReplayFileContent): PlayNote[] => file.notes.map(({ id, t, noteTime, type, cut: c }) => {
  const bomb = type === 3, scoringType = id < 10_000 ? 1 : Math.floor(id / 10_000) - 2;
  return {
    time: ticks(t), noteTime: real(noteTime), end: (['good', 'bad', 'miss', 'bomb'] as const)[type]!,
    colorType: bomb || digit(id, 10) > 1 ? -1 : digit(id, 10), lineIndex: digit(id, 1000), lineLayer: digit(id, 100), cutDirection: id % 10, scoringType,
    gameplayType: bomb ? 1 : scoringType === 4 || scoringType === 7 ? 2 : scoringType === 5 || scoringType === 8 ? 3 : 0,
    cut: c && {
      saberType: c.saberType === 1 ? 1 : 0, speedOk: c.speedOk, directionOk: c.directionOk, saberTypeOk: c.saberTypeOk, tooSoon: c.tooSoon,
      saberSpeed: real(c.saberSpeed), saberDirection: vec(c.saberDirection), timeDeviation: real(c.timeDeviation), directionDeviation: real(c.directionDeviation),
      point: vec(c.point), normal: vec(c.normal), distanceToCenter: real(c.distanceToCenter), angle: real(c.angle), before: real(c.before), after: real(c.after),
    },
  };
});

/**
 * The numbers after every note and wall. Score, combo and multiplier are exact. Energy is by the game's rules for notes; how long
 * somebody stood in a wall is not in the file, so what that cost is known only where the file has the energy.
 */
function numbersOf(file: ReplayFileContent, from: number): PlayNumbers[] {
  const { events } = runOfReplay(file);
  const modifiers = file.info.modifiers.split(',').map((m) => m.trim());
  const one = modifiers.includes('IF'), battery = modifiers.includes('BE'), saved = modifiers.includes('NF'), { failTime } = file.info;
  // (some mods write other things where a wall's energy belongs)
  const walls = [...file.walls].sort((a, b) => a.t - b.t).map((w) => (w.energy >= 0 && w.energy <= 1 ? w.energy : null));
  let energy = one || battery ? 1 : 0.5, misses = 0, wall = 0;
  const all = events.map((e) => {
    const link = e.of === 20;
    if (e.kind === 'hit') energy += one || battery ? 0 : link ? 0.002 : 0.01;
    else if (e.kind === 'wall') energy = walls[wall++] ?? energy;
    else energy -= one ? 1 : battery ? 0.25 : e.kind === 'bad' ? (link ? 0.025 : 0.1) : link ? 0.03 : 0.15;
    if (e.kind === 'miss' || e.kind === 'bad') misses++;
    energy = Math.min(1, Math.max(0, energy));
    return { e, energy, misses };
  });
  const out: PlayNumbers[] = [{ time: from, score: 0, maxSoFar: 0, combo: 0, misses: 0, energy: one || battery ? 1 : 0.5, multiplier: 1, progress: 0, failed: false }];
  // When it ran out, if the file says that it did. If it does not, it never did, whatever comes out here
  const over = !saved && !(failTime > 0) ? Infinity : failTime > 0 ? failTime : (all.find((n) => n.energy < 1e-5)?.e.t ?? events.at(-1)?.t ?? 0);
  for (const { e, energy, misses } of all) {
    const gone = e.t >= over;
    const now = { time: ticks(e.t), score: e.score, maxSoFar: e.max, combo: e.combo, misses, energy: gone ? 0 : Math.max(0.001, energy), multiplier: e.multiplier, progress: e.multiplier === 8 ? 0 : e.progress, failed: gone && saved };
    // several at one moment are one change
    if (out.at(-1)!.time === now.time) out.pop();
    out.push(now);
  }
  return out;
}

/** What the file says the song was played with. Null when it cannot be right. */
function beginOf({ info, setup }: ReplayFileContent, startedAt: number) {
  const begin = playBegin.safeParse({
    mod: { version: setup.modVersion.slice(0, 32), platform: setup.platform === 'oculus' ? 'quest' : 'pc', gameVersion: setup.gameVersion.slice(0, 32) },
    hash: info.hash, difficulty: info.difficulty, mode: info.mode, modifiers: info.modifiers.split(',').map((m) => m.trim()).filter(Boolean).slice(0, 20), startedAt,
    leftHanded: setup.leftHanded, height: four(setup.height), jumpDistance: four(setup.jumpDistance), environment: setup.environment.slice(0, 100), colors: null,
  });
  return begin.success ? begin.data : null;
}

/** The whole song in batches. Null when the file is no replay, or one that nothing can be shown of. */
export function batchesOf(bytes: Uint8Array, of: ReplayOf): PlayBatch[] | null {
  const file = readReplayFile(bytes);
  const begin = file && beginOf(file, of.startedAt);
  if (!file || !begin) return null;
  const { info } = file;
  const { poses, fps } = posesOf(file.frames);
  if (!poses.length || [...file.notes, ...file.walls].some((e) => !(e.t >= EARLIEST && e.t <= LONGEST)) || file.notes.some((n) => n.type < 0 || n.type > 3)) return null;

  const byTime = <T extends { time: number }>(list: T[]) => list.sort((a, b) => a.time - b.time);
  const within = ({ t }: { t: number }) => t >= EARLIEST && t <= LONGEST;
  const notes = byTime(notesOf(file));
  const walls: PlayWall[] = byTime(file.walls.map((w) => ({
    time: ticks(w.t), wallTime: real(w.wallTime), duration: 0, lineIndex: Math.floor(w.id / 100), lineLayer: digit(w.id, 10), width: w.id % 10, height: 0, energy: w.energy >= 0 && w.energy <= 1 ? w.energy : 0,
  })));
  // (some mods write it down every frame)
  const heights: PlayHeight[] = byTime(file.heights.filter(within).map((h) => ({ time: ticks(h.t), height: real(h.height) }))).filter((h, i, all) => h.height !== all[i - 1]?.height);

  // Real time: the song's own, by how fast it was played, and the pauses
  const speed = info.speed > 0 ? info.speed : (['SS', 'FS', 'SF'] as const).reduce((s, m) => (begin.modifiers.includes(m) ? { SS: 0.85, FS: 1.2, SF: 1.5 }[m] : s), 1);
  let paused = 0;
  const pauses = [...file.pauses].filter(within).sort((a, b) => a.t - b.t).flatMap((p): PlayPause[] => {
    const at = of.startedAt + (p.t * 1000) / speed + paused;
    const lasted = p.seconds > 0 && p.seconds < 86_400 ? p.seconds * 1000 : 0;
    paused += lasted;
    return [{ at, time: ticks(p.t), paused: true }, { at: at + lasted, time: ticks(p.t), paused: false }];
  });

  const first = Math.min(...[poses, notes, walls, heights, pauses].flatMap((l) => l[0]?.time ?? []));
  const last = Math.max(...[poses, notes, walls, heights, pauses].flatMap((l) => l.at(-1)?.time ?? []));
  const all = { poses, notes, numbers: numbersOf(file, first), walls, heights, pauses };
  const at = { poses: 0, notes: 0, numbers: 0, walls: 0, heights: 0, pauses: 0 };
  const kinds = Object.keys(all) as Array<keyof typeof all>;
  const due = (kind: keyof typeof all, to: number) => (all[kind][at[kind]]?.time ?? Infinity) <= to;
  const take = <K extends keyof typeof all>(kind: K, to: number): (typeof all)[K] => {
    const from = at[kind];
    while (at[kind] - from < MOST[kind] && due(kind, to)) at[kind]++;
    return all[kind].slice(from, at[kind]) as (typeof all)[K];
  };

  const out: PlayBatch[] = [];
  const end = info.failTime > 0 && !begin.modifiers.includes('NF') ? 'fail' : of.quit ? 'quit' : 'clear';
  let from = first, waited = 0, drew = 0;
  for (let done = false; !done; ) {
    const to = Math.min(last, (Math.round(from * TICK) + BATCH) / TICK);
    // more at one moment than a batch holds: another one that covers no time
    for (let more = true; more; ) {
      const had = at.poses;
      const batch = { poses: take('poses', to), notes: take('notes', to), numbers: take('numbers', to), walls: take('walls', to), heights: take('heights', to), pauses: take('pauses', to) };
      if (at.poses > had) drew = fps[at.poses - 1]!;
      const [stop, on] = [batch.pauses.at(-2), batch.pauses.at(-1)];
      if (stop && on) waited = on.at - of.startedAt - (on.time * 1000) / speed;
      more = kinds.some((k) => due(k, to));
      done = to >= last && !more;
      out.push({ runId: of.runId, seq: out.length, last: done, at: of.startedAt + (to * 1000) / speed + waited, from, to, fps: Math.max(0, drew), begin: out.length ? null : begin, ...batch, end: done ? { end } : null });
      from = to;
    }
  }
  return out;
}

/** The body of GET /mod/plays: every batch with its length before it. */
export function convertReplay(bytes: Uint8Array, of: ReplayOf): Uint8Array | null {
  const batches = batchesOf(bytes, of)?.map(writePlayBatch);
  return batches ? joinBatches(batches) : null;
}

export function joinBatches(batches: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(batches.reduce((n, b) => n + 4 + b.length, 0));
  const v = new DataView(out.buffer);
  let at = 0;
  for (const b of batches) {
    v.setUint32(at, b.length, true);
    out.set(b, at + 4);
    at += 4 + b.length;
  }
  return out;
}

/** The other way round: what a mod does with it. Null when it does not come out even. */
export function splitBatches(body: Uint8Array): Uint8Array[] | null {
  const v = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const out: Uint8Array[] = [];
  for (let at = 0; at < body.length; ) {
    const end = at + 4 + (at + 4 <= body.length ? v.getUint32(at, true) : Infinity);
    if (end > body.length) return null;
    out.push(body.subarray(at + 4, end));
    at = end;
  }
  return out;
}
