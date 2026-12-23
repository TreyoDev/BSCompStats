import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { prisma } from '@bscs/db';
import { newCode, sha256 } from './secrets.js';

/** Logs players send of their own accord: PROTOCOL.md, "Logs". */

export const MAX_LOG_BYTES = 512 * 1024;
export const LOG_DAYS = 30;
/** In 24 hours: of one player, of one address without a link, and of all games without one, so that nobody fills the disk. */
export const LOGS_A_DAY = { player: 30, address: 10, unlinked: 200 };
const DAY = 24 * 60 * 60_000;

/** What the game said it is, for the list. Anything else than a few plain words is not repeated. */
const gameOf = (said: string): string => (/^[\w. -]{1,60}$/.test(said) ? said : 'unknown');

/** Keeps one and says the code it is called by. Null: enough for today. */
export async function keepLog(playerId: string | null, address: string, game: string, text: Buffer): Promise<string | null> {
  const sender = sha256(`log ${address}`).slice(0, 16);
  const since = { createdAt: { gt: new Date(Date.now() - DAY) } };
  if (playerId) {
    if ((await prisma.modLog.count({ where: { playerId, ...since } })) >= LOGS_A_DAY.player) return null;
  } else {
    const [here, all] = await Promise.all([prisma.modLog.count({ where: { playerId: null, sender, ...since } }), prisma.modLog.count({ where: { playerId: null, ...since } })]);
    if (here >= LOGS_A_DAY.address || all >= LOGS_A_DAY.unlinked) return null;
  }
  const code = newCode();
  await prisma.modLog.create({ data: { code, playerId, game: gameOf(game), sender, size: text.length, text: await promisify(gzip)(text) } });
  return code;
}

/** As it was sent, but for what a terminal or a page could take for more than text. */
export const logText = async (kept: Uint8Array): Promise<string> =>
  (await promisify(gunzip)(kept, { maxOutputLength: MAX_LOG_BYTES })).toString('utf8').replace(/[\0-\x08\x0b-\x1f\x7f-\x9f]/g, '');

export const dropOldLogs = () => prisma.modLog.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - LOG_DAYS * DAY) } } });
