import { readFileSync } from 'node:fs';
import type { PlayNote, PlayNumbers, Pose, PlayHeight, PlayWall, Quat, Vec } from '@bscs/mod';

/** A BeatLeader replay (.bsor) as our live picture has it: where the head and hands were, every note, and the numbers after each. */
export interface Replay { file: Buffer; score: number; height: number; jumpDistance: number; environment: string; leftHanded: boolean; poses: Pose[]; notes: PlayNote[]; numbers: PlayNumbers[]; walls: PlayWall[]; heights: PlayHeight[]; good: number; bad: number; missed: number; maxCombo: number; maxScore: number }

const clamp = (x: number) => Math.min(1, Math.max(0, x));
/** What a cut is worth, and at most could be. Kinds: 1 plain, 2 arc head, 3 arc tail, 4 chain head, 5 chain link, 6 arc head and tail, 7 chain head and arc tail, 8 arc head and chain head... */
function worth(kind: number, before: number, after: number, distance: number): [number, number] {
  if (kind === 5) return [20, 20];
  const chain = kind === 4 || kind === 7 || kind === 8, tail = kind === 3 || kind === 6 || kind === 7, head = kind === 2 || kind === 6;
  const b = tail ? 70 : Math.round(70 * clamp(before)), a = chain ? 0 : head ? 30 : Math.round(30 * clamp(after));
  return [b + a + Math.round(15 * (1 - clamp(distance / 0.3))), chain ? 85 : 115];
}

/** `file`: a path. */
export function readReplay(file: string): Replay {
  const b = readFileSync(file);
  let p = 0;
  const int = () => (p += 4, b.readInt32LE(p - 4)), num = () => (p += 4, b.readFloatLE(p - 4)), byte = () => b[p++]!;
  const text = () => { const n = int(); p += n; return b.toString('utf8', p - n, p); };
  const vec = (): Vec => [num(), num(), num()], quat = (): Quat => [num(), num(), num(), num()], place = () => ({ position: vec(), rotation: quat() });
  if (int() !== 0x442d3d69) throw new Error(`${file} is not a replay`);
  byte(); byte();
  for (let i = 0; i < 13; i++) text();
  const score = int();
  text();
  const environment = text();
  text();
  const jumpDistance = num(), leftHanded = !!byte(), height = num();
  num(); num(); num();
  const section = (n: number) => { if (byte() !== n) throw new Error(`${file}: section ${n} is not there`); return int(); };
  const poses = Array.from({ length: section(1) }, (): Pose => { const time = num(); int(); return { time, head: place(), left: place(), right: place() }; });
  const notes = Array.from({ length: section(2) }, (): PlayNote => {
    const id = int(), time = num(), noteTime = num(), end = (['good', 'bad', 'miss', 'bomb'] as const)[int()]!;
    const cut = end === 'good' || end === 'bad'
      ? { speedOk: !!byte(), directionOk: !!byte(), saberTypeOk: !!byte(), tooSoon: !!byte(), saberSpeed: num(), saberDirection: vec(), saberType: int(), timeDeviation: num(), directionDeviation: num(), point: vec(), normal: vec(), distanceToCenter: num(), angle: num(), before: num(), after: num() } : null;
    const colorType = Math.floor(id / 10) % 10;
    return { time, noteTime, end, colorType: end === 'bomb' || colorType > 1 ? -1 : colorType, lineIndex: Math.floor(id / 1000) % 10, lineLayer: Math.floor(id / 100) % 10, cutDirection: id % 10, scoringType: Math.floor(id / 10_000) - 2, gameplayType: 0, cut };
  });
  const walls = Array.from({ length: section(3) }, (): PlayWall => { const id = int(), energy = num(), time = num(), wallTime = num(); return { time, wallTime, duration: 0, lineIndex: Math.floor(id / 100) % 10, lineLayer: 0, width: id % 10, height: 5, energy }; });
  const heights = Array.from({ length: section(4) }, (): PlayHeight => { const h = num(); return { height: h, time: num() }; });

  // the game's own counting: a cut pays with the multiplier after it, a mistake halves it
  const ladder = () => ({ m: 1, n: 0, up() { if (this.m < 8 && ++this.n === this.m * 2) { this.m *= 2; this.n = 0; } }, down() { if (this.m > 1) this.m /= 2; this.n = 0; } });
  const mine = ladder(), best = ladder();
  let sum = 0, max = 0, combo = 0, maxCombo = 0, energy = 0.5, good = 0, bad = 0, missed = 0;
  const numbers: PlayNumbers[] = [];
  const say = (time: number) => numbers.push({ time, score: sum, maxSoFar: max, combo, misses: bad + missed, energy, multiplier: mine.m, progress: mine.m === 8 ? 0 : mine.n / (mine.m * 2), failed: false });
  const wall = (w: PlayWall) => { mine.down(); combo = 0; energy = w.energy; say(w.time); };
  const left = [...walls].sort((x, y) => x.time - y.time);
  for (const n of [...notes].sort((x, y) => x.time - y.time)) {
    while (left[0] && left[0].time <= n.time) wall(left.shift()!);
    const kind = n.scoringType, c = n.cut, [got, most] = worth(kind, c?.before ?? 0, c?.after ?? 0, c?.distanceToCenter ?? 1);
    if (n.end !== 'bomb') { best.up(); max += most * best.m; }
    if (n.end === 'good') { mine.up(); sum += got * mine.m; combo++; good++; energy = Math.min(1, energy + (kind === 5 ? 0.002 : 0.01)); }
    else { mine.down(); combo = 0; if (n.end === 'miss') missed++; else bad++; energy = Math.max(0, energy - (kind === 5 ? 0.03 : n.end === 'bad' ? 0.1 : 0.15)); }
    maxCombo = Math.max(maxCombo, combo);
    say(n.time);
  }
  return { file: b, score, height, jumpDistance, environment, leftHanded, poses, notes, numbers, walls, heights, good, bad, missed, maxCombo, maxScore: max };
}
