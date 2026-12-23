import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readReplayInfo } from '@bscs/core';
import { readPlayBatch, readPlayHeader, unwrapForViewer, wrapForViewer, writePlayBatch } from './play.js';
import { fromGame, fromServer, GAME_TYPES, fromViewer, replayAnswer, toViewer } from './protocol.js';
import { looksLikeDeviceKey, newCode, newDeviceKey, readCode } from './secrets.js';

const dir = new URL('../protocol/examples/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.json'));

const read = (file: string) => readFileSync(new URL(file, dir));
const json = (file: string) => JSON.parse(read(file).toString('utf8'));
/** Who says it, by how the file's name begins. */
const schemas = { game: fromGame, server: fromServer, replay: replayAnswer, viewer: fromViewer, feed: toViewer };

describe('protocol examples', () => {
  it.each(files.filter((f) => !f.startsWith('play.')))('%s', (file) => {
    const message = json(file);
    const schema = schemas[file.split('.')[0] as keyof typeof schemas];
    // nothing in an example may be a field the schema does not know
    expect(schema.parse(message)).toEqual(message);
  });

  it('has one of every message', () => {
    const seen = new Set(files.map((f) => `${f.split('.')[0]}:${json(f).type ?? json(f).status}`));
    for (const type of GAME_TYPES) expect(seen).toContain(`game:${type}`);
    for (const from of ['server', 'viewer', 'feed'] as const) for (const o of schemas[from].options) expect(seen).toContain(`${from}:${o.shape.type.value}`);
    for (const o of replayAnswer.options) expect(seen).toContain(`replay:${o.shape.status.value}`);
  });
});

describe('the live picture', () => {
  const batches = files.filter((f) => f.startsWith('play.'));
  it.each(batches)('%s: the bytes say what the JSON says', (file) => {
    const bytes = new Uint8Array(read(file.replace('.json', '.bin')));
    const batch = readPlayBatch(bytes);
    expect(batch).toEqual(json(file));
    expect(readPlayHeader(bytes)).toMatchObject({ runId: batch!.runId, seq: batch!.seq, last: batch!.last });
    // a reader must not care where in memory the message is
    const moved = new Uint8Array(bytes.length + 3);
    moved.set(bytes, 3);
    expect(readPlayBatch(moved.subarray(3))).toEqual(batch);
    // written and read again, nothing changes
    expect(readPlayBatch(writePlayBatch(batch!))).toEqual(batch);
  });
  it('writes the same bytes as the examples, spaces in the JSON aside', () => {
    for (const file of ['play.middle', 'play.paused', 'play.first', 'play.last']) expect(Buffer.from(writePlayBatch(json(`${file}.json`)))).toEqual(read(`${file}.bin`));
  });
  const bad = readdirSync(dir).filter((f) => f.startsWith('play.bad.'));
  it.each(bad)('%s is refused', (file) => expect(readPlayBatch(new Uint8Array(read(file)))).toBeNull());
  it('never throws, whatever arrives', () => {
    const good = new Uint8Array(read('play.middle.bin'));
    for (let i = 0; i < good.length; i++) {
      readPlayBatch(good.slice(0, i));
      const broken = good.slice();
      broken[i] = 255 - broken[i]!;
      readPlayBatch(broken);
      readPlayHeader(broken);
    }
  });
  it('for a viewer: whose it is, and the batch untouched', () => {
    const first = new Uint8Array(read('play.first.bin'));
    expect(Buffer.from(wrapForViewer('p1', first))).toEqual(read('viewer.batch.bin'));
    const { playerId, batch } = unwrapForViewer(new Uint8Array(read('viewer.batch.bin')))!;
    expect(playerId).toBe('p1');
    expect(Buffer.from(batch)).toEqual(Buffer.from(first));
    expect(unwrapForViewer(first)).toBeNull();
  });
  it('a busy quarter second stays far below the limit', () => {
    const { poses, notes, numbers } = json('play.middle.json');
    const busy = writePlayBatch({ ...json('play.middle.json'), poses: Array(18).fill(poses[0]), notes: Array(10).fill(notes[0]), numbers: Array(18).fill(numbers[0]) });
    expect(busy.length).toBeLessThan(2500);
  });
});

describe('the example replay', () => {
  it('is a replay, and the one its answer names', () => {
    const bytes = read('replay.bsor');
    expect(readReplayInfo(bytes)).toEqual({ playerId: '76561190000000001', hash: expect.stringMatching(/^[0-9a-f]{40}$/), difficulty: 'ExpertPlus', mode: 'Standard', score: 57, modifiers: 'NF', startTime: 0, failTime: 0, speed: 0 });
    expect(json('replay.kept.json').sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
  });
});

describe('codes and keys', () => {
  it('reads a code however it is typed', () => {
    for (let i = 0; i < 500; i++) {
      const code = newCode();
      expect(readCode(` ${code.slice(0, 3).toLowerCase()}-${code.slice(3)} `)).toBe(code);
    }
    expect(readCode('ABC')).toBeNull();
    expect(readCode('O0O0O0')).toBeNull();
  });
  it('makes keys that look like keys', () => expect(looksLikeDeviceKey(newDeviceKey())).toBe(true));
});
