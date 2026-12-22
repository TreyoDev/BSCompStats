import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fromGame, fromServer } from './protocol.js';
import { looksLikeDeviceKey, newCode, newDeviceKey, readCode } from './secrets.js';

const dir = new URL('../protocol/examples/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.json'));

describe('protocol examples', () => {
  it.each(files)('%s', (file) => {
    const message = JSON.parse(readFileSync(new URL(file, dir), 'utf8'));
    const schema = file.startsWith('game.') ? fromGame : fromServer;
    // nothing in an example may be a field the schema does not know
    expect(schema.parse(message)).toEqual(message);
  });

  it('has one of every message', () => {
    const seen = new Set(files.map((f) => `${f.split('.')[0]}:${JSON.parse(readFileSync(new URL(f, dir), 'utf8')).type}`));
    for (const o of fromGame.options) expect(seen).toContain(`game:${o.shape.type.value}`);
    for (const o of fromServer.options) expect(seen).toContain(`server:${o.shape.type.value}`);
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
