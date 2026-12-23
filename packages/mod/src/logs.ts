import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { prisma } from '@bscs/db';
import { sha256 } from './secrets.js';

/** The logs of players who let the mod send them: PROTOCOL.md, "Logs". */

export const MAX_LOG_BYTES = 2 * 1024 * 1024;
export const LOG_DAYS = 30;
/** Starts of a game in 24 hours: of one player, of one address without a link, and of all games without one, so that nobody fills the disk. */
export const LOGS_A_DAY = { player: 100, address: 50, unlinked: 300 };
const DAY = 24 * 60 * 60_000;

export const looksLikeLogId = (s: string): boolean => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s);
/** What the game said it is, for the list. Anything else than a few plain words is not repeated. */
const gameOf = (said: string): string => (/^[\w. -]{1,60}$/.test(said) ? said : 'unknown');

/** What the list is sorted by. The lines are those of design/V3.md in the mod; one that is not there counts for nothing. */
export function readLog(text: string, now = new Date()) {
  const at = (s?: string) => {
    const t = s ? Date.parse(s) : NaN;
    // a clock that is far off is not believed
    return Math.abs(t - now.getTime()) < 2 * LOG_DAYS * DAY ? new Date(t) : now;
  };
  const times = text.match(/^\d{4}-\d\d-\d\dT[\d:.]{8,12}Z(?= )/gm) ?? [];
  const count = (re: RegExp) => text.match(re)?.length ?? 0;
  return {
    startedAt: at(times[0]),
    lastLineAt: at(times.at(-1)),
    songs: count(/^\S+ INFO {2}Began, /gm),
    warnings: count(/^\S+ WARN {2}/gm),
    errors: count(/^\S+ ERROR /gm),
    afterCrash: /^\S+ WARN {2}Last time the game ended without closing/m.test(text),
    matchIds: [...new Set([...text.matchAll(/^\S+ INFO {2}This is .*, match ([\w-]{1,64})(?:,|$)/gm)].map((m) => m[1]!))].slice(0, 20),
  };
}

/** Keeps the log of one start of a game, in place of what there was of it. False: enough for today. */
export async function keepLog(id: string, playerId: string | null, address: string, game: string, body: Buffer): Promise<boolean> {
  const sender = sha256(`log ${address}`).slice(0, 16);
  if (!(await prisma.modLog.findUnique({ where: { id }, select: { id: true } }))) {
    const since = { createdAt: { gt: new Date(Date.now() - DAY) } };
    if (playerId) {
      if ((await prisma.modLog.count({ where: { playerId, ...since } })) >= LOGS_A_DAY.player) return false;
    } else {
      const [here, all] = await Promise.all([prisma.modLog.count({ where: { playerId: null, sender, ...since } }), prisma.modLog.count({ where: { playerId: null, ...since } })]);
      if (here >= LOGS_A_DAY.address || all >= LOGS_A_DAY.unlinked) return false;
    }
  }
  const data = { game: gameOf(game), sender, size: body.length, text: await promisify(gzip)(body), updatedAt: new Date(), ...readLog(body.toString('utf8')) };
  // once it is known whose it is, that stays: unlinked later, it is still theirs
  await prisma.modLog.upsert({ where: { id }, create: { id, playerId, ...data }, update: { ...data, ...(playerId ? { playerId } : {}) } });
  return true;
}

/** As it was sent, but for what a terminal or a page could take for more than text. */
export const logText = async (kept: Uint8Array): Promise<string> =>
  (await promisify(gunzip)(kept, { maxOutputLength: MAX_LOG_BYTES })).toString('utf8').replace(/[\0-\x08\x0b-\x1f\x7f-\x9f]/g, '');

export const dropOldLogs = () => prisma.modLog.deleteMany({ where: { updatedAt: { lt: new Date(Date.now() - LOG_DAYS * DAY) } } });
