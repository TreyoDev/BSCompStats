import { createHash, randomBytes, randomInt } from 'node:crypto';

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/** No 0/O, 1/I/L, 5/S, 2/Z, 8/B: a code is read off a headset and said out loud. */
const LETTERS = 'ACDEFGHJKMNPQRTUVWXY34679';
export const CODE_LENGTH = 6;

export function newCode(): string {
  return Array.from({ length: CODE_LENGTH }, () => LETTERS[randomInt(LETTERS.length)]).join('');
}

/** What someone typed, as a code: any case, spaces and dashes ignored. Null when it cannot be one. */
export function readCode(typed: string): string | null {
  const code = typed.toUpperCase().replace(/[\s-]/g, '');
  return code.length === CODE_LENGTH && [...code].every((c) => LETTERS.includes(c)) ? code : null;
}

/** 256 random bits. The prefix makes a leaked one easy to recognise. */
export const newDeviceKey = (): string => `of15_${randomBytes(32).toString('base64url')}`;
export const looksLikeDeviceKey = (s: string): boolean => /^of15_[A-Za-z0-9_-]{43}$/.test(s);
export const newSecret = (): string => randomBytes(24).toString('base64url');
