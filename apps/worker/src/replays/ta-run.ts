import { prisma } from '@bscs/db';
import { log } from '../log.js';

/** Note which map and run a TA match is. Never holds up or fails the start it is called from. */
export async function noteTaRun(taMatchId: string, matchMapId: string, attempt: number): Promise<void> {
  try {
    await prisma.taRun.upsert({ where: { taMatchId }, create: { taMatchId, matchMapId, attempt }, update: { matchMapId, attempt } });
  } catch (err) {
    log.warn(`replays: could not note TA match ${taMatchId}: its recordings will not be on the match`, err);
  }
}
